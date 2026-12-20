import argparse
import gc
import sys
from collections import Counter
from pathlib import Path

import numpy as np
import onnx
from gliner import GLiNER
from onnx import TensorProto, helper
from onnxruntime.quantization import matmul_nbits_quantizer, quant_utils

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")


def size_mb(path: Path) -> float:
    return path.stat().st_size / (1024 * 1024) if path.exists() else 0.0


def tensor_size_mb(init: onnx.TensorProto) -> float:
    if not init.dims:
        return 0.0
    try:
        itemsize = helper.tensor_dtype_to_np_dtype(init.data_type).itemsize
    except Exception:
        return 0.0
    return (int(np.prod(init.dims)) * itemsize) / (1024 * 1024)


def get_gather_axis(node: onnx.NodeProto) -> int:
    for attr in node.attribute:
        if attr.name == "axis":
            return int(attr.i)
    return 0


def get_opset(model_proto: onnx.ModelProto) -> list[str]:
    return [f"{o.domain or 'ai.onnx'}:{o.version}" for o in model_proto.opset_import]


def count_ops(model_proto: onnx.ModelProto) -> dict[str, int]:
    c = Counter(n.op_type for n in model_proto.graph.node)
    keys = ("MatMul", "MatMulNBits", "Gather", "GatherBlockQuantized")
    return {k: c[k] for k in keys if c[k]}


def find_target_gather_nodes(
    model_proto: onnx.ModelProto,
    min_mb: float,
    block_size: int,
    verbose: bool = False,
) -> list[str]:
    init_map = {init.name: init for init in model_proto.graph.initializer}
    consumers: Counter[str] = Counter()
    for n in model_proto.graph.node:
        for inp in n.input:
            if inp in init_map:
                consumers[inp] += 1

    targets: list[str] = []
    if verbose:
        print("\n=== Các nút Gather dùng constant initializer trong model ===")
        print(f"{'Node':<42} {'Initializer':<40} {'Shape':<16} {'DType':<8} {'MB':>7} {'Axis':>4} {'Use':>3}")

    for idx, node in enumerate(model_proto.graph.node):
        if node.op_type != "Gather" or not node.input:
            continue
        init_name = node.input[0]
        if init_name not in init_map:
            continue

        init = init_map[init_name]
        dims = list(init.dims)
        mb = tensor_size_mb(init)
        axis = get_gather_axis(node)
        dtype_name = TensorProto.DataType.Name(init.data_type)
        used = consumers[init_name]

        # Tránh node.name rỗng khiến nodes_to_include không khớp chính xác
        if not node.name:
            node.name = f"embed_gather_{idx}"

        eligible = (
            mb >= min_mb
            and axis == 0
            and len(dims) == 2
            and init.data_type == TensorProto.FLOAT
            and dims[1] % block_size == 0
        )

        if verbose:
            mark = " <- TARGET" if eligible else ""
            print(
                f"{node.name[:41]:<42} {init_name[:39]:<40} {str(dims):<16} "
                f"{dtype_name:<8} {mb:>7.1f} {axis:>4d} {used:>3d}{mark}"
            )
            if eligible and used > 1:
                print(f"  [LƯU Ý] Initializer '{init_name}' đang được {used} nút dùng chung.")

        if eligible:
            targets.append(node.name)

    return targets


def smoke_test(save_dir: Path, filename: str) -> tuple[bool, str]:
    sample = "Đang định nâng thanh DDR5 5200MHz cho con MSI Katana 15 với Gia Bảo."
    labels = ["person", "device", "hardware", "software", "game", "place", "vehicle", "organization"]
    m = None
    try:
        m = GLiNER.from_pretrained(
            str(save_dir),
            runtime="onnxruntime",
            runtime_model_file=filename,
            local_files_only=True,
        )
        preds = m.predict_entities(sample, labels, threshold=0.45)
        out = ", ".join(f"{p['text']}=>{p['label']}({p['score']:.2f})" for p in preds) or "(rỗng)"
        if not preds:
            return False, "Model load được nhưng trả (rỗng) ở ngưỡng 0.45"
        return True, out
    except Exception as exc:
        return False, f"{type(exc).__name__}: {exc}"
    finally:
        if m is not None:
            del m
        gc.collect()


