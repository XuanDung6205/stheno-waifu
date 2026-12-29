
from dataclasses import dataclass
from pathlib import Path
import logging
import time

import numpy as np
import soundfile as sf
import sherpa_onnx

from ..result import STTResult


logger = logging.getLogger(__name__)


@dataclass
class VietNoteConfig:
    # Đường dẫn tương đối tính từ thư mục gốc project
    model_dir: str = "models/vietnote/streaming/fp32"

    encoder: str = "encoder.onnx"
    decoder: str = "decoder.onnx"
    joiner: str = "joiner.onnx"
    tokens: str = "tokens.txt"

    sample_rate: int = 16000
    num_threads: int = 2

    decoding_method: str = "greedy_search"
    provider: str = "cpu"

    chunk_size: int = 1600


class VietNoteEngine:
    """
    VietNote adapter for Stheno STT module.

    Responsibilities:
    - Manage sherpa-onnx recognizer lifecycle.
    - Transcribe audio files.
    - Transcribe audio samples.
    - Normalize results into Stheno STTResult.
    """

    def __init__(self, config: VietNoteConfig | None = None):
        self.config = config or VietNoteConfig()
        self.recognizer = None

        # Project root:
        # src/voice/STT/Vietnote/vietnote_engine.py
        self.project_root = Path(__file__).resolve().parents[4]

    # --------------------------------------------------
    # Model paths
    # --------------------------------------------------

    def _model_path(self, filename: str) -> Path:
        model_dir = Path(self.config.model_dir)

        if not model_dir.is_absolute():
            model_dir = self.project_root / model_dir

        return model_dir / filename

    # --------------------------------------------------
    # Lifecycle
    # --------------------------------------------------

    def initialize(self) -> None:
        if self.recognizer is not None:
            return

        logger.info("Initializing VietNote recognizer...")

        model_paths = {
            "encoder": self._model_path(self.config.encoder),
            "decoder": self._model_path(self.config.decoder),
            "joiner": self._model_path(self.config.joiner),
            "tokens": self._model_path(self.config.tokens),
        }

        for name, path in model_paths.items():
            if not path.is_file():
                raise FileNotFoundError(
                    f"VietNote {name} not found: {path}"
                )

        try:
            self.recognizer = (
                sherpa_onnx.OnlineRecognizer.from_transducer(
                    tokens=str(model_paths["tokens"]),
                    encoder=str(model_paths["encoder"]),
                    decoder=str(model_paths["decoder"]),
                    joiner=str(model_paths["joiner"]),
                    num_threads=self.config.num_threads,
                    sample_rate=self.config.sample_rate,
                    feature_dim=80,
                    decoding_method=self.config.decoding_method,
                    provider=self.config.provider,
                )
            )

            logger.info("VietNote recognizer initialized.")

        except Exception:
            logger.exception("Failed to initialize VietNote.")
            self.recognizer = None
            raise

    def close(self) -> None:
        # sherpa-onnx recognizer không có API close riêng.
        # Bỏ reference để Python giải phóng tài nguyên khi phù hợp.
        self.recognizer = None
        logger.info("VietNote recognizer released.")

    # --------------------------------------------------
    # Audio preprocessing
    # --------------------------------------------------

    def _prepare_audio(
        self,
        audio: np.ndarray,
        sample_rate: int
    ) -> np.ndarray:

        audio = np.asarray(audio, dtype=np.float32)

        # Convert stereo to mono
        if audio.ndim == 2:
            audio = audio.mean(axis=1)

        if audio.ndim != 1:
            raise ValueError("Audio must be mono or stereo.")

        if len(audio) == 0:
            raise ValueError("Audio is empty.")

        if sample_rate != self.config.sample_rate:
            try:
                from scipy.signal import resample_poly
                from math import gcd

                divisor = gcd(sample_rate, self.config.sample_rate)

                audio = resample_poly(
                    audio,
                    self.config.sample_rate // divisor,
                    sample_rate // divisor
                ).astype(np.float32)

            except ImportError as error:
                raise RuntimeError(
                    "scipy is required to resample audio."
                ) from error

        return np.ascontiguousarray(audio, dtype=np.float32)

    # --------------------------------------------------
    # Transcription
    # --------------------------------------------------

    def transcribe_samples(
        self,
        audio: np.ndarray,
        sample_rate: int
    ) -> STTResult:

        self.initialize()

        audio = self._prepare_audio(audio, sample_rate)

        stream = self.recognizer.create_stream()

        duration = len(audio) / self.config.sample_rate
        start_time = time.perf_counter()

        chunk_size = self.config.chunk_size

        for start in range(0, len(audio), chunk_size):
            chunk = audio[start:start + chunk_size]

            stream.accept_waveform(
                self.config.sample_rate,
                chunk
            )

            while self.recognizer.is_ready(stream):
                self.recognizer.decode_stream(stream)

        stream.input_finished()

        while self.recognizer.is_ready(stream):
            self.recognizer.decode_stream(stream)

        inference_time = time.perf_counter() - start_time
        text = self.recognizer.get_result(stream)

        return STTResult(
            text=text,
            partial="",
            is_final=True,
            segments=[],
            speech={},
            voiced_regions=[],
            raw={
                "provider": "vietnote",
                "duration": duration,
                "inference_time": inference_time,
                "rtf": (
                    inference_time / duration
                    if duration > 0 else 0
                ),
            }
        )

    
    def transcribe_stream(self, audio_queue, on_update):
        """
        Nhận audio chunks từ queue và cập nhật kết quả liên tục.

        audio_queue:
            Queue chứa numpy.ndarray float32.
            None là tín hiệu kết thúc.

        on_update:
            Callback nhận STTResult.
        """
        self.initialize()

        stream = self.recognizer.create_stream()
        start_time = time.perf_counter()
        total_samples = 0

        try:
            while True:
                chunk = audio_queue.get()

                if chunk is None:
                    break

                sample_rate = self.config.sample_rate
                if isinstance(chunk, tuple):
                    chunk, sample_rate = chunk

                chunk = self._prepare_audio(
                    chunk,
                    sample_rate
                )

                if len(chunk) == 0:
                    continue

                total_samples += len(chunk)

                stream.accept_waveform(
                    self.config.sample_rate,
                    chunk
                )

                while self.recognizer.is_ready(stream):
                    self.recognizer.decode_stream(stream)

                partial_text = self.recognizer.get_result(stream)

                on_update(
                    STTResult(
                        text="",
                        partial=partial_text,
                        is_final=False,
                        raw={"provider": "vietnote"}
                    )
                )

            stream.input_finished()

            while self.recognizer.is_ready(stream):
                self.recognizer.decode_stream(stream)

            final_text = self.recognizer.get_result(stream)

            elapsed = time.perf_counter() - start_time
            duration = total_samples / self.config.sample_rate

            on_update(
                STTResult(
                    text=final_text,
                    partial="",
                    is_final=True,
                    raw={
                        "provider": "vietnote",
                        "duration": duration,
                        "inference_time": elapsed,
                        "rtf": elapsed / duration if duration else 0
                    }
                )
            )

        except Exception:
            logger.exception("VietNote streaming failed.")
            raise


    def transcribe_file(
        self,
        audio_path: str | Path
    ) -> STTResult:

        audio_path = Path(audio_path)

        if not audio_path.is_file():
            raise FileNotFoundError(
                f"Audio file not found: {audio_path}"
            )

        logger.info("Transcribing: %s", audio_path.name)

        audio, sample_rate = sf.read(
            str(audio_path),
            dtype="float32"
        )

        return self.transcribe_samples(audio, sample_rate)

    # --------------------------------------------------
    # Context manager
    # --------------------------------------------------

    def __enter__(self):
        self.initialize()
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        self.close()
        return False
