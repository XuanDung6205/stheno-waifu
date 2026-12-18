from __future__ import annotations

import argparse
from collections import defaultdict
from dataclasses import dataclass
import json
from pathlib import Path
import re
import sqlite3
import sys
import time
from typing import Callable
import zlib

import numpy as np

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

# ==============================================================================
# CẤU HÌNH MẶC ĐỊNH
# ==============================================================================
DEFAULT_DB_PATH = PROJECT_ROOT / "data" / "stheno.db"
CONTENT_COL = "content"  # Đổi nếu cột nội dung trong bảng `memories` tên khác
DEFAULT_THRESHOLD = 0.65
DEFAULT_TOP_K = 5


# ==============================================================================
# ADAPTER: GẮN MODEL THẬT CỦA STHENO Ở ĐÂY
# ==============================================================================
def build_query_cleaner() -> Callable[[str], str]:
    """
    Tùy chọn: gắn hàm clean_query_for_embedding sẵn có trong dự án.
    Ví dụ:
        from your_module import clean_query_for_embedding
        return clean_query_for_embedding
    """
    return lambda q: q.strip()


def build_embed_fn(use_mock: bool) -> Callable[[list[str]], np.ndarray]:
    """
    Trả về hàm nhận list[str] -> np.ndarray shape (N, D), float32, L2-normalized.
    """
    if use_mock:
        print("[WARN] Đang chạy MOCK embedder (chỉ dùng kiểm tra script/DB, không dùng kết luận).")
        return _mock_embed

    from src.memory.vector.query_embedder import HorizonQueryEmbedder

    embedder = HorizonQueryEmbedder.get_instance()

    def _embed(texts: list[str]) -> np.ndarray:
        vectors = [embedder.embed_message(text, db_path=None) for text in texts]
        if not vectors:
            return np.empty((0, 0), dtype=np.float32)
        return np.stack(vectors).astype(np.float32, copy=False)

    return _embed


def build_rerank_fn(use_mock: bool) -> Callable[[str, list[str]], list[float]]:
    """
    Trả về hàm nhận (query: str, docs: list[str]) -> list[float] (điểm càng cao càng liên quan).
    """
    if use_mock:
        print("[WARN] Đang chạy MOCK reranker (chỉ dùng kiểm tra script/DB, không dùng kết luận).")
        return _mock_rerank

    from src.memory.reranker.reranker import MemoryReranker

    reranker = MemoryReranker(
        model_dir=PROJECT_ROOT / "models" / "vietnamese_reranker_int8"
    )
    return reranker.rerank


# ==============================================================================
# CÁC HÀM PHỤ TRỢ & MOCK
# ==============================================================================
def l2_normalize(vecs: np.ndarray) -> np.ndarray:
    arr = np.asarray(vecs, dtype=np.float32)
    if arr.ndim == 1:
        return arr / (float(np.linalg.norm(arr)) + 1e-12)
    norms = np.linalg.norm(arr, axis=1, keepdims=True)
    return arr / (norms + 1e-12)


def _mock_embed(texts: list[str], dim: int = 512) -> np.ndarray:
    vecs = np.zeros((len(texts), dim), dtype=np.float32)
    for i, text in enumerate(texts):
        s = re.sub(r"\s+", " ", text.lower().strip())
        tokens = re.findall(r"\w+", s)
        ngrams = [s[j : j + 3] for j in range(max(0, len(s) - 2))]
        for feat in tokens + ngrams:
            idx = zlib.crc32(feat.encode("utf-8")) % dim
            vecs[i, idx] += 1.0
    return l2_normalize(vecs)


def _mock_rerank(query: str, docs: list[str]) -> list[float]:
    q_tokens = set(re.findall(r"\w+", query.lower()))
    if not q_tokens:
        return [0.0 for _ in docs]
    scores: list[float] = []
    for doc in docs:
        d_low = doc.lower()
        d_tokens = set(re.findall(r"\w+", d_low))
        overlap = len(q_tokens & d_tokens) / max(len(q_tokens), 1)
        bonus = 0.2 if query.lower().strip("?.,!") in d_low else 0.0
        scores.append(overlap + bonus)
    return scores


