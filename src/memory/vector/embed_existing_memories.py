from __future__ import annotations

import argparse
import hashlib
import sqlite3
import sys
import time
from pathlib import Path
from typing import Any

import numpy as np
import onnxruntime as ort
from transformers import AutoTokenizer


# Run from the Stheno project root:
#   python scripts/embed_existing_memories.py
#
# Defaults match the existing Horizon benchmark setup:
#   models/horizon-small/onnx/model_quantized.onnx
#   data/stheno.db
#
# The script is safe to run repeatedly. It skips rows whose content hash,
# model identity, dimension, and stored vector are already valid.

PROJECT_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_DB_PATH = PROJECT_ROOT / "data" / "stheno.db"
DEFAULT_MODEL_DIR = PROJECT_ROOT / "models" / "horizon-small"
DEFAULT_MODEL_PATH = DEFAULT_MODEL_DIR / "onnx" / "model_quantized.onnx"

MODEL_NAME = "horizon-multilingual-embedding-small"
INPUT_FORMAT_VERSION = 1
MAX_LENGTH = 256
DEFAULT_BATCH_SIZE = 32
DEFAULT_INTRA_OP_THREADS = 2

# Expected schema supplied for this project.
REQUIRED_MEMORY_COLUMNS = {"id", "category", "subject", "content"}
REQUIRED_EMBEDDING_COLUMNS = {
    "memory_id",
    "model_name",
    "model_version",
    "dimension",
    "data_vector",
    "content_hash",
}


def build_embedding_text(memory: sqlite3.Row) -> str:
    return (memory["content"] or "").strip()


def make_content_hash(text: str) -> str:
    """Hash both content and input-format version to detect required re-embeds."""
    payload = f"format={INPUT_FORMAT_VERSION}\n{text}".encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def sha256_file(path: Path, chunk_size: int = 1024 * 1024) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as file:
        while chunk := file.read(chunk_size):
            digest.update(chunk)
    return digest.hexdigest()


class HorizonEncoder:
    def __init__(
        self,
        model_dir: Path,
        model_path: Path,
        max_length: int = MAX_LENGTH,
        intra_op_threads: int = DEFAULT_INTRA_OP_THREADS,
    ) -> None:
        if not model_dir.is_dir():
            raise FileNotFoundError(f"Không tìm thấy model directory: {model_dir}")
        if not model_path.is_file():
            raise FileNotFoundError(f"Không tìm thấy ONNX model: {model_path}")

        print(f"Loading tokenizer: {model_dir}")
        self.tokenizer = AutoTokenizer.from_pretrained(
            str(model_dir),
            local_files_only=True,
        )

        options = ort.SessionOptions()
        options.intra_op_num_threads = intra_op_threads
        options.inter_op_num_threads = 1
        options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

        print(f"Loading ONNX model: {model_path}")
        self.session = ort.InferenceSession(
            str(model_path),
            sess_options=options,
            providers=["CPUExecutionProvider"],
        )

        self.input_names = [item.name for item in self.session.get_inputs()]
        self.output_names = [item.name for item in self.session.get_outputs()]
        if "sentence_embedding" not in self.output_names:
            raise RuntimeError(
                "ONNX output 'sentence_embedding' không tồn tại. "
                f"Outputs hiện có: {self.output_names}"
            )

        self.max_length = max_length

        print(f"ONNX inputs : {self.input_names}")
        print(f"ONNX outputs: {self.output_names}")

    def encode_batch(self, texts: list[str]) -> np.ndarray:
        if not texts:
            return np.empty((0, 0), dtype=np.float32)

        encoded = self.tokenizer(
            texts,
            padding=True,
            truncation=True,
            max_length=self.max_length,
            return_tensors="np",
        )

        inputs: dict[str, np.ndarray] = {}
        for name in self.input_names:
            if name not in encoded:
                raise RuntimeError(
                    f"Tokenizer không tạo input '{name}'. "
                    f"Inputs tokenizer có: {list(encoded.keys())}"
                )
            inputs[name] = np.asarray(encoded[name], dtype=np.int64)

        vectors = self.session.run(["sentence_embedding"], inputs)[0]
        vectors = np.asarray(vectors, dtype=np.float32)

        if vectors.ndim != 2 or vectors.shape[0] != len(texts):
            raise RuntimeError(
                f"Embedding shape không hợp lệ: {vectors.shape}; "
                f"batch size={len(texts)}"
            )

        if not np.isfinite(vectors).all():
            raise RuntimeError("Embedding chứa NaN hoặc Infinity.")

        # Benchmark model hiện tại trả sentence_embedding đã normalize.
        # Normalize lại để đảm bảo BLOB luôn có cùng quy ước.
        norms = np.linalg.norm(vectors, axis=1, keepdims=True)
        if np.any(norms <= 1e-12):
            raise RuntimeError("Model trả về vector có norm bằng 0.")
        vectors = vectors / norms

        return np.ascontiguousarray(vectors, dtype=np.dtype("<f4"))


