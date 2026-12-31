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

    def list_settings_memories(self) -> list[dict]:
        with self.database.connect() as conn:
            rows = conn.execute(
                """
                SELECT m.id, m.subject, m.category, m.content, m.importance,
                       m.pinned, m.created_at, ma.alias
                FROM memories m
                LEFT JOIN memory_aliases ma
                    ON ma.memory_id = m.id
                   AND ma.alias IS NOT NULL
                   AND TRIM(ma.alias) != ''
                ORDER BY m.importance DESC, m.id DESC, ma.id ASC
                """
            ).fetchall()

        memories: dict[int, dict] = {}
        for row in rows:
            memory_id = int(row["id"])
            memory = memories.setdefault(
                memory_id,
                {
                    "id": memory_id,
                    "subject": row["subject"],
                    "category": row["category"],
                    "content": row["content"],
                    "importance": row["importance"],
                    "pinned": bool(row["pinned"]),
                    "created_at": row["created_at"],
                    "aliases": [],
                },
            )
            if row["alias"] is not None:
                memory["aliases"].append(row["alias"])
        return list(memories.values())

    @staticmethod
    def _normalize_settings_memory_fields(
        subject: str,
        content: str,
        aliases: list[str],
        category: str,
        importance: int,
    ) -> tuple[str, str, list[str], str, int]:
        valid_subjects = {"user", "stheno", "other", "unknown"}
        valid_categories = {
            "fact",
            "preference",
            "goal",
            "project",
            "event",
            "general",
        }
        if not isinstance(subject, str):
            raise ValueError("Subject must be a string.")
        if not isinstance(content, str):
            raise ValueError("Content must be a string.")
        if not isinstance(category, str):
            raise ValueError("Category must be a string.")
        subject = subject.strip().lower()
        content = content.strip()
        category = category.strip()
        if subject not in valid_subjects:
            raise ValueError(f"Invalid subject: {subject}")
        if not content:
            raise ValueError("Content cannot be empty.")
        if category not in valid_categories:
            raise ValueError(f"Invalid category: {category}")
        if type(importance) is not int or not 1 <= importance <= 5:
            raise ValueError("Importance must be an integer between 1 and 5.")
        if not isinstance(aliases, list) or any(
            not isinstance(alias, str) for alias in aliases
        ):
            raise ValueError("Aliases must be a list of strings.")
        clean_aliases = list(
            dict.fromkeys(alias.strip() for alias in aliases if alias.strip())
        )
        return subject, content, clean_aliases, category, importance

    def create_settings_memory(
        self,
        subject: str,
        content: str,
        aliases: list[str],
        category: str = "general",
        importance: int = 1,
    ) -> int:
        subject, content, clean_aliases, category, importance = (
            self._normalize_settings_memory_fields(
                subject, content, aliases, category, importance
            )
        )
        with self.database.connect() as conn:
            cursor = conn.execute(
                """
                INSERT INTO memories (subject, category, content, importance)
                VALUES (?, ?, ?, ?)
                """,
                (subject, category, content, importance),
            )
            memory_id = int(cursor.lastrowid)
            self._insert_settings_alias(conn, memory_id, None, content)
            for alias in clean_aliases:
                self._insert_settings_alias(conn, memory_id, alias, content)
        return memory_id

    def update_settings_memory(
        self,
        memory_id: int,
        subject: str,
        content: str,
        aliases: list[str],
        category: str,
        importance: int,
    ) -> bool:
        if type(memory_id) is not int or memory_id <= 0:
            raise ValueError("Invalid memory_id.")
        subject, content, clean_aliases, category, importance = (
            self._normalize_settings_memory_fields(
                subject, content, aliases, category, importance
            )
        )
        with self.database.connect() as conn:
            exists = conn.execute(
                "SELECT 1 FROM memories WHERE id = ?", (memory_id,)
            ).fetchone()
            if exists is None:
                return False

            conn.execute(
                """
                UPDATE memories
                SET subject = ?, category = ?, content = ?, importance = ?,
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
                """,
                (subject, category, content, importance, memory_id),
            )
            conn.execute(
                "DELETE FROM memory_aliases WHERE memory_id = ?", (memory_id,)
            )
            has_embeddings = conn.execute(
                """
                SELECT 1
                FROM sqlite_master
                WHERE type = 'table' AND name = 'memory_embeddings'
                """
            ).fetchone()
            if has_embeddings:
                self._upsert_embedding(conn, memory_id, content)
            else:
                self._insert_settings_alias(conn, memory_id, None, content)
            for alias in clean_aliases:
                self._insert_settings_alias(conn, memory_id, alias, content)
        return True

    def _insert_settings_alias(
        self,
        conn: sqlite3.Connection,
        memory_id: int,
        alias: str | None,
        content: str,
    ) -> None:
        text = f"{alias} - {content}" if alias else content
        vector = self.embedder.embed_message(
            user_message=text,
            db_path=None,
            conversation_id=None,
            prev_user_turns=0,
            map_pronouns=False,
            trim_noise=False,
            return_query_text=False,
        )
        vector_arr = np.ascontiguousarray(vector, dtype="<f4")
        conn.execute(
            """
            INSERT INTO memory_aliases (memory_id, alias, embedding)
            VALUES (?, ?, ?)
            """,
            (memory_id, alias, sqlite3.Binary(vector_arr.tobytes())),
        )

    def set_settings_memory_pinned(self, memory_id: int, pinned: bool) -> bool:
        if type(memory_id) is not int or memory_id <= 0:
            raise ValueError("Invalid memory_id.")
        if type(pinned) is not bool:
            raise ValueError("Pinned must be a boolean.")
        with self.database.connect() as conn:
            cursor = conn.execute(
                """
                UPDATE memories
                SET pinned = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
                """,
                (int(pinned), memory_id),
            )
        return cursor.rowcount > 0

    def delete_settings_memory(self, memory_id: int) -> bool:
        if type(memory_id) is not int or memory_id <= 0:
            raise ValueError("Invalid memory_id.")
        with self.database.connect() as conn:
            has_embeddings = conn.execute(
                """
                SELECT 1
                FROM sqlite_master
                WHERE type = 'table' AND name = 'memory_embeddings'
                """
            ).fetchone()
            if has_embeddings:
                conn.execute(
                    "DELETE FROM memory_embeddings WHERE memory_id = ?",
                    (memory_id,),
                )
            cursor = conn.execute("DELETE FROM memories WHERE id = ?", (memory_id,))
        return cursor.rowcount > 0

    def clear_settings_memories(self) -> int:
        with self.database.connect() as conn:
            has_embeddings = conn.execute(
                """
                SELECT 1
                FROM sqlite_master
                WHERE type = 'table' AND name = 'memory_embeddings'
                """
            ).fetchone()
            if has_embeddings:
                conn.execute("DELETE FROM memory_embeddings")
            cursor = conn.execute("DELETE FROM memories")
        return cursor.rowcount