import asyncio
import io
import json
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

import numpy as np
from fastapi import WebSocketDisconnect

from src import main
from src.voice.STT.result import STTResult


class FakeWebSocket:
    def __init__(self, messages):
        self.messages = iter(messages)
        self.sent = []

    async def accept(self):
        pass

    async def receive(self):
        message = next(self.messages)
        if message["type"] == "websocket.disconnect":
            raise WebSocketDisconnect(message.get("code", 1000))
        return message

    async def send_json(self, payload):
        self.sent.append(payload)


class STTWebSocketTests(unittest.TestCase):
    def test_streams_pcm_and_returns_transcript(self):
        class FakeSTT:
            def __init__(self, test_case):
                self.test_case = test_case

            def transcribe_stream(self, audio_queue, on_update):
                audio, sample_rate = audio_queue.get(timeout=1)
                self.test_case.assertEqual(sample_rate, 16000)
                self.test_case.assertTrue(np.array_equal(
                    audio, np.array([0.25, -0.5], dtype=np.float32)
                ))
                on_update(STTResult(text="", partial="xin chào", is_final=False))
                self.test_case.assertIsNone(audio_queue.get(timeout=1))
                on_update(STTResult(text="xin chào", partial="", is_final=True))

        fake_stt = FakeSTT(self)
        pcm = np.array([0.25, -0.5], dtype=np.float32).tobytes()
        ws = FakeWebSocket([
            {
                "type": "websocket.receive",
                "text": json.dumps({"type": "stt_start", "sample_rate": 16000}),
            },
            {"type": "websocket.receive", "bytes": pcm},
            {
                "type": "websocket.receive",
                "text": json.dumps({"type": "stt_stop"}),
            },
            {"type": "websocket.disconnect", "code": 1000},
        ])

        with patch.object(main, "stt_engine", fake_stt):
            with redirect_stdout(io.StringIO()):
                asyncio.run(main.ws_stheno(ws))

        self.assertEqual(
            [message["type"] for message in ws.sent],
            ["stt_result", "stt_result"],
        )
        self.assertEqual(ws.sent[-1]["text"], "xin chào")
        self.assertTrue(ws.sent[-1]["is_final"])
