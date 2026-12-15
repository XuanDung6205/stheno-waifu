from pathlib import Path
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer


class MemoryReranker:
    def __init__(
        self,
        model_dir: str | Path = "models/vietnamese_reranker_int8",
        max_length: int = 256,
        num_threads: int = 4,
    ):
        model_path = Path(model_dir)
        self.tokenizer = Tokenizer.from_file(str(model_path / "tokenizer.json"))
        self.tokenizer.enable_padding(pad_id=1, pad_token="<pad>")
        self.tokenizer.enable_truncation(max_length=max_length)

        sess_options = ort.SessionOptions()
        sess_options.enable_cpu_mem_arena = False
        sess_options.enable_mem_pattern = False
        sess_options.intra_op_num_threads = num_threads

        self.session = ort.InferenceSession(
            str(model_path / "model_quantized.onnx"),
            sess_options=sess_options,
            providers=["CPUExecutionProvider"],
        )

        # Warm-up 1 lần lúc khởi động để lượt nói đầu tiên không bị khựng
        self.rerank("warm up", ["warm up"])

    def rerank(self, query: str, docs: list[str]) -> list[float]:
        if not docs:
            return []

        encodings = self.tokenizer.encode_batch([(query, doc) for doc in docs])
        input_ids = np.array([e.ids for e in encodings], dtype=np.int64)
        attention_mask = np.array([e.attention_mask for e in encodings], dtype=np.int64)

        logits = self.session.run(
            None,
            {"input_ids": input_ids, "attention_mask": attention_mask},
        )[0].reshape(-1)

        # Giới hạn biên logits để tránh RuntimeWarning: overflow khi câu quá lệch nghĩa
        clipped_logits = np.clip(logits, -30.0, 30.0)
        scores = 1.0 / (1.0 + np.exp(-clipped_logits))
        return scores.tolist()