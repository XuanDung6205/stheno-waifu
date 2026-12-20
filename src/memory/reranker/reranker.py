from pathlib import Path
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

PROJECT_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_MODEL_DIR = PROJECT_ROOT / "models" / "vietnamese_reranker_int8"


class MemoryReranker:
    def __init__(
        self,
        model_dir: str | Path = DEFAULT_MODEL_DIR,
        max_length: int = 192,
        num_threads: int = 4,
    ):
        model_path = Path(model_dir)
        tokenizer_path = model_path / "tokenizer.json"
        onnx_path = model_path / "model_quantized.onnx"

        if not tokenizer_path.is_file():
            raise FileNotFoundError(f"Không tìm thấy tokenizer.json tại: {tokenizer_path}")
        if not onnx_path.is_file():
            raise FileNotFoundError(f"Không tìm thấy model_quantized.onnx tại: {onnx_path}")

        self.tokenizer = Tokenizer.from_file(str(tokenizer_path))
        pad_id = self.tokenizer.token_to_id("<pad>")
        self.tokenizer.enable_padding(pad_id=1 if pad_id is None else pad_id, pad_token="<pad>")
        self.tokenizer.enable_truncation(max_length=max_length)

        sess_options = ort.SessionOptions()
        sess_options.enable_cpu_mem_arena = False
        sess_options.enable_mem_pattern = False
        sess_options.intra_op_num_threads = num_threads
        sess_options.inter_op_num_threads = 1
        sess_options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

        self.session = ort.InferenceSession(
            str(onnx_path),
            sess_options=sess_options,
            providers=["CPUExecutionProvider"],
        )
        self.input_names = {inp.name for inp in self.session.get_inputs()}

        # Warm-up 1 lần lúc khởi động để lượt nói đầu tiên không bị khựng
        self.rerank("warm up", ["warm up"])

    def rerank(self, query: str, docs: list[str]) -> list[float]:
        if not docs:
            return []

        q = (query or "").strip()
        if not q:
            return [0.0] * len(docs)

        valid_indices: list[int] = []
        pairs: list[tuple[str, str]] = []
        for idx, doc in enumerate(docs):
            cleaned_doc = (doc or "").strip()
            if cleaned_doc:
                valid_indices.append(idx)
                pairs.append((q, cleaned_doc))

        if not pairs:
            return [0.0] * len(docs)

        encodings = self.tokenizer.encode_batch(pairs)
        input_ids = np.array([e.ids for e in encodings], dtype=np.int64)
        attention_mask = np.array([e.attention_mask for e in encodings], dtype=np.int64)

        ort_inputs = {}
        if "input_ids" in self.input_names:
            ort_inputs["input_ids"] = input_ids
        if "attention_mask" in self.input_names:
            ort_inputs["attention_mask"] = attention_mask
        if "token_type_ids" in self.input_names:
            ort_inputs["token_type_ids"] = np.array([e.type_ids for e in encodings], dtype=np.int64)

        logits = self.session.run(None, ort_inputs)[0].reshape(-1).astype(np.float64)

        # Áp dụng sigmoid chuẩn (clip [-30, 30] tránh overflow) cho raw logit của AITeamVN/Vietnamese_Reranker gốc
        clipped_logits = np.clip(logits, -30.0, 30.0)
        valid_scores = 1.0 / (1.0 + np.exp(-clipped_logits))

        scores = np.zeros(len(docs), dtype=np.float64)
        for idx, score in zip(valid_indices, valid_scores):
            scores[idx] = float(score)
        return scores.tolist()