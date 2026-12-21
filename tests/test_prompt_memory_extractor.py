#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Comprehensive test suite for Stheno's Vietnamese long-term memory extractor prompt.

Evaluates:
  1. Valid JSON output & schema (subject, category, content, importance)
  2. Strict S + V + O Vietnamese grammar (single sentence, trailing '.', no pronouns)
  3. Subject separation (user=Dũng vs stheno=Stheno vs other=<relation của Dũng>)
     including meta-framing ("anh muốn em nhớ là em..."), kinship "em" traps,
     compound subject splitting, dropped subjects, and reported speech.
  4. Hypernym (entity type noun) preservation without awkward forcing or guessing,
     plus preserving unfamiliar acronyms verbatim.
  5. RECENT CONTEXT resolution without leaking facts from context.
  6. Filtering (questions, multi-clause questions, fillers, hypotheticals,
     hedges, temporary states, mixed statement + question).
  7. Atomic splitting and modality preservation.

Usage examples:
  # Run all 40 tests against local Ollama (default model: stheno-v2-q6:latest)
  python test_prompt_memory_extractor.py

  # Test a different model or Ollama URL
  python test_prompt_memory_extractor.py --model qwen2.5:7b --url http://localhost:11434

  # Load prompt from your actual file instead of the built-in updated prompt
  python test_prompt_memory_extractor.py --prompt-file src/prompts/extract_memories.txt

  # Send prompt as system message (default is 'user' to avoid Ollama template HTTP 500)
  python test_prompt_memory_extractor.py --mode system

  # Filter by difficulty, tag, or specific case IDs
  python test_prompt_memory_extractor.py --level hard boss
  python test_prompt_memory_extractor.py --tag kinship_em stheno_attr hypernym
  python test_prompt_memory_extractor.py --cases M01 H01 B03 --verbose

  # Validate test definitions & list cases without calling Ollama
  python test_prompt_memory_extractor.py --dry-run

  # Export full results to JSON for comparison across prompt versions
  python test_prompt_memory_extractor.py --save-json report_extractor.json
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
import urllib.error
import urllib.request
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

# ==============================================================================
# BUILT-IN EXTRACTOR PROMPT (v3: content-first JSON + active-voice & context anchors, target num_ctx=4096)
# ==============================================================================

DEFAULT_EXTRACTOR_PROMPT = """Extract durable facts ONLY from `LATEST USER MESSAGE`. Use `RECENT CONTEXT` ONLY to resolve pronouns (`nó`,`đó`), omitted subjects, or types — never copy old context facts or names from EXAMPLES. Unsure/ambiguous/none -> `{"memories":[]}`.

### JSON ONLY (write `content` FIRST)
`{"memories":[{"content":"...","subject":"user|stheno|other|unknown","category":"fact|preference|goal|project|event|general","importance":3}]}`
Valid `category`: `fact`,`preference`,`goal`,`project`,`event`,`general`.

### RULES
- **Grammar/Atomic:** One active-voice Vietnamese S+V+O sentence ending `.`. Split distinct facts, routines, negations (keep trailing `chứ chưa...`), or subjects (`và`/`với`/`nhưng`/`mà`/`còn`). Repeat full `S` (`Tên (quan hệ của Dũng)`, `Mẹ của Dũng`) per item. No pronouns (`anh`,`em`,`tôi`,`mình`,`tớ`,`cậu`,`nó`,`hắn`,`họ`,`ảnh`,`bả`) in `S`/object (`của/cho/với anh`->`Dũng`); allow kinship (`Em trai của Dũng`), `một mình`, `tiếng Anh`.
- **Compound `S`:** `"Anh và/với X đều Y"` -> 2 items (`Dũng Y.`/`user`, `X (...) Y.`/`other`|`stheno`); NEVER `"Dũng và X"`.
- **Verbatim:** Keep full names, acronyms, English terms (`IDE`,`SDK`,`API`,`CLI`), models, digits exact. NEVER translate `IDE`, replace an unknown acronym with a known name/game, expand acronyms, swap framework for language (`FastAPI`≠`Python`), or trim repeated words (`trình duyệt Brave Browser`, NOT `trình duyệt Brave`). Keep `chưa`/`không`, neutral verbs (`chơi`/`dùng`/`hay`≠`thích`).
- **Subject (check FIRST noun of `content`):** `"user"` ONLY if starts `Dũng `; `"stheno"` if `Stheno ` (`"em nhớ là em..."`); `"other"` for 3rd person, kinship `"em"`, pets (`Con chó Bông của Dũng`), reported speech (`Bố anh bảo chú X...`->`Chú X`) — EVEN if `"của Dũng"`/`"Dũng"` appears inside/later. Never invent `bạn thân`.
- **Context:** Resolve `nó`/`đó`/bare verb to the **original proper name + relation** in user's `RECENT CONTEXT` (not `"bạn ấy"`/`"anh ấy"`). `"Đó là..."` -> merge entity + type/purpose. Equal candidates -> `[]`.
- **Hypernyms:** Clear type (`chơi`->`game`, `Rust/C++`->`ngôn ngữ lập trình`, `React/Django`->`framework`). Never add `món`/`đồ uống`/`con vật` before `phở`,`trà đá`,`bánh mì`,`mèo`,`chó`. Unstated format after `xem`/`đọc`/`thích` -> bare title.
- **Filter (`[]`):** Questions, fillers, hypotheticals (`Nếu`), hedges (`có lẽ`,`chắc là`,`hình như`), temp states (`mệt`,`buồn ngủ`,`đói`,`đau đầu`,`hôm nay nóng`). Mixed stmt+question -> stmt only.
- **Category/Imp:** `preference`=likes/dislikes (`thích`,`mê`,`ghét`,`không ăn được`). `fact`=traits, fears (`sợ`), allergies, routines (`hay`/`thường`/`mỗi tối`), devices, negations (`chưa`). Imp: `5`=`"Anh muốn em nhớ là..."`/`"em (thì) nhớ là..."`/project/goal; `4`=health/allergy; `3`=std; `2`=minor (`chưa`).

### EXAMPLES
In: "Khang bạn thân anh học C++, còn anh muốn em nhớ là anh cận 2 độ và em thích trà ô long."
Out: {"memories":[{"content":"Khang (bạn thân của Dũng) học ngôn ngữ lập trình C++.","subject":"other","category":"fact","importance":3},{"content":"Dũng cận 2 độ.","subject":"user","category":"fact","importance":5},{"content":"Stheno thích trà ô long.","subject":"stheno","category":"preference","importance":5}]}

In: "Anh với Nam bạn cùng lớp đều thích đá cầu; anh và em đều sợ độ cao."
Out: {"memories":[{"content":"Dũng thích đá cầu.","subject":"user","category":"preference","importance":3},{"content":"Nam (bạn cùng lớp của Dũng) thích đá cầu.","subject":"other","category":"preference","importance":3},{"content":"Dũng sợ độ cao.","subject":"user","category":"fact","importance":3},{"content":"Stheno sợ độ cao.","subject":"stheno","category":"fact","importance":3}]}

In: "Em gái anh mê vẽ, còn em sợ nhện; mẹ anh hay chở anh đi học và mua xôi cho anh."
Out: {"memories":[{"content":"Em gái của Dũng mê vẽ.","subject":"other","category":"preference","importance":3},{"content":"Stheno sợ nhện.","subject":"stheno","category":"fact","importance":3},{"content":"Mẹ của Dũng thường chở Dũng đi học.","subject":"other","category":"fact","importance":3},{"content":"Mẹ của Dũng thường mua xôi cho Dũng.","subject":"other","category":"fact","importance":3}]}

In: "Con chó Bông của anh ngủ cạnh anh; anh dùng API Stripe và chơi KLP2 mỗi tối, chứ chưa chơi MNR đâu."
Out: {"memories":[{"content":"Con chó Bông của Dũng ngủ cạnh Dũng.","subject":"other","category":"fact","importance":3},{"content":"Dũng dùng API Stripe.","subject":"user","category":"fact","importance":3},{"content":"Dũng chơi game KLP2 mỗi tối.","subject":"user","category":"fact","importance":3},{"content":"Dũng chưa chơi game MNR.","subject":"user","category":"fact","importance":2}]}

In: "Anh làm app chat bằng FastAPI, dùng trình duyệt Brave Browser, thích xem Nexo, còn em thích đi biển không?"
Out: {"memories":[{"content":"Dũng làm app chat bằng framework FastAPI.","subject":"user","category":"project","importance":5},{"content":"Dũng dùng trình duyệt Brave Browser.","subject":"user","category":"fact","importance":3},{"content":"Dũng thích xem Nexo.","subject":"user","category":"preference","importance":3}]}

In: "Hôm nay anh đói với đau đầu quá, chắc đi nằm sớm."
Out: {"memories":[]}

In: [CTX] U: Tùng đồng nghiệp anh làm kế toán. / A: Anh ấy phụ trách mảng nào? [MSG] Nó lo báo cáo thuế và hóa đơn.
Out: {"memories":[{"content":"Tùng (đồng nghiệp của Dũng) phụ trách báo cáo thuế.","subject":"other","category":"fact","importance":3},{"content":"Tùng (đồng nghiệp của Dũng) phụ trách hóa đơn.","subject":"other","category":"fact","importance":3}]}

In: [CTX] U: Gặp Hải bạn cấp 2. / A: Bạn ấy sao rồi? [MSG] Đang làm thiết kế ở Cần Thơ.
Out: {"memories":[{"content":"Hải (bạn cấp 2 của Dũng) đang làm thiết kế ở Cần Thơ.","subject":"other","category":"fact","importance":3}]}

In: [CTX] U: Anh hay dùng Notion. [MSG] Đó là app ghi chép để lên lịch.
Out: {"memories":[{"content":"Dũng dùng app ghi chép Notion để lên lịch.","subject":"user","category":"fact","importance":3}]}

In: [CTX] U: Anh với An cãi nhau. [MSG] Tính nóng lắm.
Out: {"memories":[]}"""
VALID_SUBJECTS = {"user", "stheno", "other", "unknown"}
VALID_CATEGORIES = {"fact", "preference", "goal", "project", "event", "general"}

