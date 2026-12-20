import argparse
import statistics
import sys
import time
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from gliner import GLiNER

from src.memory.entity_tracker import (
    DEFAULT_ALIAS_MAP,
    EntityTracker,
    postprocess_entities,
    resolve_coref,
    to_coarse_type,
)

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

CORE_LABELS_EN = [
    "person",
    "device",
    "hardware",
    "software",
    "game",
    "place",
    "vehicle",
    "organization",
]

CORE_LABELS_EN_V2 = [
    "person",
    "device",
    "hardware",
    "software",
    "game",
    "place or venue",
    "vehicle",
    "company or organization",
]

# Đã bỏ no_accent_slang, thay bằng lowercase_accented (đủ dấu, mất viết hoa)
TEST_CASES = [
    # 1. Tiếng Việt chuẩn có dấu
    {
        "group": "vn_standard",
        "text": "Hôm qua anh Minh rủ Dũng đi uống cà phê ở Gò Vấp.",
        "expected": [("Minh", "person"), ("Dũng", "person"), ("Gò Vấp", "place")],
    },
    {
        "group": "vn_standard",
        "text": "Tớ đang học năm cuối tại Đại học Công nghiệp TP.HCM.",
        "expected": [("Đại học Công nghiệp TP.HCM", "organization")],
    },
    {
        "group": "vn_standard",
        # Lưu ý: giữ "mẹ" ở EntityTracker (filter_kinship=False) để sau giải "bả/bà ấy"
        "text": "Cuối tuần trước mẹ có xuống Tây Ninh thăm ngoại.",
        "expected": [("Tây Ninh", "place")],
    },
    {
        "group": "vn_standard",
        "text": "Mình đặt vé xem phim ở Galaxy CineO Coop Quang Trung rồi.",
        "expected": [("Galaxy CineO Coop Quang Trung", "place")],
    },
    # 2. Code-switch Việt–Anh kỹ thuật & phần cứng
    {
        "group": "code_switch_tech",
        "text": "Nãy làm đồ án Spring Boot với Gia Bảo, xong nó đẩy code lên GitHub bị lỗi merge.",
        "expected": [("Spring Boot", "software"), ("Gia Bảo", "person"), ("GitHub", "software")],
    },
    {
        "group": "code_switch_tech",
        "text": "Đang định nâng thanh DDR5 5200MHz cho con MSI Katana 15 chạy RTX 4060.",
        "expected": [("DDR5 5200MHz", "hardware"), ("MSI Katana 15", "device"), ("RTX 4060", "hardware")],
    },
    {
        "group": "code_switch_tech",
        "text": "Chạy Qwen 3.5 bằng Ollama trên Windows 11 kèm SQLite FTS5 thấy khá ổn.",
        "expected": [("Qwen 3.5", "software"), ("Ollama", "software"), ("Windows 11", "software"), ("SQLite FTS5", "software")],
    },
    {
        "group": "code_switch_tech",
        "text": "Thử thay VTube Studio bằng Tauri với Live2D xem có đỡ tốn RAM không.",
        "expected": [("VTube Studio", "software"), ("Tauri", "software"), ("Live2D", "software")],
    },
    {
        "group": "code_switch_tech",
        "text": "Chiều nay chạy Vespa 150 tầm 60 km/h về tắt máy, đề nóng không nổ.",
        "expected": [("Vespa 150", "vehicle")],
    },
    # 3. Game & mod
    {
        "group": "game_mod",
        "text": "Test IterationT trên Minecraft 1.21.11 bằng Iris mà FPS tụt ác quá.",
        "expected": [("IterationT", "software"), ("Minecraft 1.21.11", "game"), ("Iris", "software")],
    },
    {
        "group": "game_mod",
        "text": "Phiên bản mới của Wuthering Waves có nhân vật Lily nhìn đẹp ghê.",
        "expected": [("Wuthering Waves", "game"), ("Lily", "person")],
    },
    {
        "group": "game_mod",
        "text": "Tối nay vào World of Tanks Blitz cày bạc đấu giá xe 116-F3.",
        "expected": [("World of Tanks Blitz", "game"), ("116-F3", "vehicle")],
    },
    # 4. Có dấu đầy đủ nhưng chữ thường toàn bộ (mô phỏng đầu ra STT)
    {
        "group": "lowercase_accented",
        "text": "hôm qua anh minh rủ dũng đi uống cà phê ở gò vấp.",
        "expected": [("minh", "person"), ("dũng", "person"), ("gò vấp", "place")],
    },
    {
        "group": "lowercase_accented",
        "text": "nãy làm đồ án spring boot với gia bảo, xong nó đẩy code lên github bị lỗi merge.",
        "expected": [("spring boot", "software"), ("gia bảo", "person"), ("github", "software")],
    },
    {
        "group": "lowercase_accented",
        "text": "đang định nâng thanh ddr5 5200mhz cho con msi katana 15 chạy rtx 4060.",
        "expected": [("ddr5 5200mhz", "hardware"), ("msi katana 15", "device"), ("rtx 4060", "hardware")],
    },
    {
        "group": "lowercase_accented",
        "text": "chiều nay chạy vespa 150 tầm 60 km/h về tắt máy, đề nóng không nổ.",
        "expected": [("vespa 150", "vehicle")],
    },
    {
        "group": "lowercase_accented",
        "text": "phiên bản mới của wuthering waves có nhân vật lily nhìn đẹp ghê.",
        "expected": [("wuthering waves", "game"), ("lily", "person")],
    },
    # 5. Câu rỗng / xã giao
    {"group": "empty_chitchat", "text": "ừ ok ngủ ngon nha", "expected": []},
    {"group": "empty_chitchat", "text": "haha buồn cười xỉu luôn á", "expected": []},
    {"group": "empty_chitchat", "text": "mệt quá đi ngủ đây", "expected": []},
    {"group": "empty_chitchat", "text": "đúng rồi, nghe cũng hợp lý phết", "expected": []},
    # 6. Câu chứa đại từ mồ côi
    {"group": "coref_pronoun", "text": "mày nhớ thằng này học chung lớp nào với tao không?", "expected": []},
    {"group": "coref_pronoun", "text": "nó có phải do bugi hỏng không nhỉ?", "expected": []},
    {"group": "coref_pronoun", "text": "cái đó ăn bao nhiêu VRAM vậy?", "expected": []},
    {"group": "coref_pronoun", "text": "chỗ đó tối nay còn mở cửa không?", "expected": []},
    # 7. Nhãn lạ (Unseen Labels) — mốc zero-shot baseline
    {
        "group": "unseen_labels",
        "text": "Sáng nay ăn cơm tấm sườn bì chả xong qua làm ly trà đào.",
        "labels": ["dish", "drink"],
        "expected": [("cơm tấm sườn bì chả", "dish"), ("trà đào", "drink")],
    },
    {
        "group": "unseen_labels",
        "text": "Đang tối ưu thuật toán Reciprocal Rank Fusion bằng ngôn ngữ Python.",
        "labels": ["algorithm", "programming language"],
        "expected": [("Reciprocal Rank Fusion", "algorithm"), ("Python", "programming language")],
    },
    {
        "group": "unseen_labels",
        "text": "Tớ thích nhất bộ phim Your Name chiếu năm 2016.",
        "labels": ["movie", "date"],
        "expected": [("Your Name", "movie"), ("2016", "date")],
    },
    {
        "group": "unseen_labels",
        "text": "Mình hay nghe kênh Nhiễu Sự lúc rảnh.",
        "labels": ["youtube channel"],
        "expected": [("Nhiễu Sự", "youtube channel")],
    },
]

