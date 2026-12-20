import argparse
import sys
from pathlib import Path

import onnx
from gliner import GLiNER
from onnxruntime.quantization import matmul_nbits_quantizer, quant_utils

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")


def size_mb(path: Path) -> float:
    return path.stat().st_size / (1024 * 1024) if path.exists() else 0.0


def build_w8_nbits(fp32_path: Path, out_path: Path, accuracy_level: int = 1) -> tuple[bool, str]:
    """
    Weight-only block-wise INT8 (bits=8, block_size=32, symmetric).
    accuracy_level=1 giữ activations FP32 (sát PyTorch nhất);
    có thể thử --accuracy-level 4 để đo tốc độ INT8 activation trên CPU x86.
    """
    last_err = ""
    for op_types in (("MatMul", "Gather"), ("MatMul",)):
        try:
            print(f"\n[MatMulNBits] Thử quantize op_types={op_types}, accuracy_level={accuracy_level} ...")
            model_proto = onnx.load(str(fp32_path), load_external_data=True)
            cfg = matmul_nbits_quantizer.DefaultWeightOnlyQuantConfig(
                bits=8,
                block_size=32,
                is_symmetric=True,
                accuracy_level=accuracy_level,
                quant_format=quant_utils.QuantFormat.QOperator,
                op_types_to_quantize=op_types,
            )
            quant = matmul_nbits_quantizer.MatMulNBitsQuantizer(
                model=model_proto,
                algo_config=cfg,
            )
            quant.process()
            quant.model.save_model_to_file(str(out_path), use_external_data_format=False)
            print(f"[MatMulNBits] OK -> {out_path.name} ({size_mb(out_path):.1f} MB) [ops={op_types}]")
            return True, str(op_types)
        except Exception as exc:
            last_err = f"{type(exc).__name__}: {exc}"
            print(f"[MatMulNBits] Lỗi với {op_types}: {last_err}")
    return False, last_err


def smoke_test(save_dir: Path, filename: str) -> None:
    sample = "Đang định nâng thanh DDR5 5200MHz cho con MSI Katana 15 với Gia Bảo."
    labels = ["person", "device", "hardware", "software", "game", "place", "vehicle", "organization"]
    try:
        m = GLiNER.from_pretrained(
            str(save_dir),
            runtime="onnxruntime",
            runtime_model_file=filename,
            local_files_only=True,
        )
        preds = m.predict_entities(sample, labels, threshold=0.45)
        out = ", ".join(f"{p['text']}=>{p['label']}({p['score']:.2f})" for p in preds) or "(rỗng)"
        print(f"  [Test {filename}] {out}")
    except Exception as exc:
        print(f"  [Test {filename}] LOAD/RUN LỖI: {type(exc).__name__}: {exc}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--src", type=str, default="models/gliner_multi-v2.1")
    parser.add_argument("--dst", type=str, default="models/gliner_multi-v2.1-onnx")
    parser.add_argument("--opset", type=int, default=19)
    parser.add_argument("--accuracy-level", type=int, default=1, choices=[1, 2, 3, 4])
    args = parser.parse_args()

    save_dir = Path(args.dst)
    save_dir.mkdir(parents=True, exist_ok=True)

    print(f"=== Load nguồn PyTorch: {args.src} ===")
    src_model = GLiNER.from_pretrained(args.src, map_location="cpu")

    print(f"=== Xuất ONNX FP32 + Dynamic INT8 -> {save_dir} ===")
    exported = src_model.export_to_onnx(
        save_dir=str(save_dir),
        onnx_filename="model.onnx",
        quantized_filename="model_quantized.onnx",
        quantize=True,
        opset=args.opset,
    )
    print("Export result:", exported)

    fp32_path = Path(exported.get("onnx_path") or (save_dir / "model.onnx"))
    dyn_path_str = exported.get("quantized_path")
    w8_path = save_dir / "model_w8_nbits.onnx"

    # Giải phóng model PyTorch khỏi RAM trước khi chạy quantizer
    del src_model

    ok_w8, _ = build_w8_nbits(fp32_path, w8_path, accuracy_level=args.accuracy_level)

    print("\n=== Dung lượng các file ONNX ===")
    candidates = [("model.onnx", fp32_path)]
    if dyn_path_str and Path(dyn_path_str).exists():
        candidates.append((Path(dyn_path_str).name, Path(dyn_path_str)))
    if ok_w8 and w8_path.exists():
        candidates.append((w8_path.name, w8_path))

    for name, path in candidates:
        print(f"  - {name:<24} {size_mb(path):>8.1f} MB")

    print("\n=== Smoke test load bằng GLiNER (runtime='onnxruntime') ===")
    for name, _ in candidates:
        smoke_test(save_dir, name)


if __name__ == "__main__":
    main()