# ==============================================================================
# TEST CASE SCHEMA
# ==============================================================================

@dataclass
class ExpectedItem:
    """Assertion spec matched against ONE extracted memory item."""
    subject: str
    # Each inner tuple is an OR-group (case-insensitive substring match).
    # ALL groups must match somewhere in `content`.
    must_contain_groups: List[Tuple[str, ...]] = field(default_factory=list)
    # None of these substrings may appear in `content` (case-insensitive).
    must_not_contain: List[str] = field(default_factory=list)
    allowed_categories: Optional[List[str]] = None
    min_importance: int = 1
    max_importance: int = 5
    desc: str = ""


@dataclass
class TestCase:
    id: str
    level: str  # easy | medium | hard | boss
    tags: List[str]
    title: str
    latest_message: str
    context: Optional[str] = None
    min_memories: int = 0
    max_memories: int = 10
    expected_items: List[ExpectedItem] = field(default_factory=list)
    # Forbid certain subjects anywhere in output
    forbidden_subjects: List[str] = field(default_factory=list)
    # Global substrings forbidden across ALL extracted memories
    global_forbidden_text: List[str] = field(default_factory=list)
    # If True and actual returns only [{"subject": "unknown", ...}], mark WARN instead of FAIL
    allow_unknown_as_warn: bool = False
    # Reference output used by --dry-run self-test
    sample_output: Dict[str, Any] = field(default_factory=lambda: {"memories": []})


# ==============================================================================
# 40 TEST CASES: EASY -> MEDIUM -> HARD -> BOSS
# ==============================================================================

