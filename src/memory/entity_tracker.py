from __future__ import annotations

import re
from dataclasses import asdict, dataclass, replace
from typing import Iterable

# Đại từ ngôi 1/2/3 & từ chỉ định: KHÔNG BAO GIỜ được lưu làm entity trong Tracker
PRONOUN_STOPWORDS: set[str] = {
    # Ngôi 1
    "tớ", "mình", "tôi", "tao", "tui", "tụi mình", "bọn mình", "tụi tớ", "chúng ta", "chúng mình",
    "em", "anh", "chị",
    # Ngôi 2
    "bạn", "cậu", "mày", "mi", "ngươi", "bạn ơi", "đằng ấy", "bác",
    # Ngôi 3 / đại từ quy chiếu (để Coreference xử lý, không phải entity mới)
    "nó", "hắn", "ả", "y", "chúng nó", "bọn nó", "họ", "người ta",
    "ảnh", "bả", "ổng", "cổ", "cậu ấy", "bạn ấy", "anh ấy", "chị ấy", "em ấy",
    "người đó", "người này", "người kia", "người ấy",
    "thằng đó", "thằng này", "thằng kia", "đứa đó", "đứa này", "đứa kia",
    "con đó", "con này", "con kia",
    "cái đó", "cái này", "cái kia", "thứ đó", "thứ này", "thứ kia",
    "chuyện đó", "chuyện này", "vụ đó", "vụ này", "vụ kia",
    "chỗ đó", "chỗ này", "chỗ kia", "nơi đó", "nơi này", "bên đó",
    "chiếc đó", "chiếc này", "chiếc kia",
    "này", "đó", "kia", "ấy", "đây",
}

# Người tham gia trực tiếp cuộc trò chuyện: không đẩy vào EntityTracker để tránh giải sai "thằng đó" -> "Dũng"
SELF_PARTICIPANTS: set[str] = {
    "dũng",
    "nguyễn trần xuân dũng",
    "stheno",
}

# Quan hệ gia đình: mặc định GIỮ LẠI trong Tracker để lượt sau giải "bả/ổng/bà ấy"
KINSHIP_TERMS: set[str] = {
    "mẹ", "má", "bố", "ba", "cha", "ngoại", "nội",
    "ông ngoại", "bà ngoại", "ông nội", "bà nội",
    "chị gái", "em gái", "anh trai", "em trai",
}

# Từ kỹ thuật/đơn vị & danh từ chung dễ bị GLiNER bắt nhầm thành entity
GENERIC_NON_ENTITY_TERMS: set[str] = {
    "fps", "ping", "ok", "bug", "code", "ui", "ux", "api", "url", "id",
    "ms", "hz", "ghz", "mhz", "gb", "tb", "mb", "kb", "km/h",
    "game", "chơi", "trò chơi", "nhớ ram", "bộ nhớ ram", "bộ nhớ",
    "màn hình", "máy tính", "hãng sản xuất", "vi xử lý", "bộ vi xử lý",
    "bộ xử lý", "đồ họa", "phần cứng", "phần mềm", "ứng dụng",
    "công nghệ", "hệ thống",
}

# Tiền tố xưng hô/lượng từ cần cắt bỏ ở đầu span (phân theo nhóm nhãn để tránh cắt nhầm địa danh)
PREFIX_BY_LABEL: dict[str, re.Pattern[str]] = {
    "person": re.compile(
        r"^(?:anh|chị|em|chú|bác|cô|dì|ông|bà|thằng|con|bạn|bé|đứa|cậu|tên)\s+",
        re.IGNORECASE | re.UNICODE,
    ),
    "dish": re.compile(
        r"^(?:tô|bát|chén|dĩa|đĩa|phần|suất|ổ|miếng|hộp|gói|bịch|cái|chiếc|món)\s+",
        re.IGNORECASE | re.UNICODE,
    ),
    "drink": re.compile(
        r"^(?:ly|cốc|tách|chai|lon|bình|ca|phần|suất)\s+",
        re.IGNORECASE | re.UNICODE,
    ),
    "device": re.compile(
        r"^(?:con|chiếc|cái|cây|máy|em|bộ|mẫu)\s+",
        re.IGNORECASE | re.UNICODE,
    ),
    "hardware": re.compile(
        r"^(?:con|chiếc|cái|thanh|cây|ổ|cặp|bộ(?!\s+(?:nhớ|vi\s+xử|xử\s+lý))|tản|chip|card)\s+",
        re.IGNORECASE | re.UNICODE,
    ),
    "vehicle": re.compile(
        r"^(?:con|chiếc|cái|xe|em)\s+",
        re.IGNORECASE | re.UNICODE,
    ),
    "software": re.compile(
        r"^(?:con|cái|app|tool|bản|mod)\s+",
        re.IGNORECASE | re.UNICODE,
    ),
    "game": re.compile(
        r"^(?:con|tựa|trò\s+chơi|trò(?!\s+chơi\b)|game)\s+",
        re.IGNORECASE | re.UNICODE,
    ),
}
PREFIX_EXCEPTIONS: set[str] = {
    "anh quốc", "cô tô", "ông địa", "bà rịa", "con dao", "máy tính",
    "trò chơi", "bộ nhớ", "bộ nhớ ram", "bộ vi xử lý", "bộ xử lý",
}

