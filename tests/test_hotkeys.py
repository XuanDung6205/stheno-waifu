import asyncio
import json
import websockets

VTS_URI = "ws://localhost:6205"
PLUGIN_NAME = "SthenoController"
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
    return json.loads(await ws.recv())


async def main():
    with open(TOKEN_FILE, "r", encoding="utf-8") as f:
        token = f.read().strip()

    async with websockets.connect(VTS_URI) as ws:
        # 1. Đăng nhập bằng token đã lưu
        auth_res = await send_request(
            ws,
            "AuthenticationRequest",
            {
                "pluginName": PLUGIN_NAME,
                "pluginDeveloper": PLUGIN_DEVELOPER,
                "authenticationToken": token,
            },
        )
        if not auth_res.get("data", {}).get("authenticated"):
            print("Lỗi xác thực:", auth_res)
            return

        # 2. Lấy danh sách Hotkeys của model hiện tại
        res = await send_request(ws, "HotkeysInCurrentModelRequest")
        data = res.get("data", {})
        print(f"Model hiện tại: {data.get('modelName')} (ID: {data.get('modelID')})\n")

        hotkeys = data.get("availableHotkeys", [])
        if not hotkeys:
            print("Model này chưa cài đặt Hotkey nào trong VTube Studio.")
            return

        for idx, hk in enumerate(hotkeys):
            print(f"[{idx}] Tên: {hk['name']} | Loại: {hk['type']} | File: {hk['file']}")
            print(f"    -> hotkeyID: {hk['hotkeyID']}")

        # 3. Thử kích hoạt hotkey đầu tiên trong danh sách (bật rồi tắt sau 3 giây)
        test_hk = hotkeys[0]
        print(f"\nĐang bật thử: {test_hk['name']}...")
        await send_request(ws, "HotkeyTriggerRequest", {"hotkeyID": test_hk["hotkeyID"]})

        await asyncio.sleep(3)

        print(f"Đang tắt: {test_hk['name']}...")
        await send_request(ws, "HotkeyTriggerRequest", {"hotkeyID": test_hk["hotkeyID"]})


if __name__ == "__main__":
    asyncio.run(main())