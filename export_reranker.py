import shutil
from pathlib import Path

from transformers import AutoTokenizer, AutoConfig
from optimum.onnxruntime import ORTModelForSequenceClassification, ORTQuantizer
from optimum.onnxruntime.configuration import AutoQuantizationConfig

MODEL_ID = "AITeamVN/Vietnamese_Reranker"
TMP_FP32_DIR = Path("models/_tmp_reranker_fp32")
OUT_INT8_DIR = Path("models/vietnamese_reranker_int8")


def load_tokenizer(model_id: str):
    """Thử tokenizer fast trước, lỗi thì fallback sang slow (sentencepiece)."""
    try:
        return AutoTokenizer.from_pretrained(model_id)
    except Exception as e:
        print(f"[!] Không load được tokenizer fast ({type(e).__name__}: {e})")
        print("    -> Chuyển sang tokenizer slow (use_fast=False)...")
        return AutoTokenizer.from_pretrained(model_id, use_fast=False)


# 0. Dọn thư mục cũ nếu còn sót từ lần chạy lỗi trước
shutil.rmtree(TMP_FP32_DIR, ignore_errors=True)

# 1. Tải tokenizer trước để lỗi (nếu có) hiện sớm
print("Đang tải tokenizer...")
tokenizer = load_tokenizer(MODEL_ID)

# 2. Tải model gốc và export sang ONNX FP32
print("Đang tải và export sang ONNX FP32...")
ort_model = ORTModelForSequenceClassification.from_pretrained(MODEL_ID, export=True)

TMP_FP32_DIR.mkdir(parents=True, exist_ok=True)
ort_model.save_pretrained(TMP_FP32_DIR)
tokenizer.save_pretrained(TMP_FP32_DIR)

# 3. Quantize động sang INT8 (AVX2 cho Intel Core i7 Gen 13)
print("Đang nén sang INT8...")
quantizer = ORTQuantizer.from_pretrained(TMP_FP32_DIR)
qconfig = AutoQuantizationConfig.avx2(is_static=False, per_channel=False)

OUT_INT8_DIR.mkdir(parents=True, exist_ok=True)
quantizer.quantize(save_dir=OUT_INT8_DIR, quantization_config=qconfig)

# 4. Lưu tokenizer + config vào thư mục INT8 để load độc lập
tokenizer.save_pretrained(OUT_INT8_DIR)
AutoConfig.from_pretrained(TMP_FP32_DIR).save_pretrained(OUT_INT8_DIR)

# 5. Xóa thư mục tạm FP32 (~2.2 GB)
shutil.rmtree(TMP_FP32_DIR, ignore_errors=True)
print(f"Hoàn tất! Model INT8 đã lưu tại: {OUT_INT8_DIR.resolve()}")