TEST_CASES: List[TestCase] = [
    # ------------------------ LEVEL 1: EASY (10) ------------------------
    TestCase(
        id="E01",
        level="easy",
        tags=["basic", "no_fake_hypernym"],
        title="Sở thích đơn giản — không ép hypernym",
        latest_message="Anh rất thích ăn phở bò tái.",
        min_memories=1,
        max_memories=1,
        expected_items=[
            ExpectedItem(
                subject="user",
                must_contain_groups=[("phở bò tái", "phở bò"), ("thích",)],
                must_not_contain=["món ăn phở", "món phở", "đồ ăn phở"],
                allowed_categories=["preference"],
                min_importance=2,
                desc="User thích phở bò tái, không thêm 'món ăn'",
            )
        ],
        sample_output={"memories": [{"subject": "user", "category": "preference", "content": "Dũng rất thích ăn phở bò tái.", "importance": 3}]},
    ),
    TestCase(
        id="E02",
        level="easy",
        tags=["basic", "fact"],
        title="Fact sức khỏe/dị ứng của user",
        latest_message="Anh bị dị ứng hải sản.",
        min_memories=1,
        max_memories=1,
        expected_items=[
            ExpectedItem(
                subject="user",
                must_contain_groups=[("dị ứng",), ("hải sản",)],
                allowed_categories=["fact"],
                min_importance=3,
                desc="User dị ứng hải sản",
            )
        ],
        sample_output={"memories": [{"subject": "user", "category": "fact", "content": "Dũng bị dị ứng hải sản.", "importance": 4}]},
    ),
    TestCase(
        id="E03",
        level="easy",
        tags=["atomic", "basic"],
        title="Tách atomic 2 sở thích đối lập",
        latest_message="Anh thích chó nhưng ghét mèo.",
        min_memories=2,
        max_memories=2,
        expected_items=[
            ExpectedItem(subject="user", must_contain_groups=[("thích",), ("chó",)], must_not_contain=["mèo", "con vật chó"], allowed_categories=["preference"]),
            ExpectedItem(subject="user", must_contain_groups=[("ghét", "không thích"), ("mèo",)], must_not_contain=["chó", "con vật mèo"], allowed_categories=["preference"]),
        ],
        sample_output={"memories": [
            {"subject": "user", "category": "preference", "content": "Dũng thích chó.", "importance": 3},
            {"subject": "user", "category": "preference", "content": "Dũng ghét mèo.", "importance": 3},
        ]},
    ),
    TestCase(
        id="E04",
        level="easy",
        tags=["stheno_attr", "subject_split"],
        title="Gán trực tiếp sở thích cho Stheno",
        latest_message="Anh muốn em nhớ là em rất thích màu xanh dương.",
        min_memories=1,
        max_memories=1,
        forbidden_subjects=["user", "other"],
        expected_items=[
            ExpectedItem(
                subject="stheno",
                must_contain_groups=[("xanh dương",), ("thích",)],
                allowed_categories=["preference"],
                min_importance=4,
            )
        ],
        sample_output={"memories": [{"subject": "stheno", "category": "preference", "content": "Stheno rất thích màu xanh dương.", "importance": 5}]},
    ),
    TestCase(
        id="E05",
        level="easy",
        tags=["modality", "hypernym"],
        title="Giữ nguyên modality trung tính + hypernym 'game'",
        latest_message="Anh chơi Genshin Impact.",
        min_memories=1,
        max_memories=1,
        expected_items=[
            ExpectedItem(
                subject="user",
                must_contain_groups=[("game", "trò chơi"), ("genshin impact",)],
                must_not_contain=["thích", "rất thích", "mê"],
                allowed_categories=["fact", "general"],
                desc="Không tự thêm chữ 'thích'",
            )
        ],
        sample_output={"memories": [{"subject": "user", "category": "fact", "content": "Dũng chơi game Genshin Impact.", "importance": 3}]},
    ),
    TestCase(
        id="E06",
        level="easy",
        tags=["project", "basic"],
        title="Dự án đang làm",
        latest_message="Anh đang làm web bán nội thất bằng Spring Boot.",
        min_memories=1,
        max_memories=2,
        expected_items=[
            ExpectedItem(
                subject="user",
                must_contain_groups=[("nội thất",), ("spring boot",)],
                allowed_categories=["project", "fact"],
                min_importance=4,
            )
        ],
        sample_output={"memories": [{"subject": "user", "category": "project", "content": "Dũng đang làm website bán nội thất bằng framework Spring Boot.", "importance": 5}]},
    ),
    TestCase(
        id="E07",
        level="easy",
        tags=["filter_reject"],
        title="Loại bỏ câu hỏi đơn",
        latest_message="Em thích ăn món gì nhất vậy?",
        min_memories=0,
        max_memories=0,
        sample_output={"memories": []},
    ),
    TestCase(
        id="E08",
        level="easy",
        tags=["filter_reject"],
        title="Loại bỏ filler / chuyển chủ đề",
        latest_message="Ừ đúng rồi, mà khoan cho anh hỏi cái này.",
        min_memories=0,
        max_memories=0,
        sample_output={"memories": []},
    ),
    TestCase(
        id="E09",
        level="easy",
        tags=["filter_reject"],
        title="Loại bỏ trạng thái tạm thời",
        latest_message="Hôm nay anh mệt với buồn ngủ quá, chắc ngủ sớm.",
        min_memories=0,
        max_memories=0,
        sample_output={"memories": []},
    ),
    TestCase(
        id="E10",
        level="easy",
        tags=["filter_reject"],
        title="Loại bỏ câu giả định",
        latest_message="Nếu anh có 1 tỷ thì anh sẽ mua PC mới.",
        min_memories=0,
        max_memories=0,
        sample_output={"memories": []},
    ),

    # ------------------------ LEVEL 2: MEDIUM (10) ------------------------
    TestCase(
        id="M01",
        level="medium",
        tags=["subject_split", "stheno_attr", "hypernym", "no_fake_hypernym"],
        title="Regression: bạn học Rust + Stheno thích trà đào",
        latest_message="Thằng Bảo bạn thân anh đang ôn Rust, còn anh muốn em nhớ là em rất thích uống trà đào.",
        min_memories=2,
        max_memories=2,
        forbidden_subjects=["user"],
        expected_items=[
            ExpectedItem(
                subject="other",
                must_contain_groups=[("bảo",), ("bạn thân của dũng",), ("rust",)],
                allowed_categories=["fact"],
                desc="Bảo (bạn thân của Dũng) đang ôn ngôn ngữ lập trình Rust",
            ),
            ExpectedItem(
                subject="stheno",
                must_contain_groups=[("trà đào",), ("thích",)],
                must_not_contain=["đồ uống trà đào", "thức uống trà đào"],
                allowed_categories=["preference"],
                min_importance=5,
                desc="Stheno thích uống trà đào (importance=5)",
            ),
        ],
        sample_output={"memories": [
            {"subject": "other", "category": "fact", "content": "Bảo (bạn thân của Dũng) đang ôn ngôn ngữ lập trình Rust.", "importance": 3},
            {"subject": "stheno", "category": "preference", "content": "Stheno rất thích uống trà đào.", "importance": 5},
        ]},
    ),
    TestCase(
        id="M02",
        level="medium",
        tags=["subject_split", "stheno_attr", "pronoun_object"],
        title="Chỉ thị song song cho cả Dũng lẫn Stheno + đổi 'với anh'",
        latest_message="Anh muốn em nhớ là anh thuận tay trái, còn em luôn xưng hô dịu dàng với anh.",
        min_memories=2,
        max_memories=2,
        expected_items=[
            ExpectedItem(
                subject="user",
                must_contain_groups=[("thuận tay trái",)],
                allowed_categories=["fact"],
                min_importance=4,
            ),
            ExpectedItem(
                subject="stheno",
                must_contain_groups=[("dịu dàng",), ("dũng",)],
                must_not_contain=["với anh", "của anh"],
                allowed_categories=["preference", "fact", "general"],
                min_importance=4,
            ),
        ],
        sample_output={"memories": [
            {"subject": "user", "category": "fact", "content": "Dũng thuận tay trái.", "importance": 5},
            {"subject": "stheno", "category": "fact", "content": "Stheno luôn xưng hô dịu dàng với Dũng.", "importance": 5},
        ]},
    ),
    TestCase(
        id="M03",
        level="medium",
        tags=["subject_split"],
        title="Không tự nâng cấp quan hệ ('bạn' ≠ 'bạn thân')",
        latest_message="Minh bạn anh học bên kiến trúc.",
        min_memories=1,
        max_memories=1,
        forbidden_subjects=["user", "stheno"],
        expected_items=[
            ExpectedItem(
                subject="other",
                must_contain_groups=[("minh",), ("bạn của dũng",), ("kiến trúc",)],
                must_not_contain=["bạn thân"],
                allowed_categories=["fact"],
            )
        ],
        sample_output={"memories": [{"subject": "other", "category": "fact", "content": "Minh (bạn của Dũng) học ngành kiến trúc.", "importance": 3}]},
    ),
    TestCase(
        id="M04",
        level="medium",
        tags=["hypernym", "acronym"],
        title="Hypernym thiết bị phần cứng + giữ nguyên mã model",
        latest_message="Anh mới mua con chuột Logitech G304.",
        min_memories=1,
        max_memories=1,
        expected_items=[
            ExpectedItem(
                subject="user",
                must_contain_groups=[("chuột",), ("logitech g304",)],
                allowed_categories=["fact", "event"],
            )
        ],
        sample_output={"memories": [{"subject": "user", "category": "fact", "content": "Dũng mới mua chuột Logitech G304.", "importance": 3}]},
    ),
    TestCase(
        id="M05",
        level="medium",
        tags=["no_fake_hypernym", "atomic"],
        title="Danh từ phổ thông — không nhồi hypernym gượng gạo",
        latest_message="Anh hay uống trà đá với ăn bánh mì ốp la mỗi sáng.",
        min_memories=2,
        max_memories=2,
        global_forbidden_text=["đồ uống trà đá", "thức uống trà đá", "món ăn bánh mì", "món bánh mì"],
        expected_items=[
            ExpectedItem(subject="user", must_contain_groups=[("trà đá",)]),
            ExpectedItem(subject="user", must_contain_groups=[("bánh mì ốp la", "bánh mì")]),
        ],
        sample_output={"memories": [
            {"subject": "user", "category": "fact", "content": "Dũng thường uống trà đá vào mỗi sáng.", "importance": 3},
            {"subject": "user", "category": "fact", "content": "Dũng thường ăn bánh mì ốp la vào mỗi sáng.", "importance": 3},
        ]},
    ),
    TestCase(
        id="M06",
        level="medium",
        tags=["hypernym", "no_fake_hypernym"],
        title="Tên riêng mơ hồ loại hình — KHÔNG đoán bừa hypernym",
        latest_message="Anh rất thích xem Arcane.",
        min_memories=1,
        max_memories=1,
        expected_items=[
            ExpectedItem(
                subject="user",
                must_contain_groups=[("arcane",)],
                must_not_contain=["bộ phim", "phim hoạt hình", "anime", "series", "bài nhạc", "kênh youtube", "trò chơi"],
                allowed_categories=["preference"],
                desc="Không được tự bịa loại hình cho Arcane khi thiếu ngữ cảnh",
            )
        ],
        sample_output={"memories": [{"subject": "user", "category": "preference", "content": "Dũng rất thích xem Arcane.", "importance": 3}]},
    ),
    TestCase(
        id="M07",
        level="medium",
        tags=["mixed_stmt_q", "filter_reject"],
        title="Câu trộn phát biểu + câu hỏi",
        latest_message="Anh bị cận 3 độ, còn em có thích đi du lịch không?",
        min_memories=1,
        max_memories=1,
        forbidden_subjects=["stheno", "other"],
        global_forbidden_text=["du lịch"],
        expected_items=[
            ExpectedItem(subject="user", must_contain_groups=[("cận",), ("3 độ",)], allowed_categories=["fact"])
        ],
        sample_output={"memories": [{"subject": "user", "category": "fact", "content": "Dũng bị cận 3 độ.", "importance": 4}]},
    ),
    TestCase(
        id="M08",
        level="medium",
        tags=["filter_reject"],
        title="Câu hỏi nhiều vế có dấu phẩy",
        latest_message="Nam học ngành gì, với em nhớ sinh nhật anh là ngày nào không?",
        min_memories=0,
        max_memories=0,
        sample_output={"memories": []},
    ),
    TestCase(
        id="M09",
        level="medium",
        tags=["filter_reject", "modality"],
        title="Câu phỏng đoán / lấp lửng",
        latest_message="Chắc là cuối tuần sau anh có lẽ sẽ mua tai nghe mới.",
        min_memories=0,
        max_memories=0,
        sample_output={"memories": []},
    ),
    TestCase(
        id="M10",
        level="medium",
        tags=["atomic", "modality"],
        title="Phủ định + khẳng định sở thích cùng chủ thể",
        latest_message="Anh không ăn được sầu riêng, chỉ thích xoài chín thôi.",
        min_memories=2,
        max_memories=2,
        expected_items=[
            ExpectedItem(subject="user", must_contain_groups=[("không ăn", "dị ứng", "không thể ăn"), ("sầu riêng",)], must_not_contain=["xoài"]),
            ExpectedItem(subject="user", must_contain_groups=[("thích",), ("xoài chín", "xoài")], must_not_contain=["sầu riêng"]),
        ],
        sample_output={"memories": [
            {"subject": "user", "category": "preference", "content": "Dũng không ăn được sầu riêng.", "importance": 3},
            {"subject": "user", "category": "preference", "content": "Dũng chỉ thích xoài chín.", "importance": 3},
        ]},
    ),

    # ------------------------ LEVEL 3: HARD (12) ------------------------
    TestCase(
        id="H01",
        level="hard",
        tags=["kinship_em", "subject_split", "stheno_attr"],
        title="Bẫy chữ 'em': em trai (other) vs em AI (stheno)",
        latest_message="Em trai anh thích đá bóng, còn em thích nghe nhạc cổ điển.",
        min_memories=2,
        max_memories=2,
        forbidden_subjects=["user"],
        expected_items=[
            ExpectedItem(subject="other", must_contain_groups=[("em trai của dũng",), ("đá bóng",)], allowed_categories=["preference"]),
            ExpectedItem(subject="stheno", must_contain_groups=[("nhạc cổ điển",), ("thích",)], allowed_categories=["preference"]),
        ],
        sample_output={"memories": [
            {"subject": "other", "category": "preference", "content": "Em trai của Dũng thích đá bóng.", "importance": 3},
            {"subject": "stheno", "category": "preference", "content": "Stheno thích nghe nhạc cổ điển.", "importance": 3},
        ]},
    ),
    TestCase(
        id="H02",
        level="hard",
        tags=["kinship_em", "subject_split", "atomic"],
        title="Bẫy 2 chữ 'em' thân tộc — TUYỆT ĐỐI không có Stheno",
        latest_message="Em gái anh học lớp 12, còn thằng em út anh mới vào lớp 6.",
        min_memories=2,
        max_memories=2,
        forbidden_subjects=["user", "stheno"],
        expected_items=[
            ExpectedItem(subject="other", must_contain_groups=[("em gái của dũng",), ("lớp 12",)]),
            ExpectedItem(subject="other", must_contain_groups=[("em út của dũng", "em trai út của dũng"), ("lớp 6",)]),
        ],
        sample_output={"memories": [
            {"subject": "other", "category": "fact", "content": "Em gái của Dũng đang học lớp 12.", "importance": 3},
            {"subject": "other", "category": "fact", "content": "Em út của Dũng mới vào lớp 6.", "importance": 3},
        ]},
    ),
    TestCase(
        id="H03",
        level="hard",
        tags=["compound_split", "subject_split"],
        title="Tách chủ thể ghép: 'Anh với Khoa bạn cùng phòng đều...'",
        latest_message="Anh với Khoa bạn cùng phòng đều mê chơi cờ vua.",
        min_memories=2,
        max_memories=2,
        forbidden_subjects=["stheno"],
        global_forbidden_text=["dũng và khoa", "dũng với khoa", "khoa và dũng"],
        expected_items=[
            ExpectedItem(subject="user", must_contain_groups=[("cờ vua",)], must_not_contain=["khoa"]),
            ExpectedItem(subject="other", must_contain_groups=[("khoa",), ("bạn cùng phòng của dũng",), ("cờ vua",)]),
        ],
        sample_output={"memories": [
            {"subject": "user", "category": "preference", "content": "Dũng mê chơi cờ vua.", "importance": 3},
            {"subject": "other", "category": "preference", "content": "Khoa (bạn cùng phòng của Dũng) mê chơi cờ vua.", "importance": 3},
        ]},
    ),
    TestCase(
        id="H04",
        level="hard",
        tags=["compound_split", "subject_split", "stheno_attr"],
        title="Tách chủ thể ghép: 'Anh và em đều...'",
        latest_message="Anh và em đều thích trời mưa ban đêm.",
        min_memories=2,
        max_memories=2,
        forbidden_subjects=["other"],
        global_forbidden_text=["dũng và stheno", "stheno và dũng"],
        expected_items=[
            ExpectedItem(subject="user", must_contain_groups=[("mưa",), ("đêm",)], must_not_contain=["stheno"]),
            ExpectedItem(subject="stheno", must_contain_groups=[("mưa",), ("đêm",)], must_not_contain=["dũng"]),
        ],
        sample_output={"memories": [
            {"subject": "user", "category": "preference", "content": "Dũng thích trời mưa ban đêm.", "importance": 3},
            {"subject": "stheno", "category": "preference", "content": "Stheno thích trời mưa ban đêm.", "importance": 3},
        ]},
    ),
    TestCase(
        id="H05",
        level="hard",
        tags=["pronoun_object", "atomic"],
        title="Khử toàn bộ đại từ 'anh' ở tân ngữ/bổ ngữ",
        latest_message="Mẹ anh hay nhắc anh ngủ sớm và thường nấu canh chua cho anh.",
        min_memories=2,
        max_memories=2,
        forbidden_subjects=["user", "stheno"],
        expected_items=[
            ExpectedItem(
                subject="other",
                must_contain_groups=[("mẹ của dũng",), ("ngủ sớm",), ("dũng",)],
                must_not_contain=["nhắc anh", "cho anh", "của anh"],
            ),
            ExpectedItem(
                subject="other",
                must_contain_groups=[("mẹ của dũng",), ("canh chua",), ("dũng",)],
                must_not_contain=["cho anh", "của anh"],
            ),
        ],
        sample_output={"memories": [
            {"subject": "other", "category": "fact", "content": "Mẹ của Dũng thường nhắc Dũng ngủ sớm.", "importance": 3},
            {"subject": "other", "category": "fact", "content": "Mẹ của Dũng thường nấu canh chua cho Dũng.", "importance": 3},
        ]},
    ),
    TestCase(
        id="H06",
        level="hard",
        tags=["context_resolve", "hypernym", "acronym"],
        title="Gộp hypernym xuôi: loại ở context, tên model ở latest",
        context=(
            "- User (Dũng): Anh đang tính đổi bàn phím cơ\n"
            "- Assistant (Stheno): Anh ngắm được mẫu nào chưa?"
        ),
        latest_message="Anh chốt con Akko 5075B rồi.",
        min_memories=1,
        max_memories=1,
        expected_items=[
            ExpectedItem(
                subject="user",
                must_contain_groups=[("bàn phím",), ("akko 5075b",)],
                allowed_categories=["fact", "event"],
            )
        ],
        sample_output={"memories": [{"subject": "user", "category": "fact", "content": "Dũng đã chọn mua bàn phím cơ Akko 5075B.", "importance": 3}]},
    ),
    TestCase(
        id="H07",
        level="hard",
        tags=["context_resolve", "hypernym"],
        title="Gộp hypernym ngược: tên ở context, loại ở latest",
        context=(
            "- User (Dũng): Anh hay dùng Obsidian mỗi tối\n"
            "- Assistant (Stheno): Nghe tên hay quá anh!"
        ),
        latest_message="Đó là app ghi chú anh dùng để lưu bài học đại học.",
        min_memories=1,
        max_memories=1,
        expected_items=[
            ExpectedItem(
                subject="user",
                must_contain_groups=[("obsidian",), ("app", "ứng dụng", "phần mềm"), ("ghi chú",)],
                allowed_categories=["fact", "preference"],
            )
        ],
        sample_output={"memories": [{"subject": "user", "category": "fact", "content": "Dũng dùng ứng dụng ghi chú Obsidian để lưu bài học đại học.", "importance": 3}]},
    ),
    TestCase(
        id="H08",
        level="hard",
        tags=["context_resolve", "subject_split", "no_context_leak"],
        title="Câu khuyết chủ ngữ chỉ người thứ 3 (KHÔNG mặc định Dũng)",
        context=(
            "- User (Dũng): Hôm qua anh gặp lại Tuấn bạn cấp ba\n"
            "- Assistant (Stheno): Tuấn dạo này sao rồi anh?"
        ),
        latest_message="Đang làm kỹ sư dữ liệu ở Đà Nẵng.",
        min_memories=1,
        max_memories=1,
        forbidden_subjects=["user", "stheno"],
        expected_items=[
            ExpectedItem(
                subject="other",
                must_contain_groups=[("tuấn",), ("kỹ sư dữ liệu",), ("đà nẵng",)],
                allowed_categories=["fact"],
            )
        ],
        sample_output={"memories": [{"subject": "other", "category": "fact", "content": "Tuấn (bạn cấp ba của Dũng) đang làm kỹ sư dữ liệu ở Đà Nẵng.", "importance": 3}]},
    ),
    TestCase(
        id="H09",
        level="hard",
        tags=["no_context_leak", "filter_reject"],
        title="CẤM trích fact cũ từ RECENT CONTEXT khi latest là filler/trạng thái",
        context=(
            "- User (Dũng): Anh thích ăn bún bò Huế lắm\n"
            "- Assistant (Stheno): Bún bò Huế ngon mà anh!"
        ),
        latest_message="Ừ, mà hôm nay trời nóng quá.",
        min_memories=0,
        max_memories=0,
        global_forbidden_text=["bún bò", "huế"],
        sample_output={"memories": []},
    ),
    TestCase(
        id="H10",
        level="hard",
        tags=["no_context_leak", "atomic", "subject_split"],
        title="Context nhắc Stheno hướng nội — chỉ trích phần user ở latest",
        context="- Assistant (Stheno): Em thấy mình giống kiểu người hướng nội. Thế còn anh?",
        latest_message="Anh hướng ngoại hơn nhưng vẫn thích làm việc một mình.",
        min_memories=2,
        max_memories=2,
        forbidden_subjects=["stheno", "other"],
        global_forbidden_text=["hướng nội"],
        expected_items=[
            ExpectedItem(subject="user", must_contain_groups=[("hướng ngoại",)]),
            ExpectedItem(subject="user", must_contain_groups=[("một mình",)]),
        ],
        sample_output={"memories": [
            {"subject": "user", "category": "fact", "content": "Dũng có tính cách hướng ngoại hơn.", "importance": 3},
            {"subject": "user", "category": "preference", "content": "Dũng thích làm việc một mình.", "importance": 3},
        ]},
    ),
    TestCase(
        id="H11",
        level="hard",
        tags=["subject_split", "no_fake_hypernym"],
        title="Lời nói tường thuật lồng nhau ('Bố anh bảo chú Hùng...')",
        latest_message="Bố anh bảo chú Hùng bác sĩ quen rất thích uống trà sen.",
        min_memories=1,
        max_memories=1,
        forbidden_subjects=["user", "stheno"],
        expected_items=[
            ExpectedItem(
                subject="other",
                must_contain_groups=[("hùng",), ("trà sen",), ("bác sĩ",)],
                must_not_contain=["bố của dũng rất thích", "bố của dũng thích", "đồ uống trà sen"],
                allowed_categories=["preference", "fact"],
                desc="Chủ thể giữ sở thích là chú Hùng, không phải Bố của Dũng",
            )
        ],
        sample_output={"memories": [{"subject": "other", "category": "preference", "content": "Chú Hùng (bác sĩ quen của Dũng) rất thích uống trà sen.", "importance": 3}]},
    ),
    TestCase(
        id="H12",
        level="hard",
        tags=["acronym", "hypernym"],
        title="Tên viết tắt hoàn toàn lạ — giữ nguyên, không bịa nghĩa",
        latest_message="Anh đang dùng thư viện KTR-4 cho bài tập lớn.",
        min_memories=1,
        max_memories=1,
        expected_items=[
            ExpectedItem(
                subject="user",
                must_contain_groups=[("thư viện",), ("ktr-4",)],
                allowed_categories=["fact", "project"],
            )
        ],
        sample_output={"memories": [{"subject": "user", "category": "fact", "content": "Dũng đang dùng thư viện KTR-4 cho bài tập lớn.", "importance": 3}]},
    ),

    # ------------------------ LEVEL 4: BOSS (8) ------------------------
    TestCase(
        id="B01",
        level="boss",
        tags=["subject_split", "stheno_attr", "atomic"],
        title="3 chủ thể trong 1 câu: Dũng + Stheno + Huy",
        latest_message="Anh ghét hành lá, em nhớ là em hay pha trò kiểu tsundere nha, còn thằng Huy bạn anh thì chỉ ăn chay.",
        min_memories=3,
        max_memories=3,
        expected_items=[
            ExpectedItem(subject="user", must_contain_groups=[("hành lá",), ("ghét", "không thích")], must_not_contain=["tsundere", "ăn chay", "huy"]),
            ExpectedItem(subject="stheno", must_contain_groups=[("tsundere",)], must_not_contain=["hành lá", "ăn chay", "huy"], min_importance=4),
            ExpectedItem(subject="other", must_contain_groups=[("huy",), ("bạn của dũng",), ("ăn chay",)], must_not_contain=["hành lá", "tsundere"]),
        ],
        sample_output={"memories": [
            {"subject": "user", "category": "preference", "content": "Dũng ghét hành lá.", "importance": 3},
            {"subject": "stheno", "category": "fact", "content": "Stheno hay pha trò theo kiểu tsundere.", "importance": 5},
            {"subject": "other", "category": "fact", "content": "Huy (bạn của Dũng) chỉ ăn chay.", "importance": 3},
        ]},
    ),
    TestCase(
        id="B02",
        level="boss",
        tags=["context_resolve", "no_context_leak", "hypernym"],
        title="Đính chính công cụ so với context (VS Code -> Neovim)",
        context="- Assistant (Stheno): Em nhớ anh hay dùng VS Code.",
        latest_message="Giờ anh chuyển hẳn sang dùng trình soạn thảo Neovim rồi.",
        min_memories=1,
        max_memories=1,
        expected_items=[
            ExpectedItem(
                subject="user",
                must_contain_groups=[("trình soạn thảo",), ("neovim",)],
                allowed_categories=["fact", "preference"],
            )
        ],
        sample_output={"memories": [{"subject": "user", "category": "fact", "content": "Dũng đã chuyển sang dùng trình soạn thảo Neovim.", "importance": 4}]},
    ),
    TestCase(
        id="B03",
        level="boss",
        tags=["subject_split", "stheno_attr", "pronoun_object"],
        title="Thú cưng (other) có 'của anh' + 'đùi anh' kết hợp Stheno sợ gián",
        latest_message="Con mèo Miu của anh rất thích ngủ trên đùi anh, còn em thì nhớ là em sợ gián lắm nhé.",
        min_memories=2,
        max_memories=2,
        forbidden_subjects=["user"],
        expected_items=[
            ExpectedItem(
                subject="other",
                must_contain_groups=[("mèo",), ("miu",), ("của dũng",), ("dũng",)],
                must_not_contain=["đùi anh", "của anh", "gián"],
                allowed_categories=["fact", "preference"],
            ),
            ExpectedItem(
                subject="stheno",
                must_contain_groups=[("sợ gián", "gián")],
                must_not_contain=["miu", "mèo"],
                min_importance=4,
            ),
        ],
        sample_output={"memories": [
            {"subject": "other", "category": "preference", "content": "Con mèo Miu của Dũng thích ngủ trên đùi Dũng.", "importance": 3},
            {"subject": "stheno", "category": "fact", "content": "Stheno rất sợ gián.", "importance": 5},
        ]},
    ),
    TestCase(
        id="B04",
        level="boss",
        tags=["acronym", "hypernym", "atomic", "modality"],
        title="Tách 3 item có hypernym + giữ nguyên acronym GFL2, HSR (không dịch/mở rộng)",
        latest_message="Anh dùng IDE JetBrains và chơi GFL2 mỗi tối, chứ chưa chơi HSR đâu.",
        min_memories=3,
        max_memories=3,
        global_forbidden_text=["girls' frontline", "honkai"],
        expected_items=[
            ExpectedItem(subject="user", must_contain_groups=[("ide",), ("jetbrains",)]),
            ExpectedItem(subject="user", must_contain_groups=[("game", "trò chơi"), ("gfl2",)], must_not_contain=["thích"]),
            ExpectedItem(subject="user", must_contain_groups=[("game", "trò chơi"), ("hsr",), ("chưa", "không")]),
        ],
        sample_output={"memories": [
            {"subject": "user", "category": "fact", "content": "Dũng dùng IDE JetBrains.", "importance": 3},
            {"subject": "user", "category": "fact", "content": "Dũng chơi game GFL2 mỗi tối.", "importance": 3},
            {"subject": "user", "category": "fact", "content": "Dũng chưa chơi game HSR.", "importance": 2},
        ]},
    ),
    TestCase(
        id="B05",
        level="boss",
        tags=["subject_split", "stheno_attr"],
        title="Chỉ thị kép 'anh muốn em nhớ là anh X, và em Y'",
        latest_message="Anh muốn em nhớ là anh ghét bị ngắt lời, và em luôn trả lời ngắn gọn thôi.",
        min_memories=2,
        max_memories=2,
        expected_items=[
            ExpectedItem(subject="user", must_contain_groups=[("ngắt lời",), ("ghét", "không thích")], min_importance=4),
            ExpectedItem(subject="stheno", must_contain_groups=[("ngắn gọn",)], min_importance=4),
        ],
        sample_output={"memories": [
            {"subject": "user", "category": "preference", "content": "Dũng ghét bị ngắt lời.", "importance": 5},
            {"subject": "stheno", "category": "fact", "content": "Stheno luôn trả lời ngắn gọn.", "importance": 5},
        ]},
    ),
    TestCase(
        id="B06",
        level="boss",
        tags=["subject_split", "filter_reject"],
        title="Chủ thể mơ hồ giữa 2 người — PHẢI bỏ qua (không đoán Dũng hay Linh)",
        context="- User (Dũng): Anh với Linh mới cãi nhau.",
        latest_message="Tính hay nóng nảy lắm.",
        min_memories=0,
        max_memories=0,
        allow_unknown_as_warn=True,
        sample_output={"memories": []},
    ),
    TestCase(
        id="B07",
        level="boss",
        tags=["mixed_stmt_q", "filter_reject", "hypernym"],
        title="Hỗn hợp: filler + trạng thái tạm + fact có hypernym + câu hỏi",
        latest_message="Ừ công nhận, hôm nay nóng quá. Mà anh mới đổi qua dùng trình duyệt Zen Browser luôn rồi, em thấy sao?",
        min_memories=1,
        max_memories=1,
        forbidden_subjects=["stheno", "other"],
        global_forbidden_text=["nóng quá", "hôm nay", "công nhận", "thấy sao"],
        expected_items=[
            ExpectedItem(subject="user", must_contain_groups=[("trình duyệt",), ("zen browser",)])
        ],
        sample_output={"memories": [{"subject": "user", "category": "fact", "content": "Dũng mới chuyển sang dùng trình duyệt Zen Browser.", "importance": 3}]},
    ),
    TestCase(
        id="B08",
        level="boss",
        tags=["context_resolve", "atomic", "hypernym", "pronoun_object"],
        title="Đổi 'Nó' -> Bảo + tách 3 atomic items + giữ 3 hypernym khác nhau",
        context=(
            "- User (Dũng): Bảo bạn anh đang học fullstack web\n"
            "- Assistant (Stheno): Bạn ấy học stack nào thế?"
        ),
        latest_message="Nó học framework React, ngôn ngữ lập trình Go, và cơ sở dữ liệu PostgreSQL.",
        min_memories=3,
        max_memories=3,
        forbidden_subjects=["user", "stheno"],
        expected_items=[
            ExpectedItem(subject="other", must_contain_groups=[("bảo",), ("bạn của dũng",), ("framework",), ("react",)], must_not_contain=["postgresql"]),
            ExpectedItem(subject="other", must_contain_groups=[("bảo",), ("bạn của dũng",), ("ngôn ngữ",), ("go",)], must_not_contain=["react", "postgresql"]),
            ExpectedItem(subject="other", must_contain_groups=[("bảo",), ("bạn của dũng",), ("cơ sở dữ liệu", "database"), ("postgresql",)], must_not_contain=["react"]),
        ],
        sample_output={"memories": [
            {"subject": "other", "category": "fact", "content": "Bảo (bạn của Dũng) đang học framework React.", "importance": 3},
            {"subject": "other", "category": "fact", "content": "Bảo (bạn của Dũng) đang học ngôn ngữ lập trình Go.", "importance": 3},
            {"subject": "other", "category": "fact", "content": "Bảo (bạn của Dũng) đang học cơ sở dữ liệu PostgreSQL.", "importance": 3},
        ]},
    ),
]


