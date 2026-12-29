from __future__ import annotations

import asyncio
import base64
import contextlib
import re
from dataclasses import dataclass
from typing import AsyncIterator, Callable

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from src.voice.voice_controller import SthenoVoice

app = FastAPI()
SENTENCE_END = re.compile(r"(?<![0-9])([.?!;…]+)\s+|\n+")


@dataclass
class SessionState:
    turn_id: int = 0
    active_task: asyncio.Task[None] | None = None


class SthenoBridge:
    def __init__(
        self,
        voice: SthenoVoice,
        llm_stream_fn: Callable[[str], AsyncIterator[str]],
        on_barge_in_cb: Callable[[], None] | None = None,
    ):
        self.voice = voice
        self.llm_stream_fn = llm_stream_fn
        self.on_barge_in_cb = on_barge_in_cb
        self.state = SessionState()
        self.ws: WebSocket | None = None
        self._send_lock = asyncio.Lock()

    async def send_json(self, payload: dict) -> None:
        if self.ws is None:
            return
        async with self._send_lock:
            await self.ws.send_json(payload)

    async def interrupt_turn(self, notify_frontend: bool = False) -> None:
        self.state.turn_id += 1
        task = self.state.active_task
        if task and not task.done():
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        self.state.active_task = None

        if notify_frontend:
            await self.send_json({"type": "barge_in", "turn_id": self.state.turn_id})
        if self.on_barge_in_cb:
            self.on_barge_in_cb()

    async def start_turn(self, user_text: str, turn_id: int | None = None) -> None:
        await self.interrupt_turn(notify_frontend=False)
        if turn_id is not None:
            self.state.turn_id = turn_id
        current_turn = self.state.turn_id

        await self.send_json({"type": "turn_start", "turn_id": current_turn})
        self.state.active_task = asyncio.create_task(
            self._run_turn(current_turn, user_text)
        )

    async def _run_turn(self, turn_id: int, user_text: str) -> None:
        sentence_queue: asyncio.Queue[tuple[int, str] | None] = asyncio.Queue()

        async def tts_worker() -> None:
            while True:
                item = await sentence_queue.get()
                if item is None:
                    break
                idx, sentence = item
                if turn_id != self.state.turn_id:
                    break

                # Gọi SthenoVoice.generate() (đồng bộ) trên worker thread
                wav_path = await asyncio.to_thread(self.voice.generate, sentence)

                # Nếu user ngắt lời trong lúc worker đang infer -> bỏ WAV cũ
                if turn_id != self.state.turn_id:
                    wav_path.unlink(missing_ok=True)
                    break

                wav_bytes = wav_path.read_bytes()
                wav_path.unlink(missing_ok=True)  # Dọn file tạm sau khi đọc xong

                await self.send_json({
                    "type": "audio_chunk",
                    "turn_id": turn_id,
                    "index": idx,
                    "text": sentence,
                    "mime": "audio/wav",
                    "audio_base64": base64.b64encode(wav_bytes).decode("ascii"),
                })

        worker = asyncio.create_task(tts_worker())
        buffer = ""
        idx = 0

        try:
            async for delta in self.llm_stream_fn(user_text):
                if turn_id != self.state.turn_id:
                    break
                buffer += delta
                while True:
                    m = SENTENCE_END.search(buffer)
                    if not m:
                        break
                    sentence = buffer[: m.end()].strip()
                    buffer = buffer[m.end() :]
                    if sentence:
                        await sentence_queue.put((idx, sentence))
                        idx += 1

            if turn_id == self.state.turn_id and buffer.strip():
                await sentence_queue.put((idx, buffer.strip()))

            await sentence_queue.put(None)
            await worker

            if turn_id == self.state.turn_id:
                await self.send_json({"type": "done", "turn_id": turn_id})
        except asyncio.CancelledError:
            worker.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await worker
            raise