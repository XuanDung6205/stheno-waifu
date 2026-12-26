# Load VieNeu-TTS v4.4 một lần duy nhất trên VRAM.
# Warmup một câu ngắn trước khi báo READY.
# Chờ request từ controller qua Socket.
# Nhận text -> sinh WAV -> trả kết quả -> quay về chờ request tiếp.

from pathlib import Path
import argparse
import gc
import json
import socket
import time
import traceback
import wave

import numpy as np
import torch

from vieneu import Vieneu
from voice_config import CONFIG


# =========================================================
# SOCKET HELPERS
# =========================================================

def send_message(writer, message: dict):
    """
    Gửi một message JSON qua Socket.
    Mỗi message kết thúc bằng newline (\n).
    """
    writer.write(json.dumps(message, ensure_ascii=False) + "\n")
    writer.flush()


def receive_message(reader):
    """
    Đọc một message JSON.
    Mỗi message tương ứng một dòng.
    """
    line = reader.readline()

    # Controller đóng kết nối
    if not line:
        return None

    return json.loads(line)


# =========================================================
# CUDA / WAV HELPERS
# =========================================================

def is_cuda_enabled() -> bool:
    return (
        torch.cuda.is_available()
        and str(CONFIG.device).startswith("cuda")
    )


def log_cuda_memory(stage: str):
    if not is_cuda_enabled():
        return

    device = torch.device(CONFIG.device)
    gib = 1024 ** 3

    allocated = torch.cuda.memory_allocated(device) / gib
    reserved = torch.cuda.memory_reserved(device) / gib
    peak = torch.cuda.max_memory_allocated(device) / gib
    free_b, total_b = torch.cuda.mem_get_info(device)
    gpu_used = (total_b - free_b) / gib
    gpu_total = total_b / gib

    print(
        f"[VoiceWorker][VRAM] {stage} "
        f"pt_alloc={allocated:.2f}GB ({allocated * 1024:.0f}MB) "
        f"pt_reserved={reserved:.2f}GB "
        f"pt_peak={peak:.2f}GB | "
        f"gpu_used_all_apps={gpu_used:.2f}/{gpu_total:.2f}GB",
        flush=True,
    )


def cleanup_inference_memory():
    if not CONFIG.empty_cache_each_request:
        return

    gc.collect()
    if is_cuda_enabled():
        torch.cuda.empty_cache()


def load_available_presets(model_dir: Path) -> list[str]:
    voices_json = model_dir / "voices_v3_turbo.json"
    if not voices_json.is_file():
        raise FileNotFoundError(
            f"Không tìm thấy voices_v3_turbo.json: {voices_json}"
        )

    data = json.loads(voices_json.read_text(encoding="utf-8"))
    presets = data.get("presets") or data.get("voices")
    if isinstance(presets, dict):
        return list(presets.keys())
    if isinstance(data, dict):
        return [k for k, v in data.items() if isinstance(v, dict)]
    raise ValueError(
        f"Định dạng voices_v3_turbo.json không hợp lệ: {voices_json}"
    )


def inspect_wav(wav_path: Path) -> dict:
    with wave.open(str(wav_path), "rb") as wf:
        sample_rate = wf.getframerate()
        sampwidth = wf.getsampwidth()
        channels = wf.getnchannels()
        frames = wf.getnframes()
        duration_s = frames / max(sample_rate, 1)
        raw = wf.readframes(frames)

    rms = None
    peak = None
    if sampwidth == 2 and frames > 0:
        pcm = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
        rms = float(np.sqrt((pcm ** 2).mean()))
        peak = float(np.abs(pcm).max())

    return {
        "sample_rate": sample_rate,
        "channels": channels,
        "sampwidth": sampwidth,
        "frames": frames,
        "duration_s": duration_s,
        "rms": rms,
        "peak": peak,
    }


# =========================================================
# WORKER
# =========================================================