# Regex tổng quát cho thông số phần cứng & hệ điều hành (không phụ thuộc model cụ thể của riêng user)
REGEX_RULES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"(?<!\w)(?:RTX|GTX)\s*\d{3,4}(?:\s*(?:Ti|Super|M))?(?!\w)", re.IGNORECASE), "hardware"),
    (re.compile(r"(?<!\w)RX\s*\d{3,4}(?:\s*(?:XT|XTX|GRE))?(?!\w)", re.IGNORECASE), "hardware"),
    (re.compile(r"(?<!\w)(?:Core\s+)?i[3579][-\s]\d{4,5}[A-Z]{0,2}(?!\w)", re.IGNORECASE), "hardware"),
    (re.compile(r"(?<!\w)Ryzen\s+[3579]\s+\d{4}[A-Z0-9]*(?!\w)", re.IGNORECASE), "hardware"),
    (re.compile(r"(?<!\w)DDR[345](?:[-\s]\d{3,5}\s?(?:MHz|MT/s))?(?!\w)", re.IGNORECASE), "hardware"),
    (re.compile(r"(?<!\w)Windows\s+(?:10|11|8\.1|8|7|XP)(?!\w)", re.IGNORECASE), "software"),
    (re.compile(r"(?<!\w)(?:macOS|Ubuntu|Android|iOS)(?:\s+\d+(?:\.\d+)*)?(?!\w)", re.IGNORECASE), "software"),
]

# Tự nối hậu tố version ngay sau tên game/software (vd: "Minecraft" + " 1.21.11" -> "Minecraft 1.21.11")
VERSION_EXTENDABLE_LABELS: set[str] = {"game", "software", "device", "programming language"}
TRAILING_VERSION_RE = re.compile(r"^\s+v?\d+(?:\.\d+)+\b")

# Bảng Alias cố định cho thực thể quen thuộc trong hệ sinh thái Stheno (chỉnh sửa thoải mái)
DEFAULT_ALIAS_MAP: dict[str, str] = {
    # Nhân vật / người quen
    "Dũng": "person",
    "Nguyễn Trần Xuân Dũng": "person",
    "Stheno": "person",
    "Gia Bảo": "person",
    "Lily": "person",
    # Thiết bị / xe cá nhân
    "MSI Katana 15": "device",
    "Dell Vostro 3478": "device",
    "iPhone 13": "device",
    "iPhone XS Max": "device",
    "Vespa 150": "vehicle",
    # Stack công cụ / mod thường nhắc
    "Spring Boot": "software",
    "Ollama": "software",
    "SQLite FTS5": "software",
    "VTube Studio": "software",
    "Tauri": "software",
    "Live2D": "software",
    "IterationT": "software",
    "Iris": "software",
    "GitHub": "software",
    # Game quen
    "Minecraft": "game",
    "Wuthering Waves": "game",
    "World of Tanks Blitz": "game",
}

# Ánh xạ nhãn chi tiết -> nhóm thô phục vụ giải đại từ tiếng Việt trong EntityTracker
COARSE_TYPE_MAP: dict[str, str] = {
    "person": "PERSON",
    "character": "PERSON",
    "device": "THING",
    "hardware": "THING",
    "software": "THING",
    "game": "THING",
    "algorithm": "THING",
    "programming language": "THING",
    "dish": "THING",
    "drink": "THING",
    "movie": "THING",
    "youtube channel": "THING",
    "vehicle": "VEHICLE",
    "place": "PLACE",
    "location": "PLACE",
    "organization": "ORG",
}

