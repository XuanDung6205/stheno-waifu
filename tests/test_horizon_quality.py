
import time
import numpy as np
import onnxruntime as ort

from pathlib import Path
from transformers import AutoTokenizer

MODEL_DIR = Path("models/horizon-small")

tokenizer = AutoTokenizer.from_pretrained(
    str(MODEL_DIR),
    local_files_only=True
)

options = ort.SessionOptions()
options.intra_op_num_threads = 4
options.inter_op_num_threads = 1

session = ort.InferenceSession(
    str(MODEL_DIR / "onnx" / "model_quantized.onnx"),
    sess_options=options,
    providers=["CPUExecutionProvider"]
)


def embed(texts):
    encoded = tokenizer(
        texts,
        padding=True,
        truncation=True,
        max_length=512,
        return_tensors="np"
    )

    inputs = {
        item.name: encoded[item.name].astype(np.int64)
        for item in session.get_inputs()
    }

    return session.run(
        ["sentence_embedding"], inputs
    )[0]


tests = [
    "Tao đang phát triển Stheno.",
    "I am developing an AI companion called Stheno.",
    "Tao đang build một AI companion bằng Python.",
    "The weather is beautiful today.",
    "Hôm nay trời đẹp quá.",
    "I fixed the streaming pipeline of VietNote.",
    "Tao vừa sửa xong lỗi streaming của VietNote.",
]

start = time.perf_counter()
vectors = embed(tests)
elapsed = (time.perf_counter() - start) * 1000

print("Shape:", vectors.shape)
print(f"Elapsed: {elapsed:.2f} ms")

similarities = vectors @ vectors.T

print("\n========== SIMILARITY ==========")

for i in range(len(tests)):
    for j in range(i + 1, len(tests)):
        print(
            f"{similarities[i, j]:.4f} | "
            f"{tests[i]} <-> {tests[j]}"
        )

print("\nVector norms:")
print(np.linalg.norm(vectors, axis=1))
