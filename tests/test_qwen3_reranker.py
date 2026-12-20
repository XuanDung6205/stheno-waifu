import sys
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

MODEL_DIR = Path("models/qwen3_reranker_0.6b_onnx")
MODEL_PATH = MODEL_DIR / "onnx" / "model_yesno_quantized.onnx"
TOK_PATH = MODEL_DIR / "tokenizer.json"

# Khớp chính xác chat_template.jinja của repo
PREFIX = (
    "<|im_start|>system\n"
    "Judge whether the Document meets the requirements based on the Query and the Instruct provided. "
    'Note that the answer can only be "yes" or "no".<|im_end|>\n'
    "<|im_start|>user\n"
)
SUFFIX = "<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n"

INSTRUCT = (
    "Determine whether the Document directly answers or provides specific factual information "
    "about the exact topic and subject mentioned in the Query. "
    "Ignore unrelated preferences, different people, or general trivia."
)


def format_prompt(query: str, doc: str, instruct: str = INSTRUCT) -> str:
    return f"{PREFIX}<Instruct>: {instruct}\n<Query>: {query}\n<Document>: {doc}{SUFFIX}"


def get_rss_mb() -> float | None:
    try:
        import psutil
        return psutil.Process().memory_info().rss / (1024 * 1024)
    except ImportError:
        return None


def sigmoid(x: float) -> float:
    return float(1.0 / (1.0 + np.exp(-np.clip(x, -30.0, 30.0))))


rss_before = get_rss_mb()
t0 = time.perf_counter()

tok = Tokenizer.from_file(str(TOK_PATH))
sess_opts = ort.SessionOptions()
sess_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
sess_opts.intra_op_num_threads = 4  # thử đổi sang 0 nếu muốn so với mặc định ORT
sess = ort.InferenceSession(str(MODEL_PATH), sess_options=sess_opts, providers=["CPUExecutionProvider"])

load_s = time.perf_counter() - t0
rss_after = get_rss_mb()
rss_info = f"{rss_before:.0f} -> {rss_after:.0f} MB" if rss_after is not None else "(cài psutil nếu muốn đo RSS)"
print(f"Loaded in {load_s:.2f}s | RSS: {rss_info}")


def raw_score(query: str, doc: str, instruct: str = INSTRUCT) -> tuple[np.ndarray, int, float]:
    prompt = format_prompt(query, doc, instruct)
    ids = tok.encode(prompt, add_special_tokens=False).ids
    input_ids = np.array([ids], dtype=np.int64)
    attn_mask = np.ones_like(input_ids, dtype=np.int64)
    ts = time.perf_counter()
    logits = sess.run(None, {"input_ids": input_ids, "attention_mask": attn_mask})[0][0]
    ms = (time.perf_counter() - ts) * 1000.0
    return logits, len(ids), ms


# 1. Warmup + kiểm tra token cuối & tự xác định thứ tự cột [no, yes] / [yes, no]
probe_pos_q, probe_pos_d = "What is the capital of Vietnam?", "Hanoi is the capital of Vietnam."
probe_neg_q, probe_neg_d = "What is the capital of Vietnam?", "The cat is sleeping on the sofa."

probe_ids = tok.encode(format_prompt(probe_pos_q, probe_pos_d), add_special_tokens=False).ids
print("Tail 6 token IDs:", probe_ids[-6:], "decoded:", repr(tok.decode(probe_ids[-6:], skip_special_tokens=False)))

lp, _, _ = raw_score(probe_pos_q, probe_pos_d)
ln, _, _ = raw_score(probe_neg_q, probe_neg_d)
print(f"Probe POS logits: [{lp[0]:.3f}, {lp[1]:.3f}] | Probe NEG logits: [{ln[0]:.3f}, {ln[1]:.3f}]")

