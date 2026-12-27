import os
import signal
import subprocess
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parents[2]
BAT_PATH = ROOT_DIR / "start_llm.bat"


def main() -> int:
    if not BAT_PATH.exists():
        print(f"[ERROR] Không tìm thấy file bat: {BAT_PATH}")
        return 1

    env = os.environ.copy()

    proc = subprocess.Popen(
        ["cmd.exe", "/d", "/s", "/c", f'"{BAT_PATH}"'],
        cwd=str(ROOT_DIR),
        env=env,
        creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0,
    )

    try:
        return proc.wait()
    except KeyboardInterrupt:
        print("\n[INFO] Đang dừng llama-server...")
        if os.name == "nt":
            try:
                proc.send_signal(signal.CTRL_BREAK_EVENT)
                return proc.wait(timeout=10)
            except Exception:
                proc.terminate()
                return proc.wait(timeout=10)
        proc.terminate()
        return proc.wait(timeout=10)


if __name__ == "__main__":
    sys.exit(main())