# STHENO MEMORY & RETRIEVAL ROADMAP
**Cập nhật: 18/12/2026**

**Định hướng:** Multi-user API Endpoint, tự động hóa tối đa, tối ưu cho real-time conversation, không hardcode tên user/bạn bè/trợ lý trong logic và prompt.

---

# NGUYÊN TẮC KIẾN TRÚC

### 1. Phân tách dữ liệu

- `content`: câu sạch, dùng cho LLM đọc và Dedup.
- `aliases`: 3–5 cụm đồng nghĩa, tên viết tắt Anh-Việt hoặc khái niệm cha trực tiếp. Chỉ dùng cho Search và Rerank.
- `is_core`: thông tin nền ít thay đổi, được đưa vào Core Profile thay vì tranh slot trong retrieval.
- `user_id`: cô lập dữ liệu của từng người dùng.

### 2. Phân tách hai loại bộ nhớ

- **Session Context:** Ngữ cảnh tạm thời của phiên chat hiện tại, phục vụ hiểu ý nghĩa message và giải quyết câu hỏi phụ thuộc hội thoại.
- **Long-term Memory:** Ký ức dài hạn đã được trích xuất và lưu trong SQLite, phục vụ trả lời những thông tin người dùng đã chia sẻ trước đó.

Session Context không phải Long-term Memory. Không tự động biến mọi câu chat thành ký ức dài hạn.

### 3. Nguyên tắc xử lý query

Không được ghép cứng message liền trước với message hiện tại.

Phải xây dựng contextual query từ những message thực sự liên quan trong cùng phiên chat.

Giữ riêng:
- `current_query`: message gốc của người dùng.
- `context_messages`: những message được chọn làm ngữ cảnh.
- `expanded_query`: message hiện tại kết hợp với ngữ cảnh phù hợp.

Không được để ngữ cảnh không liên quan làm sai lệch chủ đề truy xuất.

### 4. Nguyên tắc real-time

- Không gọi thêm LLM chỉ để tạo ngữ cảnh trong hot path.
- Tái sử dụng embedding đã tính của những message cũ.
- Ưu tiên RAM/cache, cosine similarity, entity matching và rule-based reference resolution.
- Chỉ xử lý những message cần thiết, không quét lại toàn bộ lịch sử mỗi lượt chat.
- Những tác vụ cập nhật session index, extractor, alias và dedup có thể chạy bất đồng bộ khi an toàn.

---

# TASK 1: SỬA SCHEMA & DỌN DATABASE

### Mục tiêu

Thêm các cột vào bảng `memories`:

- `user_id` (nếu chưa có).
- `aliases TEXT DEFAULT ''`.
- `is_core INTEGER DEFAULT 0`.

Dọn lại khoảng 38 dòng dữ liệu cũ (ID=1..38):

- Tách câu ghép dài thành các fact đơn nguyên tử.
- Ví dụ ID=8: chỉ giữ mục tiêu Backend Java sau khi tốt nghiệp.
- Sửa các dòng gán nhầm subject (`user / stheno / other`).
- Điền tay aliases cho các dòng cần thiết (ID=1, 6, 8, 11, 14).

Quy tắc aliases:

- Chỉ ghi từ đồng nghĩa, tên viết tắt Anh-Việt hoặc khái niệm cha trực tiếp.
- Cấm ghi kịch bản suy đoán.
- Ví dụ: RTX 4060 không được tự thêm alias "chơi game, render".
- Fact đã rõ nghĩa như sở thích chơi game, trà đào thì để aliases rỗng.

### Tiêu chí hoàn thành

- Migration không gây lỗi NULL trên dữ liệu cũ.
- Mọi truy vấn được cô lập theo `user_id`.
- ID=8 đã gọn, ID=11 đúng thông tin phần cứng.
- Aliases không quá 5 cụm.
- Không còn fact bị gán sai subject.

---

# TASK 2: TÁCH VECTOR SEARCH VÀ VECTOR DEDUP

### Mục tiêu

**Vector Search (`memory_embeddings`):**

- Embed từ `(content + aliases)`.
- Cập nhật hash trong `embed_existing_memories.py` để băm cả `content + aliases`.
- Khi aliases thay đổi, embedding Search phải được cập nhật.