gap_col1 = (lp[1] - lp[0]) - (ln[1] - ln[0])
NO_IDX, YES_IDX = (0, 1) if gap_col1 >= 0 else (1, 0)
print(f"Detected order: no_idx={NO_IDX}, yes_idx={YES_IDX} (probe separation={abs(gap_col1):.2f})\n")

# 2. Benchmark đúng bộ câu hỏi / trần thuật / cảm thán / nhiễu từ Conv 74-75
DOC_FOOD = "Dũng thích ăn các món Việt Nam gồm phở, bánh mì và cơm tấm."
DOC_PROJ = "Dũng vừa phát triển một dự án nhỏ."
DOC_RAM = "Dũng đang chuẩn bị nâng thanh bộ nhớ RAM DDR5 5200MHz cho máy tính MSI Katana 15 có card RTX 4060."
DOC_DINO = "Dũng thích khủng long."

cases = [
    ("T3-food-anh",    True,  "anh nên đi tìm món gì để nhai đây", DOC_FOOD),
    ("T3-food-Dung",   True,  "Dũng nên đi tìm món gì để nhai đây", DOC_FOOD),
    ("T3-neg-dino",    False, "Dũng nên đi tìm món gì để nhai đây", DOC_DINO),
    ("T2-hungry-anh",  True,  "anh mới dậy thoi, anh đói bụng vãi", DOC_FOOD),
    ("T2-hungry-Dung", True,  "Dũng mới dậy thoi, Dũng đói bụng vãi", DOC_FOOD),
    ("T2-neg-proj",    False, "Dũng mới dậy thoi, Dũng đói bụng vãi", DOC_PROJ),
    ("T2-neg-dino",    False, "Dũng mới dậy thoi, Dũng đói bụng vãi", DOC_DINO),
    ("T4-proj-anh",    True,  "à anh no rồi, anh muốn quay lại làm dự án tiếp", DOC_PROJ),
    ("T4-proj-Dung",   True,  "Dũng muốn quay lại làm dự án tiếp", DOC_PROJ),
    ("T4-neg-food",    False, "Dũng muốn quay lại làm dự án tiếp", DOC_FOOD),
    ("T7-lag-anh",     True,  "máy tính anh hay giật lag quá", DOC_RAM),
    ("T7-lag-Dung",    True,  "máy tính Dũng hay giật lag quá", DOC_RAM),
    ("T7-neg-proj",    False, "máy tính Dũng hay giật lag quá", DOC_PROJ),
    ("T8-upg-Dung",    True,  "Dũng định nâng cấp phần nào", DOC_RAM),
    ("T8-neg-proj",    False, "Dũng định nâng cấp phần nào", DOC_PROJ),
    ("CHAT-gn-proj",   False, "chúc em ngủ ngon nhé", DOC_PROJ),
    ("CHAT-gn-ram",    False, "chúc em ngủ ngon nhé", DOC_RAM),
    ("WHO-stheno",     False, "em thích uống gì nhất", DOC_FOOD),
]

times = []
print(f"{'TAG':<15} | {'EXP':<3} | {'DIFF':>6} | {'PROB':>6} | {'TOK':>3} | {'MS':>6} | Q -> D")
print("-" * 108)
for tag, exp, q, d in cases:
    logits, n_tok, ms = raw_score(q, d)
    diff = float(logits[YES_IDX] - logits[NO_IDX])
    prob = sigmoid(diff)
    times.append(ms)
    print(f"{tag:<15} | {'POS' if exp else 'NEG':<3} | {diff:>6.2f} | {prob:>6.4f} | {n_tok:>3} | {ms:>6.1f} | '{q}' -> '{d[:38]}'")

avg_ms = sum(times) / len(times)
print("-" * 108)
print(f"Avg: {avg_ms:.1f} ms/pair | Min: {min(times):.1f} ms | Max: {max(times):.1f} ms")
print(f"Est 6 pairs: {avg_ms * 6 / 1000:.2f}s | Est 12 pairs: {avg_ms * 12 / 1000:.2f}s")