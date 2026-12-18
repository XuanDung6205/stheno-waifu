from __future__ import annotations

import argparse
import sqlite3
import sys
import time
from pathlib import Path
from typing import Any, Callable, Optional

import numpy as np

# Hỗ trợ cả hai cách chạy:
# 1) Chạy trực tiếp: python src\memory\vector\embed_existing_memory_alias.py
# 2) Import từ UI:  from src.memory.vector.embed_existing_memory_alias import embed_memory_aliases
#    (giữ nguyên relative import để dùng chung singleton HorizonQueryEmbedder._instance)
if __package__:
    from .query_embedder import (
        DEFAULT_DB_PATH,
        DEFAULT_INTRA_OP_THREADS,
        DEFAULT_MODEL_DIR,
        DEFAULT_MODEL_PATH,
        MAX_LENGTH,
        HorizonQueryEmbedder,
    )
else:
    CURRENT_DIR = Path(__file__).resolve().parent
    if str(CURRENT_DIR) not in sys.path:
        sys.path.insert(0, str(CURRENT_DIR))
    from query_embedder import (
        DEFAULT_DB_PATH,
        DEFAULT_INTRA_OP_THREADS,
        DEFAULT_MODEL_DIR,
        DEFAULT_MODEL_PATH,
        MAX_LENGTH,
        HorizonQueryEmbedder,
    )

DEFAULT_DIMENSION = 1024
DEFAULT_BATCH_SIZE = 32
DEFAULT_BUSY_TIMEOUT_MS = 5000

REQUIRED_MEMORY_COLUMNS = {"id", "content"}
REQUIRED_ALIAS_COLUMNS = {"id", "memory_id", "alias", "embedding"}

ProgressCallback = Callable[[int, int, int, int], None]


def build_alias_embedding_text(alias: Optional[str], content: str) -> str:
    """
    Format embedding theo kết quả benchmark:
    - Có alias: "{alias} - {content}"
    - Không có alias (NULL / rỗng): "{content}"
    """
    clean_content = (content or "").strip()
    if not clean_content:
        return ""
    clean_alias = (alias or "").strip()
    if not clean_alias:
        return clean_content
    return f"{clean_alias} - {clean_content}"


def encode_batch(
    embedder: HorizonQueryEmbedder,
    texts: list[str],
    max_length: Optional[int] = None,
) -> np.ndarray:
    """
    Encode batch bằng session/tokenizer có sẵn của HorizonQueryEmbedder.
    Không áp dụng clean_text/normalize_pronouns dành riêng cho query.
    """
    if not texts:
        return np.empty((0, 0), dtype=np.float32)

    target_max_length = max_length if max_length is not None else embedder.max_length
    encoded = embedder.tokenizer(
        texts,
        padding=True,
        truncation=True,
        max_length=target_max_length,
        return_tensors="np",
    )

    inputs: dict[str, np.ndarray] = {}
    for name in embedder.input_names:
        if name not in encoded:
            raise RuntimeError(
                f"Tokenizer không tạo input '{name}'. "
                f"Inputs tokenizer có: {list(encoded.keys())}"
            )
        inputs[name] = np.asarray(encoded[name], dtype=np.int64)

    vectors = embedder.session.run(["sentence_embedding"], inputs)[0]
    vectors = np.asarray(vectors, dtype=np.float32)

    if vectors.ndim != 2 or vectors.shape[0] != len(texts):
        raise RuntimeError(
            f"Embedding shape không hợp lệ: {vectors.shape}; batch size={len(texts)}"
        )

    if not np.isfinite(vectors).all():
        raise RuntimeError("Embedding chứa NaN hoặc Infinity.")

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
    if "memory_aliases" not in tables:
        raise RuntimeError("Database chưa có bảng 'memory_aliases'.")

    memory_columns = {
        row["name"] for row in connection.execute("PRAGMA table_info(memories)")
    }
    alias_columns = {
        row["name"] for row in connection.execute("PRAGMA table_info(memory_aliases)")
    }

    missing_memory = REQUIRED_MEMORY_COLUMNS - memory_columns
    missing_alias = REQUIRED_ALIAS_COLUMNS - alias_columns
    if missing_memory:
        raise RuntimeError(f"Thiếu cột trong memories: {sorted(missing_memory)}")
    if missing_alias:
        raise RuntimeError(f"Thiếu cột trong memory_aliases: {sorted(missing_alias)}")