# ==============================================================================
# DATA MODEL & BỘ TEST BÁM SÁT MEMORIES CỦA DŨNG
# ==============================================================================
@dataclass(frozen=True)
class MemoryRecord:
    id: int
    content: str
    aliases: list[str]  # chỉ các alias khác NULL/rỗng, đã khử trùng lặp


@dataclass(frozen=True)
class DocEntry:
    memory_id: int
    text: str
    alias: str | None = None
    is_fallback: bool = False


@dataclass(frozen=True)
class TestCase:
    query: str
    gold_ids: list[int]  # [] = câu hỏi nhiễu (không khớp memory nào)
    hard_neg_ids: list[int]
    category: str


TEST_CASES: list[TestCase] = [
    # --- 1. Khớp qua từ khóa / viết tắt / từ địa phương (alias mạnh) ---
    TestCase("Dũng đang dùng VGA gì vậy?", [11], [35], "alias_synonym"),
    TestCase("tình hình ĐATN của Dũng sao rồi?", [6], [5, 7, 38], "alias_synonym"),
    TestCase("con game xe tăng Dũng hay chơi tên gì?", [32], [16, 37], "alias_synonym"),
    TestCase("bàn phím cơ mới mua của Dũng là loại nào?", [35], [11], "alias_synonym"),
    TestCase("ba Dũng tính cách thế nào?", [21], [22, 23], "alias_synonym"),
    TestCase("má của Dũng có nghiêm khắc như ba không?", [22], [21], "alias_synonym"),
    TestCase("Dũng có đang đi intern ở công ty nào không?", [7], [6, 8], "alias_synonym"),
    TestCase("graph algorithm có phải thế mạnh của Dũng không?", [1], [3, 4], "alias_synonym"),
    TestCase("Dũng có định theo Java Backend sau khi ra trường không?", [8], [1, 7], "alias_synonym"),
    TestCase("dự án AI offline Dũng đang làm tên là gì?", [9], [10, 38], "alias_synonym"),
    TestCase("SV năm cuối là nói về Dũng đúng không?", [5], [6, 7], "alias_synonym"),
    TestCase("món ăn Việt nào Dũng thích nhất?", [14], [29, 36], "alias_synonym"),

    # --- 2. Phân biệt chủ thể (Dũng vs Stheno vs Bảo) — hard negative nặng ---
    TestCase("Stheno thích màu gì?", [27], [15], "disambig_owner"),
    TestCase("Dũng thích màu gì?", [15], [27], "disambig_owner"),
    TestCase("Stheno thích chó hay mèo?", [24], [12], "disambig_owner"),
    TestCase("Dũng thích mèo hơn chó đúng không?", [12], [24], "disambig_owner"),
    TestCase("Stheno thích ăn món gì?", [29], [14, 36], "disambig_owner"),
    TestCase("Stheno thích uống nước gì nhất?", [36], [29, 14], "disambig_owner"),
    TestCase("Dũng có thích ăn bánh mì không?", [14], [29], "disambig_owner"),
    TestCase("Bảo đang học ngôn ngữ lập trình gì?", [19], [1, 8, 18], "disambig_owner"),
    TestCase("Bảo thích con vật nào?", [20], [12, 24, 18], "cross_memory_alias"),
    TestCase("bạn thân của Dũng tính cách ra sao?", [18], [19, 20], "disambig_owner"),

    # --- 3. Ngữ nghĩa thuần trong content (bao gồm memory alias NULL) ---
    TestCase("Dũng có thích khủng long không?", [13], [12, 20], "content_null_alias"),
    TestCase("Dũng có thích chơi game không?", [16, 32], [37], "content_null_alias"),
    TestCase("bài nhạc Interlinked Dũng có hay nghe không?", [34], [16, 25], "content_heavy"),
    TestCase("Dũng từng đạt AC bài thuật toán khó chưa?", [4], [1, 3], "content_heavy"),
    TestCase("Stheno hay đọc sách vào lúc nào?", [26], [25], "content_heavy"),
    TestCase("Dũng đang xây công trình gì trong Minecraft?", [37], [32, 16], "content_heavy"),
    TestCase("mục tiêu xây dựng Stheno thành kiểu AI nào?", [10], [9, 30], "content_heavy"),
    TestCase("Stheno có muốn phải dịch sang tiếng Việt không?", [31], [30], "content_heavy"),
    TestCase("Dũng có chị em gái không?", [23], [21, 22], "content_heavy"),
    TestCase("Dũng có tự ép mình phải thành lập trình viên xuất sắc không?", [3], [1, 2, 4], "content_heavy"),

    # --- 4. Câu nhiễu (kiểm tra False Positive theo threshold) ---
    TestCase("hôm nay trời ở Tây Ninh có mưa không?", [], [], "noise"),
    TestCase("xe chạy nóng máy rồi khó đề lại quá", [], [], "noise"),
    TestCase("cách cấu hình docker compose với nginx", [], [], "noise"),
]


