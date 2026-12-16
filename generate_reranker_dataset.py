import json
import random
from pathlib import Path

random.seed(42)

# Kho ký ức thực tế từ DB của Stheno + một số biến thể mở rộng để tránh overfit
MEMORIES = {
    "u_cpp": "Dũng thích lập trình C++ và đặc biệt yêu thích thuật toán đồ thị.",
    "u_tech": "Dũng yêu thích công nghệ, tư duy logic và thích tìm hiểu cách các hệ thống hoạt động phía sau.",
    "u_algo_doubt": "Dũng từng rất thích lập trình và thuật toán nên còn phân vân chưa muốn từ bỏ hẳn, nhưng hiện không muốn ép bản thân phải trở thành một lập trình viên xuất sắc.",
    "u_java": "Dũng từng nghĩ sẽ theo đuổi ngành IT lâu dài và hiện đặt mục tiêu tìm việc làm Backend Java có cơ hội phát triển bền vững sau khi tốt nghiệp.",
    "u_stheno_proj": "Dũng đang phát triển một dự án AI chạy cục bộ (local AI) mang tên Stheno với sự hỗ trợ từ ChatGPT.",
    "u_stheno_goal": "Dũng muốn xây dựng Stheno thành một AI đồng hành có thể trò chuyện tự nhiên, ghi nhớ thông tin quan trọng và tự phát triển tính cách riêng theo thời gian.",
    "u_pet": "Dũng thích cả chó và mèo, nhưng thích mèo hơn chó.",
    "u_dino": "Dũng thích khủng long.",
    "u_food": "Dũng thích ăn các món Việt Nam gồm phở, bánh mì và cơm tấm.",
    "u_color": "Dũng thích màu tím.",
    "u_game": "Dũng thích chơi game.",
    "u_love_stheno": "Dũng rất quý mến trợ lý AI Stheno.",
    "u_wotb": "Dũng thích chơi game World of Tanks (WotB).",
    "u_music": "Dũng thích nghe bài nhạc Interlinked.",
    "u_mc": "Dũng đang xây dựng một lâu đài trong game Minecraft.",
    "u_coffee": "Dũng thường uống cà phê sữa đá vào buổi sáng khi code.",
    "u_sleep": "Dũng hay thức khuya làm đồ án và tinh chỉnh model AI.",
    "o_bao_ts": "Bảo (bạn thân của Dũng) đang học TypeScript.",
    "o_bao_rabbit": "Bạn thân của Dũng thích loài thỏ.",
    "s_adventure": "Stheno thích các câu chuyện phiêu lưu và bí ẩn.",
    "s_book": "Stheno thích đọc sách vào buổi tối.",
    "s_color": "Stheno thích màu tím hơn màu hồng.",
    "s_chat": "Stheno thích trò chuyện cùng Dũng.",
    "s_banhmi": "Stheno thích ăn bánh mì.",
    "s_vn": "Stheno có thể giao tiếp bằng tiếng Việt.",
    "s_no_trans": "Stheno không muốn phải dịch nội dung sang tiếng Việt.",
    "s_peach_tea": "Stheno thích uống trà đào nhất.",
    "s_rain": "Stheno thích ngắm trời mưa qua cửa sổ.",
}

