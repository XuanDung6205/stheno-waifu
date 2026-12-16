from .reranker.reranker import MemoryReranker


class MemoryRetriever:
    def __init__(self, reranker: MemoryReranker | None = None):
        # Load model 1 lần duy nhất khi khởi tạo MemoryRetriever
        self.reranker = reranker or MemoryReranker()

    def retrieve(
        self,
        query: str,
        candidates: list[dict],
        top_n: int = 4,
        min_score: float = 0.35,
    ) -> list[dict]:
        if not candidates:
            return []

        if self.reranker is None:
            return candidates[:top_n]

        docs = [item.get("content", "") for item in candidates]
        rerank_scores = self.reranker.rerank(query, docs)

        ranked = []
        rejected = []
        for item, r_score in zip(candidates, rerank_scores):
            # Đồng bộ với cột 'importance' (thang 1-5) từ memory_repository
            raw_imp = item.get("importance", item.get("important", 3))
            imp_norm = min(max(float(raw_imp), 0.0) / 5.0, 1.0)
            final_score = 0.85 * r_score + 0.15 * imp_norm

            enriched = dict(item)
            enriched["rerank_score"] = r_score
            enriched["final_score"] = final_score

            if r_score < min_score:
                rejected.append((enriched, f"rerank score dưới ngưỡng {min_score:.4f}"))
            else:
                ranked.append(enriched)

        ranked.sort(key=lambda x: x["final_score"], reverse=True)
        selected = ranked[:top_n]
        rejected.extend(
            (item, f"vượt quá giới hạn top_n={top_n}")
            for item in ranked[top_n:]
        )

        print(f"\n========== RERANKER REJECTED ({len(rejected)}/{len(candidates)}) ==========")
        if rejected:
            for item, reason in rejected:
                print(
                    f"ID={item.get('id', 'N/A')} | "
                    f"rerank={item['rerank_score']:.4f} | "
                    f"final={item['final_score']:.4f} | "
                    f"reason={reason} | "
                    f"{item.get('content', '')}"
                )
        else:
            print("No candidates rejected by reranker.")
        print("===============================================================\n")

        return selected
