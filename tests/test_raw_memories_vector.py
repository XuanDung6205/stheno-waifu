import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

model_dir = "models/vietnamese_reranker_int8"  # đang trỏ bản old
tok = Tokenizer.from_file(f"{model_dir}/tokenizer.json")
pad_id = tok.token_to_id("<pad>") or 1
tok.enable_padding(pad_id=pad_id, pad_token="<pad>")
tok.enable_truncation(max_length=192)
sess = ort.InferenceSession(f"{model_dir}/model_quantized.onnx", providers=["CPUExecutionProvider"])
inp_names = {i.name for i in sess.get_inputs()}

cases = [
    ("anh nên đi tìm món gì để nhai đây", "Dũng thích ăn các món Việt Nam gồm phở, bánh mì và cơm tấm."),
    ("Dũng nên đi tìm món gì để nhai đây", "Dũng thích ăn các món Việt Nam gồm phở, bánh mì và cơm tấm."),
    ("à anh no rồi, anh muốn quay lại làm dự án tiếp", "Dũng vừa phát triển một dự án nhỏ."),
    ("Dũng muốn quay lại làm dự án tiếp", "Dũng vừa phát triển một dự án nhỏ."),
    ("Dũng định nâng cấp phần nào", "Dũng đang chuẩn bị nâng thanh bộ nhớ RAM DDR5 5200MHz cho máy tính MSI Katana 15 có card RTX 4060."),
    ("Dũng định nâng cấp phần nào", "Dũng vừa phát triển một dự án nhỏ."),
    ("Dũng mới dậy thoi, Dũng đói bụng vãi", "Dũng vừa phát triển một dự án nhỏ."),
    ("Dũng nên đi tìm món gì để nhai đây", "Dũng thích khủng long."),
]

enc = tok.encode_batch(cases)
feed = {
    "input_ids": np.array([e.ids for e in enc], dtype=np.int64),
    "attention_mask": np.array([e.attention_mask for e in enc], dtype=np.int64),
}
if "token_type_ids" in inp_names:
    feed["token_type_ids"] = np.array([e.type_ids for e in enc], dtype=np.int64)

logits = sess.run(None, feed)[0].reshape(-1)
for (q, d), logit in zip(cases, logits):
    prob = 1.0 / (1.0 + np.exp(-np.clip(logit, -30, 30)))
    print(f"logit={logit:6.2f} | sig={prob:.4f} | Q='{q}' -> D='{d[:48]}'")