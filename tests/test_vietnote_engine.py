import sys
from pathlib import Path
import logging

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from src.voice.STT import (
    VietNoteEngine,
    VietNoteConfig,
)

AUDIO_FILE = Path(
    r"C:\Users\M S I\Downloads\Recording (2).wav"
)

logging.basicConfig(
    level=logging.INFO,
    format="[%(levelname)s] %(message)s"
)


def main():
    config = VietNoteConfig(
        model_dir="models/vietnote/streaming/fp32",
        num_threads=2,
        provider="cpu",
    )

    try:
        with VietNoteEngine(config) as stt:
            result = stt.transcribe_file(AUDIO_FILE)

            print("\n========== STT RESULT ==========")
            print("Text:", result.text)
            print("Final:", result.is_final)
            print("Raw:", result.raw)
            print("================================")

    except Exception:
        logging.exception("VietNote test failed.")


if __name__ == "__main__":
    main()
