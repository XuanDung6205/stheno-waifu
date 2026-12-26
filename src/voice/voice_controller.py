from __future__ import annotations

import json
import os
import secrets
import shutil
import socket
import subprocess
import threading
import time
import uuid
from pathlib import Path
from typing import Optional
import wave
import winsound

from .voice_config import CONFIG, GENERATION


# =========================================================
# CONFIGURATION
# =========================================================

VOICE_DIR = Path(__file__).parent
VOICE_WORKER_SCRIPT = VOICE_DIR / "voice_worker.py"

TTS_PYTHON = CONFIG.tts_python
MODEL_DIR = CONFIG.model_dir
OUTPUT_DIR = CONFIG.output_dir

VLC_PATHS = [
    Path(r"C:\Program Files\VideoLAN\VLC\vlc.exe"),
    Path(r"C:\Program Files (x86)\VideoLAN\vlc\vlc.exe"),
]


# =========================================================
# STHENO VOICE CONTROLLER
# =========================================================

class SthenoVoice:

    def __init__(self):
        self.voice_name = GENERATION.voice_name
        self.temperature = GENERATION.temperature
        self.language = GENERATION.default_language
        self._play_end_time: float = 0.0
        self._play_stop_event = threading.Event()
        self._play_gen: int = 0

        # Giữ lại để tương thích ngược với code gọi cũ
        self.speed = GENERATION.speed
        self.instruct = GENERATION.instruct
        self.ref_audio = None
        self.ref_text = None

        self.output_dir = OUTPUT_DIR
        self.available_presets: list[str] = []

        # Worker process
        self._worker: Optional[subprocess.Popen] = None

        # IPC - Socket
        self._server: Optional[socket.socket] = None
        self._connection: Optional[socket.socket] = None
        self._reader = None
        self._writer = None
        self._worker_token = None

        # Playback
        self._player: Optional[subprocess.Popen] = None

        # Status
        self._generating = False
        self._initialized = False
        self._active_request_id = None

        # Locks
        self._lock = threading.RLock()
        self._generation_lock = threading.Lock()

        self.output_dir.mkdir(parents=True, exist_ok=True)

    # =====================================================
    # SOCKET HELPERS
    # =====================================================

    @staticmethod
    def _send_message(writer, message: dict):
        writer.write(json.dumps(message, ensure_ascii=False) + "\n")
        writer.flush()

    @staticmethod
    def _receive_message(reader):
        line = reader.readline()
        if not line:
            return None
        return json.loads(line)

    # =====================================================
    # INITIALIZATION
    # =====================================================

    def initialize(self) -> bool:
        if self._initialized:
            print("[SthenoVoice] Already initialized.")
            return True

        if not TTS_PYTHON.is_file():
            raise FileNotFoundError(
                f"Không tìm thấy VieNeu Python (.venv_tts):\n{TTS_PYTHON}"
            )

        if not VOICE_WORKER_SCRIPT.is_file():
            raise FileNotFoundError(
                f"Không tìm thấy voice_worker.py:\n{VOICE_WORKER_SCRIPT}"
            )

        if not MODEL_DIR.is_dir():
            raise FileNotFoundError(
                f"Không tìm thấy thư mục VieNeu merged:\n{MODEL_DIR}"
            )

        if not CONFIG.voices_json.is_file():
            raise FileNotFoundError(
                f"Không tìm thấy voices_v3_turbo.json:\n{CONFIG.voices_json}"
            )

        self.output_dir.mkdir(parents=True, exist_ok=True)

        # -------------------------------------------------
        # Create Socket Server
        # -------------------------------------------------
        self._server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self._server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self._server.bind(("127.0.0.1", 0))
        host, port = self._server.getsockname()
        self._server.listen(1)
        self._server.settimeout(CONFIG.startup_timeout_s)

        self._worker_token = secrets.token_hex(32)
        print(f"[SthenoVoice] Socket server listening on {host}:{port}")

        # -------------------------------------------------
        # Start Worker Process
        # -------------------------------------------------
        command = [
            str(TTS_PYTHON),
            str(VOICE_WORKER_SCRIPT),
            "--host",
            host,
            "--port",
            str(port),
            "--token",
            self._worker_token,
        ]

        print("[SthenoVoice] Starting VieNeu voice worker...")

        worker_env = os.environ.copy()
        worker_env["PYTHONUTF8"] = "1"
        worker_env["PYTHONIOENCODING"] = "utf-8"

        self._worker = subprocess.Popen(
            command,
            stdin=subprocess.DEVNULL,
            env=worker_env,
        )
        print(f"[SthenoVoice] Worker PID: {self._worker.pid}")

        # -------------------------------------------------
        # Wait for Worker Connection & READY
        # -------------------------------------------------
        try:
            print("[SthenoVoice] Waiting for Worker connection...")
            self._connection, address = self._server.accept()
            print(f"[SthenoVoice] Worker connected from {address}")

            self._connection.settimeout(CONFIG.startup_timeout_s)
            self._reader = self._connection.makefile("r", encoding="utf-8")
            self._writer = self._connection.makefile("w", encoding="utf-8")

            hello = self._receive_message(self._reader)
            if hello is None:
                raise RuntimeError("Worker đóng kết nối trước handshake.")
            if hello.get("type") != "hello":
                raise RuntimeError(f"Handshake không hợp lệ: {hello}")
            if hello.get("token") != self._worker_token:
                raise RuntimeError("Worker authentication failed.")

            print("[SthenoVoice] Worker authenticated.")
            print("[SthenoVoice] Waiting for VieNeu model loading + warmup...")

            response = self._receive_message(self._reader)
            if response is None:
                raise RuntimeError(
                    "Worker đóng kết nối trong quá trình startup."
                )
            if response.get("type") == "startup_error":
                error = response.get("error", "Unknown error")
                traceback_text = response.get("traceback", "")
                raise RuntimeError(
                    f"Voice worker startup failed:\n{error}\n{traceback_text}"
                )
            if response.get("type") != "ready":
                raise RuntimeError(f"Unexpected worker response: {response}")
            if response.get("status") != "success":
                raise RuntimeError(f"Worker failed to initialize: {response}")

            self.available_presets = response.get("presets", [])
            self._connection.settimeout(None)
            self._initialized = True

            print(
                f"[SthenoVoice] VieNeu worker READY "
                f"(voice={self.voice_name}, temp={self.temperature})."
            )
            print(f"[SthenoVoice] Worker PID: {self._worker.pid}")
            print(f"[SthenoVoice] Output: {self.output_dir}")
            return True

        except Exception:
            self.shutdown()
            raise

        finally:
            if self._server is not None:
                try:
                    self._server.close()
                except OSError:
                    pass
                self._server = None

    # =====================================================
    # VLC
    # =====================================================

    def _find_vlc(self) -> Optional[str]:
        vlc = shutil.which("vlc")
        if vlc:
            return vlc
        for path in VLC_PATHS:
            if path.is_file():
                return str(path)
        return None

    # =====================================================
    # STATUS
    # =====================================================

    @property
    def is_speaking(self) -> bool:
        with self._lock:
            return time.monotonic() < self._play_end_time

    @property
    def is_generating(self) -> bool:
        with self._lock:
            return self._generating

    @property
    def is_worker_alive(self) -> bool:
        return self._worker is not None and self._worker.poll() is None

    # =====================================================
    # VOICE SETTINGS
    # =====================================================

    def set_voice_name(self, voice_name: str):
        if self.available_presets and voice_name not in self.available_presets:
            raise ValueError(
                f"Preset '{voice_name}' không tồn tại. "
                f"Presets hiện có: {self.available_presets}"
            )
        self.voice_name = voice_name
        print(f"[SthenoVoice] Voice preset: {self.voice_name}")

    def set_temperature(self, temperature: float):
        if temperature <= 0:
            raise ValueError("Temperature phải lớn hơn 0.")
        self.temperature = float(temperature)
        print(f"[SthenoVoice] Temperature: {self.temperature}")

    def set_voice(
        self,
        ref_audio: Optional[str],
        ref_text: Optional[str] = None,
    ):
        self.ref_audio = ref_audio
        self.ref_text = ref_text
        print(
            "[SthenoVoice] Warning: VieNeu v4.4 dùng preset trong "
            "voices_v3_turbo.json. Dùng set_voice_name(...) để đổi preset."
        )

    def set_instruct(self, instruct: Optional[str]):
        self.instruct = instruct or ""
        print(
            "[SthenoVoice] Warning: VieNeu v3turbo không dùng tham số instruct."
        )

    def set_speed(self, speed: float):
        if speed <= 0:
            raise ValueError("Speed phải lớn hơn 0.")
        self.speed = speed
        print(
            "[SthenoVoice] Warning: VieNeu v3turbo chưa hỗ trợ speed; "
            "bỏ qua khi infer."
        )

    # =====================================================
    # TEXT TO SPEECH
    # =====================================================

    def generate(
        self,
        text: str,
        *,
        voice: Optional[str] = None,
        temperature: Optional[float] = None,
    ) -> Path:
        text = text.strip()
        if not text:
            raise ValueError("Không thể tạo audio từ text rỗng.")
        if not self._initialized:
            raise RuntimeError("Voice worker chưa được initialize.")
        if not self.is_worker_alive:
            raise RuntimeError("Voice worker đã chết.")

        use_voice = voice or self.voice_name
        use_temp = self.temperature if temperature is None else float(temperature)

        with self._generation_lock:
            request_id = uuid.uuid4().hex
            filename = (
                f"stheno_{time.strftime('%Y%m%d_%H%M%S')}_{request_id[:8]}.wav"
            )
            output = self.output_dir / filename

            request = {
                "type": "generate",
                "id": request_id,
                "text": text,
                "output": str(output),
                "voice": use_voice,
                "temperature": use_temp,
            }

            print(
                f"[SthenoVoice] Sending request: {request_id} "
                f"(voice={use_voice}, temp={use_temp:.2f})"
            )

            with self._lock:
                self._generating = True
                self._active_request_id = request_id

            try:
                self._send_message(self._writer, request)

                response = self._receive_message(self._reader)
                if response is None:
                    raise RuntimeError(
                        "Worker đóng kết nối trong khi generate."
                    )
                if not self.is_worker_alive:
                    raise RuntimeError(
                        "Voice worker died during generation."
                    )

                if (
                    response.get("type") != "generate_result"
                    or response.get("id") != request_id
                ):
                    raise RuntimeError(
                        f"Response không khớp request.\n"
                        f"Expected ID: {request_id}\n"
                        f"Received: {response}"
                    )

                if response.get("status") != "success":
                    error = response.get("error", "Unknown error")
                    traceback_text = response.get("traceback", "")
                    raise RuntimeError(
                        f"Voice generation failed:\n{error}\n{traceback_text}"
                    )

                if not output.is_file():
                    raise RuntimeError(
                        "Worker báo thành công nhưng không tìm thấy WAV."
                    )
                if output.stat().st_size == 0:
                    raise RuntimeError("File WAV rỗng.")

                print(f"[SthenoVoice] Audio generated: {output}")
                return output

            finally:
                with self._lock:
                    self._generating = False
                    self._active_request_id = None

    # =====================================================
    # AUDIO PLAYBACK
    # =====================================================

    def play(self, audio_path: str | Path, wait: bool = False):
        audio_path = Path(audio_path)
        if not audio_path.is_file():
            raise FileNotFoundError(f"Không tìm thấy audio:\n{audio_path}")

        self.stop_playback()

        with wave.open(str(audio_path), "rb") as wf:
            duration_s = wf.getnframes() / max(wf.getframerate(), 1)

        with self._lock:
            self._play_gen += 1
            my_gen = self._play_gen
            stop_event = threading.Event()
            self._play_stop_event = stop_event
            self._play_end_time = time.monotonic() + duration_s

        try:
            winsound.PlaySound(
                str(audio_path),
                winsound.SND_FILENAME | winsound.SND_NODEFAULT | winsound.SND_ASYNC,
            )
        except Exception:
            with self._lock:
                if self._play_gen == my_gen:
                    self._play_end_time = 0.0
            raise

        print(f"[SthenoVoice] Playing audio ({duration_s:.2f}s).")

        if wait:
            stop_event.wait(timeout=duration_s)
            with self._lock:
                if self._play_gen == my_gen:
                    self._play_end_time = 0.0

    # =====================================================
    # SPEAK
    # =====================================================

    def speak(self, text: str, wait: bool = False) -> Path:
        audio_path = self.generate(text)
        self.play(audio_path, wait=wait)
        return audio_path

    # =====================================================
    # PROCESS TERMINATION
    # =====================================================

    @staticmethod
    def _terminate_process(process: Optional[subprocess.Popen]):
        if process is None or process.poll() is not None:
            return
        try:
            process.terminate()
            process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            process.kill()
            try:
                process.wait(timeout=2)
            except subprocess.TimeoutExpired:
                pass

    # =====================================================
    # STOP PLAYBACK
    # =====================================================

    def stop_playback(self):
        with self._lock:
            self._play_gen += 1
            self._play_end_time = 0.0
            stop_event = getattr(self, "_play_stop_event", None)
            if stop_event is not None:
                stop_event.set()
        winsound.PlaySound(None, 0)

    def stop(self):
        self.stop_playback()
        if self.is_generating:
            print(
                "[SthenoVoice] Generation is in progress. "
                "Worker hiện chưa hỗ trợ interrupt inference."
            )
        print("[SthenoVoice] Playback stopped.")

    # =====================================================
    # SHUTDOWN
    # =====================================================

    def shutdown(self):
        print("[SthenoVoice] Shutting down...")
        self.stop_playback()

        worker = self._worker
        if worker is not None and worker.poll() is None:
            try:
                if self._writer is not None:
                    self._send_message(self._writer, {"type": "shutdown"})

                if self._reader is not None:
                    try:
                        if self._connection is not None:
                            self._connection.settimeout(5)
                        response = self._receive_message(self._reader)
                        if response is not None:
                            print(
                                f"[SthenoVoice] Shutdown response: {response}"
                            )
                    except (OSError, ValueError) as e:
                        print(f"[SthenoVoice] Shutdown ACK error: {e}")

                worker.wait(timeout=30)

            except subprocess.TimeoutExpired:
                print(
                    "[SthenoVoice] Worker shutdown timeout. Terminating..."
                )
                self._terminate_process(worker)

            except Exception as e:
                print(f"[SthenoVoice] Shutdown error: {e}")
                self._terminate_process(worker)

        for stream in (self._reader, self._writer, self._connection, self._server):
            if stream is not None:
                try:
                    stream.close()
                except OSError:
                    pass

        self._worker = None
        self._server = None
        self._connection = None
        self._reader = None
        self._writer = None
        self._worker_token = None
        self.available_presets = []

        self._initialized = False
        self._generating = False
        self._active_request_id = None

        print("[SthenoVoice] Voice engine shutdown.")