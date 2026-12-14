import json
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import URLError, HTTPError
import json
import re

_BANNED_HEDGE_PATTERNS = re.compile(
    r"\b(hỏi về|thắc mắc|muốn biết|có lẽ|có thể|hình như|giả sử|asks?|inquiry|possibly|might)\b",
    re.IGNORECASE
)

_UNRESOLVED_PRONOUN_START = re.compile(
    r"^(anh|em|tôi|mình|nó)\b",
    re.IGNORECASE
)

_PURE_QUESTION_STARTERS = (
    "em có ", "em thích ", "em nghĩ ", "em thấy ", "em biết ", "em là ", "em đang ",
    "tại sao", "vì sao", "khi nào", "lúc nào", "ở đâu", "bao nhiêu",
    "mấy giờ", "cái gì", "điều gì", "ai là", "có phải", "nếu "
)

_QUESTION_WORDS = re.compile(
    r"\b(gì|nào|đâu|ai|sao|tại sao|vì sao|khi nào|lúc nào|bao nhiêu|mấy|không|chưa)\b",
    re.IGNORECASE
)


# Xác định thư mục gốc của project
ROOT_DIR = Path(__file__).resolve().parents[2]


def load_settings():
    config_path = ROOT_DIR / "config" / "settings.json"
    

    with open(config_path, "r", encoding="utf-8") as file:
        return json.load(file)


def check_ollama():
    settings = load_settings()

    base_url = settings["ollama"]["base_url"].rstrip("/")
    model_names = {
        settings["ollama"]["chat"]["model"],
        settings["ollama"]["memory"]["model"]
    }

    url = f"{base_url}/api/tags"

    request = Request(
        url,
        headers={"Accept": "application/json"}
    )

    try:
        with urlopen(request, timeout=5) as response:
            data = json.loads(response.read().decode("utf-8"))

    except (URLError, TimeoutError) as error:
        print("[ERROR] Cannot connect to Ollama!")
        print(f"Details: {error}")
        return False

    models = [
        model["name"]
        for model in data.get("models", [])
    ]

    print("[OK] Ollama server is running!")

    # if model_name not in models:
    #     print(f"[ERROR] Model not found: {model_name}")
    #     print("Available models:")

    #     for model in models:
    #         print(f" - {model}")

    #     return False

    # print(f"[OK] Model found: {model_name}")

    for model_name in model_names:
        if model_name not in models:
            print(f"[ERROR] Model not found: {model_name}")
            return False

    print(f"[OK] Model found: {model_name}")

    return True


