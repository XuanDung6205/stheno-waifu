# wrapper thuần chỉ phụ thuộc onnxruntime + tokenizers + numpy 
# (không import torch, transformers, gliner), tiết kiệm 373 MB RAM

from __future__ import annotations

import json
import re
from pathlib import Path

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

# Regex mặc định của WhitespaceTokenSplitter trong urchade/GLiNER
WORD_SPLIT_RE = re.compile(r"\w+(?:[-_]\w+)*|\S")


def _sigmoid(x: np.ndarray) -> np.ndarray:
    clipped = np.clip(x, -30.0, 30.0)
    return 1.0 / (1.0 + np.exp(-clipped))


def _overlaps_inclusive(a: tuple[int, int], b: tuple[int, int]) -> bool:
    return a[0] <= b[1] and b[0] <= a[1]


def _greedy_flat_decode(
    candidates: list[tuple[int, int, int, float]],
) -> list[tuple[int, int, int, float]]:
    # Sắp xếp giảm dần theo score; tie-break ổn định theo vị trí & độ dài span
    candidates.sort(key=lambda item: (-item[3], item[0], item[1], item[2]))
    selected: list[tuple[int, int, int, float]] = []
    for cand in candidates:
        span = (cand[0], cand[1])
        if any(_overlaps_inclusive(span, (s[0], s[1])) for s in selected):
            continue
        selected.append(cand)
    selected.sort(key=lambda item: (item[0], item[1]))
    return selected


def _resolve_token_id(
    tokenizer: Tokenizer,
    added_map: dict[str, int],
    cfg: dict,
    cfg_keys: tuple[str, ...],
    token_candidates: tuple[str, ...],
    fallback: int,
) -> int:
    for key in cfg_keys:
        val = cfg.get(key)
        if isinstance(val, int) and val >= 0:
            return val
    for tok in token_candidates:
        tid = tokenizer.token_to_id(tok)
        if tid is not None:
            return int(tid)
        if tok in added_map:
            return int(added_map[tok])
    return fallback