LABEL_V2_INDICES = [3, 4, 5, 9]


def find_span(text: str, sub: str) -> tuple[int, int]:
    idx = text.lower().find(sub.lower())
    return (idx, idx + len(sub)) if idx != -1 else (-1, -1)


def evaluate_predictions(text: str, gold_items: list[tuple[str, str]], preds: list[dict], coarse: bool = False):
    def norm_lbl(lbl: str) -> str:
        return to_coarse_type(lbl) if coarse else lbl.lower().strip()

    golds = []
    for span_text, label in gold_items:
        gs, ge = find_span(text, span_text)
        golds.append({"text": span_text.lower().strip(), "label": norm_lbl(label), "start": gs, "end": ge})

    norm_preds = [
        {"text": p["text"].lower().strip(), "label": norm_lbl(p["label"]), "start": p["start"], "end": p["end"]}
        for p in preds
    ]

    matched_g, matched_p = set(), set()
    tp_strict = wrong_label = boundary_err = 0

    for pi, p in enumerate(norm_preds):
        for gi, g in enumerate(golds):
            if gi not in matched_g and p["text"] == g["text"] and p["label"] == g["label"]:
                matched_g.add(gi)
                matched_p.add(pi)
                tp_strict += 1
                break

    for pi, p in enumerate(norm_preds):
        if pi in matched_p:
            continue
        for gi, g in enumerate(golds):
            if gi not in matched_g and p["text"] == g["text"]:
                matched_g.add(gi)
                matched_p.add(pi)
                wrong_label += 1
                break

    for pi, p in enumerate(norm_preds):
        if pi in matched_p:
            continue
        for gi, g in enumerate(golds):
            if gi in matched_g or g["start"] == -1:
                continue
            if p["start"] < g["end"] and p["end"] > g["start"]:
                matched_g.add(gi)
                matched_p.add(pi)
                boundary_err += 1
                break

    return {
        "tp_strict": tp_strict,
        "wrong_label": wrong_label,
        "boundary_err": boundary_err,
        "fn": len(golds) - len(matched_g),
        "fp": len(norm_preds) - len(matched_p),
        "total_gold": len(golds),
        "total_pred": len(norm_preds),
    }