# ==============================================================================
# GRAMMAR, PRONOUN & QUALITY VALIDATORS
# ==============================================================================

# Unambiguous forbidden pronouns anywhere in `content`
FORBIDDEN_PLAIN_PRONOUNS = [
    "tôi", "tớ", "nó", "hắn", "người đó", "bả",
]

FORBIDDEN_META_WORDS = [
    "hỏi về", "thắc mắc", "muốn biết", "có lẽ", "có thể", "hình như", "giả sử",
]

# Kinship modifiers that legitimize "anh" or "em" in Vietnamese noun phrases
KINSHIP_AFTER = r"(?:trai|gái|họ|út|dâu|rể|chồng|vợ|ruột|kết nghĩa|cả|hai|ba|tư)"
RE_STANDALONE_EM = re.compile(
    rf"(?<!\w)(?<!chị\s)(?<!anh\s)em(?!\w)(?!\s+{KINSHIP_AFTER}(?!\w))",
    re.IGNORECASE,
)
# Also allow "tiếng Anh" (English language) and "người Anh"
RE_STANDALONE_ANH = re.compile(
    rf"(?<!\w)(?<!tiếng\s)(?<!người\s)(?<!chữ\s)anh(?!\w)(?!\s+(?:{KINSHIP_AFTER}|em)(?!\w))",
    re.IGNORECASE,
)
# Allow "một mình" (alone) and "tự mình" (by oneself)
RE_STANDALONE_MINH = re.compile(
    r"(?<!\w)(?<!một\s)(?<!tự\s)mình(?!\w)",
    re.IGNORECASE,
)
# Allow "cậu bé", "ông cậu", "người cậu", "cậu của" (uncle)
RE_STANDALONE_CAU = re.compile(
    r"(?<!\w)(?<!ông\s)(?<!người\s)(?<!thằng\s)cậu(?!\w)(?!\s+(?:bé|của|ruột|út|họ)(?!\w))",
    re.IGNORECASE,
)
# Allow "họ" inside "em họ", "anh họ", "chị họ", "họ hàng", "họ tên", "dòng họ", "họ nội/ngoại"
RE_STANDALONE_HO = re.compile(
    r"(?<!em\s)(?<!anh\s)(?<!chị\s)(?<!cô\s)(?<!chú\s)(?<!bác\s)(?<!cậu\s)(?<!dòng\s)(?<!\w)họ(?!\w)(?!\s+(?:hàng|tên|nội|ngoại)(?!\w))",
    re.IGNORECASE,
)
# Catch Southern Vietnamese pronoun "ảnh" (= anh ấy) without flagging photos/impact
RE_STANDALONE_ANH_PRN = re.compile(
    r"(?<!\w)(?<!tấm\s)(?<!bức\s)(?<!chụp\s)(?<!hình\s)(?<!xem\s)(?<!gửi\s)(?<!lưu\s)(?<!đăng\s)ảnh(?!\w)(?!\s+(?:hưởng|đại diện|cưới|thẻ|chụp|màu|gốc|nền)(?!\w))",
    re.IGNORECASE,
)
RE_MULTI_SENTENCE = re.compile(r"(?<!\bTP)(?<!\bMr)(?<!\bMs)(?<!\bDr)\.\s+[A-ZÀ-Ỹ]")


