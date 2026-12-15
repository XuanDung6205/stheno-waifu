import json
import time
import urllib.request

OLLAMA_URL = "http://localhost:11434/api/chat"
MODEL_NAME = "stheno-v2-q6:latest"


def rewrite_query_for_memory(
    message: str, history: list[dict] | None = None
) -> tuple[str, str, str]:
    """
    Dùng chính stheno-v2-q6 để giải đại từ, gọt lời rào đón và xác định chủ thể.
    Trả về: (subject, rewritten_query, raw_output)
    """
    recent_turns = []
    if history:
        for turn in history[-4:]:  # Tối đa 2 lượt gần nhất
            speaker = "Dũng" if turn["role"] == "user" else "Stheno"
            recent_turns.append(f"{speaker}: {turn['content']}")
    context_block = "\n".join(recent_turns) if recent_turns else "(Không có)"

    prompt = f"""Nhiệm vụ: Chuyển câu nói mới nhất của Dũng thành câu truy vấn tìm ký ức ngắn gọn, rõ chủ thể ("Dũng" hoặc "Stheno"), bỏ hết lời chào và câu rào đón ("em nghĩ", "em có nhớ", "cho anh hỏi"...).
Định dạng bắt buộc: SUBJECT | CÂU_TRUY_VẤN
Trong đó SUBJECT chỉ chọn 1 trong: user, stheno, other, all.
Nếu câu chỉ là lời chào hoặc cảm thán không cần tìm ký ức, chỉ trả về đúng từ: NONE

Ví dụ:
- Câu: "chào em nhé" -> NONE
- Câu: "em có nhớ mình thích ăn món gì không" -> stheno | Stheno thích ăn món gì
- Câu: "thế em nghĩ anh thích ăn món gì" -> user | Dũng thích ăn món gì
- Câu: "bạn thân của anh thích con gì" -> other | Bạn thân của Dũng thích con gì
- Câu: "máy anh có bao nhiêu VRAM" -> user | Laptop của Dũng có bao nhiêu VRAM

Ngữ cảnh gần đây:
{context_block}

Câu mới nhất của Dũng: "{message}"
Kết quả:"""

    payload = {
        "model": MODEL_NAME,
        "messages": [{"role": "user", "content": prompt}],
        "stream": False,
        "think": False,
        "options": {
            "temperature": 0.0,
            "num_predict": 45,
            "stop": ["\n"],
        },
    }

    req = urllib.request.Request(
        OLLAMA_URL,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )

    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read().decode("utf-8"))

    raw = data["message"]["content"].strip()
    if not raw or raw.upper().startswith("NONE"):
        return "none", "", raw

    if "|" in raw:
        subj_part, query_part = raw.split("|", 1)
        subj = subj_part.strip().lower()
        if subj not in {"user", "stheno", "other", "all"}:
            subj = "all"
        return subj, query_part.strip(), raw

    return "all", raw, raw


if __name__ == "__main__":
    test_cases = [
        # 1. Lời chào xã giao -> kỳ vọng NONE
        ("chào em nhé", None),
        # 2. Đại từ phản thân của Stheno -> kỳ vọng stheno | Stheno thích ăn món gì
        ("em có nhớ mình thích ăn món gì không", None),
        # 3. Câu bẫy rào đón vừa bị lệch lúc nãy -> kỳ vọng user | Dũng thích ăn món gì
        (
            "thế em nghĩ anh thích ăn món gì",
            [
                {"role": "user", "content": "em nghĩ anh đã ăn món gì"},
                {"role": "assistant", "content": "Em đoán là anh ăn món Việt Nam nè."},
            ],
        ),
        # 4. Ngôi thứ 3 -> kỳ vọng other
        ("thằng bạn làm chung đồ án với anh tên gì nhỉ", None),
        # 5. Bẫy cụm chỉ định "anh ấy" -> kỳ vọng other (không nhầm sang Dũng)
        ("anh ấy dạo này học hành sao rồi em", None),
        # 6. Nối ngữ cảnh đại từ "nó" -> kỳ vọng user | Dũng cài shader nào cho Minecraft
        (
            "mà anh đang cài gói shader nào cho nó đẹp ấy nhỉ",
            [
                {"role": "user", "content": "dạo này anh hay chơi lại Minecraft Java"},
                {"role": "assistant", "content": "Nghe vui quá anh ơi!"},
            ],
        ),
        # 7. Câu hỏi kỹ thuật -> kỳ vọng user
        ("laptop anh có bao nhiêu VRAM để chạy model local vậy", None),
    ]

    print(f"Đang test Query Rewriter với model: {MODEL_NAME}\n" + "=" * 65)
    # Warm-up 1 lượt để loại bỏ thời gian nạp model lần đầu
    rewrite_query_for_memory("hi", None)

    for idx, (msg, hist) in enumerate(test_cases, start=1):
        t0 = time.perf_counter()
        subj, rewritten, raw = rewrite_query_for_memory(msg, hist)
        ms = (time.perf_counter() - t0) * 1000

        print(f"[{idx}] Input : {msg}")
        print(f"    Output: subject='{subj}' | query='{rewritten}' ({ms:.1f} ms)")
        if raw != f"{subj} | {rewritten}" and subj != "none":
            print(f"    Raw   : {raw}")
        print("-" * 65)