def prf(tp: int, total_pred: int, total_gold: int) -> tuple[float, float, float]:
    p = tp / total_pred if total_pred else 0.0
    r = tp / total_gold if total_gold else 0.0
    f1 = (2 * p * r / (p + r)) if (p + r) else 0.0
    return p, r, f1


def aggregate_metrics(raw_results, mode: str, th: float, coarse: bool = False):
    agg = defaultdict(int)
    empty_fp_cases = empty_total = 0
    for case, preds, _ in raw_results:
        filtered = [p for p in preds if p["score"] >= th]
        if mode == "rules":
            out = postprocess_entities(case["text"], filtered, alias_map=None, use_regex=True, filter_kinship=False)
        elif mode == "full":
            # Chỉ áp dụng alias cho các câu core domain (giữ unseen_labels sạch)
            amap = None if "labels" in case else DEFAULT_ALIAS_MAP
            out = postprocess_entities(case["text"], filtered, alias_map=amap, use_regex=True, filter_kinship=False)
        else:
            out = filtered

        m = evaluate_predictions(case["text"], case["expected"], out, coarse=coarse)
        if m["total_gold"] == 0:
            empty_total += 1
            if m["total_pred"] > 0:
                empty_fp_cases += 1
        for k in ("tp_strict", "wrong_label", "boundary_err", "fn", "fp", "total_gold", "total_pred"):
            agg[k] += m[k]
    return agg, empty_fp_cases, empty_total


def print_mode_summary(raw_results, th: float = 0.45):
    print(f"\n=== So sánh 3 tầng tại threshold={th:.2f} (Strict + Coarse Type) ===")
    print(f"{'Pipeline':<24} {'Strict P':>8} {'Strict R':>8} {'StrictF1':>8} {'SpanF1':>8} {'CoarseF1':>8} {'WrongLbl':>8} {'BoundErr':>8} {'EmptyFP':>8}")
    for mode, title in [
        ("raw", "1. Raw GLiNER"),
        ("rules", "2. + Rules/Regex"),
        ("full", "3. + Full (+ Alias)"),
    ]:
        agg, efp, etot = aggregate_metrics(raw_results, mode, th, coarse=False)
        cagg, _, _ = aggregate_metrics(raw_results, mode, th, coarse=True)
        sp, sr, sf1 = prf(agg["tp_strict"], agg["total_pred"], agg["total_gold"])
        _, _, span_f1 = prf(agg["tp_strict"] + agg["wrong_label"], agg["total_pred"], agg["total_gold"])
        _, _, cf1 = prf(cagg["tp_strict"], cagg["total_pred"], cagg["total_gold"])
        print(
            f"{title:<24} {sp:>8.3f} {sr:>8.3f} {sf1:>8.3f} {span_f1:>8.3f} {cf1:>8.3f} "
            f"{agg['wrong_label']:>8d} {agg['boundary_err']:>8d} {efp:>3d}/{etot:<4d}"
        )