def _find_memories_without_alias_rows(
    connection: sqlite3.Connection,
    memory_ids: Optional[list[int]] = None,
) -> list[int]:
    if memory_ids is not None:
        placeholders = ",".join("?" for _ in memory_ids)
        sql = f"""
            SELECT m.id
            FROM memories m
            WHERE m.id IN ({placeholders})
              AND NOT EXISTS (
                  SELECT 1 FROM memory_aliases ma WHERE ma.memory_id = m.id
              )
            ORDER BY m.id ASC
        """
        rows = connection.execute(sql, memory_ids).fetchall()
    else:
        rows = connection.execute(
            """
            SELECT m.id
            FROM memories m
            WHERE NOT EXISTS (
                SELECT 1 FROM memory_aliases ma WHERE ma.memory_id = m.id
            )
            ORDER BY m.id ASC
            """
        ).fetchall()
    return [int(r["id"]) for r in rows]


def _load_alias_rows(
    connection: sqlite3.Connection,
    memory_ids: Optional[list[int]] = None,
) -> list[sqlite3.Row]:
    if memory_ids is not None:
        placeholders = ",".join("?" for _ in memory_ids)
        sql = f"""
            SELECT
                ma.id AS alias_id,
                ma.memory_id AS memory_id,
                ma.alias AS alias,
                m.content AS content,
                length(ma.embedding) AS emb_bytes
            FROM memory_aliases ma
            JOIN memories m ON m.id = ma.memory_id
            WHERE ma.memory_id IN ({placeholders})
            ORDER BY ma.memory_id ASC, ma.id ASC
        """
        return connection.execute(sql, memory_ids).fetchall()

    return connection.execute(
        """
        SELECT
            ma.id AS alias_id,
            ma.memory_id AS memory_id,
            ma.alias AS alias,
            m.content AS content,
            length(ma.embedding) AS emb_bytes
        FROM memory_aliases ma
        JOIN memories m ON m.id = ma.memory_id
        ORDER BY ma.memory_id ASC, ma.id ASC
        """
    ).fetchall()


def _resolve_embedder(
    model_dir: Path,
    model_path: Path,
    max_length: int,
    intra_op_threads: int,
    embedder: Optional[HorizonQueryEmbedder],
) -> HorizonQueryEmbedder:
    if embedder is not None:
        return embedder

    uses_default_config = (
        model_dir.resolve() == DEFAULT_MODEL_DIR.resolve()
        and model_path.resolve() == DEFAULT_MODEL_PATH.resolve()
        and max_length == MAX_LENGTH
        and intra_op_threads == DEFAULT_INTRA_OP_THREADS
    )
    if uses_default_config:
        return HorizonQueryEmbedder.get_instance(
            model_dir=model_dir,
            model_path=model_path,
        )
    return HorizonQueryEmbedder(
        model_dir=model_dir,
        model_path=model_path,
        max_length=max_length,
        intra_op_threads=intra_op_threads,
    )