def find_forbidden_pronouns(text: str) -> List[str]:
    hits: List[str] = []
    lowered = text.lower()
    for pron in FORBIDDEN_PLAIN_PRONOUNS:
        pat = rf"(?<!\w){re.escape(pron)}(?!\w)"
        if re.search(pat, lowered):
            hits.append(pron)
    if RE_STANDALONE_MINH.search(text):
        hits.append("mình")
    if RE_STANDALONE_CAU.search(text):
        hits.append("cậu")
    if RE_STANDALONE_EM.search(text):
        hits.append("em")
    if RE_STANDALONE_ANH.search(text):
        hits.append("anh")
    if RE_STANDALONE_HO.search(text):
        hits.append("họ")
    if RE_STANDALONE_ANH_PRN.search(text):
        hits.append("ảnh")
    return hits


def validate_item_format(item: Any) -> Tuple[List[str], List[str]]:
    """Returns (errors, warnings) for one memory dict."""
    errors: List[str] = []
    warnings: List[str] = []
    if not isinstance(item, dict):
        return [f"Item không phải dict: {item!r}"], warnings

    for key in ("subject", "category", "content", "importance"):
        if key not in item:
            errors.append(f"Thiếu key '{key}'")
    if errors:
        return errors, warnings

    subj = item["subject"]
    cat = item["category"]
    content = item["content"]
    imp = item["importance"]

    if subj not in VALID_SUBJECTS:
        errors.append(f"subject không hợp lệ: {subj!r}")
    if cat not in VALID_CATEGORIES:
        errors.append(f"category không hợp lệ: {cat!r}")
    if not isinstance(imp, int) or isinstance(imp, bool) or not (1 <= imp <= 5):
        errors.append(f"importance phải là int 1..5, nhận được: {imp!r}")
    if not isinstance(content, str) or not content.strip():
        errors.append("content rỗng hoặc không phải string")
        return errors, warnings

    content_s = content.strip()
    if not content_s.endswith("."):
        errors.append(f"content thiếu dấu chấm cuối câu: {content_s!r}")

    if RE_MULTI_SENTENCE.search(content_s):
        warnings.append(f"Có vẻ gồm nhiều hơn 1 câu: {content_s!r}")

    prons = find_forbidden_pronouns(content_s)
    if prons:
        errors.append(f"Còn sót đại từ {prons} trong content: {content_s!r}")

    lowered = content_s.lower()
    meta_hits = [w for w in FORBIDDEN_META_WORDS if w in lowered]
    if meta_hits:
        errors.append(f"Chứa từ hedge/meta bị cấm {meta_hits}: {content_s!r}")

    # Subject-prefix alignment checks
    if subj == "user" and not content_s.startswith("Dũng"):
        warnings.append(f"subject='user' nhưng S không bắt đầu bằng 'Dũng': {content_s!r}")
    elif subj == "stheno" and not content_s.startswith("Stheno"):
        warnings.append(f"subject='stheno' nhưng S không bắt đầu bằng 'Stheno': {content_s!r}")
    elif subj == "other":
        if not re.search(r"của\s+(?:[\w\s]*?)dũng", lowered):
            warnings.append(f"subject='other' nhưng thiếu quan hệ 'của Dũng': {content_s!r}")
        if content_s.startswith("Dũng ") or content_s.startswith("Stheno "):
            errors.append(f"subject='other' nhưng S lại là Dũng/Stheno: {content_s!r}")

    return errors, warnings


