from __future__ import annotations

import re
import time
from itertools import combinations
from pathlib import Path
import sys
from contextlib import redirect_stdout, redirect_stderr

import numpy as np
import onnxruntime as ort
from transformers import AutoTokenizer


# Run from the Stheno project root.
MODEL_DIR = Path("models/horizon-small")
DATA_FILE = Path("tests/data/sample_memories.md")

# Candidate threshold only. It is NOT an automatic-delete threshold.
CANDIDATE_THRESHOLD = 0.70
STRONG_THRESHOLD = 0.82
MAX_LENGTH = 256


def load_markdown_memories(path: Path) -> list[dict]:
    if not path.exists():
        raise FileNotFoundError(
            f"Không tìm thấy {path}.\n"
            "Hãy tạo tests/data/sample_memories.md và dán bảng memory mẫu vào đó."
        )

    lines = path.read_text(encoding="utf-8-sig").splitlines()
    memories = []

    for line in lines:
        line = line.strip()
        if not line.startswith("|"):
            continue

        cells = [cell.strip() for cell in line.strip("|").split("|")]
        if len(cells) < 8 or not cells[0].isdigit():
            continue

        memories.append({
            "id": int(cells[0]),
            "category": cells[1],
            "content": cells[2],
            "importance": int(cells[3]) if cells[3].isdigit() else 0,
            "source_conversation_id": cells[4],
            "subject": cells[7],
        })

    if not memories:
        raise ValueError("Không đọc được memory nào từ bảng Markdown.")
    return memories


def main():
    print("[1/4] Loading sample memories...")
    memories = load_markdown_memories(DATA_FILE)
    print(f"Loaded {len(memories)} memories.")

    print("[2/4] Loading Horizon tokenizer + ONNX model...")
    tokenizer = AutoTokenizer.from_pretrained(
        str(MODEL_DIR), local_files_only=True
    )

    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    options.inter_op_num_threads = 1
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

    model_path = MODEL_DIR / "onnx" / "model_quantized.onnx"
    session = ort.InferenceSession(
        str(model_path),
        sess_options=options,
        providers=["CPUExecutionProvider"],
    )

    texts = [m["content"] for m in memories]

    print("[3/4] Embedding memories...")
    start = time.perf_counter()
    encoded = tokenizer(
        texts,
        padding=True,
        truncation=True,
        max_length=MAX_LENGTH,
        return_tensors="np",
    )
    inputs = {
        item.name: encoded[item.name].astype(np.int64)
        for item in session.get_inputs()
    }
    vectors = session.run(["sentence_embedding"], inputs)[0]
    embed_ms = (time.perf_counter() - start) * 1000

    # The model outputs normalized embeddings, so dot product = cosine similarity.
    similarities = vectors @ vectors.T

    print(f"Embedding shape : {vectors.shape}")
    print(f"Embedding time  : {embed_ms:.2f} ms for {len(memories)} memories")
    print(f"Avg per memory  : {embed_ms / len(memories):.2f} ms (batched; not single-query latency)")
    print(f"Vector norms    : min={np.linalg.norm(vectors, axis=1).min():.4f}, "
          f"max={np.linalg.norm(vectors, axis=1).max():.4f}")

    print("\n[4/4] Similarity candidates")
    pairs = []
    for i, j in combinations(range(len(memories)), 2):
        score = float(similarities[i, j])
        if score >= CANDIDATE_THRESHOLD:
            a, b = memories[i], memories[j]
            same_owner = a["subject"].lower() == b["subject"].lower()
            same_category = a["category"].lower() == b["category"].lower()

            if same_owner and same_category:
                verdict = "CHECK_DUPLICATE"
            else:
                verdict = "KEEP_SEPARATE_METADATA"

            pairs.append((score, a, b, verdict))

    pairs.sort(key=lambda item: item[0], reverse=True)

    print(f"\nFound {len(pairs)} pairs with similarity >= {CANDIDATE_THRESHOLD:.2f}")
    if not pairs:
        print("No pairs crossed the candidate threshold.")

    for score, a, b, verdict in pairs:
        print("\n" + "-" * 88)
        print(f"Similarity : {score:.4f} | {verdict}")
        print(
            f"A: id={a['id']} | {a['subject']} | {a['category']} | "
            f"importance={a['importance']}"
        )
        print(f"   {a['content']}")
        print(
            f"B: id={b['id']} | {b['subject']} | {b['category']} | "
            f"importance={b['importance']}"
        )
        print(f"   {b['content']}")

    # Also show nearest neighbours for every memory, including those below threshold.
    print("\n" + "=" * 88)
    print("TOP-2 NEAREST NEIGHBOURS PER MEMORY (for spotting false negatives)")
    for i, memory in enumerate(memories):
        ranked = np.argsort(similarities[i])[::-1]
        ranked = [j for j in ranked if j != i][:2]
        print(f"\n[id={memory['id']}] {memory['content']}")
        for j in ranked:
            other = memories[j]
            print(
                f"  -> {similarities[i, j]:.4f} | id={other['id']} | "
                f"subject={other['subject']} | {other['content']}"
            )

    print("\n" + "=" * 88)
    print("IMPORTANT:")
    print("- CHECK_DUPLICATE chỉ là ứng viên cùng subject + category, cần người kiểm tra.")
    print("- KEEP_SEPARATE_METADATA không được tự động gộp/xóa.")
    print("- Similarity cao không chứng minh hai memory đồng nghĩa.")
    print("- Chưa ghi/xóa bất kỳ dữ liệu nào trong steno.db.")


if __name__ == "__main__":
    result_file = Path("tests/result.txt")

    try:
        with open(result_file, "w", encoding="utf-8") as f:
            with redirect_stdout(f), redirect_stderr(f):
                main()

        print(f"[SUCCESS] Kết quả đã lưu tại: {result_file.resolve()}")

    except Exception:
        # Lưu cả traceback nếu chương trình gặp lỗi
        import traceback

        with open(result_file, "a", encoding="utf-8") as f:
            f.write("\n\n========== ERROR ==========\n")
            traceback.print_exc(file=f)

        print(f"[ERROR] Có lỗi! Kiểm tra: {result_file.resolve()}")
