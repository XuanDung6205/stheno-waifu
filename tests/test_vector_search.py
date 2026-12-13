from src.memory.vector.query_embedder import HorizonQueryEmbedder
from src.memory.vector.search_vector import search_memories

TEST_CASES = [
    "anh đang chạy local AI",
    "Vy là ai thế?",
    "chào em nhé",
    "anh thích lập trình ngôn ngữ gì nhất?",
    "sau khi ra trường anh định làm việc gì?",
    "card đồ họa máy anh là gì?",
    "anh thích chó hay mèo hơn?",
    "buổi tối em hay làm gì?",
    "em thích thể loại truyện nào?",
    "em có thích ăn bánh mì không?",
    "hôm nay anh ấy có về nhà không?",
    "em đó dạo này học hành sao rồi?",
    "chị đằng kia đẹp gái lắm",
    "thằng Bảo dạo này đang học code gì vậy?",
    "tính cách bố mẹ anh thế nào?",
    "em có thích con mèo không?",
    "em có thích con thỏ không?",
    "cái đó chạy trên card gì vậy?",
    "chuyện ấy làm anh mệt mỏi quá",
    "màu tím",
    "chào buổi sáng em",
    "trời hôm nay mưa to quá",
]

embedder = HorizonQueryEmbedder.get_instance()
for q in TEST_CASES:
    res = search_memories(user_message=q, embedder=embedder)
    print(f"IN : {q}")
    print(f"OUT: query='{res['query_text']}' | subj={res['target_subjects']} | min_score={res['min_score']}")

    if not res["results"]:
        print("     -> hits: []\n")
        continue

    for m in res["results"]:
        print(f"     -> #{m['id']} [{m['subject']} | {m['similarity']:.4f}]: {m['content']}")
    print()