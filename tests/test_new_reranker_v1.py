import time
from src.memory.reranker.reranker import MemoryReranker  # chỉnh import theo cây thư mục của bro

rr = MemoryReranker("models/vietnamese_reranker_int8", max_length=192)

cases = [
    ("Ca 1 (Kaggle: 0.6748 / 0.1938)", "nếu là em thì em sẽ chọn món nào cho anh", [
        "Dũng thích ăn các món Việt Nam gồm phở, bánh mì và cơm tấm.",
        "Stheno thích ăn bánh mì.",
    ]),
    ("Ca 3 (Kaggle: 0.6151 / 0.0260)", "anh đang phát triển một dự án AI, em nghĩ anh nên chọn ngôn ngữ nào | thế còn C++ thì sao", [
        "Dũng thích lập trình C++ và đặc biệt yêu thích thuật toán đồ thị.",
        "Bảo (bạn thân của Dũng) đang học TypeScript.",
    ]),
    ("Ca 9 (Kaggle: 0.7974 / 0.6295)", "đồ uống anh hay pha buổi sáng là gì nhỉ, đừng nhầm với đồ em thích nha", [
        "Dũng thường uống cà phê sữa đá vào buổi sáng khi code.",
        "Stheno thích uống trà đào nhất.",
    ]),
    ("Ca 10 (Kaggle: 0.9262 / 0.1841)", "anh thích màu nào hơn vậy, hỏi gu của anh chứ không phải gu của em đâu", [
        "Dũng thích màu tím.",
        "Stheno thích màu tím hơn màu hồng.",
    ]),
    ("Ca 13 (Kaggle: 0.8764 / 0.3286)", "nếu là Lyra thì em chọn món gì cho Hoàng ăn trưa", [
        "Hoàng thích ăn bún bò Huế, bún chả và hủ tiếu.",
        "Lyra thích ăn bún chả.",
    ]),
]

for name, q, docs in cases:
    t0 = time.perf_counter()
    scores = rr.rerank(q, docs)
    ms = (time.perf_counter() - t0) * 1000
    print(f"{name} | {ms:.1f} ms | {[round(s, 4) for s in scores]}")