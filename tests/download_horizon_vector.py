import os
import onnxruntime as ort
from huggingface_hub import snapshot_download

MODEL_ID = "Horizon-Labs/multilingual-embedding-small"
LOCAL_DIR = "models/horizon-small"

path = snapshot_download(
    repo_id=MODEL_ID,
    local_dir=LOCAL_DIR,
    allow_patterns=[
        "*.json",
        "1_Pooling/*",
        "2_Dense/*",
        "onnx/model_quantized.onnx",
    ],
)

onnx_path = os.path.join(
    LOCAL_DIR, "onnx", "model_quantized.onnx"
)

assert os.path.exists(onnx_path), (
    f"Không tìm thấy file ONNX tại {onnx_path}"
)

print(f"[SUCCESS] Model downloaded: {path}")

options = ort.SessionOptions()
options.intra_op_num_threads = 4
options.inter_op_num_threads = 1

sess = ort.InferenceSession(
    onnx_path,
    sess_options=options,
    providers=["CPUExecutionProvider"]
)

print("Inputs :", [(i.name, i.shape) for i in sess.get_inputs()])
print("Outputs:", [(o.name, o.shape) for o in sess.get_outputs()])

print("Providers:", sess.get_providers())