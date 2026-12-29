import json
import re
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

_BANNED_HEDGE_PATTERNS = re.compile(
    r"\b(hỏi về|thắc mắc|muốn biết|có lẽ|có thể|hình như|giả sử|asks?|inquiry|possibly|might)\b",
    re.IGNORECASE,
)

_UNRESOLVED_PRONOUN_START = re.compile(
    r"^(anh|em|tôi|mình|nó)\b",
    re.IGNORECASE,
)

_PURE_QUESTION_STARTERS = (
    "em có ", "em thích ", "em nghĩ ", "em thấy ", "em biết ", "em là ", "em đang ",
    "tại sao", "vì sao", "khi nào", "lúc nào", "ở đâu", "bao nhiêu",
    "mấy giờ", "cái gì", "điều gì", "ai là", "có phải", "nếu ",
)

_QUESTION_WORDS = re.compile(
    r"\b(gì|nào|đâu|ai|sao|tại sao|vì sao|khi nào|lúc nào|bao nhiêu|mấy|không|chưa)\b",
    re.IGNORECASE,
)

# Xác định thư mục gốc của project
ROOT_DIR = Path(__file__).resolve().parents[2]


def load_settings() -> dict:
    config_path = ROOT_DIR / "config" / "settings.json"
    with open(config_path, "r", encoding="utf-8") as file:
        return json.load(file)


def _get_llm_settings(settings: dict | None = None) -> dict:
    cfg = settings if settings is not None else load_settings()
    if "llm" in cfg:
        return cfg["llm"]
    raise KeyError(
        "Missing 'llm' section in config/settings.json. "
        "Please replace 'ollama' with the 'llm' config block."
    )


def _build_sampling_params(section_cfg: dict, max_tokens_key: str) -> dict:
    sampling_keys = (
        "temperature",
        "top_p",
        "min_p",
        "repeat_penalty",
        "repeat_last_n",
        "presence_penalty",
    )
    params = {}
    for key in sampling_keys:
        if key not in section_cfg:
            raise KeyError(f"Missing required LLM sampling config key: {key}")
        params[key] = section_cfg[key]

    if max_tokens_key not in section_cfg:
        raise KeyError(
            f"Missing required LLM sampling config key: {max_tokens_key}"
        )
    params["max_tokens"] = section_cfg[max_tokens_key]
    return params


def _get_api_base(llm_cfg: dict) -> str:
    base_url = llm_cfg["base_url"].rstrip("/")
    if not base_url.endswith("/v1"):
        base_url = f"{base_url}/v1"
    return base_url


def _get_headers(llm_cfg: dict, include_content_type: bool = False) -> dict:
    headers = {"Accept": "application/json"}
    if include_content_type:
        headers["Content-Type"] = "application/json"

    api_key = str(llm_cfg.get("api_key", "")).strip()
    if api_key and api_key != "not-needed":
        headers["Authorization"] = f"Bearer {api_key}"

    return headers


def check_llm() -> bool:
    llm_cfg = _get_llm_settings()
    api_base = _get_api_base(llm_cfg)
    model_names = {
        llm_cfg["chat"]["model"],
        llm_cfg["memory"]["model"],
    }

    url = f"{api_base}/models"
    request = Request(url, headers=_get_headers(llm_cfg))

    try:
        with urlopen(request, timeout=5) as response:
            data = json.loads(response.read().decode("utf-8"))
    except (URLError, TimeoutError) as error:
        print("[ERROR] Cannot connect to llama-server!")
        print(f"Details: {error}")
        return False

    models = [
        item["id"]
        for item in data.get("data", [])
        if isinstance(item, dict) and item.get("id")
    ]

    print("[OK] llama-server is running!")

    for model_name in sorted(model_names):
        if model_name not in models:
            print(f"[ERROR] Model not found: {model_name}")
            print("Available models:")
            for available in models:
                print(f" - {available}")
            return False
        print(f"[OK] Model found: {model_name}")

    return True


# Giữ alias để không gãy các file cũ đang import check_ollama
check_ollama = check_llm