def validate_schema(connection: sqlite3.Connection) -> None:
    tables = {
        row["name"]
        for row in connection.execute(
            "SELECT name FROM sqlite_master WHERE type='table'"
        )
    }

    if "memories" not in tables:
        raise RuntimeError("Database không có bảng 'memories'.")
    if "memory_embeddings" not in tables:
        raise RuntimeError(
            "Database chưa có bảng 'memory_embeddings'. "
            "Hãy tạo bảng trước khi chạy script."
        )

    memory_columns = {
        row["name"] for row in connection.execute("PRAGMA table_info(memories)")
    }
    embedding_columns = {
        row["name"]
        for row in connection.execute("PRAGMA table_info(memory_embeddings)")
    }

    missing_memory = REQUIRED_MEMORY_COLUMNS - memory_columns
    missing_embedding = REQUIRED_EMBEDDING_COLUMNS - embedding_columns

    if missing_memory:
        raise RuntimeError(f"Thiếu cột trong memories: {sorted(missing_memory)}")
    if missing_embedding:
        raise RuntimeError(
            f"Thiếu cột trong memory_embeddings: {sorted(missing_embedding)}"
        )


def load_memories(connection: sqlite3.Connection) -> list[sqlite3.Row]:
    return connection.execute(
        """
        SELECT id, category, subject, content
        FROM memories
        ORDER BY id ASC
        """
    ).fetchall()


def load_existing_hashes(
    connection: sqlite3.Connection,
    model_name: str,
    model_version: str,
) -> dict[int, tuple[str, int, int]]:
    rows = connection.execute(
        """
        SELECT memory_id, content_hash, dimension, length(data_vector)
        FROM memory_embeddings
        WHERE model_name = ? AND model_version = ?
        """,
        (model_name, model_version),
    ).fetchall()

    return {
        int(row["memory_id"]): (
            str(row["content_hash"]),
            int(row["dimension"]),
            int(row["length(data_vector)"] or 0),
        )
        for row in rows
    }


def upsert_batch(
    connection: sqlite3.Connection,
    memories: list[sqlite3.Row],
    vectors: np.ndarray,
    hashes: list[str],
    model_name: str,
    model_version: str,
) -> None:
    if len(memories) != len(vectors) or len(memories) != len(hashes):
        raise ValueError("Batch memories/vectors/hashes không cùng kích thước.")

    rows: list[tuple[Any, ...]] = []
    for memory, vector, content_hash in zip(memories, vectors, hashes):
        vector = np.asarray(vector, dtype=np.dtype("<f4"))
        rows.append(
            (
                int(memory["id"]),
                model_name,
                model_version,
                int(vector.shape[0]),
                sqlite3.Binary(vector.tobytes()),
                content_hash,
            )
        )

    connection.executemany(
        """
        INSERT INTO memory_embeddings (
            memory_id,
            model_name,
            model_version,
            dimension,
            data_vector,
            content_hash
        )
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(memory_id, model_name, model_version)
        DO UPDATE SET
            dimension = excluded.dimension,
            data_vector = excluded.data_vector,
            content_hash = excluded.content_hash,
            created_at = CURRENT_TIMESTAMP
        """,
        rows,
    )
    connection.commit()


