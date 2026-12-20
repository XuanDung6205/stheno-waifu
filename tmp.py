import sqlite3
import numpy as np

from src.memory.vector.query_embedder import DEFAULT_DB_PATH, HorizonQueryEmbedder

# Bỏ comment / xóa key 47, 48 nếu bạn chỉ coi đó là dữ liệu test
ALIAS_MAP: dict[int, list[str]] = {
    44: [
        "bài tập đồ thị",
        "luyện thuật toán đồ thị",
        "bài tập graph",
        "làm gì lúc rảnh",
    ],
    46: [
        "nâng cấp RAM",
        "RAM DDR5",
        "DDR5 5200MHz",
        "MSI Katana 15",
        "nâng cấp laptop",
    ],
    47: [
        "Galaxy CineO",
        "Coop Quang Trung",
        "Galaxy Quang Trung",
        "rạp chiếu phim",
    ],
    48: [
        "mua máy tính mới",
        "mua laptop mới",
        "dự định mua máy tính",
        "mua PC mới",
    ],
}


def embed_blob(embedder: HorizonQueryEmbedder, text: str) -> bytes:
    vec = embedder.embed_message(
        user_message=text.strip(),
        db_path=None,
        conversation_id=None,
        prev_user_turns=0,
        map_pronouns=False,
        trim_noise=False,
        return_query_text=False,
    )
    return np.ascontiguousarray(vec, dtype="<f4").tobytes()


def main() -> None:
    embedder = HorizonQueryEmbedder.get_instance()
    inserted = 0

    with sqlite3.connect(str(DEFAULT_DB_PATH)) as conn:
        conn.row_factory = sqlite3.Row

        for mem_id, aliases in ALIAS_MAP.items():
            row = conn.execute(
                "SELECT content FROM memories WHERE id = ?",
                (mem_id,),
            ).fetchone()
            if row is None:
                print(f"[SKIP] Không tìm thấy memory ID={mem_id}")
                continue

            # Đảm bảo luôn có dòng content gốc (alias IS NULL)
            has_null = conn.execute(
                """
                SELECT 1 FROM memory_aliases
                WHERE memory_id = ? AND alias IS NULL
                LIMIT 1
                """,
                (mem_id,),
            ).fetchone()
            if has_null is None:
                conn.execute(
                    """
                    INSERT INTO memory_aliases (memory_id, alias, embedding)
                    VALUES (?, NULL, ?)
                    """,
                    (mem_id, sqlite3.Binary(embed_blob(embedder, row["content"]))),
                )
                inserted += 1
                print(f"[ADD] ID={mem_id} | alias=NULL (content gốc)")

            for alias in aliases:
                exists = conn.execute(
                    """
                    SELECT 1 FROM memory_aliases
                    WHERE memory_id = ? AND LOWER(alias) = LOWER(?)
                    LIMIT 1
                    """,
                    (mem_id, alias),
                ).fetchone()
                if exists is not None:
                    continue

                conn.execute(
                    """
                    INSERT INTO memory_aliases (memory_id, alias, embedding)
                    VALUES (?, ?, ?)
                    """,
                    (mem_id, alias, sqlite3.Binary(embed_blob(embedder, alias))),
                )
                inserted += 1
                print(f"[ADD] ID={mem_id} | alias={alias!r}")

        conn.commit()

    print(f"Hoàn tất! Đã thêm {inserted} dòng vào memory_aliases.")


if __name__ == "__main__":
    main()