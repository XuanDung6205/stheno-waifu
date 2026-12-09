
from pathlib import Path
import time
import logging
import soundfile as sf
import sherpa_onnx


PROJECT_ROOT = Path(__file__).resolve().parents[1]

MODEL_DIR = PROJECT_ROOT / "models" / "vietnote" / "streaming" / "fp32"

AUDIO_FILE = Path(
    r"C:\Users\M S I\Downloads\Recording (2).wav"
)

logging.basicConfig(
    level=logging.INFO,
    format="[%(levelname)s] %(message)s"
)


def main():
    try:
        print("[INFO] Loading VietNote...")

        start_load = time.perf_counter()

        recognizer = sherpa_onnx.OnlineRecognizer.from_transducer(
            tokens=str(MODEL_DIR / "tokens.txt"),
            encoder=str(MODEL_DIR / "encoder.onnx"),
            decoder=str(MODEL_DIR / "decoder.onnx"),
            joiner=str(MODEL_DIR / "joiner.onnx"),
            num_threads=2,
            sample_rate=16000,
            feature_dim=80,
            decoding_method="greedy_search",
            provider="cpu",
        )

        load_time = time.perf_counter() - start_load

        print(f"[INFO] Model loaded in {load_time:.2f}s")

        print("[INFO] Reading audio...")

        audio, sample_rate = sf.read(
            str(AUDIO_FILE),
            dtype="float32",
        )

        # Convert stereo to mono
        if audio.ndim == 2:
            audio = audio.mean(axis=1)

        # Resample if needed
        if sample_rate != 16000:
            import numpy as np
            from scipy.signal import resample_poly
            from math import gcd

            divisor = gcd(sample_rate, 16000)

            audio = resample_poly(
                audio,
                16000 // divisor,
                sample_rate // divisor,
            ).astype("float32")

            sample_rate = 16000

        duration = len(audio) / sample_rate

        print(f"[INFO] Duration: {duration:.2f}s")
        print(f"[INFO] Sample rate: {sample_rate}Hz")

        stream = recognizer.create_stream()

        start_inference = time.perf_counter()

        # Feed audio in chunks of 0.1 seconds
        chunk_size = 1600

        for i in range(0, len(audio), chunk_size):
            chunk = audio[i:i + chunk_size]

            stream.accept_waveform(
                sample_rate,
                chunk,
            )

            while recognizer.is_ready(stream):
                recognizer.decode_stream(stream)

        # Finalize
        stream.input_finished()

        while recognizer.is_ready(stream):
            recognizer.decode_stream(stream)

        inference_time = time.perf_counter() - start_inference

        result = recognizer.get_result(stream)

        print("\n========== VIETNOTE RESULT ==========")
        print("Text:", result)
        print("Duration:", f"{duration:.2f}s")
        print("Load time:", f"{load_time:.2f}s")
        print("Inference time:", f"{inference_time:.2f}s")
        print("RTF:", f"{inference_time / duration:.4f}")
        print("=====================================")

    except Exception as e:
        logging.exception("VietNote test failed: %s", e)


if __name__ == "__main__":
    main()
