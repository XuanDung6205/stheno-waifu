from __future__ import annotations

import re
import sqlite3
import sys
from pathlib import Path
from typing import Any, Optional

import numpy as np
import sqlite_vec

CURRENT_DIR = Path(__file__).resolve().parent
if str(CURRENT_DIR) not in sys.path:
    sys.path.insert(0, str(CURRENT_DIR))

from query_embedder import DEFAULT_DB_PATH, HorizonQueryEmbedder

MODEL_NAME = "horizon-multilingual-embedding-small"

# =====================================================================
# CẤU HÌNH TỪ ĐIỂN PHÂN LOẠI CHỦ THỂ (MẢNG A x MẢNG B)
# =====================================================================
ARRAY_B_DEMONSTRATIVES = ("ấy", "đó", "kia", "này", "nọ")

# A1: Đứng 1 mình là Dũng/Stheno, ghép với B thành ngôi thứ 3 (other)
A_AMBIGUOUS_PERSON = ("anh", "em")

# A2: Chỉ khi ghép với B mới thành ngôi thứ 3 (tránh nhầm "con mèo", "con chó")
A_CLASSIFIERS = ("con", "người", "đứa", "đằng")

# A3: Luôn là ngôi thứ 3 (other) dù đứng 1 mình hay ghép với B
# Đã bỏ "nhỏ" để tránh bắt nhầm tính từ ("dự án nhỏ", "chuyện nhỏ")
A_THIRD_PERSON_STANDALONE = (
    "chị", "cô", "chú", "bác", "ông", "bà",
    "bố", "ba", "mẹ", "má", "em gái", "chị gái", "anh trai",
    "bạn", "thằng", "hắn", "nó", "cậu ấy", "cô nàng", "anh chàng",
)

# Danh từ chỉ vật/sự việc ghép với B -> unknown
A_INANIMATE = ("cái", "thứ", "chuyện", "việc", "điều", "món", "trò", "bài")

# Sinh tự động toàn bộ tổ hợp (sắp xếp dài -> ngắn để regex ưu tiên cụm dài trước)
OTHER_COMPOUND_PHRASES: tuple[str, ...] = tuple(
    sorted(
        {
            f"{a} {b}"
            for a in (A_AMBIGUOUS_PERSON + A_CLASSIFIERS + A_THIRD_PERSON_STANDALONE)
            for b in ARRAY_B_DEMONSTRATIVES
        },
        key=len,
        reverse=True,
    )
)

UNKNOWN_COMPOUND_PHRASES: tuple[str, ...] = tuple(
    sorted(
        {f"{a} {b}" for a in A_INANIMATE for b in ARRAY_B_DEMONSTRATIVES},
        key=len,
        reverse=True,
    )
)


def _compile_word_pattern(terms: tuple[str, ...]) -> re.Pattern[str]:
    escaped = "|".join(re.escape(t) for t in terms)
    return re.compile(rf"(?<!\w)(?:{escaped})(?!\w)", re.IGNORECASE)


RE_OTHER_COMPOUND = _compile_word_pattern(OTHER_COMPOUND_PHRASES)
RE_OTHER_STANDALONE = _compile_word_pattern(A_THIRD_PERSON_STANDALONE)
# Tên riêng viết hoa tách riêng (tránh "bảo" đụng động từ "em vừa bảo")
RE_OTHER_PROPER_NAMES = re.compile(r"(?<!\w)(?:Bảo)(?!\w)")
RE_UNKNOWN_COMPOUND = _compile_word_pattern(UNKNOWN_COMPOUND_PHRASES)
RE_USER = _compile_word_pattern(("anh", "dũng", "tôi", "mình", "tao"))
RE_STHENO = _compile_word_pattern(("em", "stheno", "cậu", "mày"))

# Gọt "em" khi chỉ là khung giao tiếp/hỏi trí nhớ, GIỮ NGUYÊN "em thích gì", "em là ai"...
RE_STHENO_FRAMING_DROP_ALL = re.compile(
    r"(?<!\w)(?:cho\s+em\s+hỏi|đố\s+em(?:\s+biết)?|em\s+đoán\s+xem)(?!\w)",
    re.IGNORECASE,
)

RE_STHENO_FRAMING_PRONOUN = re.compile(
    r"(?<!\w)em(?=\s+(?:có\s+)?(?:nhớ|biết|nghĩ|thấy|đoán|xem|giúp|"
    r"đề\s+xuất|gợi\s+ý|tư\s+vấn|góp\s+ý|chọn\s+giúp|"
    r"vừa\s+(?:nói|kể|nhắc|gợi\s+ý|đề\s+xuất|bảo)|ơi)(?!\w))",
    re.IGNORECASE,
)
RE_STHENO_TRAILING_ADDR = re.compile(
    r"(?<!\w)(nhé|nha|nhỉ|hả|không|ạ|nè|ơi)\s+em(?!\w)",
    re.IGNORECASE,
)