**Vector Dedup:**

Tuyệt đối không dùng vector chứa aliases để so trùng.

Lý do: những fact khác nhau như RAM và RTX 4060 có thể cùng aliases "cấu hình máy, phần cứng", khiến similarity tăng giả tạo và ghi đè nhầm dữ liệu.

Chọn một trong hai phương án:

1. Tạo bảng `dedup_embeddings` chỉ lưu vector của content sạch.
2. Lấy top-5 candidate từ Search rồi re-embed content sạch của 5 dòng trên CPU.

Cả Search và Dedup đều phải lọc theo `user_id`.

### Tiêu chí hoàn thành

- Chạy `embed_existing_memories.py` lần đầu cập nhật các dòng cần thiết.
- Chạy lần hai bỏ qua 100% dữ liệu đã cập nhật (idempotent).
- Test thêm memory "Dũng dùng 16GB RAM DDR5." với alias "cấu hình máy, phần cứng": phải ADD mới, không ghi đè RTX 4060.
- User B thêm fact giống user A vẫn phải lưu riêng.

---

# TASK 3: TÁCH CORE MEMORY VÀ PERSONA KHỎI RETRIEVAL

### Mục tiêu

Đánh dấu `is_core = 1` cho những thông tin nền ít thay đổi:

- Tên, ngành học, năm học.
- Đồ án, thực tập, mục tiêu nghề nghiệp.
- Cấu hình máy.
- Sở thích chính.

Đưa Core Memory vào System Prompt theo `user_id`, tương tự mục "Giới thiệu về bạn".

Giới hạn mục tiêu khoảng 15–20 dòng, tương đương khoảng 200 tokens.

Chuyển tính cách cố định của assistant (`sub=stheno`) lên persona prompt, không để các fact như trà đào, bánh mì tranh slot retrieval của user.

Long-term retrieval:

`WHERE user_id = ? AND is_core = 0`

### Tiêu chí hoàn thành

- Hỏi "em còn nhớ anh là ai không" và "máy anh có card rời không": trả lời đúng từ Core Profile, không cần Vector Search.
- Các dòng `is_core = 1` và persona không xuất hiện trong RAW/RETRIEVED MEMORIES.
- Không inject trùng Core Profile và Long-term Memory.

---

# TASK 4: INCREMENTAL CONTEXT BUILDER — XÂY DỰNG NGỮ CẢNH TĂNG DẦN

**Ưu tiên nghiên cứu và benchmark cao. Đây là tầng mới nằm trước Long-term Vector Search.**

### Mục tiêu

Xây dựng một bộ quản lý ngữ cảnh hội thoại có khả năng:

- Lưu embedding của các message trong phiên chat.
- Tìm những message liên quan đến message hiện tại.
- Ghép các ngữ cảnh liên quan vào current query.
- Cung cấp cùng một contextual query cho Vector Search và Reranker.
- Không gọi LLM để tạo context trong hot path.

Ý tưởng cốt lõi:

**Mỗi message chỉ cần embedding một lần. Những lượt chat sau tái sử dụng embedding đã lưu để tìm kiếm ngữ cảnh.**

### 4.1. Session Context Index

Tạo một bộ lưu trữ riêng cho ngữ cảnh phiên chat.

Có thể triển khai bằng RAM/cache trước, chưa cần xây dựng hệ thống database phức tạp.

Thông tin mỗi message nên có:

- `message_id`
- `session_id`
- `user_id`
- `role` (user / assistant)
- `content`
- `embedding`
- `entities`
- `topic_id` (nếu xác định được)
- `timestamp`

Lưu cả message của user và assistant.

Lý do: đôi khi user hỏi tiếp dựa trên thông tin do chính assistant vừa trả lời.

Phải cô lập Session Context theo `user_id` và `session_id`, không để các phiên chat hoặc người dùng khác nhau truy cập chéo.

### 4.2. Cơ chế cập nhật embedding tăng dần

Khi một message mới xuất hiện:

1. Tính embedding cho message đó.
2. Lưu embedding vào Session Context Index.
3. Những lượt tiếp theo sử dụng lại embedding này, không tính lại.
4. Khi assistant trả lời xong, có thể embed và cập nhật message của assistant trong background.