def _send_request(payload: dict, timeout: int = 180) -> dict:
    settings = load_settings()
    base_url = settings["ollama"]["base_url"].rstrip("/")

    request = Request(
        f"{base_url}/api/chat",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json"
        },
        method="POST"
    )

    try:
        with urlopen(request, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8"))

    except HTTPError as error:
        details = error.read().decode("utf-8", errors="replace")
        raise RuntimeError(
            f"Ollama HTTP Error {error.code}: {details}"
        ) from error

    except URLError as error:
        raise RuntimeError(
            f"Cannot connect to Ollama: {error.reason}"
        ) from error

    except TimeoutError as error:
        raise RuntimeError(
            "Ollama response timed out!"
        ) from error

    except json.JSONDecodeError as error:
        raise RuntimeError(
            "Ollama returned invalid JSON!"
        ) from error


def _get_content(result: dict) -> str:
    content = result.get("message", {}).get("content")

    if not isinstance(content, str) or not content.strip():
        raise RuntimeError("Ollama returned an empty response!")

    cleaned = re.sub(r"[*_`#]+", "", content).strip()
    return cleaned


def chat(message: str, history: list[dict] | None = None, memories: list[dict] | None = None) -> str:
    """
    Send conversation history and memories then get a normal text response.
    """

    if not message.strip():
        raise ValueError("Message cannot be empty!")

    settings = load_settings()
    model_name = settings["ollama"]["chat"]["model"]
    
    messages = []

    # 1. Conversation History (lọc bỏ role system nếu lỡ có trong history)
    for item in (history or []):
        if item.get("role") in ("user", "assistant"):
            messages.append(item)

    # 2. User Message + Memory Context (gộp vào user vì Modelfile đã giữ SYSTEM ở index 0)
    user_content = message.strip()
    
    # Memory Context
    if memories:
        memory_lines = [
            (
                f"- subject={memory.get('subject', 'unknown')} | "
                f"category={memory['category']} | "
                f"importance={memory['importance']}/5 | "
                f"content={memory['content']}"
            )
            for memory in memories
        ]
        memory_context = "\n".join(memory_lines)

        user_content = (
            "[KÝ ỨC DÀI HẠN LIÊN QUAN — Chỉ dùng ngầm để hiểu ngữ cảnh, không nhắc tới khối này, Chỉ sử dụng ký ức thực sự liên quan trực tiếp đến chủ đề đang nói; bỏ qua hoàn toàn các ký ức không liên quan, không gượng ghép.]\n"
            f"{memory_context}\n"
            "[/KÝ ỨC DÀI HẠN]\n\n"
            f"{user_content}"
        )

    # 3. Conversation History
    # messages.extend(history or [])

    messages.append({
        "role": "user",
        "content": user_content
    })


    payload = {
        "model": model_name,
        "messages": messages,
        "think": False,
        "stream": False
    }

    print("\n========== PAYLOAD DEBUG ==========")
    print("Model:", payload["model"])
    print("Message count:", len(payload["messages"]))

    for i, msg in enumerate(payload["messages"]):
        print(i, repr(msg.get("role")), repr(msg.get("content", "")[:50]))

    print("===================================")

    result = _send_request(payload)


    print("\n========== CHAT TOKEN USAGE ==========")
    print("Input tokens:", result.get("prompt_eval_count", 0))
    print("Output tokens:", result.get("eval_count", 0))
    print("======================================")

    return _get_content(result)

def _should_skip_extraction(text: str, has_history: bool = False) -> bool:
    """Lọc nhanh câu cảm thán ngắn và câu hỏi thuần túy để tiết kiệm GPU."""
    cleaned = text.strip().lower()
    word_count = len(cleaned.split())

    min_words = 2 if has_history else 3
    if word_count < min_words:
        return True

    # Câu kết thúc bằng '?' và không có dấu chấm/chấm than ngắt câu trần thuật phía trước
    if cleaned.endswith("?") and "." not in cleaned[:-1] and "!" not in cleaned[:-1]:
        clauses = [c.strip() for c in cleaned[:-1].split(",") if c.strip()]
        # Nếu chỉ có 1 vế, hoặc bắt đầu bằng cụm hỏi về Stheno, hoặc mọi vế đều chứa từ để hỏi -> bỏ qua
        if (
            len(clauses) <= 1
            or cleaned.startswith(_PURE_QUESTION_STARTERS)
            or all(_QUESTION_WORDS.search(c) for c in clauses)
        ):
            return True

    return False


def _strip_code_fences(raw: str) -> str:
    text = raw.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text)
    return text.strip()


def extract_memories(user_message: str , history: list[dict] | None = None) -> dict:
    """
    Extract clean Vietnamese S+V+O memories from the latest user message only.
    """
    if not isinstance(user_message, str) or not user_message.strip():
        raise ValueError("Message cannot be empty!")

    if _should_skip_extraction(user_message, has_history=bool(history)):
        return {"memories": []}

    settings = load_settings()
    model_name = settings["ollama"]["memory"]["model"]

    prompt_path = ROOT_DIR / "prompts" / "memory_extractor.txt"
    system_prompt = prompt_path.read_text(encoding="utf-8")

    # Đính kèm tối đa 2 tin nhắn gần nhất để giải nghĩa từ viết tắt / đại từ (như "wotb", "nó")
    if history:
        recent = history[-2:]
        context_lines = []
        for msg in recent:
            speaker = "User (Dũng)" if msg.get("role") == "user" else "Assistant (Stheno)"
            context_lines.append(f"- {speaker}: {msg.get('content', '').strip()}")
        user_prompt = (
            "### RECENT CONTEXT (Read-only for resolving abbreviations/pronouns; DO NOT extract facts from here):\n"
            + "\n".join(context_lines)
            + "\n\n### LATEST USER MESSAGE (Extract durable facts ONLY from this message):\n"
            + user_message.strip()
        )
    else:
        user_prompt = user_message.strip()

    messages = [
        {
            "role": "system",
            "content": system_prompt
        },
        {
            "role": "user",
            "content": user_prompt.strip()
        }
    ]

    payload = {
        "model": model_name,
        "messages": messages,
        "think": False,
        "format": "json",
        "stream": False,
        "options": {
            "num_ctx": 3072,
            "temperature": 0,
            "num_predict": 256
        }
    }

    result = _send_request(payload)
    raw_content = _strip_code_fences(_get_content(result))

    try:
        output = json.loads(raw_content)
    except json.JSONDecodeError:
        print(f"[MEMORY WARN] Invalid JSON from extractor: {raw_content}")
        return {"memories": []}

    if not isinstance(output, dict) or not isinstance(output.get("memories"), list):
        return {"memories": []}

    subject_aliases = {
        "user": "user",
        "dũng": "user",
        "anh": "user",
        "stheno": "stheno",
        "em": "stheno",
        "other": "other",
        "unknown": "unknown"
    }

    valid_categories = {
        "fact",
        "preference",
        "goal",
        "project",
        "event",
        "general"
    }

    validated_memories = []
    seen_contents = set()

    for memory in output["memories"]:
        if not isinstance(memory, dict):
            continue

        raw_subject = str(memory.get("subject", "")).strip().lower()
        subject = subject_aliases.get(raw_subject)
        if not subject:
            continue

        category = str(memory.get("category", "general")).strip().lower()
        if category not in valid_categories:
            category = "general"

        content = str(memory.get("content", "")).strip()
        if not content or len(content.split()) < 3:
            continue

        # Chặn câu chứa từ phỏng đoán hoặc sót đại từ chưa quy đổi ở đầu câu
        if _BANNED_HEDGE_PATTERNS.search(content) or _UNRESOLVED_PRONOUN_START.match(content):
            continue

        if content[-1] not in ".!?":
            content += "."

        dedup_key = content.lower()
        if dedup_key in seen_contents:
            continue
        seen_contents.add(dedup_key)

        raw_imp = memory.get("importance", 3)
        if isinstance(raw_imp, (int, float)) and not isinstance(raw_imp, bool):
            importance = max(1, min(5, int(round(raw_imp))))
        else:
            importance = 3

        validated_memories.append({
            "subject": subject,
            "category": category,
            "content": content,
            "importance": importance
        })

    return {
        "memories": validated_memories
    }