# Gọt lời chào / từ cảm thán ở đầu câu (chỉ cắt phần mở đầu, giữ nguyên vế hỏi phía sau)
_GREETING = r"(?:xin\s+)?(?:chào|hello|hi|hey|alo|cảm\s+ơn|thanks|thank\s+you)"
_VOCATIVE = r"(?:anh|em|stheno|dũng)"
_TOD = r"buổi\s+(?:sáng|trưa|chiều|tối)"
_PARTICLE = r"(?:nha|nhé|nhỉ|ơi|ạ)"
_ACK = r"(?:ok|oke|okay|ừ|ừm|ờ|ờm|à|dạ|vâng)"

RE_LEADING_FILLER = re.compile(
    rf"^(?:(?:"
    rf"{_GREETING}(?=$|[\s,!?.~])(?:\s+{_TOD})?(?:\s+{_VOCATIVE}(?=$|[\s,!?.~]))?(?:\s+{_TOD})?(?:\s+{_PARTICLE}(?=$|[\s,!?.~]))*"
    rf"|{_ACK}(?=$|[\s,!?.~])(?:\s+{_PARTICLE}(?=$|[\s,!?.~]))*"
    rf"|{_VOCATIVE}\s+ơi(?=$|[\s,!?.~])"
    rf")[\s,!?.~]*)+",
    re.IGNORECASE,
)

# Gọt từ để hỏi / tiểu từ ở cuối câu (có \s* để gọt chuỗi nhiều từ như "là gì vậy nhé?")
RE_QUESTION_TAILS = re.compile(
    r"(?:\s*(?:\b(?:là\s+gì|gì\s+vậy|gì\s+thế|thế\s+nào|ra\s+sao|như\s+thế\s+nào|vậy|thế|nhé|nha|nhỉ|ạ)\b|[\?!.,~]))+$",
    re.IGNORECASE,
)


def strip_assistant_framing(text: str) -> str:
    """Loại bỏ đại từ 'em' dùng như khung giao tiếp để không kéo lệch sang subject='stheno'."""
    s = RE_STHENO_FRAMING_DROP_ALL.sub(" ", text or "")
    s = RE_STHENO_FRAMING_PRONOUN.sub(" ", s)
    s = RE_STHENO_TRAILING_ADDR.sub(r"\1", s)
    return re.sub(r"\s+", " ", s).strip()


def _split_coref_prefix(text: str) -> tuple[str, str]:
    """Tách '<entity> | <câu gốc>' nếu resolve_coref đã ghép sẵn."""
    prefix, sep, body = (text or "").partition(" | ")
    if sep:
        return prefix.strip(), body.strip()
    return "", (text or "").strip()


def clean_query_for_embedding(text: str) -> str:
    """Gọt lời chào đầu câu, khung giao tiếp 'em nhớ/vừa nói' và từ để hỏi đuôi câu."""
    cleaned = RE_LEADING_FILLER.sub("", (text or "").strip()).strip()
    cleaned = strip_assistant_framing(cleaned)
    cleaned = RE_QUESTION_TAILS.sub("", cleaned).strip()
    return cleaned


def detect_target_subjects(raw_message: str) -> tuple[str, ...]:
    """
    Phân tích chủ thể được nhắc tới trong câu gốc theo thứ tự ưu tiên:
    0. Tách phần prefix '<entity> | ' và loại bỏ 'em' giao tiếp.
    1. Che các cụm ghép A+B ('anh ấy', 'chú kia', 'cái đó'...) trước để tránh bắt nhầm 'anh'/'em'.
    2. Bắt các đại từ đứng độc lập và tên riêng còn lại.
    3. Nếu có prefix coref mà chỉ bắt được 'other' (vd: 'bàn phím | nó có tốt không'),
       mở rộng sang ('user', 'other') để không bỏ sót đồ/thông tin của Dũng.
    """
    prefix, body = _split_coref_prefix(raw_message)
    text = strip_assistant_framing(body)
    if not text:
        return ("user", "other", "stheno", "unknown")

    has_other = False
    has_unknown = False

    # Bước 1: Bắt & xóa tạm các cụm ghép ngôi thứ 3 ("anh ấy", "chị kia", "con đó"...)
    if RE_OTHER_COMPOUND.search(text):
        has_other = True
        text = RE_OTHER_COMPOUND.sub(" ", text)

    # Bước 2: Bắt & xóa tạm các cụm chỉ vật/việc ("cái đó", "chuyện kia"...)
    if RE_UNKNOWN_COMPOUND.search(text):
        has_unknown = True
        text = RE_UNKNOWN_COMPOUND.sub(" ", text)

    # Bước 3: Kiểm tra ngôi thứ 3 đứng một mình ("chị", "bố", "thằng"...) và tên riêng ("Bảo")
    if RE_OTHER_STANDALONE.search(text) or RE_OTHER_PROPER_NAMES.search(text):
        has_other = True

    # Bước 4: Kiểm tra Dũng (user) và Stheno (stheno) trên phần text đã loại bỏ cụm A+B
    has_user = bool(RE_USER.search(text))
    has_stheno = bool(RE_STHENO.search(text))

    subjects: list[str] = []
    if has_user:
        subjects.append("user")
    if has_stheno:
        subjects.append("stheno")
    if has_other:
        subjects.append("other")

    # Nếu có ít nhất 1 chủ thể người cụ thể -> trả về đúng các chủ thể đó
    if subjects:
        # Nếu user nhắc tới bản thân ("bố anh", "bạn anh"), cho phép tìm thêm trong 'other'
        if has_user and "other" not in subjects:
            subjects.append("other")
        # Nếu coref đã gán entity ('bàn phím | nó...') mà chỉ có 'other', tìm thêm 'user'
        if prefix and subjects == ["other"]:
            subjects = ["user", "other"]
        return tuple(subjects)

    # Nếu chỉ xuất hiện "cái đó/kia/ấy" (unknown) hoặc câu không nhắc ai -> tìm toàn bộ
    if has_unknown:
        return ("user", "other", "stheno", "unknown")

    return ("user", "other", "stheno", "unknown")