# ==============================================================================
# CÁC CHIẾN LƯỢC CONCAT ĐỂ BENCHMARK
# ==============================================================================
def build_docs(
    memories: list[MemoryRecord],
    strategy: str,
) -> list[DocEntry]:
    """
    - Nhóm per-alias: mỗi dòng (memory_id, alias) tạo 1 DocEntry.
      Nếu memory không có alias nào khác NULL -> fallback 1 dòng bằng content
      để không bị rớt các memory 13, 16, 28, 38, 39 khi so sánh công bằng.
    - Nhóm grouped (content_only, content_all_aliases): đúng 1 DocEntry / memory.
    """
    docs: list[DocEntry] = []
    for m in memories:
        if strategy == "content_only":
            docs.append(DocEntry(m.id, m.content))
            continue

        if strategy == "content_all_aliases":
            if m.aliases:
                joined = ", ".join(m.aliases)
                text = f"{m.content} | {joined}"
            else:
                text = m.content
            docs.append(DocEntry(m.id, text))
            continue

        if not m.aliases:
            docs.append(DocEntry(m.id, m.content, alias=None, is_fallback=True))
            continue

        for alias in m.aliases:
            if strategy == "alias_only":
                text = alias
            elif strategy == "alias_colon_content":
                text = f"{alias}: {m.content}"
            elif strategy == "alias_dash_content":
                text = f"{alias} - {m.content}"
            elif strategy == "alias_newline_content":
                text = f"{alias}\n{m.content}"
            elif strategy == "content_paren_alias":
                text = f"{m.content} ({alias})"
            elif strategy == "content_pipe_alias":
                text = f"{m.content} | {alias}"
            elif strategy == "structured_label":
                text = f"Từ khóa: {alias}\nNội dung: {m.content}"
            else:
                raise ValueError(f"Chiến lược không hợp lệ: {strategy}")
            docs.append(DocEntry(m.id, text, alias=alias))
    return docs


STRATEGIES: list[str] = [
    "content_only",
    "alias_only",
    "alias_colon_content",
    "alias_dash_content",
    "alias_newline_content",
    "content_paren_alias",
    "content_pipe_alias",
    "structured_label",
    "content_all_aliases",
]


# ==============================================================================
# ĐỌC SQLITE (READ-ONLY)
# ==============================================================================
def load_data(db_path: Path, content_col: str) -> list[MemoryRecord]:
    if not db_path.exists():
        raise FileNotFoundError(f"Không tìm thấy database: {db_path}")

    uri = f"{db_path.resolve().as_uri()}?mode=ro"
    conn = sqlite3.connect(uri, uri=True)
    try:
        cur = conn.cursor()

        mem_cols = {row[1] for row in cur.execute("PRAGMA table_info(memories)").fetchall()}
        if not mem_cols:
            raise RuntimeError("Không tìm thấy bảng `memories` trong DB.")
        if "id" not in mem_cols or content_col not in mem_cols:
            raise RuntimeError(
                f"Bảng `memories` thiếu cột `id` hoặc `{content_col}`. "
                f"Các cột hiện có: {sorted(mem_cols)}"
            )

        alias_cols = {row[1] for row in cur.execute("PRAGMA table_info(memory_aliases)").fetchall()}
        if not {"memory_id", "alias"}.issubset(alias_cols):
            raise RuntimeError(
                f"Bảng `memory_aliases` thiếu cột `memory_id`/`alias`. "
                f"Các cột hiện có: {sorted(alias_cols)}"
            )

        mem_rows = cur.execute(
            f"SELECT id, {content_col} FROM memories ORDER BY id"
        ).fetchall()

        alias_rows = cur.execute(
            "SELECT memory_id, alias FROM memory_aliases ORDER BY memory_id, id"
        ).fetchall()
    finally:
        conn.close()

    aliases_by_mem: dict[int, list[str]] = defaultdict(list)
    for mem_id, alias in alias_rows:
        if alias is None:
            continue
        cleaned = str(alias).strip()
        if cleaned:
            aliases_by_mem[int(mem_id)].append(cleaned)

    records: list[MemoryRecord] = []
    for mem_id, content in mem_rows:
        mid = int(mem_id)
        dedup_aliases = list(dict.fromkeys(aliases_by_mem.get(mid, [])))
        records.append(MemoryRecord(mid, str(content).strip(), dedup_aliases))

    return records


