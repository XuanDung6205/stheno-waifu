from src.memory.reranker.reranker import MemoryReranker

rr = MemoryReranker()
cases = [
    (
        "Dũng dự định nuôi thú cưng, đề xuất con nào",
        "Dũng thích cả chó và mèo, nhưng thích mèo hơn chó.",
        "thú cưng Dũng thích",
    ),
    (
        "Dũng chưa ăn gì luôn",
        "Dũng thích ăn các món Việt Nam gồm phở, bánh mì và cơm tấm.",
        "Dũng thích ăn gì",
    ),
    (
        "Dũng nên nâng cấp phần nào trên máy tính Dũng đây",
        "Dũng đang chuẩn bị nâng thanh bộ nhớ RAM DDR5 5200MHz cho máy tính MSI Katana 15 có card RTX 4060.",
        "nâng cấp laptop",
    ),
    (
        "Dũng định mua bàn phím mới",
        "Dũng định mua một chiếc máy tính mới.",
        "",
    ),
]
# trong tests/test_memory_rerank.py
for q, content, alias in cases:
    if not alias:
        continue
    docs = [
        content,
        f"Chủ đề: {alias}. {content}",
        alias,
    ]
    s_raw, s_prefix, s_alias_only = rr.rerank(q, docs)
    print(f"Q: {q}\n  raw={s_raw:.4f} | prefix={s_prefix:.4f} | alias_only={s_alias_only:.4f} | {alias!r}")