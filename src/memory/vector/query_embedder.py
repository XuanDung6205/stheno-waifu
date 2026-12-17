from __future__ import annotations

import re
import sqlite3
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

# Gọt lời chào / từ cảm thán ở đầu câu
RE_LEADING_FILLER = re.compile(
    r"^(?:(?:xin\s+)?(?:chào|hello|hi|hey|alo|cảm\s+ơn|thanks|thank\s+you|ok|oke|ừ|ừm|dạ|vâng)"
    r"(?:\s+(?:buổi\s+(?:sáng|trưa|chiều|tối)|anh|em|stheno|dũng|nha|nhé|nhỉ|ơi|ạ))*[\s,!?.~]*)+",
    re.IGNORECASE,
)

# Gọt từ để hỏi / tiểu từ ở cuối câu
RE_TRAILING_QUESTION = re.compile(
    r"(?:\b(?:là\s+gì|gì\s+vậy|gì\s+thế|thế\s+nào|ra\s+sao|như\s+thế\s+nào|gì|nào|không|chưa|đâu|vậy|thế|nhé|nha|nhỉ|ạ)\b|[\?!.,~])+$",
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

# 2. "anh quên mất mình..." / "dũng nghĩ mình..." -> "Dũng <động từ> Dũng"
RE_REFLEXIVE_USER = re.compile(
    rf"(?<!\w)(?:anh|dũng|tôi|tao)\s+({_REFLEXIVE_VERBS})\s+mình(?!\w)",
    re.IGNORECASE,
)

# 3. Đại từ ngôi 1 chỉ Dũng (sau khi đã xử lý xong phản thân)
RE_PRONOUN_USER = re.compile(
    r"(?<!\w)(?:anh(?!\s+(?:ấy|đó|kia|này|nọ)\b)|mình|tôi|tao)(?!\w)",
    re.IGNORECASE,
)

# 4. Đại từ ngôi 2 chỉ Stheno
RE_PRONOUN_STHENO = re.compile(
    r"(?<!\w)(?:em(?!\s+(?:ấy|đó|kia|này|nọ)\b)|cậu|mày)(?!\w)",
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
    def clean_text(text: str) -> str:
        """Gọt bỏ lời chào đầu câu và từ để hỏi dư thừa ở cuối câu."""
        cleaned = RE_LEADING_FILLER.sub("", (text or "").strip()).strip()
        cleaned = RE_TRAILING_QUESTION.sub("", cleaned).strip()
        return cleaned

    @staticmethod
    def normalize_pronouns(text: str) -> str:
        """
        Chuẩn hóa đại từ sang 'Dũng' / 'Stheno':
        - Ưu tiên bắt đại từ phản thân ('em có nhớ mình...' -> 'Stheno có nhớ Stheno...').
        - Sau đó mới map các đại từ đứng độc lập còn lại (bỏ qua cụm chỉ định 'anh ấy', 'em kia'...).
        """
        text = RE_REFLEXIVE_STHENO.sub(r"Stheno \1 Stheno", text)
        text = RE_REFLEXIVE_USER.sub(r"Dũng \1 Dũng", text)
        text = RE_PRONOUN_USER.sub("Dũng", text)
        text = RE_PRONOUN_STHENO.sub("Stheno", text)
        return text

    @classmethod
    def normalize_single_query(
        cls,
        user_message: str,
        trim_noise: bool = False,
        map_pronouns: bool = False,
    ) -> str:
        """
        Chuẩn bị câu hỏi hiện tại cho Cross-Encoder Reranker v3.
        Mặc định giữ nguyên đại từ tự nhiên (anh/em/bản thân) và từ phủ định/nghi vấn
        (không/nào/đâu) khớp với format train/test của AITeamVN/Vietnamese_Reranker v3.
        """
        text = re.sub(r"\s+", " ", (user_message or "")).strip()
        if not text:
            return ""
        if trim_noise:
            text = cls.clean_text(text)
            if not text:
                return ""
        if map_pronouns:
            text = cls.normalize_pronouns(text)
        return text

    @staticmethod
    def build_reranker_query(
        user_message: str,
        db_path: Optional[Path] = None,
        conversation_id: Optional[int] = None,
        prev_user_turns: int = 1,
        short_word_threshold: int = 8,
        table_name: str = "messages",
    ) -> str:
        """
        Tạo query tự nhiên cho Reranker v3:
        - Không gọt từ khóa cuối câu, không thay đại từ anh/em.
        - Chỉ nối thêm lượt user liền trước bằng ' | ' khi câu hiện tại ngắn (< 8 từ).
        """
        raw_current = (user_message or "").strip()
        current = re.sub(r"\s+", " ", raw_current)
        if not current:
            return ""

        parts: list[str] = []
        if (
            db_path is not None
            and conversation_id is not None
            and prev_user_turns > 0
            and len(current.split()) < short_word_threshold
        ):
            with sqlite3.connect(str(db_path)) as conn:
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
                re.sub(r"\s+", " ", r[0]).strip()
                for r in reversed(rows)
                if r[0] and r[0].strip()
            ]
            # Tránh lặp nếu tin nhắn hiện tại đã được lưu DB trước khi gọi hàm
            if history_msgs and history_msgs[-1] == current:
                history_msgs = history_msgs[:-1]

            parts.extend(history_msgs[-prev_user_turns:])

        parts.append(current)
        return " | ".join(parts)

    def build_contextual_query(
        self,
        user_message: str,
        db_path: Optional[Path] = None,
        conversation_id: Optional[int] = None,
        prev_user_turns: int = 2,
        table_name: str = "messages",
        map_pronouns: bool = True,
        trim_noise: bool = True,
    ) -> str:
        """
        Làm sạch câu hiện tại, ghép thêm tối đa `prev_user_turns` câu user liền trước
        (nếu câu hiện tại ngắn) và chuẩn hóa đại từ Dũng/Stheno.
        """
        raw_current = (user_message or "").strip()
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
            with sqlite3.connect(str(db_path)) as conn:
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

            history_msgs = [r[0].strip() for r in reversed(rows) if r[0] and r[0].strip()]

            # Tránh lặp nếu tin nhắn hiện tại đã được lưu vào DB trước khi gọi hàm
            if history_msgs and history_msgs[-1] == raw_current:
                history_msgs = history_msgs[:-1]

            for msg in history_msgs[-prev_user_turns:]:
                cleaned_hist = self.clean_text(msg) if trim_noise else msg
                if cleaned_hist:
                    parts.append(cleaned_hist)

        parts.append(current)
        combined = ". ".join(p.rstrip(".?! ") for p in parts)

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
    prev_user_turns: int = 3,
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
    if "similarity" in item and item["similarity"] is not None:
        return float(item["similarity"])
    if "score" in item and item["score"] is not None:
        return float(item["score"])
    if "distance" in item and item["distance"] is not None:
        return 1.0 - float(item["distance"])
    return 0.0