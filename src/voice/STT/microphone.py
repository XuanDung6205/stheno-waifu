
import sounddevice as sd
import queue
import threading
import logging

from .Vietnote.vietnote_engine import VietNoteEngine
from .result import STTResult


logger = logging.getLogger(__name__)


class MicrophoneSTT:

    def __init__(
        self,
        engine: VietNoteEngine,
        sample_rate: int = 16000,
        block_size: int = 1600,
    ):
        self.engine = engine
        self.sample_rate = sample_rate
        self.block_size = block_size

    def listen_once(self) -> STTResult:
        audio_queue = queue.Queue()

        results = []
        errors = []

        def on_update(result: STTResult):
            if result.is_final:
                results.append(result)
            else:
                print(
                    f"\r[STT] {result.partial}          ",
                    end="",
                    flush=True,
                )

        def stt_worker():
            try:
                self.engine.transcribe_stream(
                    audio_queue,
                    on_update
                )
            except Exception as error:
                errors.append(error)

        worker = threading.Thread(
            target=stt_worker,
            daemon=True,
        )

        worker.start()

        print("\n[STT] Đang lắng nghe... Nhấn Enter để dừng.")

        try:
            with sd.InputStream(
                samplerate=self.sample_rate,
                channels=1,
                dtype="float32",
                blocksize=self.block_size,
                callback=lambda indata, frames, time_info, status:
                    audio_queue.put(indata.copy()),
            ):
                input()

        finally:
            # Báo hiệu kết thúc audio stream
            audio_queue.put(None)

            worker.join()

        print()

        if errors:
            raise RuntimeError(
                "STT worker failed."
            ) from errors[0]

        if not results:
            return STTResult(
                text="",
                partial="",
                is_final=True,
                raw={"provider": "vietnote"}
            )

        return results[-1]