# AI Reranker
# Chỉ trả về ID của những memory thực sự liên quan.
def select_relevant_memory_ids(
    user_message: str,
    candidates: list[dict],
    history: list[dict] | None = None,
    max_results: int = 5
) -> list[int]:

    if not isinstance(user_message, str) or not user_message.strip():
        return []

    if not candidates:
        return []

    settings = load_settings()
    model_name = settings["ollama"]["memory"]["model"]

    prompt_path = ROOT_DIR / "prompts" / "memory_retriever.txt"

    with open(prompt_path, "r", encoding="utf-8") as file:
        system_prompt = file.read()

    # Chỉ lấy lịch sử gần nhất làm ngữ cảnh.
    # Không biến lịch sử thành các câu hỏi truy xuất độc lập.
    history_data = []

    for message in (history or [])[-3:]:
        role = message.get("role")
        content = message.get("content")

        if role not in ("user", "assistant"):
            continue

        if not isinstance(content, str) or not content.strip():
            continue

        history_data.append({
            "role": role,
            "content": content.strip()
        })

    # Subject đã được xử lý ở SubjectResolver và MemoryRetriever.
    # Reranker chỉ cần đánh giá mức độ liên quan của nội dung.
    memory_data = [
        {
            "id": memory["id"],
            "category": memory["category"],
            "content": memory["content"]
        }
        for memory in candidates
    ]

    user_data = {
        "user_message": user_message,
        "history": history_data,
        "max_results": max_results,
        "candidates": memory_data
    }

    payload = {
        "model": model_name,
        "messages": [
            {
                "role": "system",
                "content": system_prompt
            },
            {
                "role": "user",
                "content": json.dumps(
                    user_data,
                    ensure_ascii=False
                )
            }
        ],
        "stream": False,
        "think": False,
        "format": "json",
        "options": {
            "temperature": 0,
            "num_ctx": 3072,
            "num_predict": 64
        }
    }

    result = _send_request(payload)
    content = _get_content(result)

    try:
        data = json.loads(content)
    except (json.JSONDecodeError, TypeError):
        raise ValueError("Invalid JSON from memory reranker!")

    if not isinstance(data, dict):
        raise ValueError("Memory reranker must return a JSON object!")

    memory_ids = data.get("memory_ids")

    print("\n========== RERANKER DEBUG ==========")
    print("Selected IDs:", memory_ids)
    print("Candidate memories:")

    for memory in candidates:
        print(
            f"ID={memory['id']} | "
            f"Subject={memory.get('subject')} | "
            f"Content={memory['content']}"
        )

    print("====================================")

    if not isinstance(memory_ids, list):
        raise ValueError("Invalid memory_ids format!")

    # Chỉ chấp nhận ID thực sự tồn tại trong candidates.
    allowed_ids = {
        memory["id"]
        for memory in candidates
    }

    selected_ids = []
    seen = set()

    for memory_id in memory_ids:

        if isinstance(memory_id, str) and memory_id.isdigit():
            memory_id = int(memory_id)

        if type(memory_id) is not int:
            continue

        if memory_id not in allowed_ids:
            continue

        if memory_id in seen:
            continue

        selected_ids.append(memory_id)
        seen.add(memory_id)

        if len(selected_ids) >= max_results:
            break

    return selected_ids


if __name__ == "__main__":
    print("===== STHENO BRAIN CHECK =====")

    if check_ollama():
        print("Brain status: READY")
    else:
        print("Brain status: NOT READY")