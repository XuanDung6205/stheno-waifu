[User input] (Text CLI, hoặc sau này từ STT VietNote-Zipformer-78M)
   │
   ▼  ◄── FOREGROUND (User đang chờ phản hồi) ──────────────────
1. GLiNEROnnxRunner (model_emb_w4.onnx, CPU ~29 ms)
   + postprocess_entities() (Regex + Alias)
   │ ("<tên thực thể> | <câu hỏi gốc của user>")
   ▼
2. EntityTracker (resolve_coref dùng stack CỦA CÁC LƯỢT TRƯỚC)
   │  └─ (Sau khi resolve xong mới push entity lượt này vào stack)
   ▼
3. Gate phân loại (câu xã giao rỗng? bỏ qua search, nhảy thẳng bước 6)
   │
   ▼
4. Dual-Query Search (SQLite)
   ├─ Vector: horizon-multilingual-embedding-small (1024 dim)
   └─ FTS5:   từ khóa / tên riêng / mã model (từ entity + câu hỏi)
   └─ Trộn top-K ứng viên thô bằng RRF
   │
   ▼
5. Reranker (AITeamVN/Vietnamese_Reranker INT8 CPU ~1.3s)
   └─ Chấm điểm (query + context) vs candidate, clip logits [-30, 30]
   └─ Lọc ngưỡng & lấy top-N kí ức (giữ rõ chủ thể user / stheno / other)
   │
   ▼
6. Ollama: stheno-v2-q6:latest (RTX 4060)
   └─ Nhét kí ức vào message `user` (workaround 2, không nhét `system`)
   └─ Kèm sliding window 6–10 tin nhắn gần nhất
   └─ Sinh câu trả lời text của Stheno -> in ra CLI
   │
   ├──────────────────────────────────────────┐
   ▼ (Nếu không dùng --text-only)             ▼ (Chạy nền / sau khi xong text)
7. OmniVoice (process riêng qua socket)    8. Hậu trường (không chặn TTS)
   └─ voice_worker.py (giữ torch riêng)       ├─ GLiNER quét câu đáp của Stheno
   └─ Đọc WAV phát loa (+ Live2D sau này)     │  -> push entity vào EntityTracker
                                              └─ extract_memories() qua Ollama
                                                 -> S+V+O, tag chủ thể, atomic fact
                                                 -> embed + dedup (ngưỡng 0.82)
                                                 -> ghi SQLite (Vector + FTS5)