from src.brain.ollama_client import chat, extract_memories
from src.core.conversation_repository import ConversationRepository
from src.memory.memory_repository import MemoryRepository
from src.memory.vector.search_vector import search_memories as vector_search_memories
from src.memory.vector.query_embedder import HorizonQueryEmbedder, _get_similarity
from src.memory.memory_retriever import MemoryRetriever


class Conversation:

    def __init__(
        self,
        max_history_turns: int = 10,
        conversationRepository=None,
        memoryRepository=None,
        memoryRetriever=None,
    ):
        if max_history_turns < 1:
            raise ValueError("max_history_turns must be positive")

        self.conversationRepository = (
            conversationRepository or ConversationRepository()
        )
        self.memoryRepository = (
            memoryRepository or MemoryRepository()
        )
        self.memoryRetriever = (
            memoryRetriever or MemoryRetriever()
        )
        self.embedder = HorizonQueryEmbedder.get_instance()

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

    def send(self, message: str) -> dict:
        if not isinstance(message, str) or not message.strip():
            raise ValueError("Message cannot be empty!")

        print("\n[CONVERSATION DEBUG]")
        print("Conversation ID:", self.conversation_id)
        print("History length:", len(self.messages))

        # Bước 1: Bóc ứng viên bằng vector search
        search_result = vector_search_memories(
            user_message=message,
            conversation_id=self.conversation_id,
            embedder=self.embedder
        )
        raw_memories = search_result.get("results", [])

        # Debug 1: In danh sách raw memories từ vector search
        print(f"\n========== RAW MEMORIES (VECTOR: {len(raw_memories)}) ==========")
        if raw_memories:
            for index, memory in enumerate(raw_memories, start=1):
                sim = _get_similarity(memory)
                print(
                    f"[{index}] ID={memory.get('id', 'N/A')} | "
                    f"sim={sim:.4f} | "
                    f"sub={memory.get('subject', 'N/A')} | "
                    f"imp={memory.get('importance', 'N/A')} | "
                    f"{memory.get('content', 'N/A')}"
                )
        else:
            print("No raw memories found from vector search.")
        print("=====================================================")

        rerank_query = self.embedder.normalize_single_query(message, trim_noise=False) or message
        # Bước 2: Chấm điểm lại bằng Cross-Encoder reranker và lọc nhiễu
        current_msg = " ".join(message.split())
        if len(current_msg.split()) < 8:
            prev_user = next(
                (
                    " ".join(m["content"].split())
                    for m in reversed(self.messages)
                    if m.get("role") == "user" and m.get("content", "").strip()
                ),
                "",
            )
            rerank_query = f"{prev_user} | {current_msg}" if prev_user else current_msg
        else:
            rerank_query = current_msg
        
        memory_list = self.memoryRetriever.retrieve(
            query=rerank_query,
            candidates=raw_memories,
            top_n=4,
            min_score=0.35
        )

        # Debug retrieved memories
        print(f"\n========== RETRIEVED MEMORIES ({len(memory_list)}/{len(raw_memories)}) ==========")
        if memory_list:
            for index, memory in enumerate(memory_list, start=1):
                r_score = memory.get("rerank_score")
                f_score = memory.get("final_score")
                score_str = (
                    f"rerank={r_score:.4f} | final={f_score:.4f}"
                    if r_score is not None else "N/A"
                )
                print(f"\n[{index}] Memory ID: {memory.get('id', 'N/A')} ({score_str})")
                print(f"    Category:    {memory.get('category', 'N/A')}")
                print(f"    Subject:     {memory.get('subject', 'N/A')}")
                print(f"    Importance:  {memory.get('importance', 'N/A')}")
                print(f"    Content:     {memory.get('content', 'N/A')}")
        else:
            print("No relevant memories found.")
        print("=================================================\n")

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
                        user_top_k=10,
                        embedder=self.embedder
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