def _send_request(payload: dict, timeout: int = 180) -> dict:
    llm_cfg = _get_llm_settings()
    api_base = _get_api_base(llm_cfg)

    request = Request(
        f"{api_base}/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers=_get_headers(llm_cfg, include_content_type=True),
        method="POST",
    )

    try:
        with urlopen(request, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8"))
    except HTTPError as error:
        details = error.read().decode("utf-8", errors="replace")
        raise RuntimeError(
            f"llama-server HTTP Error {error.code}: {details}"
        ) from error
    except URLError as error:
        raise RuntimeError(
            f"Cannot connect to llama-server: {error.reason}"
        ) from error
    except TimeoutError as error:
        raise RuntimeError("llama-server response timed out!") from error
    except json.JSONDecodeError as error:
        raise RuntimeError("llama-server returned invalid JSON!") from error


def _get_content(result: dict, clean_markdown: bool = True) -> str:
    choices = result.get("choices") or []
    if not choices:
        raise RuntimeError("llama-server returned no choices!")

    content = choices[0].get("message", {}).get("content")
    if not isinstance(content, str) or not content.strip():
        raise RuntimeError("llama-server returned an empty response!")

    if clean_markdown:
        return re.sub(r"[*_`#]+", "", content).strip()
    return content.strip()


def _load_chat_system_prompt(chat_cfg: dict) -> str | None:
    rel_path = chat_cfg.get("system_prompt_file", "prompts/SYSTEM.txt")
    prompt_path = ROOT_DIR / rel_path
    if not prompt_path.exists():
        print(f"[WARN] System prompt file not found: {prompt_path}")
        return None
    text = prompt_path.read_text(encoding="utf-8").strip()
    return text or None


def chat(
    message: str,
    history: list[dict] | None = None,
    memories: list[dict] | None = None,
) -> str:
    """
    Send conversation history and memories then get a normal text response.
    """
    if not message.strip():
        raise ValueError("Message cannot be empty!")

    llm_cfg = _get_llm_settings()
    chat_cfg = llm_cfg["chat"]
    model_name = chat_cfg["model"]

    messages = []

    # 1. System Prompt (thay thế phần SYSTEM trước đây nằm trong Modelfile Ollama)
    system_prompt = _load_chat_system_prompt(chat_cfg)
    if system_prompt:
        messages.append({"role": "system", "content": system_prompt})

    # 2. Conversation History (lọc bỏ role system nếu lỡ có trong history)
    for item in history or []:
        if item.get("role") in ("user", "assistant"):
            messages.append(item)

    # 3. User Message + Memory Context
    user_content = message.strip()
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
            "[KÝ ỨC DÀI HẠN LIÊN QUAN — Chỉ dùng ngầm để hiểu ngữ cảnh, không nhắc tới khối này, "
            "Chỉ sử dụng ký ức thực sự liên quan trực tiếp đến chủ đề đang nói; bỏ qua hoàn toàn các ký ức không liên quan, không gượng ghép.]\n"
            f"{memory_context}\n"
            "[/KÝ ỨC DÀI HẠN]\n\n"
            f"{user_content}"
        )

    messages.append({"role": "user", "content": user_content})

    sampling_params = _build_sampling_params(chat_cfg, "max_tokens")
    payload = {
        "model": model_name,
        "messages": messages,
        **sampling_params,
        "stream": False,
        "chat_template_kwargs": {"enable_thinking": False},
    }

    print("\n========== PAYLOAD DEBUG ==========")
    print("Model:", payload["model"])
    print("Message count:", len(payload["messages"]))
    print("Sampling params:", sampling_params)
    for i, msg in enumerate(payload["messages"]):
        print(i, repr(msg.get("role")), repr(msg.get("content", "")[:50]))
    print("===================================")

    result = _send_request(payload)

    usage = result.get("usage") or {}
    timings = result.get("timings") or {}
    pred_n = timings.get("predicted_n", 0)
    pred_ms = timings.get("predicted_ms", 0)
    tok_per_s = (pred_n / (pred_ms / 1000.0)) if pred_ms else 0.0

    print("\n========== CHAT TOKEN USAGE ==========")
    print("Input tokens:", usage.get("prompt_tokens", 0))
    print("Output tokens:", usage.get("completion_tokens", 0))
    if timings:
        print(
            f"Prompt cache hit: {timings.get('cache_n', 0)} | "
            f"New prompt eval: {timings.get('prompt_n', 0)} | "
            f"Speed: {tok_per_s:.1f} tok/s"
        )
    print("======================================")

    return _get_content(result, clean_markdown=True)


