
from pathlib import Path
import sys
import logging

# Add project root to Python path
PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from src.voice.STT import VietASREngine


AUDIO_FILE = Path(
    r"C:\Users\M S I\Downloads\Recording (2).wav"
)


logging.basicConfig(
    level=logging.INFO,
    format="[%(levelname)s] %(message)s"
)


def main():
    try:
        with VietASREngine() as stt:

            result = stt.transcribe_file(AUDIO_FILE)

            print("\n========== STT RESULT ==========")

            print("Text:", result.text)
            print("Final:", result.is_final)

            print("\nSegments:")
            for segment in result.segments:
                print(segment)

            print("\nSpeech:")
            print(result.speech)

            print("\nVoiced regions:")
            print(result.voiced_regions)

            print("\n================================")

    except Exception as e:
        print(f"[ERROR] {type(e).__name__}: {e}")


if __name__ == "__main__":
    main()
