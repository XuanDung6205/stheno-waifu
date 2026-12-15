def rewrite_query_for_memory(message: str, history: list[dict] | None = None) -> tuple[str, str]:
    """
    Dùng chính stheno-v2-q6 để giải đại từ, gọt lời rào đón và xác định chủ thể.
    Trả về (subject, rewritten_query). Nếu câu chỉ là xã giao -> ("none", "").
    """
    recent_turns = []
    if history:
        for turn in history[-4:]:  # Lấy tối đa 2 lượt gần nhất để giải từ "nó", "cái đó"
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

    response = ollama.chat(
        model="stheno-v2-q6:latest",
        messages=[{"role": "user", "content": prompt}],
        options={
            "temperature": 0.0,
            "num_predict": 45,
            "stop": ["\n"],
        },
    )

    raw = response["message"]["content"].strip()
    if not raw or raw.upper().startswith("NONE"):
        return "none", ""

    if "|" in raw:
        subj_part, query_part = raw.split("|", 1)
        subj = subj_part.strip().lower()
        if subj not in {"user", "stheno", "other", "all"}:
            subj = "all"
        return subj, query_part.strip()

    # Fallback nếu model quên dấu '|'
    return "all", raw