def build_variant(
    src_path: Path,
    out_path: Path,
    bits: int,
    block_size: int,
    sym_order: tuple[bool, ...],
    min_mb: float,
) -> tuple[bool, str]:
    last_err = ""
    for is_symmetric in sym_order:
        print(f"\n--- [{out_path.name}] bits={bits}, block_size={block_size}, is_symmetric={is_symmetric} ---")
        model_proto = None
        quant = None
        try:
            model_proto = onnx.load(str(src_path), load_external_data=True)
            targets = find_target_gather_nodes(
                model_proto, min_mb=min_mb, block_size=block_size, verbose=False
            )
            if not targets:
                return False, f"Không tìm thấy nút Gather FP32 >= {min_mb} MB chia hết cho block_size={block_size}"

            cfg = matmul_nbits_quantizer.DefaultWeightOnlyQuantConfig(
                bits=bits,
                block_size=block_size,
                is_symmetric=is_symmetric,
                quant_format=quant_utils.QuantFormat.QOperator,
                op_types_to_quantize=("Gather",),
                quant_axes=(("Gather", 1),),
            )
            quant = matmul_nbits_quantizer.MatMulNBitsQuantizer(
                model=model_proto,
                bits=bits,
                block_size=block_size,
                is_symmetric=is_symmetric,
                algo_config=cfg,
                nodes_to_include=targets,
                op_types_to_quantize=("Gather",),
                quant_axes=(("Gather", 1),),
            )
            quant.process()

            q_model = quant.model.model
            ops = count_ops(q_model)
            opsets = get_opset(q_model)
            print(f"  Ops sau nén : {ops}")
            print(f"  Opset       : {opsets}")

            if ops.get("GatherBlockQuantized", 0) == 0:
                last_err = "GatherBlockQuantized = 0 (quantizer không chuyển đổi được nút mục tiêu)"
                print(f"  [BỎ QUA] {last_err}")
                continue
            if ops.get("MatMulNBits", 0) > 0:
                last_err = f"Phát hiện MatMulNBits={ops['MatMulNBits']} ngoài ý muốn"
                print(f"  [BỎ QUA] {last_err}")
                continue

            quant.model.save_model_to_file(str(out_path), use_external_data_format=False)
            print(f"  Đã lưu      : {out_path.name} ({size_mb(out_path):.1f} MB)")

            # Giải phóng bộ nhớ trước khi load ONNX Runtime smoke test
            del quant, model_proto, q_model
            quant = None
            model_proto = None
            gc.collect()

            ok, msg = smoke_test(out_path.parent, out_path.name)
            if ok:
                print(f"  [Smoke OK]  : {msg}")
                return True, f"bits={bits}, sym={is_symmetric}, {size_mb(out_path):.1f} MB"
            last_err = msg
            print(f"  [Smoke FAIL]: {msg}")
            if out_path.exists():
                out_path.unlink()
        except Exception as exc:
            last_err = f"{type(exc).__name__}: {exc}"
            print(f"  [LỖI]       : {last_err}")
            if out_path.exists():
                out_path.unlink()
        finally:
            if quant is not None:
                del quant
            if model_proto is not None:
                del model_proto
            gc.collect()

    return False, last_err


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--src", type=str, default="models/gliner_multi-v2.1-onnx/model.onnx")
    parser.add_argument("--bits", type=int, nargs="+", default=[8, 4], choices=[4, 8])
    parser.add_argument("--block-size", type=int, default=32, choices=[16, 32, 64, 128, 256])
    parser.add_argument("--min-mb", type=float, default=50.0)
    args = parser.parse_args()

    src_path = Path(args.src)
    if not src_path.exists():
        sys.exit(f"Không tìm thấy file nguồn: {src_path}")

    print(f"=== Inspect nguồn: {src_path} ({size_mb(src_path):.1f} MB) ===")
    probe = onnx.load(str(src_path), load_external_data=False)
    print("Opset gốc   :", get_opset(probe))
    print("Ops gốc     :", count_ops(probe))
    targets = find_target_gather_nodes(
        probe, min_mb=args.min_mb, block_size=args.block_size, verbose=True
    )
    print(f"Số nút Gather đạt chuẩn nén: {len(targets)} -> {targets}")
    del probe
    gc.collect()

    if not targets:
        sys.exit("Dừng: không có nút Gather FP32 nào khớp điều kiện nén.")

    results = []
    for bits in args.bits:
        out_path = src_path.parent / f"model_emb_w{bits}.onnx"
        sym_order = (True, False) if bits == 8 else (False, True)
        ok, info = build_variant(
            src_path=src_path,
            out_path=out_path,
            bits=bits,
            block_size=args.block_size,
            sym_order=sym_order,
            min_mb=args.min_mb,
        )
        results.append((out_path.name, ok, info))

    print("\n=== Tóm tắt kết quả ===")
    print(f"  model.onnx (FP32 gốc)    : {size_mb(src_path):.1f} MB")
    for name, ok, info in results:
        status = "OK" if ok else "FAIL"
        print(f"  {name:<24} : [{status}] {info}")


if __name__ == "__main__":
    main()