VENUE_HINTS_RE = re.compile(
    r"(?:cine|rạp|coop|quán|cà phê|trường|đại học|chợ|bệnh viện|sân bay|cửa hàng|shop|studio|mall)",
    re.IGNORECASE | re.UNICODE,
)

SOURCE_PRIORITY: dict[str, int] = {"alias": 3, "regex": 2, "gliner": 1}

# Luật nhận diện đại từ quy chiếu -> nhóm coarse_type cần tìm trong EntityTracker
COREF_RULES: list[tuple[re.Pattern[str], tuple[tuple[str, ...], ...]]] = [
    (
        re.compile(r"(?<!\w)(?:thằng này|thằng đó|thằng kia|đứa này|đứa đó|ảnh|cậu ấy|bạn ấy|anh ấy|chị ấy|em ấy|bả|bà ấy|ổng|ông ấy|cổ|người đó|người ấy)(?!\w)", re.IGNORECASE | re.UNICODE),
        (("PERSON",),),
    ),
    (
        re.compile(r"(?<!\w)(?:chỗ đó|chỗ này|chỗ kia|nơi đó|nơi này|quán đó|rạp đó|bên đó)(?!\w)", re.IGNORECASE | re.UNICODE),
        (("PLACE", "ORG_VENUE"),),
    ),
    (
        re.compile(r"(?<!\w)(?:chiếc đó|chiếc này|con xe đó)(?!\w)", re.IGNORECASE | re.UNICODE),
        (("VEHICLE",), ("THING",)),
    ),
    # Bắt câu hỏi hồi chỉ / lựa chọn ("thứ em vừa nói", "một trong hai", "trong 2 cái"...)
    (
        re.compile(
            r"(?<!\w)(?:(?:thứ|cái|con|món)\s+(?:em|mày|bạn|cậu|anh|chị)\s+vừa\s+(?:nói|kể|nhắc|gợi\s+ý|đề\s+xuất|bảo)|"
            r"một\s+trong\s+(?:hai|2)|trong\s+(?:hai|2)\s+(?:cái|con|món|thứ|dòng)|"
            r"(?:hai|2)\s+(?:cái|con|món|thứ)\s+(?:đó|này|kia|ấy))(?!\w)",
            re.IGNORECASE | re.UNICODE,
        ),
        (("THING", "VEHICLE", "ORG", "PLACE"),),
    ),
    (
        re.compile(r"(?<!\w)(?:cái đó|cái này|cái kia|thứ đó|thứ này|con đó|con này|con kia|nó)(?!\w)", re.IGNORECASE | re.UNICODE),
        (("THING", "VEHICLE", "ORG", "PLACE"), ("PERSON",)),
    ),
]


def to_coarse_type(label: str) -> str:
    return COARSE_TYPE_MAP.get(label.lower().strip(), "OTHER")


def _trim_edges(raw_text: str, start: int, end: int) -> tuple[int, int]:
    sub = raw_text[start:end]
    l_trim = len(sub) - len(sub.lstrip(" \t\n.,;:!?\"'()[]{}"))
    r_trim = len(sub) - len(sub.rstrip(" \t\n.,;:!?\"'()[]{}"))
    new_start = start + l_trim
    new_end = end - r_trim
    return new_start, max(new_start, new_end)


def _trim_prefix(raw_text: str, start: int, end: int, label: str) -> tuple[int, int]:
    span_text = raw_text[start:end]
    if span_text.lower() in PREFIX_EXCEPTIONS:
        return start, end
    pat = PREFIX_BY_LABEL.get(label.lower())
    if not pat:
        return start, end
    m = pat.match(span_text)
    if not m:
        return start, end
    remaining = span_text[m.end():].strip()
    if not remaining:
        return start, end
    return _trim_edges(raw_text, start + m.end(), end)


def _extend_version(raw_text: str, start: int, end: int, label: str) -> int:
    if label.lower() not in VERSION_EXTENDABLE_LABELS:
        return end
    m = TRAILING_VERSION_RE.match(raw_text[end:])
    if m:
        return end + m.end()
    return end


