from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import os
import queue
import re
import threading
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

import uvicorn
from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from src.core.conversation import Conversation
from src.memory.memory_repository import MemoryRepository
from src.voice.voice_controller import SthenoVoice

ENABLE_NER = False  # Giữ giống cli.py để tiết kiệm ~500 MB RAM
ENABLE_TTS = os.getenv("STHENO_ENABLE_TTS", "1") != "0"

# Tách câu theo dấu kết câu + khoảng trắng hoặc xuống dòng (không cắt số 3.14)
SENTENCE_END = re.compile(r"(?<![0-9])([.?!;…]+)\s+|\n+")
BRACKET_TAG = re.compile(r"\[[^\]]*\]")
MARKDOWN_NOISE = re.compile(r"[*_`#]+")
ABBREVIATIONS = {"tp.", "ts.", "ths.", "gs.", "pgs.", "bs.", "ks.", "vd.", "mr.", "mrs.", "ms.", "dr."}

conversation: Conversation | None = None
voice_engine: SthenoVoice | None = None
stt_engine: Any = None
stt_engine_lock = threading.Lock()


def split_sentences_for_tts(text: str) -> list[str]:
    """Tách câu tiếng Việt tương đối gọn để VieNeu đọc nối tiếp sớm."""
    raw_lines = [line.strip() for line in text.splitlines() if line.strip()]
    sentences: list[str] = []

    for line in raw_lines:
        pos = 0
        merged: list[str] = []
        for m in SENTENCE_END.finditer(line):
            seg = line[pos : m.end()].strip()
            pos = m.end()
            if not seg:
                continue
            if merged and merged[-1].split()[-1].lower() in ABBREVIATIONS:
                merged[-1] = f"{merged[-1]} {seg}"
            else:
                merged.append(seg)
        tail = line[pos:].strip()
        if tail:
            if merged and merged[-1].split()[-1].lower() in ABBREVIATIONS:
                merged[-1] = f"{merged[-1]} {tail}"
            else:
                merged.append(tail)
        sentences.extend(merged)

    return sentences


def clean_for_tts(text: str) -> str:
    """Loại tag/markdown trước khi đưa vào VieNeu nhưng giữ nguyên chữ hiển thị."""
    s = BRACKET_TAG.sub("", text)
    s = MARKDOWN_NOISE.sub("", s)
    return re.sub(r"\s+", " ", s).strip()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global conversation, voice_engine, stt_engine

    print("[SthenoServer] Khởi tạo Conversation...")
    conversation = Conversation(max_history_turns=10, enable_ner=ENABLE_NER)

    if ENABLE_TTS:
        print("[SthenoServer] Khởi tạo VieNeu (SthenoVoice)...")
        voice = SthenoVoice()
        await asyncio.to_thread(voice.initialize)
        voice_engine = voice
    else:
        print("[SthenoServer] STHENO_ENABLE_TTS=0 -> bỏ qua TTS.")

    try:
        yield
    finally:
        if voice_engine is not None:
            print("[SthenoServer] Tắt SthenoVoice worker...")
            await asyncio.to_thread(voice_engine.shutdown)
            voice_engine = None
        if stt_engine is not None:
            stt_engine.close()
            stt_engine = None


app = FastAPI(lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:1420",
        "http://tauri.localhost",
        "https://tauri.localhost",
        "tauri://localhost",
    ],
    allow_origin_regex=(
        r"^(https?://(localhost|127\.0\.0\.1|tauri\.localhost)(:\d+)?|tauri://localhost)$"
    ),
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    allow_headers=["Content-Type"],
)


@dataclass
class TurnState:
    turn_id: int = 0
    active_task: asyncio.Task[None] | None = None


@app.get("/health")
async def health() -> dict[str, Any]:
    return {
        "ok": True,
        "tts_ready": voice_engine is not None and voice_engine.is_worker_alive,
    }


def get_memory_repository() -> MemoryRepository:
    if conversation is None:
        raise HTTPException(status_code=503, detail="Backend chưa sẵn sàng.")
    return conversation.memoryRepository


@app.get("/api/memories")
def list_memories() -> list[dict[str, Any]]:
    return get_memory_repository().list_settings_memories()