Không cần embed lại toàn bộ lịch sử ở mỗi lượt chat.

Có thể sử dụng Horizon multilingual embedding hiện tại để thử nghiệm trước.

### 4.3. Context Selection

Khi nhận `current_query`:

- Tính embedding của current message.
- So sánh với embedding đã cache trong cùng session.
- Tìm top-K message liên quan.
- Chỉ chọn một số message thực sự hữu ích, mục tiêu ban đầu 2–3 message.
- Loại các message rác hoặc quá ngắn như "ừ", "ok", "đúng rồi" nếu chúng không mang thông tin độc lập.

Các tín hiệu lựa chọn:

| Tín hiệu | Vai trò |
|---|---|
| Semantic Similarity | Tìm message có chủ đề gần với câu hiện tại |
| Recency | Ưu tiên ngữ cảnh còn gần |
| Entity Matching | Phát hiện đối tượng chung như RTX 4060, Java, Stheno |
| Reference Dependency | Nhận biết câu cần tham chiếu đến message trước |
| Role | Phân biệt nội dung user và assistant |

Không mặc định similarity cao đồng nghĩa với quan hệ hội thoại.

Phải benchmark ngưỡng similarity, giới hạn số message và ảnh hưởng của recency.

### 4.4. Reference Resolution — Giải quyết đại từ và câu phụ thuộc

Đây là phần quan trọng đối với tiếng Việt.

Ví dụ:

- "Anh mua một con RTX 4060."
- "Nó có 8GB VRAM."
- "Thế chạy model 4B được không?"

Câu hiện tại có thể phụ thuộc vào nhiều message trước đó.

Các từ/cấu trúc cần chú ý:

- nó, cái đó, thứ đó, con này
- vậy, thế, còn, như vậy
- tiếp tục, cái vừa nói, chuyện lúc nãy
- câu thiếu chủ ngữ hoặc thiếu đối tượng được nhắc đến

Không phụ thuộc hoàn toàn vào cosine similarity để giải quyết đại từ.

Có thể kết hợp:

- Rule-based detection.
- Active topic/entity.
- Entity gần nhất trong ngữ cảnh.
- Semantic similarity để xác định những message bổ sung.

Khi câu hiện tại đã rõ nghĩa và chuyển chủ đề độc lập, không được kéo ngữ cảnh cũ vào một cách máy móc.

### 4.5. Active Topic Cache

Ngoài sliding window, cần nghiên cứu lưu nhóm ngữ cảnh theo topic.

Ví dụ:

```text
Topic 1: Laptop / GPU
  - Anh dùng RTX 4060 Laptop.
  - GPU có 8GB VRAM.

Topic 2: Local AI
  - Anh đang chạy Qwen 4B local.
  - Anh đang phát triển Stheno.

Topic 3: Java Backend
  - Anh có mục tiêu làm Backend Java.
  - Anh đang học Spring Boot.
```

Kết hợp:

- Recent Message Window: khoảng 20–30 message gần nhất.
- Active Topic Cache: giữ các chủ đề còn liên quan dù đã cách nhau nhiều message.

Không nhất thiết phải phân topic bằng LLM. Có thể bắt đầu từ entity matching, similarity và rule-based clustering.

Cần có cơ chế hết hạn hoặc giảm ưu tiên topic cũ để tránh context tích tụ vô hạn.

### 4.6. Contextual Query Builder

Giữ ba biến độc lập:

```python
current_query = "Thế chạy model 4B được không?"

context_messages = [
    "Anh đang dùng RTX 4060 Laptop.",
    "GPU có 8GB VRAM.",
    "Anh đang chạy Qwen 4B local."
]

expanded_query = """
Relevant conversation:
Anh đang dùng RTX 4060 Laptop.
GPU có 8GB VRAM.
Anh đang chạy Qwen 4B local.

Current message:
Thế chạy model 4B được không?
"""
```

Nguyên tắc:

- Không thay thế current query bằng expanded query.
- Không nối cứng message liền trước.
- Chỉ ghép những message được Context Builder chọn.
- Nếu không tìm thấy context đủ tin cậy, fallback về current query.
- Giữ nguyên context đã chọn để sử dụng nhất quán trong cùng một lượt retrieval.