def _is_blocked(text: str, filter_kinship: bool) -> bool:
    low = text.lower().strip()
    if not low or low in PRONOUN_STOPWORDS or low in GENERIC_NON_ENTITY_TERMS:
        return True
    if filter_kinship and low in KINSHIP_TERMS:
        return True
    return False


def _resolve_overlaps(candidates: list[dict]) -> list[dict]:
    ranked = sorted(
        candidates,
        key=lambda c: (SOURCE_PRIORITY.get(c["source"], 0), c["end"] - c["start"], c["score"]),
        reverse=True,
    )
    accepted: list[dict] = []
    for cand in ranked:
        if any(cand["start"] < a["end"] and cand["end"] > a["start"] for a in accepted):
            continue
        accepted.append(cand)
    accepted.sort(key=lambda c: c["start"])
    return accepted


def postprocess_entities(
    raw_text: str,
    gliner_preds: Iterable[dict],
    alias_map: dict[str, str] | None = None,
    use_regex: bool = True,
    filter_kinship: bool = False,
    extend_version: bool = True,
) -> list[dict]:
    candidates: list[dict] = []

    # 1. Hậu xử lý đầu ra của GLiNER
    for p in gliner_preds:
        start, end = _trim_edges(raw_text, p["start"], p["end"])
        label = p["label"].lower().strip()
        # Chặn đại từ & danh từ chung TRƯỚC khi cắt tiền tố (tránh "thằng này" -> "này", "trò chơi" -> "chơi")
        if end <= start or _is_blocked(raw_text[start:end], filter_kinship):
            continue
        start, end = _trim_prefix(raw_text, start, end, label)
        if extend_version:
            end = _extend_version(raw_text, start, end, label)
        text = raw_text[start:end]
        # Kiểm tra lại SAU khi cắt
        if end <= start or _is_blocked(text, filter_kinship):
            continue
        candidates.append({
            "text": text,
            "label": label,
            "coarse_type": to_coarse_type(label),
            "start": start,
            "end": end,
            "score": float(p.get("score", 0.0)),
            "source": "gliner",
        })

    # 2. Regex thông số kỹ thuật / hệ điều hành
    if use_regex:
        for pat, label in REGEX_RULES:
            for m in pat.finditer(raw_text):
                start, end = _trim_edges(raw_text, m.start(), m.end())
                candidates.append({
                    "text": raw_text[start:end],
                    "label": label,
                    "coarse_type": to_coarse_type(label),
                    "start": start,
                    "end": end,
                    "score": 1.0,
                    "source": "regex",
                })

    # 3. Bảng Alias cố định (khớp từ dài trước, có ranh giới từ Unicode)
    if alias_map:
        for term, label in sorted(alias_map.items(), key=lambda kv: len(kv[0]), reverse=True):
            pat = re.compile(rf"(?<!\w){re.escape(term)}(?!\w)", re.IGNORECASE | re.UNICODE)
            for m in pat.finditer(raw_text):
                start, end = m.start(), m.end()
                if extend_version:
                    end = _extend_version(raw_text, start, end, label)
                candidates.append({
                    "text": raw_text[start:end],
                    "label": label.lower().strip(),
                    "coarse_type": to_coarse_type(label),
                    "start": start,
                    "end": end,
                    "score": 1.0,
                    "source": "alias",
                })

    return _resolve_overlaps(candidates)


@dataclass
class TrackedEntity:
    text: str
    label: str
    coarse_type: str
    by: str
    turn: int
    source: str
    score: float


