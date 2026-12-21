from __future__ import annotations

import re
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Optional

import numpy as np
import onnxruntime as ort
from transformers import AutoTokenizer

PROJECT_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_DB_PATH = PROJECT_ROOT / "data" / "stheno.db"
DEFAULT_MODEL_DIR = PROJECT_ROOT / "models" / "horizon-small"
DEFAULT_MODEL_PATH = DEFAULT_MODEL_DIR / "onnx" / "model_quantized.onnx"

MAX_LENGTH = 256
DEFAULT_INTRA_OP_THREADS = 2

_GREETING = r"(?:xin\s+)?(?:chào|hello|hi|hey|alo|cảm\s+ơn|thanks|thank\s+you)"
_VOCATIVE = r"(?:anh|em|stheno|dũng)"
_TOD = r"buổi\s+(?:sáng|trưa|chiều|tối)"
_PARTICLE = r"(?:nha|nhé|nhỉ|ơi|ạ)"
_ACK = r"(?:ok|oke|okay|ừ|ừm|ờ|ờm|à|dạ|vâng)"

_FRAMING_LEAD = r"(?:cho\s+em\s+hỏi|đố\s+em(?:\s+biết)?|em\s+đoán\s+xem)"

# Gọt lời chào / từ cảm thán ở đầu câu (không nuốt đại từ chủ ngữ theo sau ok/ừ/dạ)
RE_LEADING_FILLER = re.compile(
    rf"^(?:(?:"
    rf"{_GREETING}(?=$|[\s,!?.~])(?:\s+{_TOD})?(?:\s+{_VOCATIVE}(?=$|[\s,!?.~]))?(?:\s+{_TOD})?(?:\s+{_PARTICLE}(?=$|[\s,!?.~]))*"
    rf"|{_ACK}(?=$|[\s,!?.~])(?:\s+{_PARTICLE}(?=$|[\s,!?.~]))*"
    rf"|{_VOCATIVE}\s+ơi(?=$|[\s,!?.~])"
    rf"|{_FRAMING_LEAD}(?=$|[\s,!?.~])(?:\s+{_PARTICLE}(?=$|[\s,!?.~]))*"
    rf")[\s,!?.~]*)+",
    re.IGNORECASE,
)

# Gọt từ để hỏi / tiểu từ ở cuối câu (chỉ dùng cho Vector Search khi trim_noise=True)
RE_TRAILING_QUESTION = re.compile(
    r"(?:\s*(?:\b(?:là\s+gì|gì\s+vậy|gì\s+thế|thế\s+nào|ra\s+sao|như\s+thế\s+nào|gì|nào|không|chưa|đâu|vậy|thế|nhé|nha|nhỉ|ạ)\b|[\?!.,~]))+$",
    re.IGNORECASE,
)

# Động từ nhận thức / cảm xúc / hành động thường kéo theo đại từ phản thân "mình"
_REFLEXIVE_VERBS = (
    r"(?:có\s+|đã\s+|từng\s+|hay\s+|vẫn\s+|đang\s+|sẽ\s+)?"
    r"(?:nhớ|quên|biết|nghĩ|thấy|thích|ghét|muốn|cần|kể|nói|bảo|làm|chơi|ăn|uống|mua|dùng)"
)

# 1. "em có nhớ mình..." / "stheno thích mình..." -> "Stheno <động từ> Stheno"
RE_REFLEXIVE_STHENO = re.compile(
    rf"(?<!\w)(?:em|stheno)\s+({_REFLEXIVE_VERBS})\s+mình(?!\w)",
    re.IGNORECASE,
)

# 2. "anh quên mình..." / "dũng nghĩ mình..." -> "Dũng <động từ> Dũng"
RE_REFLEXIVE_USER = re.compile(
    rf"(?<!\w)(?:anh|dũng|tôi|tao)\s+({_REFLEXIVE_VERBS})\s+mình(?!\w)",
    re.IGNORECASE,
)

# 3. Đại từ ngôi 1 chỉ Dũng (loại trừ "tiếng Anh", "anh trai", "một mình", "chúng mình"...)
RE_PRONOUN_USER = re.compile(
    r"(?<!\w)(?:"
    r"(?<!\btiếng\s)(?<!\bmôn\s)(?<!\bnước\s)(?<!\bngười\s)(?<!\bchữ\s)(?<!\bông\s)(?<!\bthằng\s)(?<!\bbác\s)"
    r"anh(?!\s+(?:ấy|đó|kia|này|nọ|ta|trai|họ|rể|cả|chàng|bạn)\b)"
    r"|(?<!\bmột\s)(?<!\btự\s)(?<!\bchính\s)(?<!\bchúng\s)(?<!\btụi\s)(?<!\bbọn\s)mình"
    r"|tôi|tao"
    r")(?!\w)",
    re.IGNORECASE,
)