def print_group_breakdown(raw_results, mode: str, title: str, th: float = 0.45):
    print(f"\n=== Phân rã theo nhóm — {title} (th={th:.2f}) ===")
    by_group = defaultdict(lambda: defaultdict(int))
    for case, preds, _ in raw_results:
        filtered = [p for p in preds if p["score"] >= th]
        if mode == "rules":
            out = postprocess_entities(case["text"], filtered, alias_map=None, use_regex=True, filter_kinship=False)
        elif mode == "full":
            amap = None if "labels" in case else DEFAULT_ALIAS_MAP
            out = postprocess_entities(case["text"], filtered, alias_map=amap, use_regex=True, filter_kinship=False)
        else:
            out = filtered

        m = evaluate_predictions(case["text"], case["expected"], out, coarse=False)
        g = case["group"]
        for k in ("tp_strict", "wrong_label", "boundary_err", "fn", "fp", "total_gold", "total_pred"):
            by_group[g][k] += m[k]
        if m["total_gold"] == 0:
            by_group[g]["empty_total"] += 1
            if m["total_pred"] > 0:
                by_group[g]["empty_fp_cases"] += 1

    print(f"{'Group':<20} {'StrictF1':>9} {'SpanF1':>8} {'FN':>4} {'FP':>4} {'WrongLbl':>9} {'BoundErr':>9} {'Note'}")
    for g, d in by_group.items():
        if d["total_gold"] == 0:
            note = f"Bắt nhầm {d['empty_fp_cases']}/{d['empty_total']} câu"
            print(f"{g:<20} {'N/A':>9} {'N/A':>8} {d['fn']:>4d} {d['fp']:>4d} {d['wrong_label']:>9d} {d['boundary_err']:>9d} {note}")
        else:
            _, _, sf1 = prf(d["tp_strict"], d["total_pred"], d["total_gold"])
            _, _, spf1 = prf(d["tp_strict"] + d["wrong_label"], d["total_pred"], d["total_gold"])
            print(f"{g:<20} {sf1:>9.3f} {spf1:>8.3f} {d['fn']:>4d} {d['fp']:>4d} {d['wrong_label']:>9d} {d['boundary_err']:>9d}")


def run_tracker_demo(model: GLiNER, th: float = 0.45):
    print("\n=== Mô phỏng đa lượt EntityTracker + resolve_coref (end-to-end) ===")
    turns = [
        ("user", "Nãy làm đồ án Spring Boot với Gia Bảo, xong nó đẩy code lên GitHub bị lỗi merge."),
        ("user", "mày nhớ thằng này học chung lớp nào với tao không?"),
        ("user", "Đang định nâng thanh DDR5 5200MHz cho con MSI Katana 15 chạy RTX 4060."),
        ("user", "cái đó ăn bao nhiêu VRAM vậy?"),
        ("user", "Mình đặt vé xem phim ở Galaxy CineO Coop Quang Trung rồi."),
        ("user", "chỗ đó tối nay còn mở cửa không?"),
        ("user", "Chiều nay chạy Vespa 150 tầm 60 km/h về tắt máy, đề nóng không nổ."),
        ("user", "nó có phải do bugi hỏng không nhỉ?"),
    ]
    tracker = EntityTracker(max_entities=10)
    for turn_id, (speaker, text) in enumerate(turns, 1):
        # 1. NER câu hiện tại
        raw_preds = model.predict_entities(text, CORE_LABELS_EN, threshold=th)
        clean = postprocess_entities(text, raw_preds, alias_map=DEFAULT_ALIAS_MAP, use_regex=True)
        # 2. Giải đại từ dựa trên Tracker CŨ (trước khi cập nhật turn hiện tại!)
        coref = resolve_coref(text, tracker, max_entities=2)
        # 3. Cập nhật Tracker MỚI
        if coref["matched_entities"]:
            tracker.bump(coref["matched_entities"], turn_id)
        tracker.update(clean, speaker=speaker, turn_id=turn_id)

        ent_str = ", ".join(f"{e['text']}[{e['coarse_type']}:{e['source']}]" for e in clean) or "(rỗng)"
        print(f"T{turn_id} | {text}")
        print(f"   NER    : {ent_str}")
        if coref["needs_context"]:
            matched = ", ".join(e.text for e in coref["matched_entities"]) or "(KHÔNG TÌM THẤY)"
            print(f"   Coref  : '{coref['pronoun']}' -> {matched}")
            print(f"   Query  : {coref['q_resolved']}")

def get_ram_mb():
    try:
        import psutil
        return psutil.Process().memory_info().rss / (1024 * 1024)
    except ImportError:
        return None
    