def filter_valid_cases(cases: list[TestCase], valid_ids: set[int]) -> list[TestCase]:
    filtered: list[TestCase] = []
    for tc in cases:
        if not tc.gold_ids:
            filtered.append(tc)
            continue
        gold = [gid for gid in tc.gold_ids if gid in valid_ids]
        if not gold:
            print(f"[SKIP] Bỏ qua câu test thiếu gold_id trong DB: {tc.query}")
            continue
        hard_neg = [nid for nid in tc.hard_neg_ids if nid in valid_ids]
        filtered.append(TestCase(tc.query, gold, hard_neg, tc.category))
    return filtered


# ==============================================================================
# ĐÁNH GIÁ CHUNG
# ==============================================================================
def aggregate_by_memory(
    docs: list[DocEntry],
    scores: list[float] | np.ndarray,
) -> list[tuple[int, float, str]]:
    """
    Với chiến lược nhiều dòng/memory, gom theo memory_id và giữ điểm cao nhất (MAX).
    Trả về danh sách (memory_id, best_score, best_text) sắp xếp giảm dần.
    """
    best: dict[int, tuple[float, str]] = {}
    for doc, raw_score in zip(docs, scores):
        score = float(raw_score)
        prev = best.get(doc.memory_id)
        if prev is None or score > prev[0]:
            best[doc.memory_id] = (score, doc.text)
    ranked = [(mid, val[0], val[1]) for mid, val in best.items()]
    ranked.sort(key=lambda x: x[1], reverse=True)
    return ranked


def evaluate_rankings(
    cases: list[TestCase],
    rankings: list[list[tuple[int, float, str]]],
    threshold: float | None = None,
) -> tuple[dict[str, float], list[dict]]:
    pos_count = 0
    noise_count = 0
    hit1 = hit3 = hit5 = 0
    rr_sum = 0.0
    pos_score_sum = 0.0
    neg_score_sum = 0.0
    margin_sum = 0.0
    tp_thr = fp_thr = 0
    noise_max_sum = 0.0
    errors: list[dict] = []

    for tc, ranked in zip(cases, rankings):
        if not tc.gold_ids:
            noise_count += 1
            top_score = ranked[0][1] if ranked else 0.0
            noise_max_sum += top_score
            if threshold is not None and top_score >= threshold:
                fp_thr += 1
            continue

        pos_count += 1
        gold_set = set(tc.gold_ids)
        score_map = {mid: sc for mid, sc, _ in ranked}

        first_rank = None
        for idx, (mid, _, _) in enumerate(ranked, start=1):
            if mid in gold_set:
                first_rank = idx
                break

        if first_rank is not None:
            rr_sum += 1.0 / first_rank
            if first_rank <= 1:
                hit1 += 1
            if first_rank <= 3:
                hit3 += 1
            if first_rank <= 5:
                hit5 += 1

        gold_scores = [score_map[g] for g in tc.gold_ids if g in score_map]
        best_gold = max(gold_scores) if gold_scores else 0.0

        hn_scores = [score_map[n] for n in tc.hard_neg_ids if n in score_map]
        if hn_scores:
            hardest_wrong = max(hn_scores)
        else:
            wrong_scores = [sc for mid, sc, _ in ranked if mid not in gold_set]
            hardest_wrong = wrong_scores[0] if wrong_scores else 0.0

        pos_score_sum += best_gold
        neg_score_sum += hardest_wrong
        margin_sum += best_gold - hardest_wrong

        if threshold is not None and best_gold >= threshold:
            tp_thr += 1

        if first_rank is None or first_rank > 1:
            errors.append(
                {
                    "query": tc.query,
                    "category": tc.category,
                    "gold": tc.gold_ids,
                    "rank": first_rank,
                    "top3": [
                        {"id": mid, "score": round(sc, 4), "text": txt.replace("\n", " ↵ ")}
                        for mid, sc, txt in ranked[:3]
                    ],
                }
            )

    p = max(pos_count, 1)
    n = max(noise_count, 1)
    metrics = {
        "hit1": hit1 / p,
        "hit3": hit3 / p,
        "hit5": hit5 / p,
        "mrr": rr_sum / p,
        "pos_avg": pos_score_sum / p,
        "neg_avg": neg_score_sum / p,
        "margin": margin_sum / p,
        "noise_max_avg": noise_max_sum / n if noise_count else 0.0,
        "tp_thr": tp_thr,
        "pos_total": pos_count,
        "fp_thr": fp_thr,
        "noise_total": noise_count,
    }
    return metrics, errors


