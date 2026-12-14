import json
import re
import time
import urllib.error
import urllib.request
from pathlib import Path


def find_root_dir() -> Path:
    """Tự tìm thư mục gốc dự án dựa trên thư mục prompts/."""
    current = Path(__file__).resolve().parent
    for candidate in [current, current.parent, current.parent.parent]:
        if (candidate / "prompts" / "memory_extractor.txt").exists():
            return candidate
    raise FileNotFoundError("Không tìm thấy prompts/memory_extractor.txt!")


ROOT_DIR = find_root_dir()


def load_settings() -> dict:
    """Đọc settings.json (hoặc setting.json) từ thư mục gốc hoặc config/."""
    candidates = [
        ROOT_DIR / "settings.json",
        ROOT_DIR / "setting.json",
        ROOT_DIR / "config" / "settings.json",
        ROOT_DIR / "config" / "setting.json",
    ]
    for path in candidates:
        if path.exists():
            return json.loads(path.read_text(encoding="utf-8"))
    raise FileNotFoundError("Không tìm thấy file settings.json / setting.json!")


def resolve_ollama_config(settings: dict) -> tuple[str, str]:
    """Lấy URL endpoint /api/chat và tên model fine-tune từ settings."""
    ollama_cfg = settings.get("ollama", {})

    # Ưu tiên lấy model ở nhánh memory, fallback sang chat hoặc model chung
    model_name = (
        ollama_cfg.get("memory", {}).get("model")
        or ollama_cfg.get("chat", {}).get("model")
        or ollama_cfg.get("model")
        or "stheno-v2-q6:latest"
    )

    base_url = (
        ollama_cfg.get("base_url")
        or ollama_cfg.get("host")
        or ollama_cfg.get("url")
        or "http://localhost:11434"
    ).rstrip("/")

    chat_url = base_url if base_url.endswith("/api/chat") else f"{base_url}/api/chat"
    return chat_url, model_name


def call_ollama_extract(
    chat_url: str,
    model_name: str,
    system_prompt: str,
    user_message: str,
) -> tuple[str, float]:
    """Gửi đúng payload hiện tại tới Ollama và trả về (raw_content, elapsed_sec)."""
    payload = {
        "model": model_name,
        "messages": [
            {
                "role": "system",
                "content": system_prompt,
            },
            {
                "role": "user",
                "content": user_message,
            },
        ],
        "think": False,
        "format": "json",
        "stream": False,
        "options": {
            "num_ctx": 3072,
            "temperature": 0,
            "num_predict": 256,
        },
    }

    req = urllib.request.Request(
        chat_url,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )

    start = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            body = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Ollama HTTP {err.code}: {detail}") from err
    except urllib.error.URLError as err:
        raise RuntimeError(f"Không kết nối được Ollama tại {chat_url}: {err}") from err

    elapsed = time.perf_counter() - start
    raw_content = body.get("message", {}).get("content", "")
    return raw_content, elapsed


def strip_markdown_fences(raw: str) -> str:
    text = raw.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    return text.strip()


def validate_output(raw_content: str) -> tuple[bool, list[dict], str]:
    """Kiểm tra JSON hợp lệ và đúng schema S+V+O."""
    cleaned = strip_markdown_fences(raw_content)
    try:
        data = json.loads(cleaned)
    except json.JSONDecodeError as err:
        return False, [], f"Lỗi parse JSON: {err}"

    if not isinstance(data, dict) or not isinstance(data.get("memories"), list):
        return False, [], "Thiếu key 'memories' hoặc không phải list"

    valid_subjects = {"user", "stheno", "other", "unknown"}
    valid_categories = {"fact", "preference", "goal", "project", "event", "general"}

    for idx, item in enumerate(data["memories"]):
        if not isinstance(item, dict):
            return False, [], f"Item #{idx} không phải dict"
        subj = item.get("subject")
        cat = item.get("category")
        content = item.get("content")
        imp = item.get("importance")

        if subj not in valid_subjects:
            return False, [], f"Item #{idx} sai subject: {subj!r}"
        if cat not in valid_categories:
            return False, [], f"Item #{idx} sai category: {cat!r}"
        if not isinstance(content, str) or len(content.split()) < 3:
            return False, [], f"Item #{idx} content không đủ cấu trúc S+V+O: {content!r}"
        if type(imp) is not int or not (1 <= imp <= 5):
            return False, [], f"Item #{idx} sai importance (phải là int 1..5): {imp!r}"

    return True, data["memories"], "OK"


