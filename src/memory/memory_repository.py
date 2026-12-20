from pathlib import Path
import sqlite3

import numpy as np

from src.memory.database import Database
from src.memory.vector.embed_existing_memories import (
    DEFAULT_MODEL_PATH,
    MODEL_NAME,
    make_content_hash,
    sha256_file,
)
from src.memory.vector.query_embedder import HorizonQueryEmbedder


class MemoryRepository:

    def __init__(
        self,
        database=None,
        embedder: HorizonQueryEmbedder | None = None,
        model_path: Path = DEFAULT_MODEL_PATH,
    ):
        self.database = database or Database()
        self._embedder = embedder
        self.model_path = Path(model_path)
        self._model_version: str | None = None

    @property
    def embedder(self) -> HorizonQueryEmbedder:
        """Dùng chung singleton HorizonQueryEmbedder với CLI."""
        if self._embedder is None:
            self._embedder = HorizonQueryEmbedder.get_instance()
        return self._embedder

    @property
    def model_name(self) -> str:
        return getattr(self.embedder, "model_name", MODEL_NAME)

    @property
    def model_version(self) -> str:
        if self._model_version is None:
            emb_ver = getattr(self.embedder, "model_version", None)
            self._model_version = emb_ver or sha256_file(self.model_path)[:16]
        return self._model_version

    def _upsert_content_alias(
        self,
        conn: sqlite3.Connection,
        memory_id: int,
        vector_blob: bytes,
    ) -> None:
        """Đồng bộ embedding của content gốc (alias IS NULL) vào bảng memory_aliases.
        Dùng SELECT/UPDATE thủ công vì SQLite UNIQUE không gộp các giá trị NULL."""
        existing = conn.execute(
            """
            SELECT id
            FROM memory_aliases
            WHERE memory_id = ? AND alias IS NULL
            LIMIT 1
            """,
            (memory_id,),
        ).fetchone()

        if existing is not None:
            conn.execute(
                "UPDATE memory_aliases SET embedding = ? WHERE id = ?",
                (sqlite3.Binary(vector_blob), int(existing["id"])),
            )
        else:
            conn.execute(
                """
                INSERT INTO memory_aliases (memory_id, alias, embedding)
                VALUES (?, NULL, ?)
                """,
                (memory_id, sqlite3.Binary(vector_blob)),
            )

    def _upsert_embedding(
        self,
        conn: sqlite3.Connection,
        memory_id: int,
        content: str,
    ) -> None:
        text = content.strip()
        content_hash = make_content_hash(text)

        # Bỏ qua bước chạy ONNX nếu hash và dimension hiện tại đã khớp
        existing = conn.execute(
            """
            SELECT content_hash, dimension, length(data_vector) AS byte_len, data_vector
            FROM memory_embeddings
            WHERE memory_id = ? AND model_name = ? AND model_version = ?
            LIMIT 1
            """,
            (memory_id, self.model_name, self.model_version),
        ).fetchone()

        if (
            existing is not None
            and existing["content_hash"] == content_hash
            and existing["byte_len"] == int(existing["dimension"]) * 4
        ):
            # Vẫn đảm bảo memory_aliases có dòng content gốc
            self._upsert_content_alias(conn, memory_id, bytes(existing["data_vector"]))
            return

        # Gọi trực tiếp embed_message của HorizonQueryEmbedder (tắt trim_noise & map_pronouns)
        vector = self.embedder.embed_message(
            user_message=text,
            db_path=None,
            conversation_id=None,
            prev_user_turns=0,
            map_pronouns=False,
            trim_noise=False,
            return_query_text=False,
        )
        # Ép chuẩn little-endian float32 khớp với search_vector.py
        vector_arr = np.ascontiguousarray(vector, dtype="<f4")
        vector_blob = vector_arr.tobytes()
        dim = int(vector_arr.shape[0])

        conn.execute(
            """
            INSERT INTO memory_embeddings (
                memory_id,
                model_name,
                model_version,
                dimension,
                data_vector,
                content_hash
            )
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(memory_id, model_name, model_version)
            DO UPDATE SET
                dimension = excluded.dimension,
                data_vector = excluded.data_vector,
                content_hash = excluded.content_hash,
                created_at = CURRENT_TIMESTAMP
            """,
            (
                memory_id,
                self.model_name,
                self.model_version,
                dim,
                sqlite3.Binary(vector_blob),
                content_hash,
            ),
        )

        self._upsert_content_alias(conn, memory_id, vector_blob)

    # Lưu danh sách memories mới + tạo vector đồng bộ sang cả memory_embeddings và memory_aliases
    def save_memories(
        self,
        memories: list[dict],
        source_conversation_id: int | None = None,
    ) -> int:
        saved_count = 0
        valid_subjects = {"user", "stheno", "other", "unknown"}

        with self.database.connect() as conn:
            for memory in memories:
                subject = memory.get("subject", "unknown")
                category = memory.get("category")
                content = memory.get("content")
                importance = memory.get("importance")

                if not isinstance(subject, str):
                    continue
                subject = subject.strip().lower()
                if subject not in valid_subjects:
                    continue

                if not isinstance(category, str) or not category.strip():
                    continue
                if not isinstance(content, str) or not content.strip():
                    continue
                if type(importance) is not int or not 1 <= importance <= 5:
                    continue

                category = category.strip()
                content = content.strip()

                existing = conn.execute(
                    """
                    SELECT id
                    FROM memories
                    WHERE subject = ?
                      AND category = ?
                      AND content = ?
                    LIMIT 1
                    """,
                    (subject, category, content),
                ).fetchone()

                if existing:
                    continue

                cursor = conn.execute(
                    """
                    INSERT INTO memories (
                        subject,
                        category,
                        content,
                        importance,
                        source_conversation_id
                    )
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (
                        subject,
                        category,
                        content,
                        importance,
                        source_conversation_id,
                    ),
                )

                self._upsert_embedding(conn, int(cursor.lastrowid), content)
                saved_count += 1

        return saved_count

    # Cập nhật memory cũ khi cosine similarity vượt ngưỡng + cập nhật lại vector
    def update_memory(
        self,
        memory_id: int,
        content: str,
        category: str | None = None,
        importance: int | None = None,
        source_conversation_id: int | None = None,
        subject: str | None = None,
    ) -> bool:
        if type(memory_id) is not int or memory_id <= 0:
            raise ValueError("Invalid memory_id!")
        if not isinstance(content, str) or not content.strip():
            raise ValueError("Content cannot be empty!")

        content = content.strip()
        valid_subjects = {"user", "stheno", "other", "unknown"}

        fields = [
            "content = ?",
            "updated_at = CURRENT_TIMESTAMP",
        ]
        params: list = [content]

        if subject is not None:
            if not isinstance(subject, str) or subject.strip().lower() not in valid_subjects:
                raise ValueError(f"Invalid subject: {subject}")
            fields.append("subject = ?")
            params.append(subject.strip().lower())

        if category is not None:
            if not isinstance(category, str) or not category.strip():
                raise ValueError("Invalid category!")
            fields.append("category = ?")
            params.append(category.strip())

        if importance is not None:
            if type(importance) is not int or not 1 <= importance <= 5:
                raise ValueError("Importance must be an integer between 1 and 5!")
            fields.append("importance = ?")
            params.append(importance)

        if source_conversation_id is not None:
            fields.append("source_conversation_id = ?")
            params.append(source_conversation_id)

        params.append(memory_id)

        with self.database.connect() as conn:
            cursor = conn.execute(
                f"""
                UPDATE memories
                SET {", ".join(fields)}
                WHERE id = ?
                """,
                params,
            )

            if cursor.rowcount == 0:
                return False

            self._upsert_embedding(conn, memory_id, content)

        return True

    def get_memories(self, subject: str | None = None) -> list[dict]:
        with self.database.connect() as conn:
            if subject is not None:
                rows = conn.execute(
                    """
                    SELECT id, subject, category, content, importance,
                           source_conversation_id, created_at, updated_at
                    FROM memories
                    WHERE subject = ?
                    ORDER BY importance DESC, id DESC
                    """,
                    (subject,),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT id, subject, category, content, importance,
                           source_conversation_id, created_at, updated_at
                    FROM memories
                    ORDER BY importance DESC, id DESC
                    """
                ).fetchall()

            return [dict(row) for row in rows]