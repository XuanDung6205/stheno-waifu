
from pathlib import Path
import sqlite3
from contextlib import contextmanager


ROOT_DIR = Path(__file__).resolve().parents[2]


class Database:

    def __init__(self, db_path=None):

        self.db_path = (
            Path(db_path)
            if db_path
            else ROOT_DIR / "data" / "stheno.db"
        )

        self.db_path.parent.mkdir(
            parents=True,
            exist_ok=True
        )

        self.initialize()
        self.migrate()

    @contextmanager
    def connect(self):

        connection = sqlite3.connect(
            self.db_path,
            timeout=10
        )

        connection.row_factory = sqlite3.Row

        connection.execute(
            "PRAGMA foreign_keys = ON"
        )

        try:
            yield connection
            connection.commit()

        except Exception:
            connection.rollback()
            raise

        finally:
            connection.close()

    def initialize(self):

        with self.connect() as conn:

            conn.execute(
                "PRAGMA journal_mode = WAL"
            )

            conn.executescript("""

                CREATE TABLE IF NOT EXISTS conversations (

                    id INTEGER PRIMARY KEY AUTOINCREMENT,

                    title TEXT NOT NULL
                        DEFAULT 'New conversation',

                    created_at TEXT NOT NULL
                        DEFAULT CURRENT_TIMESTAMP,

                    updated_at TEXT NOT NULL
                        DEFAULT CURRENT_TIMESTAMP
                );


                CREATE TABLE IF NOT EXISTS messages (

                    id INTEGER PRIMARY KEY AUTOINCREMENT,

                    conversation_id INTEGER NOT NULL,

                    role TEXT NOT NULL
                        CHECK(role IN (
                            'system',
                            'user',
                            'assistant'
                        )),

                    content TEXT NOT NULL,

                    created_at TEXT NOT NULL
                        DEFAULT CURRENT_TIMESTAMP,

                    FOREIGN KEY (conversation_id)
                        REFERENCES conversations(id)
                        ON DELETE CASCADE
                );


                CREATE INDEX IF NOT EXISTS
                    idx_messages_conversation

                ON messages(conversation_id, id);


                CREATE TABLE IF NOT EXISTS memories (

                    id INTEGER PRIMARY KEY AUTOINCREMENT,

                    category TEXT NOT NULL
                        DEFAULT 'general',

                    content TEXT NOT NULL,

                    importance INTEGER NOT NULL
                        DEFAULT 1,

                    source_conversation_id INTEGER,

                    created_at TEXT NOT NULL
                        DEFAULT CURRENT_TIMESTAMP,

                    updated_at TEXT NOT NULL
                        DEFAULT CURRENT_TIMESTAMP,

                    FOREIGN KEY (source_conversation_id)
                        REFERENCES conversations(id)
                        ON DELETE SET NULL
                );


                CREATE TABLE IF NOT EXISTS memory_aliases (

                    id INTEGER PRIMARY KEY AUTOINCREMENT,

                    memory_id INTEGER NOT NULL,

                    alias TEXT,

                    created_at TEXT NOT NULL
                        DEFAULT CURRENT_TIMESTAMP,

                    FOREIGN KEY (memory_id)
                        REFERENCES memories(id)
                        ON DELETE CASCADE
                );


                CREATE INDEX IF NOT EXISTS
                    idx_memory_aliases_memory_id

                ON memory_aliases(memory_id);


                CREATE INDEX IF NOT EXISTS
                    idx_memory_aliases_alias

                ON memory_aliases(alias);

                


            """)

    def migrate(self):
        with self.connect() as conn:

            columns = {
                row["name"]
                for row in conn.execute(
                    "PRAGMA table_info(memories)"
                ).fetchall()
            }

            if "subject" not in columns:
                conn.execute("""
                    ALTER TABLE memories
                    ADD COLUMN subject TEXT NOT NULL
                    DEFAULT 'user'
                    CHECK(subject IN (
                        'user',
                        'stheno',
                        'other',
                        'unknown'
                    ))
                """)

                print("[MIGRATION] Added memories.subject")

            if "pinned" not in columns:
                conn.execute("""
                    ALTER TABLE memories
                    ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0
                    CHECK(pinned IN (0, 1))
                """)

                print("[MIGRATION] Added memories.pinned")
            
            # Add embedding column to memories
            if "embedding" not in columns:
                conn.execute("""
                    ALTER TABLE memories
                    ADD COLUMN embedding BLOB
                """)

                print("[MIGRATION] Added memories.embedding")

            # Add embedding column to memory_aliases
            alias_columns = {
                row["name"]
                for row in conn.execute(
                    "PRAGMA table_info(memory_aliases)"
                ).fetchall()
            }

            if "embedding" not in alias_columns:
                conn.execute("""
                    ALTER TABLE memory_aliases
                    ADD COLUMN embedding BLOB
                """)

                print("[MIGRATION] Added memory_aliases.embedding")



if __name__ == "__main__":

    database = Database()

    print("[OK] SQLite initialized!")
    print(f"Database: {database.db_path}")