def embed_memory_aliases(
    db_path: Path = DEFAULT_DB_PATH,
    model_dir: Path = DEFAULT_MODEL_DIR,
    model_path: Path = DEFAULT_MODEL_PATH,
    dimension: int = DEFAULT_DIMENSION,
    batch_size: int = DEFAULT_BATCH_SIZE,
    max_length: int = MAX_LENGTH,
    intra_op_threads: int = DEFAULT_INTRA_OP_THREADS,
    only_missing: bool = False,
    sync_missing_memories: bool = False,
    cleanup_orphans: bool = True,
    memory_ids: Optional[list[int]] = None,
    embedder: Optional[HorizonQueryEmbedder] = None,
    on_progress: Optional[ProgressCallback] = None,
    verbose: bool = True,
) -> dict[str, Any]:
    """
    Embed lại các dòng trong bảng memory_aliases và lưu BLOB float32 vào cột embedding.

    Tham số đáng chú ý khi gọi từ UI:
    - only_missing=False (mặc định): embed lại toàn bộ để không giữ vector cũ sau khi sửa text
      (vì bảng memory_aliases hiện chưa có cột hash).
    - sync_missing_memories=True: tự tạo dòng alias=NULL cho memory chưa có dòng nào trong memory_aliases.
    - memory_ids=[...]: chỉ embed lại alias của một vài memory vừa sửa.
    - embedder=...: truyền HorizonQueryEmbedder.get_instance() đang chạy sẵn để khỏi load model lại.
    - on_progress(processed, total, saved, failed): callback cập nhật progress bar.
    """
    if batch_size < 1:
        raise ValueError("batch_size phải >= 1")
    if dimension < 1:
        raise ValueError("dimension phải >= 1")

    resolved_db = Path(db_path).resolve()
    resolved_model_dir = Path(model_dir).resolve()
    resolved_model_path = Path(model_path).resolve()

    if not resolved_db.is_file():
        raise FileNotFoundError(f"Không tìm thấy SQLite database: {resolved_db}")

    target_ids: Optional[list[int]] = None
    if memory_ids is not None:
        target_ids = [int(mid) for mid in dict.fromkeys(memory_ids)]
        if not target_ids:
            return {
                "ok": True,
                "total_rows": 0,
                "skipped": 0,
                "empty_content": 0,
                "saved": 0,
                "failed": 0,
                "orphans_removed": 0,
                "memories_without_alias_rows": [],
                "synced_memory_rows": 0,
                "without_vector": 0,
                "elapsed_sec": 0.0,
                "errors": [],
            }

    def log(msg: str) -> None:
        if verbose:
            print(msg)

    expected_bytes = dimension * 4
    log("=" * 68)
    log(" Stheno | Horizon Memory Alias Embedding")
    log("=" * 68)
    log(f"Database      : {resolved_db}")
    log(f"Mode          : {'only-missing' if only_missing else 'rebuild-all'}")
    log(f"Embed format  : '{{alias}} - {{content}}' (fallback '{{content}}' if NULL)")

    connection = sqlite3.connect(str(resolved_db))
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute(f"PRAGMA busy_timeout = {DEFAULT_BUSY_TIMEOUT_MS}")

    orphans_removed = 0
    synced_memory_rows = 0
    errors: list[str] = []

    try:
        log("\n[1/4] Checking database schema...")
        validate_schema(connection)

        if cleanup_orphans and target_ids is None:
            cur = connection.execute(
                """
                DELETE FROM memory_aliases
                WHERE NOT EXISTS (
                    SELECT 1 FROM memories m WHERE m.id = memory_aliases.memory_id
                )
                """
            )
            orphans_removed = cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0
            if orphans_removed > 0:
                connection.commit()
                log(f"Removed {orphans_removed} orphan row(s) in memory_aliases.")

        missing_mem_ids = _find_memories_without_alias_rows(connection, target_ids)
        if missing_mem_ids:
            if sync_missing_memories:
                cur = connection.executemany(
                    """
                    INSERT OR IGNORE INTO memory_aliases (memory_id, alias, created_at, embedding)
                    VALUES (?, NULL, datetime('now', 'localtime'), NULL)
                    """,
                    [(mid,) for mid in missing_mem_ids],
                )
                connection.commit()
                synced_memory_rows = cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0
                log(f"Created {synced_memory_rows} fallback (alias=NULL) row(s): {missing_mem_ids}")
                missing_mem_ids = _find_memories_without_alias_rows(connection, target_ids)
            else:
                log(
                    f"[WARN] Có {len(missing_mem_ids)} memory chưa có dòng nào trong "
                    f"memory_aliases: {missing_mem_ids} (dùng --sync-missing để tự tạo)."
                )

        rows = _load_alias_rows(connection, target_ids)
        log(f"Found {len(rows)} row(s) in memory_aliases.")

        log("\n[2/4] Preparing texts to embed...")
        pending: list[tuple[int, int, str]] = []
        skipped = 0
        empty_content = 0

        for row in rows:
            alias_id = int(row["alias_id"])
            mem_id = int(row["memory_id"])
            emb_bytes = int(row["emb_bytes"]) if row["emb_bytes"] is not None else 0

            if only_missing and emb_bytes == expected_bytes:
                skipped += 1
                continue

            text = build_alias_embedding_text(row["alias"], row["content"])
            if not text:
                empty_content += 1
                log(f"[WARN] Bỏ qua alias_id={alias_id} (memory_id={mem_id}) vì content rỗng.")
                continue

            pending.append((alias_id, mem_id, text))

        log(f"Skipped (valid) : {skipped}")
        log(f"Empty content   : {empty_content}")
        log(f"Need embedding  : {len(pending)}")

        if not pending:
            without_vector = int(
                connection.execute(
                    """
                    SELECT COUNT(*)
                    FROM memory_aliases
                    WHERE embedding IS NULL OR length(embedding) != ?
                    """,
                    (expected_bytes,),
                ).fetchone()[0]
            )
            log("\nKhông có dòng nào cần embed.")
            return {
                "ok": True,
                "total_rows": len(rows),
                "skipped": skipped,
                "empty_content": empty_content,
                "saved": 0,
                "failed": 0,
                "orphans_removed": orphans_removed,
                "memories_without_alias_rows": missing_mem_ids,
                "synced_memory_rows": synced_memory_rows,
                "without_vector": without_vector,
                "elapsed_sec": 0.0,
                "errors": errors,
            }

        log("\n[3/4] Loading Horizon encoder...")
        active_embedder = _resolve_embedder(
            model_dir=resolved_model_dir,
            model_path=resolved_model_path,
            max_length=max_length,
            intra_op_threads=intra_op_threads,
            embedder=embedder,
        )

        log("\n[4/4] Embedding and saving to memory_aliases.embedding...")
        total = len(pending)
        saved = 0
        failed = 0
        started = time.perf_counter()

        for start in range(0, total, batch_size):
            batch = pending[start : start + batch_size]
            batch_alias_ids = [item[0] for item in batch]
            batch_texts = [item[2] for item in batch]

            try:
                vectors = encode_batch(
                    embedder=active_embedder,
                    texts=batch_texts,
                    max_length=max_length,
                )
                if vectors.shape[1] != dimension:
                    raise RuntimeError(
                        f"Model trả dimension={vectors.shape[1]}, "
                        f"nhưng cấu hình yêu cầu {dimension}."
                    )

                update_params = [
                    (sqlite3.Binary(vec.tobytes()), alias_id)
                    for alias_id, vec in zip(batch_alias_ids, vectors)
                ]
                connection.executemany(
                    "UPDATE memory_aliases SET embedding = ? WHERE id = ?",
                    update_params,
                )
                connection.commit()
                saved += len(batch)
            except Exception as exc:
                connection.rollback()
                failed += len(batch)
                err_msg = (
                    f"Batch alias IDs {batch_alias_ids[0]}..{batch_alias_ids[-1]}: {exc}"
                )
                errors.append(err_msg)
                print(f"\n[ERROR] {err_msg}", file=sys.stderr)

            processed = min(start + len(batch), total)
            elapsed = time.perf_counter() - started
            rate = saved / elapsed if elapsed > 0 else 0.0
            percent = processed * 100.0 / total

            if on_progress is not None:
                on_progress(processed, total, saved, failed)

            if verbose:
                print(
                    f"\rProgress: {processed}/{total} ({percent:5.1f}%)"
                    f" | saved={saved} failed={failed}"
                    f" | {rate:.2f} rows/s",
                    end="",
                    flush=True,
                )

        elapsed = time.perf_counter() - started
        without_vector = int(
            connection.execute(
                """
                SELECT COUNT(*)
                FROM memory_aliases
                WHERE embedding IS NULL OR length(embedding) != ?
                """,
                (expected_bytes,),
            ).fetchone()[0]
        )

        if verbose:
            print("\n\n" + "=" * 68)
            print("Alias embedding completed")
            print("=" * 68)
            print(f"Total rows     : {len(rows)}")
            print(f"Skipped        : {skipped}")
            print(f"Empty content  : {empty_content}")
            print(f"Saved          : {saved}")
            print(f"Failed         : {failed}")
            print(f"Without vector : {without_vector}")
            print(f"Elapsed        : {elapsed:.2f}s")

        return {
            "ok": failed == 0,
            "total_rows": len(rows),
            "skipped": skipped,
            "empty_content": empty_content,
            "saved": saved,
            "failed": failed,
            "orphans_removed": orphans_removed,
            "memories_without_alias_rows": missing_mem_ids,
            "synced_memory_rows": synced_memory_rows,
            "without_vector": without_vector,
            "elapsed_sec": elapsed,
            "errors": errors,
        }
    finally:
        connection.close()


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Embed '{alias} - {content}' (hoặc '{content}' khi alias NULL) vào memory_aliases.embedding."
    )
    parser.add_argument("--db", type=Path, default=DEFAULT_DB_PATH)
    parser.add_argument("--model-dir", type=Path, default=DEFAULT_MODEL_DIR)
    parser.add_argument("--model-path", type=Path, default=DEFAULT_MODEL_PATH)
    parser.add_argument("--dimension", type=int, default=DEFAULT_DIMENSION)
    parser.add_argument("--batch-size", type=int, default=DEFAULT_BATCH_SIZE)
    parser.add_argument("--max-length", type=int, default=MAX_LENGTH)
    parser.add_argument("--threads", type=int, default=DEFAULT_INTRA_OP_THREADS)
    parser.add_argument(
        "--only-missing",
        action="store_true",
        help="Chỉ embed các dòng chưa có vector hợp lệ (mặc định sẽ embed lại toàn bộ).",
    )
    parser.add_argument(
        "--sync-missing",
        action="store_true",
        help="Tự tạo dòng alias=NULL cho các memory chưa có dòng nào trong memory_aliases.",
    )
    parser.add_argument(
        "--no-cleanup-orphans",
        action="store_true",
        help="Không tự xóa dòng mồ côi trong memory_aliases.",
    )
    parser.add_argument(
        "--quiet",
        action="store_true",
        help="Tắt log chi tiết.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if args.batch_size < 1:
        raise SystemExit("--batch-size phải >= 1")
    if args.dimension < 1:
        raise SystemExit("--dimension phải >= 1")

    result = embed_memory_aliases(
        db_path=args.db,
        model_dir=args.model_dir,
        model_path=args.model_path,
        dimension=args.dimension,
        batch_size=args.batch_size,
        max_length=args.max_length,
        intra_op_threads=args.threads,
        only_missing=args.only_missing,
        sync_missing_memories=args.sync_missing,
        cleanup_orphans=not args.no_cleanup_orphans,
        verbose=not args.quiet,
    )
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())