### 4.7. Tối ưu latency

Không gọi LLM trong Context Builder.

Ưu tiên:

- Cache embedding.
- Cosine similarity.
- Dictionary/hash set cho entity matching.
- Rule-based reference resolution.
- Giới hạn session window.
- Giới hạn số context được chọn.

Lưu ý về chi phí embedding:

- Embedding current message được dùng để tìm context trong session index.
- Nếu có context, expanded query là một chuỗi mới nên cần embedding riêng để Vector Search.
- Nếu không có context, có thể tái sử dụng embedding của current query cho Long-term Vector Search.
- Không tính lại embedding của các message cũ.

Có thể embed message assistant sau khi trả lời trong background, tránh làm chậm lượt chat tiếp theo.

Không giả định context selection miễn phí: cần đo latency thực tế trên CPU cùng với OmniVoice đang hoạt động.

### 4.8. Tiêu chí hoàn thành

- Mỗi message chỉ được embed một lần khi đưa vào session index.
- Không embed lại toàn bộ history mỗi lượt.
- Context Builder không gọi LLM.
- Context không bị lẫn giữa user/session.
- Câu độc lập không bị kéo sang topic cũ.
- Câu phụ thuộc đại từ tìm được antecedent hợp lý.
- Context được dùng nhất quán ở Vector Search và Reranker.
- Khi context không đáng tin cậy, fallback về current query.
- Đo được latency riêng của Context Builder và tổng pipeline.

---

# TASK 5: LỌC SUBJECT & SỬA CÁCH GHÉP QUERY

### Mục tiêu

Lọc hoặc điều chỉnh candidate theo subject trước khi rerank.

Khi câu hỏi nói về user và không nhắc assistant/người khác:

- Ưu tiên `sub=user`.
- Chặn hoặc giảm mạnh `sub=other` và `sub=stheno` khi không liên quan.

Viết rule tổng quát dựa trên đại từ và danh sách entity lấy từ DB của `user_id` tương ứng.

Không hardcode tên "Bảo" hay "Dũng".

### Sửa cách ghép query

Bỏ cách ghép cứng:

```python
query = prev + " | " + curr
```

Thay bằng:

- Sử dụng `expanded_query` từ Incremental Context Builder.
- Chỉ thêm context khi có đủ tín hiệu liên quan.
- Giữ `current_query` để đối chứng và fallback.
- Không sử dụng message trước một cách vô điều kiện.

### Tùy chọn nâng cao

Kết hợp SQLite FTS5 (BM25) trên `(content, aliases)` chạy song song sqlite-vec để không bỏ sót từ khóa cứng:

- C++
- Java
- RTX 4060
- tên model
- tên công nghệ

### Tiêu chí hoàn thành

- Câu hỏi về ngôn ngữ code không để subject `other` (Bảo - TypeScript) vượt mặt fact của user (Backend Java).
- Lượt chuyển chủ đề đột ngột không bị context cũ kéo tụt hạng.
- Câu "thế còn nó?" tìm được ngữ cảnh phù hợp.
- Câu độc lập không bị ghép nhầm topic.
- Context Selector không khiến candidate sai chủ thể lọt vào retrieval.

---

# TASK 6: TEST FORMAT ALIAS & ĐỐI CHỨNG RERANKER

### Mục tiêu

Giữ nguyên nguyên tắc:

- Chỉ truyền `rerank_doc` có aliases vào Reranker.
- Khi inject vào prompt LLM chat, chỉ đưa `content` sạch.
- Query cho Reranker phải sử dụng cùng contextual query đã dùng cho Vector Search.

Test 3 format aliases:

```python
f"{content} ({aliases})"
f"{content.rstrip('.')}. Liên quan tới {aliases}."
f"{content} — {aliases}"
```

Đối chứng:

- Model fine-tuned hiện tại.
- AITeamVN/Vietnamese_Reranker.
- gte-multilingual-reranker-base.

Không hạ threshold 0.35 một cách mù quáng nếu thứ hạng vẫn sai.

### Benchmark quan trọng

So sánh ba chế độ:

