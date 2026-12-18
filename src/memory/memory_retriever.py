from .reranker.reranker import MemoryReranker
_UNSET = object()

class MemoryRetriever:
    def __init__(self, reranker: MemoryReranker | None = _UNSET):
        # Load model 1 lần duy nhất; nếu truyền tường minh reranker=None thì tắt reranker
        self.reranker = MemoryReranker() if reranker is _UNSET else reranker

    def retrieve(
        self,
        query: str,
        candidates: list[dict],
        top_n: int = 4,
        min_score: float = 0.50,
        importance_weight: float = 0.05,
    ) -> list[dict]:
        if not candidates:
            return []

        if self.reranker is None:
            return candidates[:top_n]

        q = (query or "").strip()
        if not q:
            return []

        docs = [item.get("rerank_doc", item.get("content", "")) for item in candidates]
        rerank_scores = self.reranker.rerank(q, docs)

        rel_weight = 1.0 - importance_weight
        ranked = []
        rejected = []
        for item, r_score in zip(candidates, rerank_scores):
            raw_imp = item.get("importance", item.get("important", 3))
            imp_norm = min(max(float(raw_imp), 0.0) / 5.0, 1.0)
            final_score = rel_weight * r_score + importance_weight * imp_norm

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

        print(f"\n========== RERANKER QUERY ==========\n{q}")
        print(f"---------- SELECTED ({len(selected)}/{len(candidates)}) ----------")
        if selected:
            for item in selected:
                print(
                    f"ID={item.get('id', 'N/A')} | "
                    f"rerank={item['rerank_score']:.4f} | "
                    f"final={item['final_score']:.4f} | "
                    f"{item.get('content', '')}"
                )
        else:
            print("No candidates passed threshold.")

        print(f"---------- REJECTED ({len(rejected)}/{len(candidates)}) ----------")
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