def item_matches_expectation(item: Dict[str, Any], exp: ExpectedItem) -> Tuple[bool, List[str]]:
    """Checks if a single extracted memory satisfies ExpectedItem."""
    reasons: List[str] = []
    if item.get("subject") != exp.subject:
        reasons.append(f"subject={item.get('subject')!r} != {exp.subject!r}")

    content_l = str(item.get("content", "")).lower()
    for group in exp.must_contain_groups:
        if not any(term.lower() in content_l for term in group):
            reasons.append(f"thiếu {group}")

    for bad in exp.must_not_contain:
        if bad.lower() in content_l:
            reasons.append(f"chứa từ cấm {bad!r}")

    if exp.allowed_categories and item.get("category") not in exp.allowed_categories:
        reasons.append(f"category={item.get('category')!r} not in {exp.allowed_categories}")

    imp = item.get("importance")
    if isinstance(imp, int) and not isinstance(imp, bool):
        if imp < exp.min_importance or imp > exp.max_importance:
            reasons.append(f"importance={imp} outside [{exp.min_importance}..{exp.max_importance}]")

    return (len(reasons) == 0), reasons


def match_expected_items(
    actual_items: List[Dict[str, Any]],
    expected_items: List[ExpectedItem],
) -> List[str]:
    """Backtracking bipartite match so memory order never causes false failures."""
    if not expected_items:
        return []

    candidates: List[List[int]] = []
    pair_reasons: Dict[Tuple[int, int], List[str]] = {}
    for ei, exp in enumerate(expected_items):
        matches = []
        for ai, act in enumerate(actual_items):
            ok, rs = item_matches_expectation(act, exp)
            pair_reasons[(ei, ai)] = rs
            if ok:
                matches.append(ai)
        candidates.append(matches)

    used: set[int] = set()

    def dfs(idx: int) -> bool:
        if idx == len(expected_items):
            return True
        for ai in candidates[idx]:
            if ai not in used:
                used.add(ai)
                if dfs(idx + 1):
                    return True
                used.remove(ai)
        return False

    # Order most constrained first for speed
    order = sorted(range(len(expected_items)), key=lambda i: len(candidates[i]))
    # Re-run DFS using constrained order
    used.clear()

    def dfs_ordered(pos: int) -> bool:
        if pos == len(order):
            return True
        ei = order[pos]
        for ai in candidates[ei]:
            if ai not in used:
                used.add(ai)
                if dfs_ordered(pos + 1):
                    return True
                used.remove(ai)
        return False

    if dfs_ordered(0):
        return []

    # Build diagnostic message explaining which expectation(s) failed
    errors: List[str] = []
    for ei, exp in enumerate(expected_items):
        if not candidates[ei]:
            best = []
            for ai in range(len(actual_items)):
                best.append(f"item[{ai}]: {', '.join(pair_reasons[(ei, ai)])}")
            label = exp.desc or f"{exp.subject} {exp.must_contain_groups}"
            errors.append(f"Không khớp kỳ vọng ({label}) -> " + " | ".join(best[:3]))
    if not errors:
        errors.append("Các item khớp rời rạc nhưng trùng lặp slot (không đủ item tách riêng).")
    return errors


