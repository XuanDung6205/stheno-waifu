import asyncio
import json
import os
import time
import numpy as np
import sounddevice as sd
import soundfile as sf
import websockets

VTS_WS_URL = "ws://localhost:6205"
PLUGIN_NAME = "Stheno LipSync Test"
PLUGIN_DEVELOPER = "XuanDung"
TOKEN_FILE = "vts_token.txt"

WAV_PATH = "D:\\AI\\Stheno\\VoiceOutput\\stheno_20261124_030723_25051c54.wav"   # <-- Đổi thành file .wav của bạn

FPS = 30
NOISE_GATE = 0.04   # Ngưỡng khép miệng (tăng nếu vẫn hay hé miệng khi nghỉ hơi)
ATTACK = 0.65       # Tốc độ MỞ miệng (cao = nhạy theo đầu âm tiết)
RELEASE = 0.45      # Tốc độ ĐÓNG miệng (tăng lên 0.55-0.65 nếu muốn khép dứt khoát hơn)
GAMMA = 1.4         # Độ tương phản âm tiết (>1.0 giúp âm nhỏ khép hơn, âm nhấn mở rõ)
MAX_OPEN = 0.85     # Giới hạn độ mở tối đa để không bị há quá cứng



async def send_request(ws, msg_type: str, data: dict | None = None, req_id: str = "req"):
    payload = {
        "apiName": "VTubeStudioPublicAPI",
        "apiVersion": "1.0",
        "requestID": req_id,
        "messageType": msg_type,
        "data": data or {},
    }
    await ws.send(json.dumps(payload))
    return json.loads(await ws.recv())


async def authenticate(ws):
    token = None
    if os.path.exists(TOKEN_FILE):
        with open(TOKEN_FILE, "r", encoding="utf-8") as f:
            token = f.read().strip()

    if not token:
        print("Đang xin token... Hãy bấm 'Allow' trong cửa sổ VTube Studio!")
        res = await send_request(
            ws,
            "AuthenticationTokenRequest",
            {"pluginName": PLUGIN_NAME, "pluginDeveloper": PLUGIN_DEVELOPER},
            "auth_token",
        )
        token = res["data"]["authenticationToken"]
        with open(TOKEN_FILE, "w", encoding="utf-8") as f:
            f.write(token)

    res = await send_request(
        ws,
        "AuthenticationRequest",
        {
            "pluginName": PLUGIN_NAME,
            "pluginDeveloper": PLUGIN_DEVELOPER,
            "authenticationToken": token,
        },
        "auth",
    )
    if not res["data"].get("authenticated"):
        # Token cũ bị xóa/thu hồi trên VTS -> xóa file token để xin lại lần sau
        if os.path.exists(TOKEN_FILE):
            os.remove(TOKEN_FILE)
        raise RuntimeError(f"Xác thực VTS thất bại: {res}")
    print("Đã kết nối và xác thực VTube Studio.")


async def set_mouth_open(ws, value: float):
    value = float(np.clip(value, 0.0, 1.0))
    await send_request(
        ws,
        "InjectParameterDataRequest",
        {
            "faceFound": True,
            "mode": "set",
            "parameterValues": [{"id": "MouthOpen", "value": value}],
        },
        "mouth",
    )


async def play_and_lipsync(ws, wav_path: str):
    if not os.path.exists(wav_path):
        raise FileNotFoundError(f"Không tìm thấy file: {wav_path}")

    # Đọc file wav và chuyển về mono nếu là stereo
    audio, sr = sf.read(wav_path, dtype="float32")
    if audio.ndim > 1:
        audio = audio.mean(axis=1)

    # Tự chuẩn hóa theo mức âm lượng thực tế của file wav (tránh chỗ quá to, chỗ quá nhỏ)
    ref_peak = float(np.percentile(np.abs(audio), 95))
    ref_peak = max(ref_peak, 0.05)  # Tránh chia cho 0 nếu file quá nhỏ

    total_samples = len(audio)
    duration = total_samples / sr
    frame_interval = 1.0 / FPS
    chunk_size = max(1, int(sr * frame_interval))

    print(f"Bắt đầu phát: {wav_path} ({duration:.2f}s, {sr}Hz)")
    sd.play(audio, sr)
    start_time = time.perf_counter()
    smooth_val = 0.0

    try:
        while True:
            elapsed = time.perf_counter() - start_time
            if elapsed >= duration:
                break

            idx = int(elapsed * sr)
            chunk = audio[idx : idx + chunk_size]
            if len(chunk) == 0:
                break

            rms = float(np.sqrt(np.mean(chunk**2)))

            if rms < NOISE_GATE:
                target = 0.0
            else:
                norm = (rms - NOISE_GATE) / max(1e-6, (ref_peak * 0.85 - NOISE_GATE))
                norm = float(np.clip(norm, 0.0, 1.0))
                target = (norm ** GAMMA) * MAX_OPEN

            alpha = ATTACK if target > smooth_val else RELEASE
            smooth_val = smooth_val + alpha * (target - smooth_val)
            print(f"mouth={smooth_val:.2f}", end="\r")
            await set_mouth_open(ws, smooth_val)

            next_tick = start_time + (int(elapsed / frame_interval) + 1) * frame_interval
            await asyncio.sleep(max(0.0, next_tick - time.perf_counter()))
    finally:
        await set_mouth_open(ws, 0.0)
        sd.wait()
        print("\nHoàn tất.")


async def main():
    async with websockets.connect(VTS_WS_URL) as ws:
        await authenticate(ws)
        await play_and_lipsync(ws, WAV_PATH)


if __name__ == "__main__":
    asyncio.run(main())