from src.brain.ollama_client import chat, extract_memories
from src.memory.conversation_repository import ConversationRepository
from src.memory.memory_repository import MemoryRepository
from src.memory.vector.search_vector import search_memories as vector_search_memories
from src.memory.vector.query_embedder import _get_similarity

class Conversation:

    def __init__(
        self,
        max_history_turns: int = 10,
        conversationRepository=None,
        memoryRepository=None,
    ):
        if max_history_turns < 1:
            raise ValueError("max_history_turns must be positive")

        self.conversationRepository = (
            conversationRepository or ConversationRepository()
        )
        self.memoryRepository = (
            memoryRepository or MemoryRepository()
        )

        self.max_messages = max_history_turns * 2

        # Khôi phục cuộc trò chuyện gần nhất để thêm mess mới vào sau này
        self.conversation_id = (
            self.conversationRepository.get_latest_conversation_id()
        )

        # Chưa có cuộc trò chuyện nào
        if self.conversation_id is None:
            self.conversation_id = (
                self.conversationRepository.create_conversation("New conversation")
            )

        # Load history từ cuộc hội thoại gần nhất trong SQLite
        self.messages = (
            self.conversationRepository.get_recent_messages(
                self.conversation_id,
                self.max_messages
            )
        )

        print(f"[MEMORY] Restored {len(self.messages)} messages")

    def send(self, message: str, search_memories: dict | None = None) -> dict:
        if not isinstance(message, str) or not message.strip():
            raise ValueError("Message cannot be empty!")

        print("\n[CONVERSATION DEBUG]")
        print("Conversation ID:", self.conversation_id)
        print("History length:", len(self.messages))

        memory_list = (search_memories or {}).get("results", [])

        # Debug retrieved memories
        print("\n========== RETRIEVED MEMORIES ==========")
        if memory_list:
            for index, memory in enumerate(memory_list, start=1):
                print(f"\n[{index}] Memory ID: {memory.get('id', 'N/A')}")
                print(f"    Category:    {memory.get('category', 'N/A')}")
                print(f"    Subject:     {memory.get('subject', 'N/A')}")
                print(f"    Importance:  {memory.get('importance', 'N/A')}")
                print(f"    Content:     {memory.get('content', 'N/A')}")
        else:
            print("No relevant memories found.")
        print("========================================\n")

        # Request 1: Normal conversation
        assistant_content = chat(
            message=message,
            history=self.messages,
            memories=memory_list
        )

        if not isinstance(assistant_content, str):
            raise TypeError("Invalid assistant content!")

        assistant_content = assistant_content.strip()
        if not assistant_content:
            raise ValueError("Assistant content cannot be empty!")

        # Save conversation & update RAM history trước khi tách kí ức
        self.conversationRepository.save_exchange(
            self.conversation_id,
            message,
            assistant_content
        )

        self.messages.extend([
            {
                "role": "user",
                "content": message
            },
            {
                "role": "assistant",
                "content": assistant_content
            }
        ])

        if len(self.messages) > self.max_messages:
            self.messages = self.messages[-self.max_messages:]

        # Request 2: Memory extraction
        memories = []
        similarity_threshold = 0.82

        try:
            memory_result = extract_memories(message, history=self.messages[:-2])
            memories = memory_result.get("memories", [])

            if memories:
                to_insert = []
                updated_count = 0

                for mem in memories:
                    # Tìm top-k kí ức gần nhất cho câu fact vừa tách
                    search_res = vector_search_memories(
                        user_message=mem["content"],
                        user_top_k=3
                    )
                    candidates = search_res.get("results", [])

                    # Chỉ xét các kí ức có cùng subject (user / stheno / other / unknown)
                    best_match = None
                    best_score = -1.0

                    for cand in candidates:
                        if cand.get("subject") != mem["subject"]:
                            continue
                        score = _get_similarity(cand)
                        if score > best_score:
                            best_score = score
                            best_match = cand

                    if best_match is not None and best_score >= similarity_threshold:
                        # Giữ mức importance cao hơn giữa kí ức cũ và mới
                        merged_importance = max(
                            int(best_match.get("importance", 3)),
                            int(mem["importance"])
                        )
                        self.memoryRepository.update_memory(
                            memory_id=best_match["id"],
                            content=mem["content"],
                            category=mem["category"],
                            importance=merged_importance,
                            source_conversation_id=self.conversation_id
                        )
                        updated_count += 1
                        print(
                            f"[MEMORY] Updated ID={best_match['id']} "
                            f"(sim={best_score:.3f}): {mem['content']}"
                        )
                    else:
                        to_insert.append(mem)

                saved_count = 0
                if to_insert:
                    saved_count = self.memoryRepository.save_memories(
                        memories=to_insert,
                        source_conversation_id=self.conversation_id
                    )

                print(
                    f"[MEMORY] Extracted: {len(memories)} | "
                    f"Saved: {saved_count} | Updated: {updated_count}"
                )
            else:
                print("[MEMORY] Extracted: 0")

        except Exception as error:
            # Memory extraction failure should not break chatting
            print(f"[MEMORY ERROR] {error}")

        return {
            "content": assistant_content,
            "memories": memories
        }

    def reset(self, title: str = "New conversation") -> None:
        self.conversation_id = (
            self.conversationRepository.create_conversation(title)
        )
        self.messages.clear()

    def get_history(self) -> list:
        return self.messages.copy()