@app.post("/api/memories")
def create_memory(payload: dict[str, Any]) -> dict[str, Any]:
    repository = get_memory_repository()
    try:
        memory_id = repository.create_settings_memory(
            subject=payload.get("subject", "user"),
            content=payload.get("content", ""),
            aliases=payload.get("aliases", []),
            category=payload.get("category", "general"),
            importance=payload.get("importance", 1),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    memory = next(
        item
        for item in repository.list_settings_memories()
        if item["id"] == memory_id
    )
    return memory


@app.put("/api/memories/{memory_id}")
def edit_memory(memory_id: int, payload: dict[str, Any]) -> dict[str, Any]:
    repository = get_memory_repository()
    try:
        updated = repository.update_settings_memory(
            memory_id=memory_id,
            subject=payload.get("subject", ""),
            content=payload.get("content", ""),
            aliases=payload.get("aliases", []),
            category=payload.get("category", ""),
            importance=payload.get("importance"),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not updated:
        raise HTTPException(status_code=404, detail="Không tìm thấy ký ức.")
    return next(
        item
        for item in repository.list_settings_memories()
        if item["id"] == memory_id
    )


@app.patch("/api/memories/{memory_id}")
def update_memory(memory_id: int, payload: dict[str, Any]) -> dict[str, bool]:
    if "pinned" not in payload or type(payload["pinned"]) is not bool:
        raise HTTPException(status_code=400, detail="Pinned must be a boolean.")
    try:
        updated = get_memory_repository().set_settings_memory_pinned(
            memory_id, payload["pinned"]
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not updated:
        raise HTTPException(status_code=404, detail="Không tìm thấy ký ức.")
    return {"ok": True}


@app.delete("/api/memories/{memory_id}")
def delete_memory(memory_id: int) -> dict[str, bool]:
    try:
        deleted = get_memory_repository().delete_settings_memory(memory_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not deleted:
        raise HTTPException(status_code=404, detail="Không tìm thấy ký ức.")
    return {"ok": True}


@app.delete("/api/memories")
def clear_memories() -> dict[str, int]:
    return {"deleted": get_memory_repository().clear_settings_memories()}


@app.websocket("/ws/stheno")
async def ws_stheno(ws: WebSocket):
    await ws.accept()
    print("[SthenoServer] Frontend đã kết nối WebSocket.")

    state = TurnState()
    send_lock = asyncio.Lock()
    stt_audio_queue: queue.Queue | None = None
    stt_task: asyncio.Task[None] | None = None
    stt_sample_rate = 16000
    socket_connected = True
    loop = asyncio.get_running_loop()

    async def send(payload: dict[str, Any]) -> None:
        async with send_lock:
            await ws.send_json(payload)

    async def stop_stt() -> None:
        nonlocal stt_audio_queue, stt_task
        audio_queue = stt_audio_queue
        task = stt_task
        stt_audio_queue = None
        stt_task = None
        if audio_queue is not None:
            audio_queue.put(None)
        if task is not None:
            await task

    async def start_stt(sample_rate: int) -> None:
        nonlocal stt_audio_queue, stt_task, stt_sample_rate
        await stop_stt()
        stt_sample_rate = sample_rate
        audio_queue: queue.Queue = queue.Queue()
        stt_audio_queue = audio_queue

        async def run_stt() -> None:
            def on_update(result: Any) -> None:
                payload = {
                    "type": "stt_result",
                    "text": result.text,
                    "partial": result.partial,
                    "is_final": result.is_final,
                }
                asyncio.run_coroutine_threadsafe(send(payload), loop).result()

            def transcribe() -> None:
                global stt_engine
                with stt_engine_lock:
                    if stt_engine is None:
                        from src.voice.STT.Vietnote.vietnote_engine import (
                            VietNoteEngine,
                        )

                        stt_engine = VietNoteEngine()
                    stt_engine.transcribe_stream(audio_queue, on_update)

            try:
                await asyncio.to_thread(transcribe)
            except Exception as exc:
                if socket_connected:
                    await send({"type": "stt_error", "message": str(exc)})

        stt_task = asyncio.create_task(run_stt())

    async def cancel_active_turn(new_turn_id: int | None = None) -> None:
        if new_turn_id is not None:
            state.turn_id = max(state.turn_id, new_turn_id)
        else:
            state.turn_id += 1

        task = state.active_task
        if task and not task.done():
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        state.active_task = None

    async def run_turn(turn_id: int, user_text: str) -> None:
        assert conversation is not None
        try:
            # Gọi đúng API hiện tại của src/core/conversation.py
            response = await asyncio.to_thread(conversation.send, user_text)

            # Nếu user đã ngắt lời trong lúc LLM đang suy nghĩ -> bỏ kết quả cũ
            if turn_id != state.turn_id:
                return

            content = str(response.get("content", "")).strip()
            print(f"[Stheno #{turn_id}]: {content}", flush=True)
            memories = response.get("memories", [])

            if memories:
                await send({
                    "type": "memories",
                    "turn_id": turn_id,
                    "items": memories,
                })

            if not content:
                await send({"type": "done", "turn_id": turn_id})
                return

            await send({"type": "text_full", "turn_id": turn_id, "content": content})

            sentences = split_sentences_for_tts(content)
            if not voice_engine:
                await send({"type": "done", "turn_id": turn_id})
                return

            # Tổng hợp và đẩy từng câu WAV để frontend phát câu 1 ngay khi câu 2 đang infer
            for idx, display_sentence in enumerate(sentences):
                if turn_id != state.turn_id:
                    return

                tts_text = clean_for_tts(display_sentence)
                if not any(ch.isalnum() for ch in tts_text):
                    continue

                wav_path = await asyncio.to_thread(voice_engine.generate, tts_text)

                # Worker VieNeu chưa hủy giữa chừng -> check lại turn_id sau khi infer xong
                if turn_id != state.turn_id:
                    wav_path.unlink(missing_ok=True)
                    return

                try:
                    wav_bytes = wav_path.read_bytes()
                finally:
                    wav_path.unlink(missing_ok=True)

                await send({
                    "type": "audio_chunk",
                    "turn_id": turn_id,
                    "index": idx,
                    "text": display_sentence,
                    "mime": "audio/wav",
                    "audio_base64": base64.b64encode(wav_bytes).decode("ascii"),
                })

            if turn_id == state.turn_id:
                await send({"type": "done", "turn_id": turn_id})

        except asyncio.CancelledError:
            raise
        except Exception as exc:
            if turn_id == state.turn_id:
                await send({
                    "type": "error",
                    "turn_id": turn_id,
                    "message": str(exc),
                })

    try:
        while True:
            incoming = await ws.receive()
            if incoming["type"] == "websocket.disconnect":
                raise WebSocketDisconnect(incoming.get("code", 1000))
            audio_data = incoming.get("bytes")
            if audio_data is not None:
                if stt_audio_queue is None:
                    continue
                if len(audio_data) % 4:
                    await send({
                        "type": "stt_error",
                        "message": "Dữ liệu audio không hợp lệ.",
                    })
                    await stop_stt()
                    continue
                import numpy as np

                stt_audio_queue.put(
                    (
                        np.frombuffer(audio_data, dtype=np.float32).copy(),
                        stt_sample_rate,
                    )
                )
                continue

            text_data = incoming.get("text")
            if text_data is None:
                continue
            data = json.loads(text_data)
            msg_type = data.get("type")

            if msg_type == "stt_start":
                sample_rate = data.get("sample_rate")
                if (
                    not isinstance(sample_rate, int)
                    or not 8000 <= sample_rate <= 192000
                ):
                    await send({
                        "type": "stt_error",
                        "message": "Tần số lấy mẫu microphone không hợp lệ.",
                    })
                    continue
                await start_stt(sample_rate)
                continue

            if msg_type == "stt_stop":
                await stop_stt()
                continue

            if msg_type == "barge_in":
                incoming_id = data.get("turn_id")
                await cancel_active_turn(
                    int(incoming_id) if isinstance(incoming_id, int) else None
                )
                print(f"[SthenoServer] Barge-in! turn_id -> {state.turn_id}")
                continue

            if msg_type == "reset" and conversation is not None:
                await cancel_active_turn()
                title = str(data.get("title") or "New conversation").strip()
                await asyncio.to_thread(conversation.reset, title)
                await send({"type": "reset_ok", "title": title})
                continue

            if msg_type != "chat":
                continue

            user_text = str(data.get("message", "")).strip()
            if not user_text:
                continue

            incoming_turn = int(data.get("turn_id", state.turn_id + 1))
            await cancel_active_turn(incoming_turn)
            my_turn = state.turn_id

            print(f"[Dũng #{my_turn}]: {user_text}")
            await send({"type": "turn_start", "turn_id": my_turn})
            state.active_task = asyncio.create_task(run_turn(my_turn, user_text))

    except WebSocketDisconnect:
        socket_connected = False
        print("[SthenoServer] Frontend ngắt kết nối.")
        await cancel_active_turn()
        await stop_stt()


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8000, log_level="info")