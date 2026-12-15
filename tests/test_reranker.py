import time
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

MODEL_DIR = "models/vietnamese_reranker_int8"

tokenizer = Tokenizer.from_file(f"{MODEL_DIR}/tokenizer.json")
tokenizer.enable_padding(pad_id=1, pad_token="<pad>")
tokenizer.enable_truncation(max_length=256)

sess_options = ort.SessionOptions()
sess_options.enable_cpu_mem_arena = False
sess_options.enable_mem_pattern = False
sess_options.intra_op_num_threads = 4

session = ort.InferenceSession(
    f"{MODEL_DIR}/model_quantized.onnx",
    sess_options=sess_options,
    providers=["CPUExecutionProvider"],
)


def rerank(query: str, docs: list[str]) -> list[float]:
    if not docs:
        return []
    encodings = tokenizer.encode_batch([(query, doc) for doc in docs])
    input_ids = np.array([e.ids for e in encodings], dtype=np.int64)
    attention_mask = np.array([e.attention_mask for e in encodings], dtype=np.int64)

    logits = session.run(
        None, {"input_ids": input_ids, "attention_mask": attention_mask}
    )[0].reshape(-1)
    return (1.0 / (1.0 + np.exp(-logits))).tolist()


if __name__ == "__main__":
    query = "Sắp tới Dũng thi môn gì?"
    candidates = [
        "Dũng thích uống cà phê sữa đá vào buổi sáng.",
        "Dũng đang ôn thi cuối kỳ môn Phát triển ứng dụng di động.",
        "Hôm qua trời Tây Ninh mưa lớn vào buổi chiều.",
    ]

    # Warm-up 1 lần để đo đúng tốc độ chạy thật
    rerank(query, candidates[:1])

    t0 = time.perf_counter()
    scores = rerank(query, candidates)
    elapsed_ms = (time.perf_counter() - t0) * 1000

    for doc, score in sorted(zip(candidates, scores), key=lambda x: x[1], reverse=True):
        print(f"[{score:.4f}] {doc}")
    print(f"Thời gian rerank {len(candidates)} câu: {elapsed_ms:.1f} ms")