def _should_skip_extraction(text: str, has_history: bool = False) -> bool:
    """Lọc nhanh câu cảm thán ngắn và câu hỏi thuần túy để tiết kiệm GPU."""
    cleaned = text.strip().lower()
    word_count = len(cleaned.split())

    min_words = 2 if has_history else 3
    if word_count < min_words:
        return True

    if cleaned.endswith("?") and "." not in cleaned[:-1] and "!" not in cleaned[:-1]:
        clauses = [c.strip() for c in cleaned[:-1].split(",") if c.strip()]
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


def extract_memories(user_message: str, history: list[dict] | None = None) -> dict:
    """
    Extract clean Vietnamese S+V+O memories from the latest user message only.
    """
    if not isinstance(user_message, str) or not user_message.strip():
        raise ValueError("Message cannot be empty!")

    if _should_skip_extraction(user_message, has_history=bool(history)):
        return {"memories": []}

    llm_cfg = _get_llm_settings()
    memory_cfg = llm_cfg["memory"]
    model_name = memory_cfg["model"]

    prompt_path = ROOT_DIR / "prompts" / "memory_extractor.txt"
    system_prompt = prompt_path.read_text(encoding="utf-8")

    # Đính kèm tối đa 2 tin nhắn gần nhất để giải nghĩa từ viết tắt / đại từ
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

    payload = {
        "model": model_name,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt.strip()},
        ],
        **_build_sampling_params(memory_cfg, "extractor_max_tokens"),
        "response_format": {"type": "json_object"},
        "stream": False,
        "chat_template_kwargs": {"enable_thinking": False},
    }

    result = _send_request(payload)
    raw_content = _strip_code_fences(_get_content(result, clean_markdown=False))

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
        "unknown": "unknown",
    }

    valid_categories = {
        "fact",
        "preference",
        "goal",
        "project",
        "event",
        "general",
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

        validated_memories.append(
            {
                "subject": subject,
                "category": category,
                "content": content,
                "importance": importance,
            }
        )

    return {"memories": validated_memories}


# AI Reranker
# Chỉ trả về ID của những memory thực sự liên quan.
def select_relevant_memory_ids(
    user_message: str,
    candidates: list[dict],
    history: list[dict] | None = None,
    max_results: int = 5,
) -> list[int]:
    if not isinstance(user_message, str) or not user_message.strip():
        return []

    if not candidates:
        return []

    llm_cfg = _get_llm_settings()
    memory_cfg = llm_cfg["memory"]
    model_name = memory_cfg["model"]

    prompt_path = ROOT_DIR / "prompts" / "memory_retriever.txt"
    system_prompt = prompt_path.read_text(encoding="utf-8")

    history_data = []
    for message in (history or [])[-3:]:
        role = message.get("role")
        content = message.get("content")
        if role not in ("user", "assistant"):
            continue
        if not isinstance(content, str) or not content.strip():
            continue
        history_data.append({"role": role, "content": content.strip()})

    memory_data = [
        {
            "id": memory["id"],
            "category": memory["category"],
            "content": memory["content"],
        }
        for memory in candidates
    ]

    user_data = {
        "user_message": user_message,
        "history": history_data,
        "max_results": max_results,
        "candidates": memory_data,
    }

    payload = {
        "model": model_name,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": json.dumps(user_data, ensure_ascii=False)},
        ],
        **_build_sampling_params(memory_cfg, "reranker_max_tokens"),
        "response_format": {"type": "json_object"},
        "stream": False,
        "chat_template_kwargs": {"enable_thinking": False},
    }

    result = _send_request(payload)
    content = _strip_code_fences(_get_content(result, clean_markdown=False))

    try:
        data = json.loads(content)
    except (json.JSONDecodeError, TypeError):
        raise ValueError(f"Invalid JSON from memory reranker: {content}")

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

    allowed_ids = {memory["id"] for memory in candidates}
    selected_ids = []
    seen = set()

    for memory_id in memory_ids:
        if isinstance(memory_id, str) and memory_id.isdigit():
            memory_id = int(memory_id)
        if type(memory_id) is not int:
            continue
        if memory_id not in allowed_ids or memory_id in seen:
            continue
        selected_ids.append(memory_id)
        seen.add(memory_id)
        if len(selected_ids) >= max_results:
            break

    return selected_ids


if __name__ == "__main__":
    print("===== STHENO BRAIN CHECK =====")
    if check_llm():
        print("Brain status: READY")
    else:
        print("Brain status: NOT READY")