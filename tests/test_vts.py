import asyncio
import json
import math
import os
import websockets

VTS_URI = "ws://localhost:6205"
PLUGIN_NAME = "Stheno LipSync Test"
PLUGIN_DEVELOPER = "XuanDung"
TOKEN_FILE = "vts_token.txt"


async def send_request(ws, message_type: str, data: dict = None) -> dict:
    payload = {
        "apiName": "VTubeStudioPublicAPI",
        "apiVersion": "1.0",
        "requestID": f"req_{message_type}",
        "messageType": message_type,
        "data": data or {},
    }
    await ws.send(json.dumps(payload))
    response = await ws.recv()
    return json.loads(response)


async def authenticate(ws) -> bool:
    token = None
    if os.path.exists(TOKEN_FILE):
        with open(TOKEN_FILE, "r", encoding="utf-8") as f:
            token = f.read().strip()

    # Nếu chưa có token, gửi yêu cầu để hiện pop-up Allow trên VTube Studio
    if not token:
        print("Đang xin cấp quyền... Hãy bấm 'Allow' trên cửa sổ VTube Studio!")
        res = await send_request(
            ws,
            "AuthenticationTokenRequest",
            {
                "pluginName": PLUGIN_NAME,
                "pluginDeveloper": PLUGIN_DEVELOPER,
            },
        )
        token = res.get("data", {}).get("authenticationToken")
        if not token:
            print("Từ chối hoặc lỗi lấy token:", res)
            return False

        with open(TOKEN_FILE, "w", encoding="utf-8") as f:
            f.write(token)

    # Đăng nhập phiên làm việc bằng token
    auth_res = await send_request(
        ws,
        "AuthenticationRequest",
        {
            "pluginName": PLUGIN_NAME,
            "pluginDeveloper": PLUGIN_DEVELOPER,
            "authenticationToken": token,
        },
    )
    is_ok = auth_res.get("data", {}).get("authenticated", False)
    if not is_ok and os.path.exists(TOKEN_FILE):
        os.remove(TOKEN_FILE)  # Xóa token hỏng/bị thu hồi để xin lại lần sau
    return is_ok


async def main():
    async with websockets.connect(VTS_URI) as ws:
        if not await authenticate(ws):
            print("Xác thực thất bại.")
            return

        print("Kết nối thành công! Đang gửi chuyển động thử nghiệm...")
        t = 0.0
        while True:
            # Tạo chuyển động nghiêng đầu (ParamAngleZ) và mấp máy miệng (ParamMouthOpenY)
            angle_z = math.sin(t) * 15.0
            mouth_open = (math.sin(t * 3.0) + 1.0) / 2.0

            await send_request(
                ws,
                "InjectParameterDataRequest",
                {
                    "faceFound": True,
                    "mode": "set",
                    "parameterValues": [
                        {"id": "FaceAngleX", "value": math.sin(t * 0.7) * 20.0},     # Xoay trái/phải
                        {"id": "FaceAngleY", "value": math.cos(t * 0.5) * 10.0},     # Ngẩng/cúi
                        {"id": "FaceAngleZ", "value": math.sin(t * 0.9) * 12.0},     # Nghiêng
                        {"id": "FacePositionX", "value": math.sin(t * 0.7) * 4.0},   # Lắc thân trái/phải
                        {"id": "MouthOpen", "value": mouth_open},
                        {"id": "EyeLeftX", "value": math.sin(t * 1.5)},
                    ],
                },
            )
            t += 0.05
            await asyncio.sleep(1 / 30)  # Duy trì tần số 30 FPS


if __name__ == "__main__":
    asyncio.run(main())