def run(args: argparse.Namespace) -> int:
    db_path = args.db.resolve()
    model_dir = args.model_dir.resolve()
    model_path = args.model_path.resolve()

    if not db_path.is_file():
        raise FileNotFoundError(f"Không tìm thấy SQLite database: {db_path}")

    print("=" * 68)
    print(" Stheno | Horizon Memory Embedding")
    print("=" * 68)
    print(f"Database   : {db_path}")
    print(f"Model dir  : {model_dir}")
    print(f"Model file : {model_path}")

    print("\n[1/4] Checking database schema...")
    connection = sqlite3.connect(str(db_path))
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")

    try:
        validate_schema(connection)
        connection.execute("DELETE FROM memory_embeddings WHERE memory_id NOT IN (SELECT id FROM memories)")
        connection.commit()

        memories = load_memories(connection)
        print(f"Found {len(memories)} memories.")

        print("\n[2/4] Identifying model version...")
        model_version = args.model_version or sha256_file(model_path)[:16]
        print(f"Model name    : {MODEL_NAME}")
        print(f"Model version : {model_version}")

        existing = load_existing_hashes(connection, MODEL_NAME, model_version)

        pending: list[tuple[sqlite3.Row, str, str]] = []
        skipped = 0

        for memory in memories:
            text = build_embedding_text(memory)
            content_hash = make_content_hash(text)
            stored = existing.get(int(memory["id"]))

            expected_dimension = args.dimension
            if (
                stored is not None
                and stored[0] == content_hash
                and stored[1] == expected_dimension
                and stored[2] == expected_dimension * 4
            ):
                skipped += 1
                continue

            pending.append((memory, text, content_hash))

        print(f"Already valid : {skipped}")
        print(f"Need embedding: {len(pending)}")

        if not pending:
            print("\nAll memories already have valid embeddings. Nothing to do.")
            return 0

        print("\n[3/4] Loading Horizon encoder...")
        encoder = HorizonEncoder(
            model_dir=model_dir,
            model_path=model_path,
            max_length=args.max_length,
            intra_op_threads=args.threads,
        )

        success = 0
        failed = 0
        started = time.perf_counter()

        print("\n[4/4] Embedding and saving...")
        total = len(pending)

        for start in range(0, total, args.batch_size):
            batch = pending[start : start + args.batch_size]
            batch_memories = [item[0] for item in batch]
            batch_texts = [item[1] for item in batch]
            batch_hashes = [item[2] for item in batch]

            try:
                vectors = encoder.encode_batch(batch_texts)

                if vectors.shape[1] != args.dimension:
                    raise RuntimeError(
                        f"Model trả dimension={vectors.shape[1]}, "
                        f"nhưng cấu hình yêu cầu {args.dimension}. "
                        "Dừng để tránh lưu metadata sai."
                    )

                upsert_batch(
                    connection=connection,
                    memories=batch_memories,
                    vectors=vectors,
                    hashes=batch_hashes,
                    model_name=MODEL_NAME,
                    model_version=model_version,
                )
                success += len(batch)
            except Exception as exc:
                failed += len(batch)
                print(
                    f"\n[ERROR] Batch memory IDs "
                    f"{batch_memories[0]['id']}..{batch_memories[-1]['id']}: {exc}",
                    file=sys.stderr,
                )
                # Continue with later batches. The failed batch is not committed.

            processed = min(start + len(batch), total)
            elapsed = time.perf_counter() - started
            rate = success / elapsed if elapsed > 0 else 0.0
            percent = processed * 100 / total
            print(
                f"\rProgress: {processed}/{total} ({percent:5.1f}%)"
                f" | saved={success} failed={failed}"
                f" | {rate:.2f} memories/s",
                end="",
                flush=True,
            )

        elapsed = time.perf_counter() - started
        print("\n\n" + "=" * 68)
        print("Embedding completed")
        print("=" * 68)
        print(f"Total memories : {len(memories)}")
        print(f"Skipped        : {skipped}")
        print(f"Saved          : {success}")
        print(f"Failed         : {failed}")
        print(f"Elapsed        : {elapsed:.2f}s")

        remaining = connection.execute(
            """
            SELECT COUNT(*)
            FROM memories m
            LEFT JOIN memory_embeddings e
              ON e.memory_id = m.id
             AND e.model_name = ?
             AND e.model_version = ?
            WHERE e.memory_id IS NULL
            """,
            (MODEL_NAME, model_version),
        ).fetchone()[0]
        print(f"Without vector : {remaining}")

        return 1 if failed else 0

    finally:
        connection.close()


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Create/rebuild Horizon embeddings for existing Stheno memories."
    )
    parser.add_argument("--db", type=Path, default=DEFAULT_DB_PATH)
    parser.add_argument("--model-dir", type=Path, default=DEFAULT_MODEL_DIR)
    parser.add_argument("--model-path", type=Path, default=DEFAULT_MODEL_PATH)
    parser.add_argument("--model-version", type=str, default=None)
    parser.add_argument("--dimension", type=int, default=1024)
    parser.add_argument("--batch-size", type=int, default=DEFAULT_BATCH_SIZE)
    parser.add_argument("--max-length", type=int, default=MAX_LENGTH)
    parser.add_argument("--threads", type=int, default=DEFAULT_INTRA_OP_THREADS)
    return parser.parse_args()


if __name__ == "__main__":
    arguments = parse_args()
    if arguments.batch_size < 1:
        raise SystemExit("--batch-size phải >= 1")
    if arguments.dimension < 1:
        raise SystemExit("--dimension phải >= 1")
    raise SystemExit(run(arguments))
