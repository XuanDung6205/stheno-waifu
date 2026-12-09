
import sys
from pathlib import Path
from queue import Queue, Full
from threading import Thread

import sounddevice as sd

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from src.voice.STT.Vietnote.vietnote_engine import (
    VietNoteEngine,
    VietNoteConfig,
)


SAMPLE_RATE = 16000
BLOCK_SIZE = 1600
MIC_DEVICE = 1

audio_queue = Queue(maxsize=100)
last_partial = None


def audio_callback(indata, frames, time_info, status):
    if status:
        print(f"\n[MIC WARNING] {status}")

    audio = indata[:, 0].copy()

    try:
        audio_queue.put_nowait(audio)
    except Full:
        pass


def display_result(result):
    global last_partial

    if result.is_final:
        last_partial = None
        print(f"\n[FINAL] {result.text}\n")
    elif result.partial and result.partial != last_partial:
        last_partial = result.partial
        print(
            f"\r[PARTIAL] {result.partial}",
            end="",
            flush=True,
        )


def recognition_worker(engine):
    try:
        engine.transcribe_stream(
            audio_queue,
            display_result,
        )
    except Exception as error:
        print(f"\n[STT ERROR] {error}")


def main():
    engine = VietNoteEngine(
        VietNoteConfig(
            sample_rate=SAMPLE_RATE,
            chunk_size=BLOCK_SIZE,
            num_threads=2,
        )
    )

    worker = None

    try:
        print("[INFO] Initializing VietNote...")
        engine.initialize()

        print("[INFO] VietNote ready.")

        worker = Thread(
            target=recognition_worker,
            args=(engine,),
        )
        worker.start()

        with sd.InputStream(
            device=MIC_DEVICE,
            samplerate=SAMPLE_RATE,
            channels=1,
            dtype="float32",
            blocksize=BLOCK_SIZE,
            callback=audio_callback,
        ):
            print("[MIC] Listening...")
            print("[INFO] Speak Vietnamese. Press Ctrl+C to stop.")

            while True:
                sd.sleep(500)

    except KeyboardInterrupt:
        print("\n[INFO] Stopping microphone...")

    finally:
        # Đảm bảo microphone đã đóng trước khi gửi tín hiệu kết thúc.
        if worker is not None and worker.is_alive():
            audio_queue.put(None)
            worker.join()

        engine.close()
        print("[INFO] VietNote stopped.")


if __name__ == "__main__":
    main()