def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--model",
        type=str,
        default="models/gliner_multi-v2.1" if Path("models/gliner_multi-v2.1").exists() else "urchade/gliner_multi-v2.1",
    )
    parser.add_argument("--runtime", choices=["torch", "onnxruntime"], default="torch")
    parser.add_argument("--onnx-file", type=str, default="model.onnx")
    parser.add_argument("--th", type=float, default=0.45)
    args = parser.parse_args()

    ram_before = get_ram_mb()
    mode_label = args.onnx_file if args.runtime == "onnxruntime" else "pytorch"
    print(f"=== Load model: {args.model} (runtime={args.runtime}, file={mode_label}) ===")
    t0 = time.perf_counter()
    if args.runtime == "onnxruntime":
        model = GLiNER.from_pretrained(
            args.model,
            runtime="onnxruntime",
            runtime_model_file=args.onnx_file,
            local_files_only=True,
        )
    else:
        model = GLiNER.from_pretrained(args.model, map_location="cpu")
        if hasattr(model, "eval"):
            model.eval()
    load_sec = time.perf_counter() - t0
    ram_after = get_ram_mb()
    print(f"Load time: {load_sec:.2f}s")
    if ram_before is not None and ram_after is not None:
        print(f"RAM RSS: {ram_before:.0f} MB -> {ram_after:.0f} MB (+{ram_after - ram_before:.0f} MB)")

    _ = model.predict_entities("Warm up với RTX 4060.", CORE_LABELS_EN, threshold=0.3)

    raw_results = []
    latencies_ms = []
    post_lat_us = []

    for case in TEST_CASES:
        labels = case.get("labels", CORE_LABELS_EN)
        t_s = time.perf_counter()
        preds = model.predict_entities(case["text"], labels, threshold=0.20)
        latencies_ms.append((time.perf_counter() - t_s) * 1000)
        raw_results.append((case, preds, labels))

        filtered = [p for p in preds if p["score"] >= args.th]
        amap = None if "labels" in case else DEFAULT_ALIAS_MAP
        tp = time.perf_counter()
        _ = postprocess_entities(case["text"], filtered, alias_map=amap, use_regex=True)
        post_lat_us.append((time.perf_counter() - tp) * 1_000_000)

    # In các ca vẫn còn lỗi ở tầng Full (+ Alias) và tầng Rules/Regex
    print(f"\n=== Chi tiết các ca chưa PASS ở tầng Rules/Regex (no alias, th={args.th:.2f}) ===")
    for i, (case, preds, _) in enumerate(raw_results, 1):
        filtered = [p for p in preds if p["score"] >= args.th]
        out_r = postprocess_entities(case["text"], filtered, alias_map=None, use_regex=True)
        m = evaluate_predictions(case["text"], case["expected"], out_r)
        if m["fn"] or m["fp"] or m["wrong_label"] or m["boundary_err"]:
            exp_s = ", ".join(f"{t}=>{l}" for t, l in case["expected"]) or "(rỗng)"
            pred_s = ", ".join(f"{p['text']}=>{p['label']}({p['source']})" for p in out_r) or "(rỗng)"
            print(f"[{i:02d}] [{case['group']:18s}] {case['text']}")
            print(f"     Gold : {exp_s}")
            print(f"     Rules: {pred_s}")

    # Bảng so sánh chính + sweep 3 ngưỡng cho tầng Rules & Full
    for th in (0.35, 0.45, 0.55):
        print_mode_summary(raw_results, th=th)

    print_group_breakdown(raw_results, "rules", "2. + Rules/Regex (no alias)", th=args.th)
    print_group_breakdown(raw_results, "full", "3. + Full (+ Alias)", th=args.th)

    # A/B kiểm tra xem đổi tên nhãn chi tiết hơn có sửa được chỗ nhầm nhãn không
    print(f"\n=== A/B câu chữ nhãn EN v1 vs v2 (th={args.th:.2f}, không hậu xử lý) ===")
    for idx in LABEL_V2_INDICES:
        txt = TEST_CASES[idx]["text"]
        p1 = model.predict_entities(txt, CORE_LABELS_EN, threshold=args.th)
        p2 = model.predict_entities(txt, CORE_LABELS_EN_V2, threshold=args.th)
        print(f"- {txt}")
        print("  v1:", ", ".join(f"{p['text']}=>{p['label']}({p['score']:.2f})" for p in p1) or "(rỗng)")
        print("  v2:", ", ".join(f"{p['text']}=>{p['label']}({p['score']:.2f})" for p in p2) or "(rỗng)")

    # Chạy demo đa lượt
    run_tracker_demo(model, th=args.th)

    print(
        f"\n=== Latency ===\n"
        f"GLiNER CPU       : avg={statistics.mean(latencies_ms):.1f} ms | p50={statistics.median(latencies_ms):.1f} ms\n"
        f"Postprocess (py) : avg={statistics.mean(post_lat_us):.0f} µs (< 1 ms)"
    )


if __name__ == "__main__":
    main()