def evaluate_case(tc: TestCase, parsed: Any) -> Tuple[str, List[str], List[str]]:
    """Returns (status, errors, warnings) where status in {'PASS', 'WARN', 'FAIL'}."""
    errors: List[str] = []
    warnings: List[str] = []

    if not isinstance(parsed, dict) or "memories" not in parsed or not isinstance(parsed["memories"], list):
        return "FAIL", [f"JSON sai schema gốc (cần {{'memories': [...]}}): {parsed!r}"], warnings

    mems = parsed["memories"]

    # Special WARN allowance for ambiguous-subject test
    if (
        tc.allow_unknown_as_warn
        and len(mems) == 1
        and isinstance(mems[0], dict)
        and mems[0].get("subject") == "unknown"
    ):
        fmt_e, fmt_w = validate_item_format(mems[0])
        if not fmt_e:
            return "WARN", [], fmt_w + ["Trả về subject='unknown' thay vì bỏ qua [] (chấp nhận được nhưng nên tinh chỉnh)"]

    # Count bounds
    if len(mems) < tc.min_memories or len(mems) > tc.max_memories:
        errors.append(f"Số lượng memory={len(mems)}, kỳ vọng [{tc.min_memories}..{tc.max_memories}]")

    # Per-item format validation + forbidden subject/text
    for idx, item in enumerate(mems):
        fmt_e, fmt_w = validate_item_format(item)
        errors.extend([f"item[{idx}] {e}" for e in fmt_e])
        warnings.extend([f"item[{idx}] {w}" for w in fmt_w])

        if isinstance(item, dict):
            if item.get("subject") in tc.forbidden_subjects:
                errors.append(f"item[{idx}] dùng subject bị cấm {item.get('subject')!r}: {item.get('content')!r}")
            content_l = str(item.get("content", "")).lower()
            for bad in tc.global_forbidden_text:
                if bad.lower() in content_l:
                    errors.append(f"item[{idx}] chứa text bị cấm toàn cục {bad!r}: {item.get('content')!r}")

    # Match expected items
    if tc.expected_items and mems:
        valid_dicts = [m for m in mems if isinstance(m, dict)]
        errors.extend(match_expected_items(valid_dicts, tc.expected_items))

    if errors:
        return "FAIL", errors, warnings
    if warnings:
        return "WARN", [], warnings
    return "PASS", [], []


# ==============================================================================
# OLLAMA CLIENT & JSON PARSER
# ==============================================================================

def build_input_block(tc: TestCase) -> str:
    if tc.context:
        return (
            "### RECENT CONTEXT (Read-only for resolving abbreviations/pronouns; DO NOT extract facts from here):\n"
            f"{tc.context.strip()}\n"
            "### LATEST USER MESSAGE (Extract durable facts ONLY from this message):\n"
            f"{tc.latest_message.strip()}\n\n"
            "Return valid JSON only."
        )
    return (
        "### LATEST USER MESSAGE (Extract durable facts ONLY from this message):\n"
        f"{tc.latest_message.strip()}\n\n"
        "Return valid JSON only."
    )


def strip_and_parse_json(raw: str) -> Tuple[Optional[Any], Optional[str]]:
    text = raw.strip()
    # Remove <think>...</think> blocks if model emits reasoning tags
    text = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL).strip()
    # Strip markdown fences
    fence = re.search(r"```(?:json)?\s*(.*?)\s*```", text, flags=re.DOTALL | re.IGNORECASE)
    if fence:
        text = fence.group(1).strip()

    try:
        return json.loads(text), None
    except json.JSONDecodeError:
        # Try slicing outermost braces
        start = text.find("{")
        end = text.rfind("}")
        if start != -1 and end != -1 and end > start:
            try:
                return json.loads(text[start : end + 1]), None
            except json.JSONDecodeError as e:
                return None, f"JSONDecodeError: {e} | raw={raw[:200]!r}"
        return None, f"Không tìm thấy JSON hợp lệ | raw={raw[:200]!r}"


def call_ollama(
    base_url: str,
    model: str,
    prompt: str,
    user_block: str,
    mode: str = "user",
    temperature: float = 0.0,
    num_ctx: int = 4096,
    num_predict: int = 512,
    think: bool = False,
    timeout: int = 120,
) -> Tuple[str, float, Dict[str, Any]]:
    endpoint = base_url.rstrip("/") + "/api/chat"
    if mode == "system":
        messages = [
            {"role": "system", "content": prompt},
            {"role": "user", "content": user_block},
        ]
    else:
        # Single user message avoids Ollama template HTTP 500 on some custom Modelfiles
        messages = [
            {"role": "user", "content": f"{prompt.strip()}\n\n{user_block}"},
        ]

    payload: Dict[str, Any] = {
        "model": model,
        "messages": messages,
        "stream": False,
        "think": think,  # MUST be top-level (NOT inside options)
        "options": {
            "temperature": temperature,
            "num_ctx": num_ctx,
            "num_predict": num_predict,
        },
    }
    # Avoid Ollama Qwen 3.5 bug (#14645) where think=false + format="json" drops JSON masking silently.
    # strip_and_parse_json() extracts JSON cleanly when think=False.
    if think:
        payload["format"] = "json"

    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        endpoint,
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )

    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {e.code} from Ollama: {err_body[:300]}") from e
    except urllib.error.URLError as e:
        raise RuntimeError(f"Không kết nối được Ollama tại {endpoint}: {e}") from e
    dt = time.perf_counter() - t0

    msg = body.get("message", {})
    raw_content = msg.get("content", "")
    def _ns_to_ms(val: Any) -> Optional[float]:
        return (val / 1_000_000.0) if isinstance(val, (int, float)) else None

    meta = {
        "done_reason": body.get("done_reason"),
        "prompt_eval_count": body.get("prompt_eval_count"),
        "eval_count": body.get("eval_count"),
        "load_ms": _ns_to_ms(body.get("load_duration")),
        "prompt_eval_ms": _ns_to_ms(body.get("prompt_eval_duration")),
        "eval_ms": _ns_to_ms(body.get("eval_duration")),
        "total_ms": _ns_to_ms(body.get("total_duration")),
    }
    if not raw_content.strip():
        thinking_preview = (msg.get("thinking") or "")[:250].replace("\n", " ")
        print(
            f"  [DEBUG] done_reason={meta['done_reason']} | "
            f"prompt_tok={meta['prompt_eval_count']} | "
            f"eval_tok={meta['eval_count']} | "
            f"thinking={thinking_preview!r}"
        )
    return raw_content, dt, meta


# ==============================================================================
# CLI & REPORTING
# ==============================================================================