def get_vec_connection(db_path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    conn.enable_load_extension(True)
    sqlite_vec.load(conn)
    conn.enable_load_extension(False)
    return conn


def _query_bucket(
    conn: sqlite3.Connection,
    query_blob: bytes,
    subjects: tuple[str, ...],
    min_score: float,
    limit: int,
) -> list[dict[str, Any]]:
    if limit <= 0 or not subjects:
        return []

    placeholders = ",".join("?" for _ in subjects)
    sql = f"""
        WITH scored AS MATERIALIZED (
            SELECT
                m.id,
                m.category,
                m.subject,
                m.content,
                m.importance,
                ma.id AS alias_id,
                ma.alias AS matched_alias,
                (1.0 - vec_distance_cosine(ma.embedding, ?)) AS raw_sim
            FROM memory_aliases ma
            JOIN memories m ON m.id = ma.memory_id
            WHERE ma.embedding IS NOT NULL
              AND length(ma.embedding) = ?
              AND m.subject IN ({placeholders})
        ),
        ranked AS (
            SELECT
                id,
                category,
                subject,
                content,
                importance,
                matched_alias,
                raw_sim,
                ROW_NUMBER() OVER (
                    PARTITION BY id
                    ORDER BY raw_sim DESC, alias_id ASC
                ) AS rn
            FROM scored
        )
        SELECT
            id,
            category,
            subject,
            content,
            importance,
            matched_alias,
            ROUND(raw_sim, 4) AS similarity
        FROM ranked
        WHERE rn = 1 AND raw_sim >= ?
        ORDER BY raw_sim DESC
        LIMIT ?
    """
    params = (query_blob, len(query_blob), *subjects, min_score, limit)
    rows = conn.execute(sql, params).fetchall()

    return [
        {
            "id": int(r["id"]),
            "category": r["category"],
            "subject": r["subject"],
            "content": r["content"],
            "importance": int(r["importance"]),
            "similarity": float(r["similarity"]),
            "matched_alias": r["matched_alias"],
        }
        for r in rows
    ]


def _attach_rerank_docs(
    conn: sqlite3.Connection,
    results: list[dict[str, Any]],
) -> None:
    """Ghép động '{content} | {alias_1}, {alias_2}, ...' cho các ứng viên Top-K đưa sang Reranker."""
    if not results:
        return

    mem_ids = list(dict.fromkeys(r["id"] for r in results))
    placeholders = ",".join("?" for _ in mem_ids)
    rows = conn.execute(
        f"""
        SELECT memory_id, alias
        FROM memory_aliases
        WHERE alias IS NOT NULL
          AND TRIM(alias) != ''
          AND memory_id IN ({placeholders})
        ORDER BY memory_id ASC, id ASC
        """,
        mem_ids,
    ).fetchall()

    aliases_by_mem: dict[int, list[str]] = {}
    for row in rows:
        mid = int(row["memory_id"])
        alias = str(row["alias"]).strip()
        if alias:
            aliases_by_mem.setdefault(mid, []).append(alias)

    for item in results:
        dedup_aliases = list(dict.fromkeys(aliases_by_mem.get(item["id"], [])))
        item["aliases"] = dedup_aliases
        item["rerank_doc"] = (
            f"{item['content']} | {', '.join(dedup_aliases)}"
            if dedup_aliases
            else item["content"]
        )


def search_memories(
    user_message: str,
    db_path: Path = DEFAULT_DB_PATH,
    conversation_id: Optional[int] = None,
    prev_user_turns: int = 0,  # EntityTracker đã xử lý ngữ cảnh đa lượt
    user_top_k: int = 10,
    stheno_top_k: int = 4,
    min_score: float = 0.50,
    model_name: str = MODEL_NAME,  # giữ lại tham số để tương thích caller cũ (memory_aliases không lọc model_name)
    embedder: Optional[HorizonQueryEmbedder] = None,
) -> dict[str, Any]:
    """
    Tầng lọc thô (Coarse Retrieval) bằng Vector Search trên bảng memory_aliases:
    Bóc các ứng viên vượt ngưỡng min_score (lấy điểm cao nhất theo từng memory_id),
    đồng thời gắn sẵn trường 'rerank_doc' để chuyển sang MemoryRetriever chấm điểm chéo.
    """
    del model_name  # không sử dụng khi đọc từ memory_aliases
    raw_message = (user_message or "").strip()
    if not raw_message:
        return {"query_text": "", "target_subjects": [], "min_score": 0.0, "results": []}

    target_subjects = detect_target_subjects(raw_message)
    prefix, body = _split_coref_prefix(raw_message)
    cleaned_body = clean_query_for_embedding(body)

    if prefix and cleaned_body:
        cleaned_for_embed = f"{prefix} | {cleaned_body}"
    elif prefix:
        cleaned_for_embed = prefix
    else:
        cleaned_for_embed = cleaned_body

    # Nếu câu chỉ toàn lời chào/từ đệm (ví dụ: "chào em nhé"), trả về rỗng ngay
    if not cleaned_for_embed:
        return {
            "query_text": "",
            "target_subjects": list(target_subjects),
            "min_score": 0.0,
            "results": [],
        }

    active_embedder = embedder or HorizonQueryEmbedder.get_instance()
    try:
        query_vec, query_text = active_embedder.embed_message(
            user_message=cleaned_for_embed,
            db_path=db_path,
            conversation_id=conversation_id,
            prev_user_turns=prev_user_turns,
            map_pronouns=True,
            return_query_text=True,
        )
    except ValueError:
        return {
            "query_text": "",
            "target_subjects": list(target_subjects),
            "min_score": 0.0,
            "results": [],
        }

    query_blob = np.ascontiguousarray(query_vec, dtype="<f4").tobytes()

    results: list[dict[str, Any]] = []
    with get_vec_connection(db_path) as conn:
        non_stheno_subjs = tuple(s for s in target_subjects if s != "stheno")
        if non_stheno_subjs:
            results.extend(
                _query_bucket(conn, query_blob, non_stheno_subjs, min_score, user_top_k)
            )

        if "stheno" in target_subjects:
            results.extend(
                _query_bucket(conn, query_blob, ("stheno",), min_score, stheno_top_k)
            )

        _attach_rerank_docs(conn, results)

    # Sắp xếp giảm dần theo similarity, không cắt score_gap để giữ đủ ứng viên cho reranker
    results.sort(key=lambda x: x["similarity"], reverse=True)

    return {
        "query_text": query_text,
        "target_subjects": list(target_subjects),
        "min_score": min_score,
        "results": results,
    }


def format_memories_for_llm(memories: list[dict[str, Any]]) -> str:
    if not memories:
        return ""

    user_lines = [f"- {m['content']}" for m in memories if m["subject"] != "stheno"]
    stheno_lines = [f"- {m['content']}" for m in memories if m["subject"] == "stheno"]

    sections = []
    if user_lines:
        sections.append("[Thông tin về anh Dũng & người xung quanh]\n" + "\n".join(user_lines))
    if stheno_lines:
        sections.append("[Tính cách & sở thích của Stheno]\n" + "\n".join(stheno_lines))

    return "\n\n".join(sections)


if __name__ == "__main__":
    embedder = HorizonQueryEmbedder.get_instance()
    while True:
        try:
            msg = input("\nNhập câu hỏi (exit để thoát): ").strip()
        except (KeyboardInterrupt, EOFError):
            break
        if not msg or msg.lower() == "exit":
            break

        out = search_memories(user_message=msg, embedder=embedder)
        print(f"Query thực tế : {out['query_text']}")
        print(f"Target subject: {out['target_subjects']} | Min score: {out['min_score']}")
        if not out["results"]:
            print("-> Không có memory nào vượt ngưỡng.")
            continue
        for idx, item in enumerate(out["results"], start=1):
            alias_info = f" | alias='{item['matched_alias']}'" if item["matched_alias"] else ""
            print(
                f"  #{idx} [{item['similarity']:.4f}] ({item['subject']}) "
                f"ID={item['id']}{alias_info}: {item['content']}"
            )
            print(f"       rerank_doc: {item['rerank_doc']}")