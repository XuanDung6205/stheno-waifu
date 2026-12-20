import argparse
import statistics
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")


def get_ram_mb() -> float | None:
    try:
        import psutil
        return psutil.Process().memory_info().rss / (1024 * 1024)
    except ImportError:
        return None


def load_test_suite():
    # Chỉ lấy hằng số dữ liệu, KHÔNG import gliner ở đầu file test
    import importlib.util

    spec = importlib.util.spec_from_file_location("test_ner", ROOT / "tests" / "test_NER_gliner_multi-v2-1.py")
    # Đọc trực tiếp nếu module kia import gliner ở top-level thì dùng eval an toàn qua AST
    import ast

    src = (ROOT / "tests" / "test_NER_gliner_multi-v2-1.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    wanted = {"CORE_LABELS_EN", "TEST_CASES"}
    ns: dict = {}
    for node in tree.body:
        if isinstance(node, ast.Assign):
            for t in node.targets:
                if isinstance(t, ast.Name) and t.id in wanted:
                    ns[t.id] = ast.literal_eval(node.value)
    return ns["CORE_LABELS_EN"], ns["TEST_CASES"]


def run_pure_bench(model_dir: str, onnx_file: str, th: float) -> None:
    from src.memory.entity_tracker import DEFAULT_ALIAS_MAP, postprocess_entities
    from src.memory.gliner_ort import GLiNEROnnxRunner

    core_labels, test_cases = load_test_suite()

    # Kiểm tra chắc chắn không kéo torch / transformers / gliner vào RAM
    leaked = [m for m in ("torch", "transformers", "gliner") if m in sys.modules]
    print(f"=== PURE ONNX BENCH (leaked heavy modules: {leaked or 'NONE'}) ===")

    ram_before = get_ram_mb()
    t0 = time.perf_counter()
    runner = GLiNEROnnxRunner(model_dir=model_dir, onnx_file=onnx_file)
    load_sec = time.perf_counter() - t0
    ram_after = get_ram_mb()

    _ = runner.predict_entities("Warm up với RTX 4060.", core_labels, threshold=0.3)

    lat_ms: list[float] = []
    empty_fp = 0
    empty_total = 0
    for case in test_cases:
        labels = case.get("labels", core_labels)
        ts = time.perf_counter()
        preds = runner.predict_entities(case["text"], labels, threshold=th)
        lat_ms.append((time.perf_counter() - ts) * 1000)

        amap = None if "labels" in case else DEFAULT_ALIAS_MAP
        out = postprocess_entities(case["text"], preds, alias_map=amap, use_regex=True)
        if not case["expected"]:
            empty_total += 1
            if out:
                empty_fp += 1

    print(f"Load time : {load_sec:.2f}s | Model: {model_dir}/{onnx_file}")
    if ram_before is not None and ram_after is not None:
        print(f"RAM RSS   : {ram_before:.0f} MB -> {ram_after:.0f} MB (+{ram_after - ram_before:.0f} MB)")
    print(
        f"Latency   : avg={statistics.mean(lat_ms):.1f} ms | "
        f"p50={statistics.median(lat_ms):.1f} ms | "
        f"p95={sorted(lat_ms)[int(0.95 * (len(lat_ms) - 1))]:.1f} ms"
    )
    print(f"EmptyFP   : {empty_fp}/{empty_total} (sau postprocess Full)")


def run_parity(model_dir: str, onnx_file: str, th: float) -> None:
    from gliner import GLiNER

    from src.memory.gliner_ort import GLiNEROnnxRunner

    core_labels, test_cases = load_test_suite()
    print(f"=== PARITY CHECK: GLiNER(onnxruntime) vs GLiNEROnnxRunner ({onnx_file}, th={th}) ===")

    ref = GLiNER.from_pretrained(
        model_dir,
        runtime="onnxruntime",
        runtime_model_file=onnx_file,
        local_files_only=True,
    )
    pure = GLiNEROnnxRunner(model_dir=model_dir, onnx_file=onnx_file)

    exact_cases = 0
    max_score_diff = 0.0
    mismatches = 0

    for i, case in enumerate(test_cases, 1):
        labels = case.get("labels", core_labels)
        r_preds = ref.predict_entities(case["text"], labels, threshold=th)
        p_preds = pure.predict_entities(case["text"], labels, threshold=th)

        r_keys = [(x["start"], x["end"], x["text"], x["label"]) for x in r_preds]
        p_keys = [(x["start"], x["end"], x["text"], x["label"]) for x in p_preds]

        if r_keys == p_keys:
            exact_cases += 1
            for rx, px in zip(r_preds, p_preds):
                diff = abs(float(rx["score"]) - float(px["score"]))
                if diff > max_score_diff:
                    max_score_diff = diff
        else:
            mismatches += 1
            print(f"[DIFF #{i:02d}] {case['text']}")
            print("  REF :", [(x["text"], x["label"], round(float(x["score"]), 4)) for x in r_preds])
            print("  PURE:", [(x["text"], x["label"], round(float(x["score"]), 4)) for x in p_preds])

    print(
        f"\nParity summary: {exact_cases}/{len(test_cases)} case khớp 100% span/offset/label | "
        f"mismatches={mismatches} | max |score_diff|={max_score_diff:.6f}"
    )

    if mismatches == 0 and max_score_diff < 1e-4:
        print("OK: Sai số nằm trong mức dấu phẩy động FP32 — an toàn tuyệt đối.")
    elif mismatches > 0:
        print("CẢNH BÁO: Có case lệch — dán log [DIFF] ở trên để chỉnh khớp tokenization/decoding.")

    print("\n--- Đo RAM RSS thật trong subprocess sạch (không import torch/gliner) ---")
    subprocess.run(
        [
            sys.executable,
            str(Path(__file__).resolve()),
            "--mode", "pure-bench",
            "--model-dir", model_dir,
            "--onnx-file", onnx_file,
            "--th", str(th),
        ],
        check=True,
    )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["parity", "pure-bench"], default="parity")
    parser.add_argument("--model-dir", type=str, default="models/gliner_multi-v2.1-onnx")
    parser.add_argument("--onnx-file", type=str, default="model_emb_w4.onnx")
    parser.add_argument("--th", type=float, default=0.45)
    args = parser.parse_args()

    if args.mode == "pure-bench":
        run_pure_bench(args.model_dir, args.onnx_file, args.th)
    else:
        run_parity(args.model_dir, args.onnx_file, args.th)


if __name__ == "__main__":
    main()