# 4. Đại từ ngôi 2 chỉ Stheno (loại trừ "em gái", "cậu bé", "chân mày"...)
RE_PRONOUN_STHENO = re.compile(
    r"(?<!\w)(?:"
    r"em(?!\s+(?:ấy|đó|kia|này|nọ|ta|gái|trai|họ|út|bé|nhỏ|dâu|rể)\b)"
    r"|cậu(?!\s+(?:ấy|đó|kia|này|nọ|ta|bé|chủ|mợ|ruột|họ)\b)"
    r"|(?<!\bchân\s)(?<!\blông\s)mày(?!\s+râu\b)"
    r")(?!\w)",
    re.IGNORECASE,
)

# Dấu hiệu câu cần nối thêm lượt user liền trước khi chưa qua resolve_coref
RE_NEEDS_CONTEXT = re.compile(
    r"(?<!\w)(?:"
    r"nó|họ|đó|đấy|kia|ấy"
    r"|(?:cái|món|con|phần|chỗ|việc|chuyện|người|bộ|thứ|lúc)\s+(?:đó|đấy|này|kia|ấy)"
    r"|thế\s+còn|còn\s+nữa|còn\s+gì\s+nữa|rồi\s+sao|sao\s+thế|tại\s+sao\s+vậy|vậy\s+thì"
    r")(?!\w)",
    re.IGNORECASE,
)