def print_table(title: str, rows: list[dict], show_threshold: bool) -> None:
    print(f"\n{'=' * 108}")
    print(title)
    print("=" * 108)
    header = (
        f"{'Strategy':<24} {'Docs':>4} {'Hit@1':>6} {'Hit@3':>6} {'Hit@5':>6} "
        f"{'MRR':>6} {'Pos':>6} {'HNeg':>6} {'Margin':>7} {'Noise':>6}"
    )
    if show_threshold:
        header += f" {'TP/FP':>8}"
    header += f" {'ms/q':>7}"
    print(header)
    print("-" * len(header))

    for r in rows:
        m = r["metrics"]
        line = (
            f"{r['strategy']:<24} {r['n_docs']:>4} "
            f"{m['hit1']:>6.3f} {m['hit3']:>6.3f} {m['hit5']:>6.3f} "
            f"{m['mrr']:>6.3f} {m['pos_avg']:>6.3f} {m['neg_avg']:>6.3f} "
            f"{m['margin']:>+7.3f} {m['noise_max_avg']:>6.3f}"
        )
        if show_threshold:
            line += f" {m['tp_thr']:>2}/{m['fp_thr']:<5}"
        line += f" {r['ms_per_query']:>7.1f}"
        print(line)


def print_errors(label: str, errors: list[dict], limit: int = 8) -> None:
    if not errors:
        print(f"\n[{label}] Không có lỗi Top-1 nào.")
        return
    print(f"\n[{label}] Các câu trượt Top-1 ({len(errors)} câu, hiển thị tối đa {limit}):")
    for e in errors[:limit]:
        print(f"  - [{e['category']}] {e['query']} | gold={e['gold']} (rank={e['rank']})")
        for item in e["top3"]:
            preview = item["text"]
            if len(preview) > 85:
                preview = preview[:82] + "..."
            print(f"      #{item['id']:<2} ({item['score']:+.4f}): {preview}")