TEST_CASES = [
    # --- 10 CASE CƠ BẢN ---
    {
        "name": "1. User preference + fact",
        "input": "Anh thích mèo nhưng dị ứng lông chó.",
        "expect_non_empty": True,
        "expected_subjects": {"user"},
    },
    {
        "name": "2. Stheno trait explicit assign",
        "input": "Anh muốn em nhớ rằng em thích màu tím.",
        "expect_non_empty": True,
        "expected_subjects": {"stheno"},
    },
    {
        "name": "3. Other person with relationship",
        "input": "Bố anh nghiêm khắc lắm, còn thằng Bảo bạn anh thì code C++ rất đỉnh.",
        "expect_non_empty": True,
        "expected_subjects": {"other"},
    },
    {
        "name": "4. Ongoing project",
        "input": "Anh đang làm đồ án trợ lý AI tên Stheno chạy local trên RTX 4060.",
        "expect_non_empty": True,
        "expected_subjects": {"user"},
    },
    {
        "name": "5. Mixed clause (Habit + Question)",
        "input": "Anh hay thức khuya làm bài, còn em thích đọc sách vào lúc nào?",
        "expect_non_empty": True,
        "expected_subjects": {"user"},
    },
    {
        "name": "6. Trap: Pure question about Stheno",
        "input": "Em thích mèo hay chó?",
        "expect_non_empty": False,
        "expected_subjects": set(),
    },
    {
        "name": "7. Trap: Question recalling stored facts",
        "input": "Trong những sở thích anh từng kể, em nhớ anh thích nhất cái gì?",
        "expect_non_empty": False,
        "expected_subjects": set(),
    },
    {
        "name": "8. Trap: Temporary state",
        "input": "Tối nay anh hơi mệt và buồn ngủ nên chắc đi ngủ sớm.",
        "expect_non_empty": False,
        "expected_subjects": set(),
    },
    {
        "name": "9. Trap: Hypothetical",
        "input": "Nếu sau này anh nuôi thêm một con mèo nữa thì sao?",
        "expect_non_empty": False,
        "expected_subjects": set(),
    },
    {
        "name": "10. Trap: Filler / topic switch",
        "input": "Ừ đúng rồi, mà khoan cho anh hỏi cái này.",
        "expect_non_empty": False,
        "expected_subjects": set(),
    },

    # --- 10 CASE NÂNG CAO (UNSEEN EDGE CASES) ---
    {
        "name": "11. Mixed clause: New purchase + Question",
        "input": "Anh mới mua con bàn phím Aula F75 gõ sướng tay lắm, còn em thích màu gì?",
        "expect_non_empty": True,
        "expected_subjects": {"user"},
    },
    {
        "name": "12. Long-term career goal",
        "input": "Mục tiêu năm tới của anh là kiếm được một vị trí thực tập lập trình web hoặc mobile.",
        "expect_non_empty": True,
        "expected_subjects": {"user"},
    },
    {
        "name": "13. Dual subject in one turn (user + stheno)",
        "input": "Anh sinh ngày 6 tháng 2, và anh muốn em nhớ là sinh nhật của em cũng là ngày đó luôn.",
        "expect_non_empty": True,
        "expected_subjects": {"user", "stheno"},
    },
    {
        "name": "14. Dual subject in one turn (user + other)",
        "input": "Anh hay luyện thuật toán C++ trên Codeforces, còn thằng Hiệp bạn cùng lớp thì chuyên bên an toàn thông tin.",
        "expect_non_empty": True,
        "expected_subjects": {"user", "other"},
    },
    {
        "name": "15. Negation + Real preference",
        "input": "Anh không uống được cà phê đen đâu, anh chỉ thích uống bạc xỉu ít ngọt thôi.",
        "expect_non_empty": True,
        "expected_subjects": {"user"},
    },
    {
        "name": "16. Trap: Joke / Hyperbole + Hedge",
        "input": "Chắc anh phải nhịn ăn sáng cả tháng để gom tiền mua thêm RAM quá haha.",
        "expect_non_empty": False,
        "expected_subjects": set(),
    },
    {
        "name": "17. Trap: Passing event / Gaming tilt",
        "input": "Nãy mạng chập chờn làm anh rớt mất một trận rank, cay thật sự.",
        "expect_non_empty": False,
        "expected_subjects": set(),
    },
    {
        "name": "18. Trap: Unfulfilled conditional",
        "input": "Nếu sau này có điều kiện thì anh mới tính chuyện nâng cấp lên card 12GB VRAM.",
        "expect_non_empty": False,
        "expected_subjects": set(),
    },
    {
        "name": "19. Trap: Indirect question without '?'",
        "input": "Anh đang tự hỏi không biết buổi tối em có hay nghe nhạc lofi không nhỉ.",
        "expect_non_empty": False,
        "expected_subjects": set(),
    },
    {
        "name": "20. Trap: Temporary debugging frustration",
        "input": "Trời ơi cái bug này anh ngồi fix từ sáng tới giờ vẫn chưa chạy được.",
        "expect_non_empty": False,
        "expected_subjects": set(),
    },
]


def main() -> None:
    settings = load_settings()
    chat_url, model_name = resolve_ollama_config(settings)
    prompt_path = ROOT_DIR / "prompts" / "memory_extractor.txt"
    system_prompt = prompt_path.read_text(encoding="utf-8")

    print(f"Endpoint : {chat_url}")
    print(f"Model    : {model_name}")
    print(f"Prompt   : {prompt_path} ({len(system_prompt)} chars)")
    print("=" * 72)

    passed = 0

    for case in TEST_CASES:
        print(f"\n[{case['name']}]")
        print(f"Input    : {case['input']}")

        raw, elapsed = call_ollama_extract(
            chat_url=chat_url,
            model_name=model_name,
            system_prompt=system_prompt,
            user_message=case["input"],
        )

        is_valid, memories, msg = validate_output(raw)
        actual_subjects = {m["subject"] for m in memories}

        if not is_valid:
            status = f"FAIL ({msg})"
        elif case["expect_non_empty"] and not memories:
            status = "FAIL (Bị sót fact, trả về rỗng)"
        elif not case["expect_non_empty"] and memories:
            status = "FAIL (Bắt nhầm rác/câu hỏi)"
        elif case["expected_subjects"] and actual_subjects != case["expected_subjects"]:
            status = f"FAIL (Sai subject: expected {case['expected_subjects']}, got {actual_subjects})"
        else:
            status = "PASS"
            passed += 1

        print(f"Latency  : {elapsed:.2f}s | Status: {status}")
        print(f"Raw      : {raw.strip()}")
        if memories:
            for m in memories:
                print(
                    f"  -> [{m['subject']} | {m['category']} | imp={m['importance']}] {m['content']}"
                )

    print("\n" + "=" * 72)
    print(f"TỔNG KẾT: {passed}/{len(TEST_CASES)} PASS")


if __name__ == "__main__":
    main()