class HorizonQueryEmbedder:
    """
    Service encode tin nhắn user sang vector float32 (L2-normalized)
    bằng chính model Horizon ONNX đang chạy trong dự án Stheno.
    """

    _instance: Optional[HorizonQueryEmbedder] = None

    def __init__(
        self,
        model_dir: Path = DEFAULT_MODEL_DIR,
        model_path: Path = DEFAULT_MODEL_PATH,
        max_length: int = MAX_LENGTH,
        intra_op_threads: int = DEFAULT_INTRA_OP_THREADS,
    ) -> None:
        if not model_dir.is_dir():
            raise FileNotFoundError(f"Không tìm thấy model directory: {model_dir}")
        if not model_path.is_file():
            raise FileNotFoundError(f"Không tìm thấy ONNX model: {model_path}")

        self.tokenizer = AutoTokenizer.from_pretrained(
            str(model_dir),
            local_files_only=True,
        )

        options = ort.SessionOptions()
        options.intra_op_num_threads = intra_op_threads
        options.inter_op_num_threads = 1
        options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

        self.session = ort.InferenceSession(
            str(model_path),
            sess_options=options,
            providers=["CPUExecutionProvider"],
        )

        self.input_names = [item.name for item in self.session.get_inputs()]
        self.output_names = [item.name for item in self.session.get_outputs()]
        if "sentence_embedding" not in self.output_names:
            raise RuntimeError(
                f"ONNX output 'sentence_embedding' không tồn tại. Outputs: {self.output_names}"
            )

        self.max_length = max_length

    @classmethod
    def get_instance(
        cls,
        model_dir: Path = DEFAULT_MODEL_DIR,
        model_path: Path = DEFAULT_MODEL_PATH,
    ) -> HorizonQueryEmbedder:
        if cls._instance is None:
            cls._instance = cls(model_dir=model_dir, model_path=model_path)
        return cls._instance

    @staticmethod
    def _collapse_spaces(text: str) -> str:
        return re.sub(r"\s+", " ", (text or "")).strip()

    @classmethod
    def strip_leading_filler(cls, text: str) -> str:
        """Chỉ gọt lời chào / từ đệm đầu câu; giữ nguyên từ để hỏi và mệnh đề chính."""
        normalized = cls._collapse_spaces(text)
        if not normalized:
            return ""
        return RE_LEADING_FILLER.sub("", normalized).strip()

    @classmethod
    def clean_text(cls, text: str) -> str:
        """Gọt bỏ lời chào đầu câu và từ để hỏi dư thừa ở cuối câu (dùng cho Vector Search)."""
        cleaned = cls.strip_leading_filler(text)
        cleaned = RE_TRAILING_QUESTION.sub("", cleaned).strip()
        return cleaned

    @classmethod
    def normalize_pronouns(cls, text: str) -> str:
        """
        Chuẩn hóa đại từ sang 'Dũng' / 'Stheno':
        - Ưu tiên bắt đại từ phản thân ('em có nhớ mình...' -> 'Stheno có nhớ Stheno...').
        - Sau đó map các đại từ đứng độc lập còn lại (bỏ qua 'tiếng Anh', 'em gái', 'một mình'...).
        """
        normalized = cls._collapse_spaces(text)
        normalized = RE_REFLEXIVE_STHENO.sub(r"Stheno \1 Stheno", normalized)
        normalized = RE_REFLEXIVE_USER.sub(r"Dũng \1 Dũng", normalized)
        normalized = RE_PRONOUN_USER.sub("Dũng", normalized)
        normalized = RE_PRONOUN_STHENO.sub("Stheno", normalized)
        return normalized

    @classmethod
    def normalize_single_query(
        cls,
        user_message: str,
        trim_noise: bool = False,
        map_pronouns: bool = True,
        strip_filler: bool = True,
    ) -> str:
        """
        Chuẩn bị câu hỏi đơn cho Cross-Encoder AITeamVN/Vietnamese_Reranker (bản old):
        - Mặc định map đại từ sang 'Dũng' / 'Stheno'.
        - Mặc định giữ nguyên từ để hỏi (trim_noise=False), chỉ gọt lời chào/từ đệm đầu câu.
        """
        text = cls._collapse_spaces(user_message)
        if not text:
            return ""
        if trim_noise:
            text = cls.clean_text(text)
        elif strip_filler:
            text = cls.strip_leading_filler(text)
        if not text:
            return ""
        if map_pronouns:
            text = cls.normalize_pronouns(text)
        return text

    @classmethod
    def _fetch_prev_user_messages(
        cls,
        db_path: Path,
        conversation_id: int,
        raw_current_for_dedup: str,
        prev_user_turns: int,
        table_name: str = "messages",
    ) -> list[str]:
        with closing(sqlite3.connect(str(db_path))) as conn:
            rows = conn.execute(
                f"""
                SELECT content
                FROM {table_name}
                WHERE conversation_id = ? AND role = 'user'
                ORDER BY id DESC
                LIMIT ?
                """,
                (conversation_id, prev_user_turns + 1),
            ).fetchall()

        history_msgs = [
            cls._collapse_spaces(r[0])
            for r in reversed(rows)
            if r[0] and r[0].strip()
        ]
        norm_raw = cls._collapse_spaces(raw_current_for_dedup)
        # Tránh lặp nếu tin nhắn hiện tại đã được lưu vào DB trước khi gọi hàm
        if history_msgs and history_msgs[-1] == norm_raw:
            history_msgs = history_msgs[:-1]

        return history_msgs[-prev_user_turns:]

    @classmethod
    def build_reranker_query(
        cls,
        user_message: str,
        db_path: Optional[Path] = None,
        conversation_id: Optional[int] = None,
        prev_user_turns: int = 1,
        short_word_threshold: int = 3,
        table_name: str = "messages",
        map_pronouns: bool = True,
        strip_filler: bool = True,
        allow_attach_prev: bool = True,
        raw_user_message: Optional[str] = None,
    ) -> str:
        """
        Tạo query tự nhiên cho AITeamVN/Vietnamese_Reranker (bản old):
        - Không gọt từ để hỏi cuối câu, đổi ngôi 'Dũng' / 'Stheno'.
        - Không dùng ' | '; chỉ nối lượt user liền trước bằng '. ' khi allow_attach_prev=True
          và câu hiện tại rất ngắn (< 3 từ) hoặc có đại từ hồi chỉ.
        """
        raw_current = cls._collapse_spaces(user_message)
        if not raw_current:
            return ""

        current = cls.strip_leading_filler(raw_current) if strip_filler else raw_current
        if not current:
            return ""

        parts: list[str] = []
        needs_context = (
            allow_attach_prev
            and db_path is not None
            and conversation_id is not None
            and prev_user_turns > 0
            and (
                len(current.split()) < short_word_threshold
                or bool(RE_NEEDS_CONTEXT.search(current))
            )
        )
        if needs_context:
            dedup_target = raw_user_message if raw_user_message is not None else raw_current
            prev_msgs = cls._fetch_prev_user_messages(
                db_path=db_path,
                conversation_id=conversation_id,
                raw_current_for_dedup=dedup_target,
                prev_user_turns=prev_user_turns,
                table_name=table_name,
            )
            for msg in prev_msgs:
                cleaned_prev = cls.strip_leading_filler(msg) if strip_filler else msg
                if cleaned_prev and cleaned_prev != current:
                    parts.append(cleaned_prev.rstrip(".?! "))

        prefix = ". ".join(parts)
        combined = f"{prefix}. {current}" if prefix else current

        if map_pronouns:
            combined = cls.normalize_pronouns(combined)

        return combined

    def build_contextual_query(
        self,
        user_message: str,
        db_path: Optional[Path] = None,
        conversation_id: Optional[int] = None,
        prev_user_turns: int = 2,
        table_name: str = "messages",
        map_pronouns: bool = True,
        trim_noise: bool = True,
        raw_user_message: Optional[str] = None,
    ) -> str:
        """
        Tạo query cho Vector Search: làm sạch câu hiện tại, ghép thêm tối đa `prev_user_turns`
        câu user liền trước (nếu câu hiện tại ngắn) và chuẩn hóa đại từ Dũng/Stheno.
        """
        raw_current = self._collapse_spaces(user_message)
        current = self.clean_text(raw_current) if trim_noise else raw_current
        if not current:
            return ""

        parts: list[str] = []
        if (
            db_path is not None
            and conversation_id is not None
            and prev_user_turns > 0
            and len(current.split()) < 12
        ):
            dedup_target = raw_user_message if raw_user_message is not None else raw_current
            prev_msgs = self._fetch_prev_user_messages(
                db_path=db_path,
                conversation_id=conversation_id,
                raw_current_for_dedup=dedup_target,
                prev_user_turns=prev_user_turns,
                table_name=table_name,
            )
            for msg in prev_msgs:
                cleaned_hist = self.clean_text(msg) if trim_noise else msg
                if cleaned_hist:
                    parts.append(cleaned_hist.rstrip(".?! "))

        parts.append(current.rstrip(".?! "))
        combined = ". ".join(parts)

        if map_pronouns:
            combined = self.normalize_pronouns(combined)

        return combined

    def embed_message(
        self,
        user_message: str,
        db_path: Optional[Path] = None,
        conversation_id: Optional[int] = None,
        prev_user_turns: int = 2,
        map_pronouns: bool = True,
        trim_noise: bool = True,
        return_query_text: bool = False,
        raw_user_message: Optional[str] = None,
    ) -> np.ndarray | tuple[np.ndarray, str]:
        """
        Nhận tin nhắn của user và trả về vector embedding 1D (dtype=float32, L2-normalized).
        """
        query_text = self.build_contextual_query(
            user_message=user_message,
            db_path=db_path,
            conversation_id=conversation_id,
            prev_user_turns=prev_user_turns,
            map_pronouns=map_pronouns,
            trim_noise=trim_noise,
            raw_user_message=raw_user_message,
        )

        if not query_text:
            raise ValueError("Tin nhắn chỉ chứa lời chào/từ đệm, không có nội dung để tạo embedding.")

        encoded = self.tokenizer(
            [query_text],
            padding=True,
            truncation=True,
            max_length=self.max_length,
            return_tensors="np",
        )

        inputs = {
            name: np.asarray(encoded[name], dtype=np.int64)
            for name in self.input_names
        }

        vectors = self.session.run(["sentence_embedding"], inputs)[0]
        vector = np.asarray(vectors[0], dtype=np.float32)

        if not np.isfinite(vector).all():
            raise RuntimeError("Query embedding chứa NaN hoặc Infinity.")

        norm = float(np.linalg.norm(vector))
        if norm <= 1e-12:
            raise RuntimeError("Query embedding có norm bằng 0.")

        vector = np.ascontiguousarray(vector / norm, dtype=np.dtype("<f4"))

        if return_query_text:
            return vector, query_text
        return vector


def get_message_embedding(
    user_message: str,
    db_path: Optional[Path] = DEFAULT_DB_PATH,
    conversation_id: Optional[int] = None,
    prev_user_turns: int = 2,
) -> np.ndarray:
    embedder = HorizonQueryEmbedder.get_instance()
    return embedder.embed_message(
        user_message=user_message,
        db_path=db_path,
        conversation_id=conversation_id,
        prev_user_turns=prev_user_turns,
    )


def _get_similarity(item: dict) -> float:
    """Chuẩn hóa điểm tương đồng từ kết quả sqlite-vec (hỗ trợ cả similarity lẫn cosine distance)."""
    if item.get("similarity") is not None:
        return float(item["similarity"])
    if item.get("score") is not None:
        return float(item["score"])
    if item.get("distance") is not None:
        return 1.0 - float(item["distance"])
    return 0.0