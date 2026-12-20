import re
import time
import unicodedata

from src.brain.ollama_client import chat, extract_memories
from src.core.conversation_repository import ConversationRepository
from src.memory.entity_tracker import (
    DEFAULT_ALIAS_MAP,
    SELF_PARTICIPANTS,
    EntityTracker,
    postprocess_entities,
    resolve_coref,
)
from src.memory.gliner_ort import GLiNEROnnxRunner
from src.memory.memory_repository import MemoryRepository
from src.memory.memory_retriever import MemoryRetriever
from src.memory.vector.query_embedder import HorizonQueryEmbedder, _get_similarity
from src.memory.vector.search_vector import search_memories as vector_search_memories

DEFAULT_NER_LABELS = [
    "person",
    "device",
    "hardware",
    "software",
    "game",
    "place",
    "vehicle",
    "organization",
]


def _clean_for_ner(text: str) -> str:
    """Chuẩn hóa tối thiểu cho GLiNER: NFC + gộp khoảng trắng, giữ nguyên hoa/thường và dấu câu."""
    return re.sub(r"\s+", " ", unicodedata.normalize("NFC", text)).strip()


def _format_tracker_stack(tracker: EntityTracker) -> str:
    if not tracker.entities:
        return "  (rỗng)"
    lines = []
    # In từ mới nhất -> cũ nhất cho dễ nhìn thứ tự ưu tiên của resolve_coref
    for idx, e in enumerate(reversed(tracker.entities), start=1):
        lines.append(
            f"  [{idx:>2}] T{e.turn:<2} | {e.by:<6} | {e.coarse_type:<7} | "
            f"{e.source:<6} | score={e.score:.2f} | {e.text!r} ({e.label})"
        )
    return "\n".join(lines)


def _print_ner_debug(
    title: str,
    raw_text: str,
    raw_preds: list[dict],
    processed: list[dict],
    elapsed_ms: float,
    turn_id: int,
    stack_before: list[str] | None = None,
    coref_res: dict | None = None,
    tracker_after: EntityTracker | None = None,
    extra_note: str | None = None,
) -> None:
    print(f"\n========== {title} (T{turn_id} | {elapsed_ms:.1f} ms) ==========")
    print(f"Input          : {raw_text!r}")

    if raw_preds:
        raw_str = ", ".join(
            f"{p['text']!r}=>{p['label']}({p['score']:.2f})" for p in raw_preds
        )
    else:
        raw_str = "(rỗng)"
    print(f"Raw GLiNER     : {raw_str}")

    if processed:
        proc_str = ", ".join(
            f"{e['text']!r}[{e['coarse_type']}:{e['source']}:{e['score']:.2f}|{e['label']}]"
            for e in processed
        )
    else:
        proc_str = "(rỗng)"
    print(f"Postprocessed  : {proc_str}")

    if stack_before is not None:
        print("Stack BEFORE   :")
        print("\n".join(stack_before) if stack_before else "  (rỗng)")

    if coref_res is not None:
        matched = [
            f"{e.text!r}[{e.coarse_type}:T{e.turn}:{e.by}]"
            for e in coref_res["matched_entities"]
        ]
        print(
            f"Coref          : needs={coref_res['needs_context']} | "
            f"pronoun={coref_res['pronoun']!r} | matched={matched}"
        )
        if coref_res["q_resolved"] != coref_res["q_raw"]:
            print(f"Vector query   : {coref_res['q_resolved']!r}")
        if coref_res.get("q_rerank", coref_res["q_raw"]) != coref_res["q_raw"]:
            print(f"Rerank query   : {coref_res['q_rerank']!r}")

    if tracker_after is not None:
        print("Stack AFTER    :")
        print(_format_tracker_stack(tracker_after))

    if extra_note:
        print(f"Note           : {extra_note}")
    print("=" * (22 + len(title)))