- A: Current query.
- B: Current + previous message (baseline cũ).
- C: Current + relevant context (Context Builder).

Đánh giá:

- Recall@K.
- Precision@K.
- MRR.
- Tỷ lệ candidate đúng vượt threshold.
- False Positive Rate.
- Latency của từng chế độ.

Đặc biệt kiểm tra các câu hỏi ngắn, câu hỏi phụ thuộc đại từ và câu chuyển chủ đề.

### Tiêu chí hoàn thành

- Chọn được format alias và model có độ chính xác tốt.
- ONNX INT8 chạy CPU với latency chấp nhận được.
- Prompt LLM tuyệt đối không chứa aliases.
- Contextual query không làm giảm độ chính xác trên câu độc lập.
- Pass bộ test Conversation 69.

---

# TASK 7: TỰ ĐỘNG HÓA SINH ALIAS TRONG BACKGROUND EXTRACTOR

### Mục tiêu

Gộp việc sinh aliases vào chung một lần gọi JSON của background extractor.

Chạy sau khi phát TTS để không tăng latency của hot path.

Nâng `num_predict` từ 256 lên khoảng 512–640 để tránh JSON bị cắt.

Prompt cần quy định:

- Tối đa 3–5 cụm ngắn.
- Chỉ đồng nghĩa, tên viết tắt, EN-VI hoặc khái niệm cha trực tiếp.
- Cấm tự bịa thông số mới.
- Cấm đưa kịch bản suy đoán vào aliases.
- Câu tự nhiên rõ nghĩa thì trả aliases rỗng.

Hậu xử lý bằng Python `ALIAS_RULES`:

- Chỉ áp dụng cho nhóm lặp lại như phần cứng, ngôn ngữ code, món ăn.
- Chỉ chạy khi `sub == "user"`.
- Không áp dụng cho `other` hoặc `stheno`.
- Tự lọc trùng không phân biệt hoa/thường.
- Loại bỏ cụm đã xuất hiện trong content.

Xử lý bất đồng bộ an toàn theo `user_id`, có queue/lock ghi DB để hỗ trợ multi-user endpoint.

### Tiêu chí hoàn thành

- 100% JSON hợp lệ, không bị cắt.
- Fact phần cứng/code được gắn alias phù hợp.
- Fact bạn bè không bị gắn ALIAS_RULES chung.
- Fact assistant giữ đúng subject.
- Câu chào hỏi rác bị IGNORE.
- Câu lặp lại được UPDATE/IGNORE, không tạo dữ liệu rác.

---

# TASK 8: PHƯƠNG ÁN BACKUP — LLM LISTWISE RERANK

Chỉ nghiên cứu nếu Cross-Encoder vẫn yếu sau Task 1–7.

### Cách thử nghiệm

Đưa danh sách candidate `[1]..[K]` vào Qwen trên VRAM, không dùng ID DB.

Bắt model trả về các số thứ tự cách nhau bằng dấu space hoặc `NONE`.

Cấu hình thử nghiệm:

- `num_ctx=3072`
- `temperature=0`
- `num_predict=12`
- `stop=["\n", "\r"]`
- Parser regex phía Python.

### Benchmark Ollama

So sánh:

- `OLLAMA_NUM_PARALLEL=1` và `2`.
- `OLLAMA_FLASH_ATTENTION=1`.
- `OLLAMA_KV_CACHE_TYPE=q8_0`.

Theo dõi:

- `prompt_eval_duration`.
- `prompt_eval_count`.
- VRAM bằng `nvidia-smi` khi OmniVoice đang generate.
- Hiện tượng LRU do ba loại prompt Rerank / Chat / Extractor luân phiên.

Chỉ bật parallel=2 hoặc chuyển sang LLM Rerank nếu độ trễ và độ chính xác thực sự cải thiện, VRAM còn dư an toàn.

---

# PIPELINE MỤC TIÊU SAU KHI HOÀN THÀNH