class EntityTracker:
    def __init__(self, max_entities: int = 12):
        self.max_entities = max_entities
        self.entities: list[TrackedEntity] = []

    def update(self, new_entities: list[dict], speaker: str, turn_id: int) -> None:
        if not new_entities:
            return
        # Khử trùng ngay trong batch new_entities (tránh 'C++', 'C++', 'C++' -> 'C++ C++')
        deduped: list[dict] = []
        seen: set[str] = set()
        for e in new_entities:
            key = e["text"].lower().strip()
            if not key or key in seen:
                continue
            seen.add(key)
            deduped.append(e)
        if not deduped:
            return

        kept = [e for e in self.entities if e.text.lower().strip() not in seen]
        for e in deduped:
            kept.append(
                TrackedEntity(
                    text=e["text"],
                    label=e["label"],
                    coarse_type=e["coarse_type"],
                    by=speaker,
                    turn=turn_id,
                    source=e["source"],
                    score=e["score"],
                )
            )
        self.entities = kept[-self.max_entities:]

    def bump(self, matched: list[TrackedEntity], turn_id: int) -> None:
        """Đẩy entity vừa được quy chiếu lên cuối (mới nhất) mà không mutate bản cũ trong coref_res."""
        if not matched:
            return
        unique_matched: list[TrackedEntity] = []
        seen: set[str] = set()
        for m in matched:
            key = m.text.lower().strip()
            if not key or key in seen:
                continue
            seen.add(key)
            unique_matched.append(m)

        rest = [e for e in self.entities if e.text.lower().strip() not in seen]
        for m in unique_matched:
            rest.append(replace(m, turn=turn_id))
        self.entities = rest[-self.max_entities:]

    def find_recent(self, target_tiers: tuple[tuple[str, ...], ...], limit: int = 2) -> list[TrackedEntity]:
        for tier in target_tiers:
            allowed = set(tier)
            matches = [
                e for e in reversed(self.entities)
                if e.coarse_type in allowed
                or ("ORG_VENUE" in allowed and e.coarse_type == "ORG" and VENUE_HINTS_RE.search(e.text))
            ]
            if matches:
                latest_turn = matches[0].turn
                same_turn = [m for m in matches if m.turn == latest_turn]
                return same_turn[:limit]
        return []

    def to_dict(self) -> dict:
        return {"entities": [asdict(e) for e in self.entities]}

    @classmethod
    def from_dict(cls, data: dict, max_entities: int = 12) -> "EntityTracker":
        tracker = cls(max_entities=max_entities)
        tracker.entities = [TrackedEntity(**item) for item in data.get("entities", [])]
        return tracker


def _build_natural_rerank_query(
    text: str,
    matched_pronoun: str | None,
    found: list[TrackedEntity],
) -> str:
    """Chuyển câu có đại từ quy chiếu thành câu tiếng Việt tự nhiên cho Reranker bản old (không dùng ' | ')."""
    if not found:
        return text

    entity_str = " và ".join(e.text for e in found)
    if matched_pronoun:
        pat = re.compile(rf"(?<!\w){re.escape(matched_pronoun)}(?!\w)", re.IGNORECASE | re.UNICODE)
        replaced, count = pat.subn(entity_str, text, count=1)
        if count > 0:
            return re.sub(r"\s+", " ", replaced).strip()

    return f"{text.rstrip('.?! ')} (liên quan đến {entity_str})"


def resolve_coref(text: str, tracker: EntityTracker, max_entities: int = 2) -> dict:
    """
    Đọc Tracker CŨ (trước khi update turn hiện tại) để giải các câu chứa đại từ mồ côi.
    Trả về đồng thời:
      - q_raw: câu gốc sạch
      - q_resolved: '<entity> | <câu gốc>' cho Vector Search (khớp _split_coref_prefix)
      - q_rerank: câu tự nhiên đã thay đại từ cho Reranker bản old (không dùng ' | ')
    """
    triggered_tiers: tuple[tuple[str, ...], ...] | None = None
    matched_pronoun: str | None = None

    for pat, tiers in COREF_RULES:
        m = pat.search(text)
        if m:
            matched_pronoun = m.group(0)
            triggered_tiers = tiers
            break

    if not triggered_tiers:
        return {
            "needs_context": False,
            "pronoun": None,
            "matched_entities": [],
            "q_raw": text,
            "q_resolved": text,
            "q_rerank": text,
        }

    found = tracker.find_recent(triggered_tiers, limit=max_entities)
    if not found:
        return {
            "needs_context": True,
            "pronoun": matched_pronoun,
            "matched_entities": [],
            "q_raw": text,
            "q_resolved": text,
            "q_rerank": text,
        }

    prefix = " ".join(e.text for e in found)
    return {
        "needs_context": True,
        "pronoun": matched_pronoun,
        "matched_entities": found,
        "q_raw": text,
        "q_resolved": f"{prefix} | {text}",
        "q_rerank": _build_natural_rerank_query(text, matched_pronoun, found),
    }