def voice_worker_main(host: str, port: int, token: str):
    print("[VoiceWorker] Starting (VieNeu-TTS)...", flush=True)

    connection = None
    reader = None
    writer = None
    model = None
    available_presets: list[str] = []

    use_cuda = is_cuda_enabled()
    device = torch.device(CONFIG.device) if use_cuda else None

    try:
        # -------------------------------------------------
        # Connect to Controller
        # -------------------------------------------------
        print(
            f"[VoiceWorker] Connecting to Controller {host}:{port}...",
            flush=True,
        )

        connection = socket.create_connection((host, port), timeout=15)
        connection.settimeout(None)

        reader = connection.makefile("r", encoding="utf-8")
        writer = connection.makefile("w", encoding="utf-8")

        # -------------------------------------------------
        # Handshake
        # -------------------------------------------------
        send_message(writer, {
            "type": "hello",
            "token": token,
        })
        print("[VoiceWorker] Connected to Controller.", flush=True)

        # -------------------------------------------------
        # Validate model directory & preset
        # -------------------------------------------------
        model_dir = Path(CONFIG.model_dir).resolve()
        if not model_dir.is_dir():
            raise FileNotFoundError(
                f"Không tìm thấy thư mục merged: {model_dir}"
            )

        available_presets = load_available_presets(model_dir)
        if CONFIG.voice_name not in available_presets:
            raise ValueError(
                f"Preset '{CONFIG.voice_name}' không có trong {model_dir}. "
                f"Presets hiện có: {available_presets}"
            )

        # -------------------------------------------------
        # Load model ONCE
        # -------------------------------------------------
        print(
            f"[VoiceWorker] Loading VieNeu model from {model_dir} "
            f"(mode={CONFIG.mode}, voice={CONFIG.voice_name}, "
            f"temp={CONFIG.temperature})...",
            flush=True,
        )

        if use_cuda:
            log_cuda_memory("before_load")

        load_started = time.perf_counter()
        model = Vieneu(
            mode=CONFIG.mode,
            backbone_repo=str(model_dir),
        )
        load_elapsed = time.perf_counter() - load_started

        print("=" * 48)
        print("ENGINE: VieNeu-TTS v4.4")
        print("MODEL DIR:", model_dir)
        print("VOICE PRESET:", CONFIG.voice_name)
        print("AVAILABLE PRESETS:", available_presets)
        print("DEFAULT TEMP:", CONFIG.temperature)
        print(f"LOAD TIME: {load_elapsed:.2f}s")
        print("CUDA AVAILABLE:", torch.cuda.is_available())
        print("CONFIG DEVICE:", CONFIG.device)
        if use_cuda:
            print("GPU:", torch.cuda.get_device_name(device))
        print("=" * 48, flush=True)

        if use_cuda:
            log_cuda_memory("after_load")

        # -------------------------------------------------
        # Warmup 1 câu ngắn để khởi tạo CUDA kernel
        # -------------------------------------------------
        if CONFIG.warmup_text:
            print("[VoiceWorker] Running warmup inference...", flush=True)
            if use_cuda:
                torch.cuda.reset_peak_memory_stats(device)
            warmup_started = time.perf_counter()
            with torch.no_grad():
                warmup_wav = model.infer(
                    CONFIG.warmup_text,
                    voice=CONFIG.voice_name,
                    temperature=CONFIG.temperature,
                )
            if use_cuda:
                torch.cuda.synchronize(device)
            del warmup_wav
            cleanup_inference_memory()
            print(
                f"[VoiceWorker] Warmup done in "
                f"{time.perf_counter() - warmup_started:.2f}s",
                flush=True,
            )
            if use_cuda:
                log_cuda_memory("after_warmup")

        # -------------------------------------------------
        # READY
        # -------------------------------------------------
        print("[VoiceWorker] READY", flush=True)
        send_message(writer, {
            "type": "ready",
            "status": "success",
            "engine": "vieneu",
            "voice": CONFIG.voice_name,
            "temperature": CONFIG.temperature,
            "presets": available_presets,
        })

    except Exception as e:
        print("[VoiceWorker] Startup error!", flush=True)
        traceback.print_exc()

        if writer is not None:
            try:
                send_message(writer, {
                    "type": "startup_error",
                    "status": "error",
                    "error": str(e),
                    "traceback": traceback.format_exc(),
                })
            except Exception:
                pass
        return

    # =====================================================
    # REQUEST LOOP
    # =====================================================
    try:
        while True:
            request = receive_message(reader)

            if request is None:
                print("[VoiceWorker] Controller disconnected.", flush=True)
                break

            request_type = request.get("type")

            if request_type == "shutdown":
                print("[VoiceWorker] Shutdown requested.", flush=True)
                send_message(writer, {
                    "type": "shutdown_result",
                    "status": "success",
                })
                break

            if request_type != "generate":
                print(
                    f"[VoiceWorker] Unknown request: {request_type}",
                    flush=True,
                )
                send_message(writer, {
                    "type": "error",
                    "id": request.get("id"),
                    "status": "error",
                    "error": f"Unknown request type: {request_type}",
                })
                continue

            # -------------------------------------------------
            # Generate
            # -------------------------------------------------
            request_id = request.get("id")
            text = (request.get("text") or "").strip()
            output_path = Path(request["output"])
            voice = request.get("voice") or CONFIG.voice_name
            raw_temp = request.get("temperature")
            temperature = (
                CONFIG.temperature if raw_temp is None else float(raw_temp)
            )
            request_started = time.perf_counter()

            waveform = None
            try:
                if not text:
                    raise ValueError("Text rỗng.")
                if voice not in available_presets:
                    raise ValueError(
                        f"Preset '{voice}' không tồn tại. "
                        f"Presets hiện có: {available_presets}"
                    )

                print(
                    f"[VoiceWorker] Generating: {request_id} "
                    f"(text_chars={len(text)}, voice={voice}, "
                    f"temp={temperature:.2f}, device={CONFIG.device})",
                    flush=True,
                )

                mkdir_started = time.perf_counter()
                output_path.parent.mkdir(parents=True, exist_ok=True)
                print(
                    f"[VoiceWorker][Timing] request={request_id} "
                    f"stage=prepare_output "
                    f"elapsed_s={time.perf_counter() - mkdir_started:.3f}",
                    flush=True,
                )

                # -------------------------------------------------
                # Inference
                # -------------------------------------------------
                if use_cuda:
                    torch.cuda.synchronize(device)
                    torch.cuda.reset_peak_memory_stats(device)

                inference_started = time.perf_counter()
                try:
                    with torch.no_grad():
                        waveform = model.infer(
                            text,
                            voice=voice,
                            temperature=temperature,
                        )
                    if use_cuda:
                        torch.cuda.synchronize(device)
                finally:
                    inference_elapsed = time.perf_counter() - inference_started
                    print(
                        f"[VoiceWorker][Timing] request={request_id} "
                        f"stage=model.infer elapsed_s={inference_elapsed:.3f}",
                        flush=True,
                    )
                    log_cuda_memory("after_infer")

                # -------------------------------------------------
                # Save WAV
                # -------------------------------------------------
                save_started = time.perf_counter()
                model.save(waveform, str(output_path))
                save_elapsed = time.perf_counter() - save_started

                info = inspect_wav(output_path)
                audio_duration = info["duration_s"]
                rtf_text = (
                    f"{inference_elapsed / audio_duration:.3f}"
                    if audio_duration > 0
                    else "n/a"
                )
                rms_text = f"{info['rms']:.4f}" if info["rms"] is not None else "n/a"
                peak_text = f"{info['peak']:.4f}" if info["peak"] is not None else "n/a"

                print(
                    f"[VoiceWorker][Audio] request={request_id} "
                    f"sample_rate={info['sample_rate']} ch={info['channels']} "
                    f"frames={info['frames']} duration_s={audio_duration:.3f} "
                    f"rtf={rtf_text} rms={rms_text} peak={peak_text}",
                    flush=True,
                )
                print(
                    f"[VoiceWorker][Timing] request={request_id} "
                    f"stage=save_wav elapsed_s={save_elapsed:.3f} "
                    f"file_bytes={output_path.stat().st_size}",
                    flush=True,
                )

                # -------------------------------------------------
                # Return result
                # -------------------------------------------------
                response_started = time.perf_counter()
                send_message(writer, {
                    "type": "generate_result",
                    "id": request_id,
                    "status": "success",
                    "path": str(output_path),
                    "sample_rate": info["sample_rate"],
                    "duration_s": round(audio_duration, 3),
                })
                response_elapsed = time.perf_counter() - response_started

                print(
                    f"[VoiceWorker][Timing] request={request_id} "
                    f"stage=send_result elapsed_s={response_elapsed:.3f} "
                    f"total_elapsed_s={time.perf_counter() - request_started:.3f}",
                    flush=True,
                )
                print(f"[VoiceWorker] Done: {request_id}", flush=True)

            except Exception as e:
                error_traceback = traceback.format_exc()
                print(
                    f"[VoiceWorker][Timing] request={request_id} "
                    f"stage=failed "
                    f"total_elapsed_s={time.perf_counter() - request_started:.3f}",
                    flush=True,
                )
                send_message(writer, {
                    "type": "generate_result",
                    "id": request_id,
                    "status": "error",
                    "error": str(e),
                    "traceback": error_traceback,
                })
                print(f"[VoiceWorker] Error: {request_id}", flush=True)
                traceback.print_exc()

            finally:
                waveform = None
                cleanup_inference_memory()
                log_cuda_memory("after_cleanup")

    except Exception:
        print("[VoiceWorker] Communication error!", flush=True)
        traceback.print_exc()

    # =====================================================
    # CLEANUP
    # =====================================================
    finally:
        print("[VoiceWorker] Releasing model...", flush=True)

        if model is not None and hasattr(model, "close"):
            try:
                model.close()
            except Exception:
                pass
        del model

        if use_cuda:
            torch.cuda.empty_cache()

        for stream in (reader, writer, connection):
            if stream is not None:
                try:
                    stream.close()
                except OSError:
                    pass

        print("[VoiceWorker] Exited.", flush=True)


# =========================================================
# ENTRY POINT
# =========================================================

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", required=True)
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--token", required=True)
    args = parser.parse_args()

    voice_worker_main(
        host=args.host,
        port=args.port,
        token=args.token,
    )


if __name__ == "__main__":
    main()