# ==============================================================================
# MAIN BENCHMARK
# ==============================================================================
def main() -> None:
    parser = argparse.ArgumentParser(description="Benchmark cách concat content + alias cho Stheno")
    parser.add_argument("--db", type=Path, default=DEFAULT_DB_PATH, help="Đường dẫn tới stheno.db")
    parser.add_argument("--content-col", type=str, default=CONTENT_COL, help="Tên cột nội dung trong memories")
    parser.add_argument("--threshold", type=float, default=DEFAULT_THRESHOLD, help="Ngưỡng cosine kiểm tra TP/FP")
    parser.add_argument("--top-k", type=int, default=DEFAULT_TOP_K, help="Số memory Top-K chuyển sang reranker ở Phase 3")
    parser.add_argument("--skip-reranker", action="store_true", help="Chỉ benchmark Vector Search")
    parser.add_argument("--mock", action="store_true", help="Dùng mock embedder/reranker để kiểm tra script")
    parser.add_argument("--save-json", type=Path, default=None, help="Lưu kết quả JSON để đối chiếu sau")
    parser.add_argument("--show-errors", type=int, default=8, help="Số lỗi Top-1 in ra cho strategy tốt nhất")
    args = parser.parse_args()

    memories = load_data(args.db, args.content_col)
    valid_ids = {m.id for m in memories}
    total_aliases = sum(len(m.aliases) for m in memories)
    null_alias_mems = sum(1 for m in memories if not m.aliases)
    print(
        f"Đã đọc {len(memories)} memories | {total_aliases} alias (khác NULL) | "
        f"{null_alias_mems} memory không có alias (fallback content)."
    )

    cases = filter_valid_cases(TEST_CASES, valid_ids)
    clean_query = build_query_cleaner()
    cleaned_queries = [clean_query(tc.query) for tc in cases]

    # ------------------------------------------------------------------
    # PHASE 1: VECTOR SEARCH
    # ------------------------------------------------------------------
    embed_fn = build_embed_fn(args.mock)
    t0 = time.perf_counter()
    q_vecs = l2_normalize(embed_fn(cleaned_queries))
    q_embed_ms = (time.perf_counter() - t0) * 1000.0 / max(len(cases), 1)

    vector_results: list[dict] = []
    vector_rankings_map: dict[str, list[list[tuple[int, float, str]]]] = {}

    for strategy in STRATEGIES:
        docs = build_docs(memories, strategy)
        t_doc = time.perf_counter()
        d_vecs = l2_normalize(embed_fn([d.text for d in docs]))
        sim_matrix = q_vecs @ d_vecs.T
        total_ms = (time.perf_counter() - t_doc) * 1000.0

        rankings = [
            aggregate_by_memory(docs, sim_matrix[i]) for i in range(len(cases))
        ]
        metrics, errors = evaluate_rankings(cases, rankings, threshold=args.threshold)
        vector_rankings_map[strategy] = rankings
        vector_results.append(
            {
                "strategy": strategy,
                "n_docs": len(docs),
                "metrics": metrics,
                "errors": errors,
                "ms_per_query": q_embed_ms + (total_ms / max(len(cases), 1)) * 0.0,
                "embed_docs_total_ms": total_ms,
            }
        )

    vector_results.sort(
        key=lambda r: (r["metrics"]["mrr"], r["metrics"]["hit1"], r["metrics"]["margin"]),
        reverse=True,
    )
    print_table(
        f"PHASE 1 — VECTOR SEARCH (threshold={args.threshold:.2f}, q_embed={q_embed_ms:.1f} ms/q)",
        vector_results,
        show_threshold=True,
    )
    best_vec = vector_results[0]
    print(f"\n>> Vector tốt nhất: {best_vec['strategy']} "
          f"(MRR={best_vec['metrics']['mrr']:.3f}, Hit@1={best_vec['metrics']['hit1']:.3f}, "
          f"Margin={best_vec['metrics']['margin']:+.3f}, "
          f"embed_corpus={best_vec['embed_docs_total_ms']:.0f} ms)")
    if args.show_errors > 0:
        print_errors(f"Vector: {best_vec['strategy']}", best_vec["errors"], args.show_errors)

    report: dict = {
        "db": str(args.db),
        "threshold": args.threshold,
        "top_k": args.top_k,
        "mock": args.mock,
        "vector_results": vector_results,
    }

    # ------------------------------------------------------------------
    # PHASE 2 & 3: RERANKER (CỐ ĐỊNH POOL + END-TO-END)
    # ------------------------------------------------------------------
    if not args.skip_reranker:
        rerank_fn = build_rerank_fn(args.mock)

        # Pool cố định cho Phase 2: gold ∪ hard_neg ∪ top-5 từ content_only
        baseline_rankings = vector_rankings_map["content_only"]
        fixed_pools: list[set[int]] = []
        for tc, base_rank in zip(cases, baseline_rankings):
            pool = set(tc.gold_ids) | set(tc.hard_neg_ids) | {mid for mid, _, _ in base_rank[:5]}
            fixed_pools.append(pool)

        rerank_results: list[dict] = []
        for strategy in STRATEGIES:
            docs_all = build_docs(memories, strategy)
            docs_by_mem: dict[int, list[DocEntry]] = defaultdict(list)
            for d in docs_all:
                docs_by_mem[d.memory_id].append(d)

            rankings: list[list[tuple[int, float, str]]] = []
            t0 = time.perf_counter()
            pair_count = 0
            for tc, pool in zip(cases, fixed_pools):
                cand_docs = [d for mid in sorted(pool) for d in docs_by_mem.get(mid, [])]
                pair_count += len(cand_docs)
                scores = rerank_fn(tc.query, [d.text for d in cand_docs])
                rankings.append(aggregate_by_memory(cand_docs, scores))
            elapsed_ms = (time.perf_counter() - t0) * 1000.0

            metrics, errors = evaluate_rankings(cases, rankings, threshold=None)
            rerank_results.append(
                {
                    "strategy": strategy,
                    "n_docs": pair_count,  # tổng cặp (query, doc) đã rerank
                    "metrics": metrics,
                    "errors": errors,
                    "ms_per_query": elapsed_ms / max(len(cases), 1),
                }
            )

        rerank_results.sort(
            key=lambda r: (r["metrics"]["mrr"], r["metrics"]["hit1"], r["metrics"]["margin"]),
            reverse=True,
        )
        print_table(
            "PHASE 2 — RERANKER TRÊN POOL CỐ ĐỊNH (cột Docs = tổng cặp query-doc đã chấm)",
            rerank_results,
            show_threshold=False,
        )
        best_rr = rerank_results[0]
        print(f"\n>> Reranker tốt nhất: {best_rr['strategy']} "
              f"(MRR={best_rr['metrics']['mrr']:.3f}, Hit@1={best_rr['metrics']['hit1']:.3f}, "
              f"Margin={best_rr['metrics']['margin']:+.3f}, "
              f"{best_rr['ms_per_query']:.1f} ms/q)")
        if args.show_errors > 0:
            print_errors(f"Reranker: {best_rr['strategy']}", best_rr["errors"], args.show_errors)

        # Phase 3: End-to-End (Vector Top-K của best_vec -> Reranker formats)
        e2e_results: list[dict] = []
        best_vec_rankings = vector_rankings_map[best_vec["strategy"]]
        for strategy in STRATEGIES:
            docs_all = build_docs(memories, strategy)
            docs_by_mem = defaultdict(list)
            for d in docs_all:
                docs_by_mem[d.memory_id].append(d)

            rankings = []
            t0 = time.perf_counter()
            pair_count = 0
            for tc, vec_rank in zip(cases, best_vec_rankings):
                topk_ids = [mid for mid, _, _ in vec_rank[: args.top_k]]
                cand_docs = [d for mid in topk_ids for d in docs_by_mem.get(mid, [])]
                pair_count += len(cand_docs)
                scores = rerank_fn(tc.query, [d.text for d in cand_docs])
                rankings.append(aggregate_by_memory(cand_docs, scores))
            elapsed_ms = (time.perf_counter() - t0) * 1000.0

            metrics, errors = evaluate_rankings(cases, rankings, threshold=None)
            e2e_results.append(
                {
                    "strategy": strategy,
                    "n_docs": pair_count,
                    "metrics": metrics,
                    "errors": errors,
                    "ms_per_query": elapsed_ms / max(len(cases), 1),
                }
            )

        e2e_results.sort(
            key=lambda r: (r["metrics"]["mrr"], r["metrics"]["hit1"], r["metrics"]["margin"]),
            reverse=True,
        )
        print_table(
            f"PHASE 3 — END-TO-END ({best_vec['strategy']} Top-{args.top_k} -> Reranker)",
            e2e_results,
            show_threshold=False,
        )
        report["reranker_results"] = rerank_results
        report["e2e_results"] = e2e_results

    if args.save_json:
        args.save_json.parent.mkdir(parents=True, exist_ok=True)
        args.save_json.write_text(
            json.dumps(report, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        print(f"\nĐã lưu báo cáo JSON tại: {args.save_json}")


if __name__ == "__main__":
    main()