class Conversation:

    def __init__(
        self,
        max_history_turns: int = 10,
        conversationRepository=None,
        memoryRepository=None,
        memoryRetriever=None,
        nerRunner=None,
        entityTracker=None,
        ner_threshold: float = 0.45,
        ner_labels: list[str] | None = None,
        enable_ner: bool = True,
        assistant_gliner_min_score: float = 0.85,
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

        self.enable_ner = enable_ner
        self.ner_threshold = ner_threshold
        self.ner_labels = ner_labels or DEFAULT_NER_LABELS
        self.assistant_gliner_min_score = assistant_gliner_min_score
        self.nerRunner = None
        self.entityTracker = entityTracker or EntityTracker()
        self._turn_id = 0

        if self.enable_ner:
            if nerRunner is not None:
                self.nerRunner = nerRunner
            else:
                try:
                    t_ner_load = time.perf_counter()
                    self.nerRunner = GLiNEROnnxRunner(
                        model_dir="models/gliner_multi-v2.1-onnx",
                        onnx_file="model_emb_w4.onnx",
                    )
                    print(
                        f"[NER] Loaded model_emb_w4.onnx in "
                        f"{time.perf_counter() - t_ner_load:.2f}s"
                    )
                except Exception as exc:
                    print(f"[NER WARNING] Không load được GLiNEROnnxRunner, tắt NER: {exc}")
                    self.enable_ner = False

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
                self.max_messages,
            )
        )

        print(f"[MEMORY] Restored {len(self.messages)} messages")

        # Warm Entity Stack từ 4 message gần nhất (nếu CLI vừa mở lại)
        if self.enable_ner and self.messages:
            self._warmup_entity_stack(last_n=4)

    def _extract_entities_detailed(self, text: str) -> tuple[list[dict], list[dict]]:
        """Trả về (raw_gliner_preds, postprocessed_entities)."""
        if not self.enable_ner or self.nerRunner is None:
            return [], []
        cleaned = _clean_for_ner(text)
        if not cleaned:
            return [], []
        raw_preds = self.nerRunner.predict_entities(
            cleaned,
            self.ner_labels,
            threshold=self.ner_threshold,
        )
        processed = postprocess_entities(
            cleaned,
            raw_preds,
            alias_map=DEFAULT_ALIAS_MAP,
            use_regex=True,
        )
        return raw_preds, processed

    def _extract_entities(self, text: str) -> list[dict]:
        _, processed = self._extract_entities_detailed(text)
        return processed

    def _filter_tracker_entities(
        self,
        entities: list[dict],
        speaker: str,
    ) -> tuple[list[dict], list[str]]:
        """Lọc tên Dũng/Stheno và rác GLiNER điểm thấp từ câu trả lời của Stheno."""
        kept: list[dict] = []
        dropped: list[str] = []
        for e in entities:
            low = e["text"].lower().strip()
            if low in SELF_PARTICIPANTS:
                dropped.append(f"{e['text']!r}(self)")
                continue
            if (
                speaker == "stheno"
                and e["source"] not in {"alias", "regex"}
                and e["score"] < self.assistant_gliner_min_score
            ):
                dropped.append(f"{e['text']!r}({e['score']:.2f})")
                continue
            kept.append(e)
        return kept, dropped

    def _warmup_entity_stack(self, last_n: int = 4) -> None:
        try:
            for msg in self.messages[-last_n:]:
                self._turn_id += 1
                content = (msg.get("content") or "").strip()
                if not content:
                    continue
                speaker = "stheno" if msg.get("role") == "assistant" else "user"
                ents, _ = self._filter_tracker_entities(
                    self._extract_entities(content),
                    speaker=speaker,
                )
                if ents:
                    self.entityTracker.update(
                        ents, speaker=speaker, turn_id=self._turn_id
                    )
            print(f"[NER WARMUP]\n{_format_tracker_stack(self.entityTracker)}")
        except Exception as exc:
            print(f"[NER WARNING] Warmup EntityTracker lỗi: {exc}")

    def send(self, message: str) -> dict:
        if not isinstance(message, str) or not message.strip():
            raise ValueError("Message cannot be empty!")

        # Bước 0: NER + EntityTracker (resolve_coref TRƯỚC, bump/update SAU)
        t_ner_ms = 0.0
        cur_entities: list[dict] = []
        matched_entities = []
        coref_pronoun: str | None = None
        cleaned_msg = _clean_for_ner(message)
        vector_query = message
        rerank_raw_query = cleaned_msg

        if self.enable_ner and self.nerRunner is not None:
            t_ner_start = time.perf_counter()
            self._turn_id += 1
            user_turn_id = self._turn_id

            stack_before_lines = _format_tracker_stack(self.entityTracker).splitlines()
            raw_preds, raw_processed = self._extract_entities_detailed(cleaned_msg)
            cur_entities, dropped_user = self._filter_tracker_entities(
                raw_processed,
                speaker="user",
            )

            coref_res = resolve_coref(cleaned_msg, self.entityTracker, max_entities=2)
            vector_query = coref_res["q_resolved"]
            rerank_raw_query = coref_res.get("q_rerank", coref_res["q_raw"])
            matched_entities = coref_res["matched_entities"]
            coref_pronoun = coref_res["pronoun"]

            if matched_entities:
                self.entityTracker.bump(matched_entities, turn_id=user_turn_id)
            if cur_entities:
                self.entityTracker.update(
                    cur_entities, speaker="user", turn_id=user_turn_id
                )

            t_ner_ms = (time.perf_counter() - t_ner_start) * 1000.0
            user_note = f"Dropped: {', '.join(dropped_user)}" if dropped_user else None
            _print_ner_debug(
                title="NER USER",
                raw_text=cleaned_msg,
                raw_preds=raw_preds,
                processed=cur_entities,
                elapsed_ms=t_ner_ms,
                turn_id=user_turn_id,
                stack_before=stack_before_lines,
                coref_res=coref_res,
                tracker_after=self.entityTracker,
                extra_note=user_note,
            )

        # Bước 1: Bóc ứng viên bằng Vector Search (dùng q_resolved có '|' để _split_coref_prefix hoạt động)
        t_vec_start = time.perf_counter()
        search_result = vector_search_memories(
            user_message=vector_query,
            conversation_id=self.conversation_id,
            prev_user_turns=0,
            embedder=self.embedder,
        )
        t_vec_ms = (time.perf_counter() - t_vec_start) * 1000.0
        raw_memories = search_result.get("results", [])

        print("\n[CONVERSATION DEBUG]")
        print("Conversation ID:", self.conversation_id)
        print("History length :", len(self.messages))
        print("Raw message    :", repr(message))
        if self.enable_ner:
            print(
                f"NER ({t_ner_ms:.1f} ms)  : entities="
                f"{[(e['text'], e['coarse_type']) for e in cur_entities]} | "
                f"pronoun={coref_pronoun!r} | "
                f"coref={[e.text for e in matched_entities]}"
            )
            if vector_query != cleaned_msg:
                print("Vector coref   :", repr(vector_query))
            if rerank_raw_query != cleaned_msg:
                print("Rerank coref   :", repr(rerank_raw_query))
        print("Vector query   :", repr(search_result.get("query_text", "")))
        print(
            f"Vector config  : subjects={search_result.get('target_subjects', [])} | "
            f"min_score={search_result.get('min_score', 'N/A')} | "
            f"elapsed={t_vec_ms:.1f} ms"
        )

        # Debug 1: In danh sách raw memories từ vector search (kèm alias & rerank_doc)
        print(f"\n========== RAW MEMORIES (VECTOR: {len(raw_memories)}) ==========")
        if raw_memories:
            for index, memory in enumerate(raw_memories, start=1):
                sim = _get_similarity(memory)
                if "matched_alias" in memory:
                    alias_val = memory.get("matched_alias")
                    alias_str = repr(alias_val) if alias_val else "<NULL/content>"
                else:
                    alias_str = "<missing key>"

                print(
                    f"[{index}] ID={memory.get('id', 'N/A')} | "
                    f"sim={sim:.4f} | "
                    f"sub={memory.get('subject', 'N/A')} | "
                    f"imp={memory.get('importance', 'N/A')} | "
                    f"alias={alias_str}"
                )
                print(f"    content   : {memory.get('content', 'N/A')}")
                if "rerank_doc" in memory:
                    if memory["rerank_doc"] != memory.get("content"):
                        print(f"    rerank_doc: {memory['rerank_doc']}")
                    else:
                        print("    rerank_doc: <giống content, không có alias>")
        else:
            print("No raw memories found from vector search.")
        print("=====================================================")

        # Bước 2: Chấm điểm lại bằng Cross-Encoder reranker bản old
        # (đổi ngôi Dũng/Stheno, giữ nguyên từ để hỏi, không dùng ' | ', chỉ chấm trên content gốc)
        rerank_query = self.embedder.build_reranker_query(
            user_message=rerank_raw_query,
            db_path=None,
            conversation_id=self.conversation_id,
            prev_user_turns=0,
            map_pronouns=True,
            strip_filler=True,
            allow_attach_prev=False,
            raw_user_message=message,
        )
        # Fallback siêu nhẹ: nếu coref rỗng và câu < 3 từ thì ghép lượt user gần nhất từ RAM self.messages
        if (
            rerank_query
            and len(rerank_query.split()) < 3
            and not matched_entities
            and rerank_raw_query == cleaned_msg
        ):
            prev_user = next(
                (
                    " ".join(m["content"].split())
                    for m in reversed(self.messages)
                    if m.get("role") == "user" and m.get("content", "").strip()
                ),
                "",
            )
            if prev_user:
                prev_norm = self.embedder.normalize_single_query(
                    prev_user,
                    trim_noise=False,
                    map_pronouns=True,
                    strip_filler=True,
                )
                if prev_norm and prev_norm != rerank_query:
                    rerank_query = f"{prev_norm.rstrip('.?! ')}. {rerank_query}"

        print(
            f"\n[RERANKER INPUT] words={len(rerank_query.split())} | "
            f"doc_mode=content"
        )
        print(f"  query: {rerank_query!r}")

        t_rr_start = time.perf_counter()
        memory_list = self.memoryRetriever.retrieve(
            query=rerank_query,
            candidates=raw_memories,
            top_n=4,
            min_score=0.35,
            use_rerank_doc=False,
        )
        t_rr_ms = (time.perf_counter() - t_rr_start) * 1000.0

        # Debug retrieved memories
        print(
            f"\n========== RETRIEVED MEMORIES ({len(memory_list)}/{len(raw_memories)} | "
            f"{t_rr_ms:.1f} ms) =========="
        )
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
                if memory.get("matched_alias"):
                    print(f"    Alias hit:   {memory['matched_alias']}")
                print(f"    Content:     {memory.get('content', 'N/A')}")
        else:
            print("No relevant memories found.")
        print("=================================================\n")

        # Request 1: Normal conversation (vẫn gửi message gốc, KHÔNG gửi vector_query/rerank_query)
        assistant_content = chat(
            message=message,
            history=self.messages,
            memories=memory_list,
        )

        if not isinstance(assistant_content, str):
            raise TypeError("Invalid assistant content!")

        assistant_content = assistant_content.strip()
        if not assistant_content:
            raise ValueError("Assistant content cannot be empty!")

        # Cập nhật Entity Stack từ câu trả lời của Stheno (chỉ giữ alias/regex hoặc GLiNER >= 0.85, bỏ Dũng/Stheno)
        if self.enable_ner and self.nerRunner is not None:
            try:
                t_aner_start = time.perf_counter()
                asst_raw, asst_processed = self._extract_entities_detailed(assistant_content)
                asst_entities, dropped_asst = self._filter_tracker_entities(
                    asst_processed,
                    speaker="stheno",
                )
                if asst_entities:
                    self._turn_id += 1
                    self.entityTracker.update(
                        asst_entities,
                        speaker="stheno",
                        turn_id=self._turn_id,
                    )
                t_aner_ms = (time.perf_counter() - t_aner_start) * 1000.0
                asst_note = (
                    f"Dropped: {', '.join(dropped_asst)}"
                    if dropped_asst
                    else "Chỉ giữ alias/regex hoặc GLiNER >= 0.85 (đã bỏ Dũng/Stheno)."
                )
                _print_ner_debug(
                    title="NER STHENO",
                    raw_text=assistant_content,
                    raw_preds=asst_raw,
                    processed=asst_entities,
                    elapsed_ms=t_aner_ms,
                    turn_id=self._turn_id,
                    tracker_after=self.entityTracker,
                    extra_note=asst_note,
                )
            except Exception as exc:
                print(f"[NER WARNING] Quét entity câu trả lời lỗi: {exc}")

        # Save conversation & update RAM history trước khi tách kí ức
        self.conversationRepository.save_exchange(
            self.conversation_id,
            message,
            assistant_content,
        )

        self.messages.extend([
            {
                "role": "user",
                "content": message,
            },
            {
                "role": "assistant",
                "content": assistant_content,
            },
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
                        prev_user_turns=0,
                        user_top_k=10,
                        embedder=self.embedder,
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
                            int(mem["importance"]),
                        )
                        self.memoryRepository.update_memory(
                            memory_id=best_match["id"],
                            content=mem["content"],
                            category=mem["category"],
                            importance=merged_importance,
                            source_conversation_id=self.conversation_id,
                        )
                        updated_count += 1
                        print(
                            f"[MEMORY] Updated ID={best_match['id']} "
                            f"(sim={best_score:.3f}, alias={best_match.get('matched_alias')!r}): "
                            f"{mem['content']}"
                        )
                    else:
                        if best_match is not None:
                            print(
                                f"[MEMORY] Insert new (closest ID={best_match['id']}, "
                                f"sim={best_score:.3f} < {similarity_threshold:.2f}, "
                                f"alias={best_match.get('matched_alias')!r}): {mem['content']}"
                            )
                        to_insert.append(mem)

                saved_count = 0
                if to_insert:
                    saved_count = self.memoryRepository.save_memories(
                        memories=to_insert,
                        source_conversation_id=self.conversation_id,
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
            "memories": memories,
        }

    def reset(self, title: str = "New conversation") -> None:
        self.conversation_id = (
            self.conversationRepository.create_conversation(title)
        )
        self.messages.clear()
        self.entityTracker.entities.clear()
        self._turn_id = 0

    def get_history(self) -> list:
        return self.messages.copy()