class GLiNEROnnxRunner:
    """Wrapper thuần CPU (onnxruntime + tokenizers + numpy) cho model_emb_w4.onnx."""

    def __init__(
        self,
        model_dir: str | Path = "models/gliner_multi-v2.1-onnx",
        onnx_file: str = "model_emb_w4.onnx",
        intra_op_num_threads: int = 0,
        inter_op_num_threads: int = 1,
    ) -> None:
        self.model_dir = Path(model_dir)
        onnx_path = self.model_dir / onnx_file
        tok_path = self.model_dir / "tokenizer.json"
        cfg_path = self.model_dir / "gliner_config.json"

        if not onnx_path.exists():
            raise FileNotFoundError(f"Không tìm thấy ONNX model: {onnx_path}")
        if not tok_path.exists():
            raise FileNotFoundError(f"Không tìm thấy tokenizer.json: {tok_path}")

        self.cfg: dict = json.loads(cfg_path.read_text(encoding="utf-8")) if cfg_path.exists() else {}
        self.max_width: int = int(self.cfg.get("max_width", 12))
        self.max_len: int = int(self.cfg.get("max_len") or self.cfg.get("max_length") or 384)

        added_map: dict[str, int] = {}
        added_path = self.model_dir / "added_tokens.json"
        if added_path.exists():
            added_map = {k: int(v) for k, v in json.loads(added_path.read_text(encoding="utf-8")).items()}

        self.tokenizer = Tokenizer.from_file(str(tok_path))
        self.tokenizer.no_padding()
        self.tokenizer.no_truncation()

        # Special IDs của mDeBERTa-v3 + GLiNER multi-v2.1 (đọc từ config/tokenizer trước, fallback cuối)
        self.cls_id = _resolve_token_id(self.tokenizer, added_map, self.cfg, (), ("[CLS]", "<s>"), 1)
        self.sep_id = _resolve_token_id(self.tokenizer, added_map, self.cfg, (), ("[SEP]", "</s>"), 2)
        self.unk_id = _resolve_token_id(self.tokenizer, added_map, self.cfg, (), ("[UNK]", "<unk>"), 3)
        self.ent_id = _resolve_token_id(
            self.tokenizer, added_map, self.cfg, ("class_token_index",), ("<<ENT>>",), 250103
        )
        self.prompt_sep_id = _resolve_token_id(
            self.tokenizer, added_map, self.cfg, ("sep_token_index",), ("<<SEP>>",), 250104
        )

        # Cache prompt ids theo tuple(labels) để đỡ tokenize lại bộ nhãn cố định mỗi lượt
        self._prompt_cache: dict[tuple[str, ...], list[int]] = {}

        sess_opts = ort.SessionOptions()
        sess_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        if intra_op_num_threads > 0:
            sess_opts.intra_op_num_threads = intra_op_num_threads
        if inter_op_num_threads > 0:
            sess_opts.inter_op_num_threads = inter_op_num_threads

        self.session = ort.InferenceSession(
            str(onnx_path),
            sess_options=sess_opts,
            providers=["CPUExecutionProvider"],
        )
        self.input_names = {inp.name for inp in self.session.get_inputs()}

    def _encode_piece(self, piece: str) -> list[int]:
        ids = self.tokenizer.encode(piece, add_special_tokens=False).ids
        return ids if ids else [self.unk_id]

    def _get_prompt_ids(self, labels: tuple[str, ...]) -> list[int]:
        cached = self._prompt_cache.get(labels)
        if cached is not None:
            return cached
        prompt_ids: list[int] = []
        for label in labels:
            prompt_ids.append(self.ent_id)
            prompt_ids.extend(self._encode_piece(label))
        prompt_ids.append(self.prompt_sep_id)
        if len(self._prompt_cache) >= 32:
            self._prompt_cache.clear()
        self._prompt_cache[labels] = prompt_ids
        return prompt_ids

    def _build_inputs(
        self,
        text: str,
        labels: tuple[str, ...],
    ) -> tuple[dict[str, np.ndarray], list[tuple[int, int]]]:
        matches = list(WORD_SPLIT_RE.finditer(text))
        if not matches:
            return {}, []

        prompt_ids = self._get_prompt_ids(labels)
        # Dành 2 slot cho [CLS] đầu và [SEP] cuối
        max_text_subwords = self.max_len - len(prompt_ids) - 2
        if max_text_subwords <= 0:
            raise ValueError(f"Danh sách nhãn quá dài so với max_len={self.max_len}")

        input_ids: list[int] = [self.cls_id, *prompt_ids]
        words_mask: list[int] = [0] * len(input_ids)
        word_spans: list[tuple[int, int]] = []
        used_text_subwords = 0

        for m in matches:
            w_ids = self._encode_piece(m.group(0))
            if used_text_subwords + len(w_ids) > max_text_subwords:
                break
            word_idx_1based = len(word_spans) + 1
            word_spans.append((m.start(), m.end()))
            input_ids.extend(w_ids)
            words_mask.append(word_idx_1based)
            if len(w_ids) > 1:
                words_mask.extend([0] * (len(w_ids) - 1))
            used_text_subwords += len(w_ids)

        num_words = len(word_spans)
        if num_words == 0:
            return {}, []

        input_ids.append(self.sep_id)
        words_mask.append(0)

        seq_len = len(input_ids)
        num_spans = num_words * self.max_width
        span_idx = np.zeros((1, num_spans, 2), dtype=np.int64)
        span_mask = np.zeros((1, num_spans), dtype=bool)

        for start in range(num_words):
            base = start * self.max_width
            limit = min(self.max_width, num_words - start)
            for width in range(limit):
                span_idx[0, base + width, 0] = start
                span_idx[0, base + width, 1] = start + width
                span_mask[0, base + width] = True

        all_feeds: dict[str, np.ndarray] = {
            "input_ids": np.asarray([input_ids], dtype=np.int64),
            "attention_mask": np.ones((1, seq_len), dtype=np.int64),
            "words_mask": np.asarray([words_mask], dtype=np.int64),
            "text_lengths": np.asarray([[num_words]], dtype=np.int64),
            "span_idx": span_idx,
            "span_mask": span_mask,
        }
        feeds = {k: v for k, v in all_feeds.items() if k in self.input_names}
        return feeds, word_spans

    def predict_entities(
        self,
        text: str,
        labels: list[str],
        threshold: float = 0.45,
        flat_ner: bool = True,
        multi_label: bool = False,
    ) -> list[dict]:
        if not text or not text.strip() or not labels:
            return []

        dedup_labels = tuple(dict.fromkeys(labels))
        feeds, word_spans = self._build_inputs(text, dedup_labels)
        if not feeds or not word_spans:
            return []

        logits = self.session.run(None, feeds)[0]  # [1, num_words, max_width, num_classes]
        probs = _sigmoid(logits[0])
        num_words = len(word_spans)

        # Lọc ứng viên hợp lệ (start + width < num_words) và score >= threshold
        w_idxs, width_idxs, c_idxs = np.nonzero(probs >= threshold)
        candidates: list[tuple[int, int, int, float]] = []
        for s_i, w_i, c_i in zip(w_idxs.tolist(), width_idxs.tolist(), c_idxs.tolist()):
            e_i = s_i + w_i
            if e_i >= num_words:
                continue
            candidates.append((s_i, e_i, c_i, float(probs[s_i, w_i, c_i])))

        if not candidates:
            return []

        if flat_ner and not multi_label:
            selected = _greedy_flat_decode(candidates)
        else:
            # multi_label=True hoặc nested NER: chỉ loại trùng hoàn toàn (s, e, c), giữ lại theo score
            candidates.sort(key=lambda item: (-item[3], item[0], item[1], item[2]))
            if not multi_label:
                seen_spans: set[tuple[int, int]] = set()
                selected = []
                for cand in candidates:
                    sp = (cand[0], cand[1])
                    if sp in seen_spans:
                        continue
                    seen_spans.add(sp)
                    selected.append(cand)
                selected.sort(key=lambda item: (item[0], item[1]))
            else:
                selected = sorted(candidates, key=lambda item: (item[0], item[1], -item[3]))

        results: list[dict] = []
        for s_i, e_i, c_i, score in selected:
            char_start = word_spans[s_i][0]
            char_end = word_spans[e_i][1]
            results.append(
                {
                    "start": char_start,
                    "end": char_end,
                    "text": text[char_start:char_end],
                    "label": dedup_labels[c_i],
                    "score": score,
                }
            )
        return results