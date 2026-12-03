
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
import json
import logging

import vietasr


logger = logging.getLogger(__name__)


@dataclass
class VietASRConfig:
    preset: str = "stream"


@dataclass
class STTResult:
    text: str
    partial: str
    is_final: bool

    segments: list[dict] = field(default_factory=list)
    speech: dict = field(default_factory=dict)
    voiced_regions: list[dict] = field(default_factory=list)

    raw: dict = field(default_factory=dict)


class VietASREngine:
    """
    VietASR adapter for Stheno STT module.

    Responsibilities:
    - Manage VietASR pipeline lifecycle.
    - Transcribe audio files.
    - Normalize transcription results.
    """

    def __init__(self, config: VietASRConfig | None = None):
        self.config = config or VietASRConfig()
        self.pipeline = None

    # --------------------------------------------------
    # Pipeline lifecycle
    # --------------------------------------------------

    def initialize(self) -> None:
        if self.pipeline is not None:
            return

        logger.info("Initializing VietASR pipeline...")

        try:
            self.pipeline = vietasr.Pipeline.preset(
                self.config.preset
            )

            logger.info("VietASR pipeline initialized.")

        except Exception:
            logger.exception("Failed to initialize VietASR.")
            raise

    def close(self) -> None:
        if self.pipeline is None:
            return

        try:
            self.pipeline.close()
            logger.info("VietASR pipeline closed.")

        finally:
            self.pipeline = None

    # --------------------------------------------------
    # Audio transcription
    # --------------------------------------------------

    def transcribe_file(
        self,
        audio_path: str | Path
    ) -> STTResult:

        audio_path = Path(audio_path)

        if not audio_path.is_file():
            raise FileNotFoundError(
                f"Audio file not found: {audio_path}"
            )

        self.initialize()

        logger.info("Transcribing: %s", audio_path.name)

        result = self.pipeline.transcribe(str(audio_path))

        raw = json.loads(result.to_json())

        return STTResult(
            text=raw.get("text", ""),
            partial=raw.get("partial", ""),
            is_final=raw.get("is_final", False),
            segments=raw.get("segments", []),
            speech=raw.get("speech", {}),
            voiced_regions=raw.get("voiced_regions", []),
            raw=raw
        )

    # --------------------------------------------------
    # Context manager
    # --------------------------------------------------

    def __enter__(self):
        self.initialize()
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        self.close()
        return False