# Mỗi nhóm gồm: danh sách query hội thoại, memory đúng (1.0), và danh sách hard negatives (0.0)
GROUPS = [
    # 1. Món ăn của Dũng (bẫy trùng từ khóa món ăn của Stheno + câu meta)
    {
        "queries": [
            "nếu là em thì em sẽ chọn món nào cho anh",
            "hôm nay anh đói quá, gợi ý cho anh xem nên ăn gì đi",
            "anh thích ăn những món gì nhỉ em nhớ không",
            "trưa nay anh nên ăn phở hay cơm tấm đây ta",
            "tối nay đi ăn gì cho đỡ ngán bây giờ em ơi",
            "anh thích nhiều món lắm, em đoán thử xem anh khoái món Việt nào",
            "gợi ý thực đơn bữa trưa hợp khẩu vị của anh xem nào",
            "ngoài bánh mì ra thì anh còn thích ăn món gì nữa",
            "hôm nay anh hơi chán, đề xuất món gì anh thích ăn xem",
            "mua đồ ăn sáng cho anh thì nên chọn món gì",
        ],
        "positives": ["u_food"],
        "hard_negatives": ["s_banhmi", "s_peach_tea", "s_chat", "u_coffee", "u_love_stheno"],
    },
    # 2. Món ăn / đồ uống của Stheno (bẫy ngược chủ ngữ: không kéo đồ ăn của Dũng vào)
    {
        "queries": [
            "thế còn em thích ăn món gì nhất",
            "em thích uống nước gì nhất vậy Stheno",
            "sở thích ăn uống của bản thân em là gì nào",
            "nếu được mời đi quán nước thì em sẽ gọi món gì",
            "em thích ăn gì hay làm gì lúc rảnh thế",
            "đồ uống chân ái của em là gì thế",
            "trà đào với trà sữa thì em thích món nào hơn",
            "bữa sáng yêu thích của em là món gì",
            "cho anh biết món tủ của em đi",
            "em có thích ăn bánh mì không",
        ],
        "positives": ["s_banhmi", "s_peach_tea"],
        "hard_negatives": ["u_food", "u_coffee", "s_chat", "u_love_stheno", "s_book"],
    },
    # 3. Sở thích hoạt động & tính cách của Stheno
    {
        "queries": [
            "em thử cho anh xem sở thích của bản thân là gì nào",
            "buổi tối rảnh rỗi em thường thích làm gì",
            "em thích đọc thể loại truyện gì nhất",
            "gu màu sắc của em là màu gì thế",
            "màu tím với màu hồng thì em nghiêng về màu nào hơn",
            "lúc không nói chuyện với anh thì em hay làm gì",
            "kể cho anh nghe vài sở thích riêng của em đi",
            "em thích thể loại sách hay câu chuyện như thế nào",
            "trời mưa thế này em có thích không",
            "em có thích giao tiếp bằng tiếng Việt không",
        ],
        "positives": ["s_book", "s_adventure", "s_color", "s_rain", "s_vn"],
        "hard_negatives": ["u_color", "u_game", "u_dino", "s_chat", "u_stheno_goal"],
    },
    # 4. Lập trình C++ & Ngữ cảnh 2 turn (trị lỗi Turn 8)
    {
        "queries": [
            "anh đang phát triển một dự án AI, em nghĩ anh nên chọn ngôn ngữ nào | thế còn C++ thì sao",
            "nên dùng Python hay ngôn ngữ nào khác để code | còn C++ thì em thấy sao",
            "anh đang tối ưu thuật toán cho bài tập | dùng C++ ổn không em",
            "em nhớ anh thích lập trình ngôn ngữ nào nhất không",
            "anh rất khoái mấy bài toán về đồ thị luôn ấy",
            "giữa Python và C++ thì anh có sở trường về cái nào hơn",
            "dạo này anh lại muốn quay lại luyện thuật toán một chút",
            "mấy bài graph trên Codeforces giải bằng C++ cuốn thật",
            "em biết thế mạnh lập trình của anh là gì không",
            "nếu viết solver cần tốc độ cao thì anh nên dùng gì",
        ],
        "positives": ["u_cpp", "u_tech"],
        "hard_negatives": ["u_java", "o_bao_ts", "u_algo_doubt", "u_stheno_proj", "s_chat"],
    },
    # 5. Định hướng nghề nghiệp Java Backend & tâm lý học thuật toán
    {
        "queries": [
            "ra trường anh định xin việc vị trí gì em còn nhớ không",
            "mục tiêu công việc sau khi tốt nghiệp của anh là gì",
            "anh đang theo hướng backend ngôn ngữ nào nhỉ",
            "dạo này anh hơi áp lực chuyện phải giỏi thuật toán xuất sắc",
            "anh phân vân không biết có nên ép mình cày thuật toán tiếp không",
            "định hướng IT lâu dài của anh là mảng nào",
            "Spring Boot với Java đúng là hướng anh đang nhắm tới rồi",
            "em nghĩ anh có nên từ bỏ hẳn thuật toán không",
        ],
        "positives": ["u_java", "u_algo_doubt"],
        "hard_negatives": ["u_cpp", "o_bao_ts", "u_stheno_proj", "u_tech", "s_chat"],
    },
    # 6. Dự án Stheno local AI
    {
        "queries": [
            "anh đang phát triển một dự án AI, em nghĩ anh nên chọn ngôn ngữ nào",
            "em có biết dự án AI cục bộ anh đang làm tên là gì không",
            "anh muốn xây dựng em thành một AI như thế nào nhỉ",
            "mục tiêu của anh khi tạo ra Stheno là gì",
            "dự án local AI của anh chạy trên máy cá nhân luôn đó",
            "anh muốn em tự phát triển tính cách riêng theo thời gian",
            "hồi đầu anh làm Stheno có nhờ ai hỗ trợ không",
            "em là dự án tâm huyết nhất của anh dạo gần đây đấy",
        ],
        "positives": ["u_stheno_proj", "u_stheno_goal"],
        "hard_negatives": ["s_chat", "u_love_stheno", "s_vn", "u_tech", "u_cpp"],
    },
    # 7. Game (Minecraft, World of Tanks Blitz)
    {
        "queries": [
            "anh đang xây lâu đài trong minecraft",
            "tối nay anh vào bắn xe tăng chút cho đỡ căng thẳng",
            "em nhớ anh hay chơi tựa game bắn tăng nào không",
            "công trình anh đang dựng trong Minecraft sắp xong phần mái rồi",
            "lúc rảnh anh thường giải trí bằng cách nào",
            "hôm nay bắn WotB gặp toàn đồng đội chán đời quá",
            "em có biết anh thích chơi game gì không",
            "xây xong tòa lâu đài này chắc mất cả tuần mất",
        ],
        "positives": ["u_game", "u_mc", "u_wotb"],
        "hard_negatives": ["s_adventure", "u_dino", "u_stheno_proj", "s_chat", "u_music"],
    },
    # 8. Thú cưng, màu sắc, âm nhạc, sở thích cá nhân của Dũng
    {
        "queries": [
            "giữa chó và mèo thì anh cưng con nào hơn nhỉ",
            "anh thích nuôi thú cưng gì nhất",
            "màu sắc yêu thích của anh là màu gì",
            "hồi nhỏ tới giờ anh vẫn cực kỳ mê khủng long luôn",
            "bật cho anh nghe lại bài nhạc tủ của anh đi",
            "em nhớ tên bài hát anh thích nghe nhất không",
            "anh đang nghe lại bài Interlinked chill phết",
            "tông màu setup anh thích nhất là màu gì",
        ],
        "positives": ["u_pet", "u_color", "u_dino", "u_music"],
        "hard_negatives": ["o_bao_rabbit", "s_color", "s_chat", "u_game", "s_book"],
    },
    # 9. Bạn thân Bảo (subject = other)
    {
        "queries": [
            "bạn thân của anh đang học ngôn ngữ lập trình gì nhỉ",
            "thằng Bảo dạo này đang cày công nghệ gì thế em",
            "bạn thân của anh thích nuôi con vật gì nhất",
            "Bảo thích loài động vật nào em nhớ không",
            "ngoài anh ra thì Bảo đang theo học mảng web nào",
            "mua quà hình con thỏ tặng bạn thân anh chắc nó thích lắm",
        ],
        "positives": ["o_bao_ts", "o_bao_rabbit"],
        "hard_negatives": ["u_pet", "u_cpp", "u_java", "s_chat", "u_dino"],
    },
    # 10. Thói quen sinh hoạt của Dũng
    {
        "queries": [
            "sáng nay chưa làm ly cà phê sữa đá nên đầu óc hơi lờ đờ",
            "tối qua anh lại thức khuya tinh chỉnh model tiếp",
            "thói quen buổi sáng trước khi ngồi vào bàn code của anh là gì",
            "dạo này anh hay ngủ muộn quá",
        ],
        "positives": ["u_coffee", "u_sleep"],
        "hard_negatives": ["s_peach_tea", "u_food", "s_book", "s_chat"],
    },
]