```text
Incoming User Message
        |
        v
Current Query
        |
        v
Incremental Context Builder
  - Session Context Index
  - Cached Message Embeddings
  - Semantic Similarity
  - Entity Matching
  - Reference Resolution
  - Active Topic Cache
        |
        v
Contextual Query Builder
        |
        v
Long-term Vector Search
  - content + aliases embeddings
  - user_id filter
  - is_core = 0
        |
        v
Subject Filtering
        |
        v
Cross-Encoder Reranker
  - contextual query
  - rerank_doc có aliases
        |
        v
Threshold / Candidate Selection
        |
        v
Clean Memory Injection
  - chỉ content
  - không aliases
  - không đưa session context thành long-term memory
        |
        v
Chat LLM
        |
        v
Response / TTS
        |
        v
Background Extractor
  - Memory extraction
  - Alias generation
  - Dedup
  - DB update
  - Session Index update
```

**Nguyên tắc quan trọng:** Context Builder chịu trách nhiệm hiểu câu hỏi đang nói về điều gì. Vector Search tìm ký ức liên quan. Reranker đánh giá mức độ liên quan. Chat LLM sử dụng ký ức sạch để trả lời.

Không bắt một thành phần làm thay nhiệm vụ của thành phần khác.

---

# CHECKLIST TEST THỦ CÔNG — REPLAY CONVERSATION 69

## Memory / Core / Subject

- [ ] Lượt 1 (anh là ai): trả lời đúng từ Core Profile.
- [ ] Lượt 2 (đến trường làm gì): không lọt memory rác như bánh mì, trà đào.
- [ ] Lượt 4 (ngôn ngữ code): chọn Java/C++ phù hợp, loại fact của Bảo.
- [ ] Lượt 5 (Python + gì nữa): chọn được C++.
- [ ] Lượt 6 (chạy nổi C++ không): không bị câu Python kéo tụt phần cứng.
- [ ] Lượt 7 (cấu hình máy): có RTX 4060 từ Core hoặc retrieval.
- [ ] Lượt 8 (có card rời không): trả lời đúng RTX 4060, không đoán mò.
- [ ] Lượt 9 (thích gì nhất): lọc gọn sở thích chính.
- [ ] Lượt 10 (đói bụng): vẫn chọn ID=14 (phở/bánh mì/cơm tấm).
- [ ] Lượt hỏi sở thích Stheno: không lấy nhầm sở thích của user hoặc bạn bè.
- [ ] Lượt hỏi mục tiêu: nhớ đúng Backend Java.

## Context Builder

- [ ] Câu độc lập không bị ghép với message trước.
- [ ] Câu "thế còn nó?" tìm đúng đối tượng được nhắc tới.
- [ ] Câu "còn lúc chạy model local?" lấy đúng context GPU/local AI.
- [ ] Message của assistant cũng được sử dụng làm ngữ cảnh khi cần.
- [ ] Chuyển topic từ GPU sang Java không kéo nhầm ngữ cảnh GPU.
- [ ] Quay lại topic GPU sau nhiều lượt vẫn có thể tìm được context cũ.
- [ ] Không lấy context từ session hoặc user khác.
- [ ] Context không đủ tin cậy thì fallback về current query.

## Performance

- [ ] Không gọi LLM trong Context Builder.
- [ ] Message cũ không bị embed lại.
- [ ] Đo riêng latency của Context Selection.
- [ ] Đo latency embedding expanded query.
- [ ] Đo tổng latency Vector Search + Reranker.
- [ ] Benchmark khi OmniVoice đang chiếm VRAM.
- [ ] Không làm tăng đáng kể thời gian phản hồi chat real-time.

---

**THỨ TỰ ƯU TIÊN TRIỂN KHAI:**

1. Sửa schema, dữ liệu và user isolation.
2. Tách Search / Dedup.
3. Core Profile và persona.
4. Incremental Context Builder.
5. Subject filtering và query construction.
6. Benchmark aliases và reranker.
7. Background alias extractor.
8. LLM Listwise Rerank nếu thực sự cần.

**Định hướng cuối cùng:** Stheno phải xây dựng ngữ cảnh liên tục trong lúc hội thoại diễn ra, thay vì đợi đến khi người dùng gửi câu hỏi mới rồi cố đoán ý nghĩa từ một message đơn lẻ. Mục tiêu là tăng độ chính xác retrieval nhưng vẫn giữ được tốc độ phản hồi real-time, tiết kiệm CPU, RAM và VRAM.