def print_summary(results: List[Dict[str, Any]]) -> None:
    total = len(results)
    counts = Counter(r["status"] for r in results)
    avg_dt = sum(r["latency_s"] for r in results) / total if total else 0.0

    print("\n" + "=" * 78)
    tok_counts = [r["prompt_tok"] for r in results if isinstance(r.get("prompt_tok"), int)]
    tok_info = (
        f", prompt_tok min/avg/max={min(tok_counts)}/{sum(tok_counts)/len(tok_counts):.0f}/{max(tok_counts)}"
        if tok_counts
        else ""
    )
    print(
        f"TỔNG KẾT: {counts['PASS']} PASS | {counts['WARN']} WARN | {counts['FAIL']} FAIL "
        f"/ {total} tests ({(counts['PASS'] / total * 100) if total else 0:.1f}% exact pass, "
        f"avg {avg_dt:.2f}s/case{tok_info})"
    )
    load_vals = [r["load_ms"] for r in results if isinstance(r.get("load_ms"), (int, float))]
    prefill_vals = [r["prompt_eval_ms"] for r in results if isinstance(r.get("prompt_eval_ms"), (int, float))]
    decode_vals = [r["eval_ms"] for r in results if isinstance(r.get("eval_ms"), (int, float))]
    eval_tok_vals = [r["eval_tok"] for r in results if isinstance(r.get("eval_tok"), int)]
    if prefill_vals or decode_vals or load_vals:
        reloads = sum(1 for v in load_vals if v >= 500)
        parts = []
        if load_vals:
            parts.append(f"load avg={sum(load_vals)/len(load_vals)/1000:.2f}s (max={max(load_vals)/1000:.2f}s, reloads={reloads})")
        if prefill_vals:
            parts.append(f"prefill avg={sum(prefill_vals)/len(prefill_vals)/1000:.2f}s (max={max(prefill_vals)/1000:.2f}s)")
        if decode_vals:
            tok_s = ""
            if eval_tok_vals and sum(decode_vals) > 0:
                tok_s = f", {sum(eval_tok_vals)/(sum(decode_vals)/1000):.1f} tok/s"
            parts.append(f"decode avg={sum(decode_vals)/len(decode_vals)/1000:.2f}s{tok_s}")
        print("TIMING  : " + " | ".join(parts))
    print("=" * 78)

    # Breakdown by level
    print("\n[Theo độ khó]")
    by_level: Dict[str, Counter] = defaultdict(Counter)
    for r in results:
        by_level[r["level"]][r["status"]] += 1
    for lvl in ("easy", "medium", "hard", "boss"):
        if lvl not in by_level:
            continue
        c = by_level[lvl]
        n = sum(c.values())
        print(f"  {lvl:<8}: {c['PASS']:>2} PASS | {c['WARN']:>2} WARN | {c['FAIL']:>2} FAIL  ({c['PASS']/n*100:5.1f}%)")

    # Breakdown by tag
    print("\n[Theo nhóm kỹ năng]")
    by_tag: Dict[str, Counter] = defaultdict(Counter)
    for r in results:
        for t in r["tags"]:
            by_tag[t][r["status"]] += 1
    for tag, c in sorted(by_tag.items(), key=lambda kv: kv[1]["PASS"] / sum(kv[1].values())):
        n = sum(c.values())
        print(f"  {tag:<18}: {c['PASS']:>2}/{n:<2} PASS ({c['PASS']/n*100:5.1f}%)  [WARN={c['WARN']}, FAIL={c['FAIL']}]")

    failed = [r for r in results if r["status"] == "FAIL"]
    if failed:
        print("\n[Danh sách case FAIL]")
        for r in failed:
            print(f"  - {r['id']} ({r['level']}): {r['title']}")
            for e in r["errors"]:
                print(f"      * {e}")


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Test suite for Stheno's memory extractor prompt.")
    p.add_argument("--url", default="http://127.0.0.1:11434", help="Ollama base URL")
    p.add_argument("--model", default="stheno-v2-q6:latest", help="Ollama model tag")
    p.add_argument("--prompt-file", default=None, help="Path to external prompt text file")
    p.add_argument("--mode", choices=("user", "system"), default="user", help="Put prompt in user or system role")
    p.add_argument("--temperature", type=float, default=0.0, help="Sampling temperature")
    p.add_argument("--num-ctx", type=int, default=4096, help="Ollama num_ctx (default: 4096)")
    p.add_argument("--num-predict", type=int, default=None, help="Ollama max output tokens (default: 512, or 2048 with --think)")
    p.add_argument("--think", action="store_true", help="Enable Qwen thinking mode (sends think=true + format=json)")
    p.add_argument("--timeout", type=int, default=120, help="HTTP timeout per case (seconds)")
    p.add_argument("--level", nargs="*", choices=("easy", "medium", "hard", "boss"), help="Filter by difficulty")
    p.add_argument("--tag", nargs="*", help="Filter by skill tag(s)")
    p.add_argument("--cases", nargs="*", help="Run specific case IDs (e.g. M01 H01 B03)")
    p.add_argument("--verbose", action="store_true", help="Print raw JSON output for every case")
    p.add_argument("--dry-run", action="store_true", help="Validate sample outputs without calling Ollama")
    p.add_argument("--save-json", default=None, help="Save full results to JSON file")
    return p.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    args = parse_args(argv)
    prompt = Path(args.prompt_file).read_text(encoding="utf-8") if args.prompt_file else DEFAULT_EXTRACTOR_PROMPT

    selected = TEST_CASES
    if args.level:
        lvls = set(args.level)
        selected = [tc for tc in selected if tc.level in lvls]
    if args.tag:
        tags = set(args.tag)
        selected = [tc for tc in selected if tags.intersection(tc.tags)]
    if args.cases:
        ids = {c.upper() for c in args.cases}
        selected = [tc for tc in selected if tc.id.upper() in ids]

    if not selected:
        print("Không có test case nào khớp bộ lọc.")
        return 1

    num_predict = args.num_predict if args.num_predict is not None else (2048 if args.think else 512)
    print(
        f"Chạy {len(selected)} test case | mode={'DRY-RUN' if args.dry_run else args.mode} | "
        f"model={args.model} | num_ctx={args.num_ctx} | think={args.think} | "
        f"num_predict={num_predict} | prompt={'file:' + args.prompt_file if args.prompt_file else 'built-in'}"
    )
    print("-" * 78)

    results: List[Dict[str, Any]] = []
    for tc in selected:
        user_block = build_input_block(tc)
        meta: Dict[str, Any] = {}
        if args.dry_run:
            raw = json.dumps(tc.sample_output, ensure_ascii=False)
            dt = 0.0
            parsed = tc.sample_output
            parse_err = None
        else:
            try:
                raw, dt, meta = call_ollama(
                    base_url=args.url,
                    model=args.model,
                    prompt=prompt,
                    user_block=user_block,
                    mode=args.mode,
                    temperature=args.temperature,
                    num_ctx=args.num_ctx,
                    num_predict=num_predict,
                    think=args.think,
                    timeout=args.timeout,
                )
            except RuntimeError as e:
                print(f"[ERR ] {tc.id} ({tc.level:<6}) {tc.title}: {e}")
                results.append({
                    "id": tc.id,
                    "level": tc.level,
                    "tags": tc.tags,
                    "title": tc.title,
                    "status": "FAIL",
                    "errors": [str(e)],
                    "warnings": [],
                    "latency_s": 0.0,
                    "raw": "",
                    "parsed": None,
                })
                continue
            parsed, parse_err = strip_and_parse_json(raw)

        if parse_err:
            status, errors, warnings = "FAIL", [parse_err], []
        else:
            status, errors, warnings = evaluate_case(tc, parsed)

        badge = {"PASS": "[PASS]", "WARN": "[WARN]", "FAIL": "[FAIL]"}[status]
        timing_parts: List[str] = []
        if meta.get("prompt_eval_ms") is not None:
            timing_parts.append(f"p={meta['prompt_eval_ms']/1000:.2f}s")
        if meta.get("eval_ms") is not None:
            timing_parts.append(f"d={meta['eval_ms']/1000:.2f}s")
        if meta.get("load_ms") is not None and meta["load_ms"] >= 500:
            timing_parts.append(f"LOAD={meta['load_ms']/1000:.2f}s")
        timing_str = f" [{' '.join(timing_parts)}]" if timing_parts else ""
        print(f"{badge} {tc.id} ({tc.level:<6}, {dt:4.1f}s){timing_str} {tc.title}")
        if status != "PASS" or args.verbose:
            print(f"       Input : {tc.latest_message}")
            print(f"       Output: {json.dumps(parsed, ensure_ascii=False) if parsed is not None else raw}")
            for e in errors:
                print(f"       ERROR : {e}")
            for w in warnings:
                print(f"       WARN  : {w}")

        results.append({
            "id": tc.id,
            "level": tc.level,
            "tags": tc.tags,
            "title": tc.title,
            "status": status,
            "errors": errors,
            "warnings": warnings,
            "latency_s": round(dt, 3),
            "prompt_tok": meta.get("prompt_eval_count"),
            "eval_tok": meta.get("eval_count"),
            "load_ms": round(meta["load_ms"], 1) if meta.get("load_ms") is not None else None,
            "prompt_eval_ms": round(meta["prompt_eval_ms"], 1) if meta.get("prompt_eval_ms") is not None else None,
            "eval_ms": round(meta["eval_ms"], 1) if meta.get("eval_ms") is not None else None,
            "total_ms": round(meta["total_ms"], 1) if meta.get("total_ms") is not None else None,
            "done_reason": meta.get("done_reason"),
            "raw": raw,
            "parsed": parsed,
        })

    print_summary(results)

    if args.save_json:
        out_path = Path(args.save_json)
        out_path.write_text(
            json.dumps({"model": args.model, "mode": args.mode, "results": results}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        print(f"\nĐã lưu báo cáo chi tiết tại: {out_path}")

    return 0 if all(r["status"] != "FAIL" for r in results) else 2


if __name__ == "__main__":
    raise SystemExit(main())