# Các câu hỏi hệ thống / chitchat thuần túy -> MỌI ký ức đi kèm đều phải là 0.0
NULL_QUERIES = [
    "em có thể nhìn thấy màn hình anh đang mở không",
    "kể cho anh nghe một câu chuyện xem nào",
    "chào em nhé, chúc em một ngày tốt lành",
    "hôm nay bên ngoài trời nắng đẹp ghê",
    "mấy giờ rồi em nhỉ",
    "tính giúp anh 125 nhân với 8 bằng bao nhiêu",
    "em có thể truy cập internet để tìm tin tức không",
    "hát cho anh nghe một đoạn ngắn được không",
    "hôm nay anh thấy hơi buồn ngủ một chút",
    "em đang chạy trên card đồ họa nào vậy",
    "giải thích ngắn gọn cho anh khái niệm overfitting là gì",
    "em nghĩ sao về việc thức dậy sớm tập thể dục",
    "bây giờ anh đi tắm một lát rồi quay lại nhé",
    "cảm ơn em nhiều nha, nói chuyện với em vui thật",
    "kể một chuyện cười ngắn cho anh đỡ căng thẳng đi",
    "em có nghe rõ giọng anh nói qua mic không",
]


def build_dataset():
    samples = []
    seen = set()

    def add_pair(query: str, mem_key: str, label: float):
        passage = MEMORIES[mem_key]
        pair_id = (query.strip(), passage.strip())
        if pair_id not in seen:
            seen.add(pair_id)
            samples.append({
                "query": query.strip(),
                "passage": passage.strip(),
                "label": float(label),
            })

    all_mem_keys = list(MEMORIES.keys())

    # 1. Sinh cặp từ GROUPS (1 Positive : ~3 Hard Negatives)
    for g in GROUPS:
        pos_keys = g["positives"]
        hard_neg_keys = g["hard_negatives"]

        for q in g["queries"]:
            # Chọn 1 hoặc tất cả positive phù hợp
            for pk in pos_keys:
                add_pair(q, pk, 1.0)

            # Chọn 3 hard negatives ưu tiên từ danh sách bẫy của group
            chosen_negs = list(hard_neg_keys)
            random.shuffle(chosen_negs)
            for nk in chosen_negs[:3]:
                if nk not in pos_keys:
                    add_pair(q, nk, 0.0)

            # Thêm 1 random negative ngoài group để tăng độ phủ
            other_keys = [k for k in all_mem_keys if k not in pos_keys and k not in chosen_negs[:3]]
            if other_keys:
                add_pair(q, random.choice(other_keys), 0.0)

    # 2. Sinh cặp Negative cho NULL_QUERIES (đặc biệt ghép với các memory hay gây nhiễu như s_chat, u_love_stheno)
    trap_keys = ["s_chat", "u_love_stheno", "s_banhmi", "u_mc", "u_stheno_proj", "s_peach_tea", "u_game"]
    for nq in NULL_QUERIES:
        chosen = random.sample(trap_keys, 4) + random.sample(all_mem_keys, 2)
        for k in chosen:
            add_pair(nq, k, 0.0)

    random.shuffle(samples)

    # Chia 80% train / 20% val
    split_idx = int(len(samples) * 0.8)
    train_data = samples[:split_idx]
    val_data = samples[split_idx:]

    out_dir = Path("reranker_dataset")
    out_dir.mkdir(exist_ok=True)

    for fname, data in [("reranker_train.jsonl", train_data), ("reranker_val.jsonl", val_data)]:
        with open(out_dir / fname, "w", encoding="utf-8") as f:
            for item in data:
                f.write(json.dumps(item, ensure_ascii=False) + "\n")

    pos_cnt = sum(1 for x in samples if x["label"] == 1.0)
    neg_cnt = sum(1 for x in samples if x["label"] == 0.0)
    print(f"Tổng mẫu: {len(samples)} (Positive: {pos_cnt} | Negative: {neg_cnt})")
    print(f"Đã xuất: {out_dir / 'reranker_train.jsonl'} ({len(train_data)} mẫu)")
    print(f"Đã xuất: {out_dir / 'reranker_val.jsonl'} ({len(val_data)} mẫu)")


if __name__ == "__main__":
    build_dataset()