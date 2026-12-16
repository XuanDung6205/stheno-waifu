import os
import subprocess
import sys
import threading
from pathlib import Path


# Edit this list to change the messages sent to Stheno.
QUESTIONS = [
    "Chào Stheno, giới thiệu ngắn gọn về bạn.",
    "Bạn vừa được hỏi gì?",
]

RESPONSE_HEADER = "========== STHENO RESPONSE =========="
RESPONSE_FOOTER = "====================================="


def _relay_output(
    process: subprocess.Popen,
    response_complete: threading.Event,
    response_failed: threading.Event,
    output_closed: threading.Event,
) -> None:
    inside_response = False

    for line in process.stdout:
        sys.stdout.write(line)
        sys.stdout.flush()

        marker = line.strip()
        if marker == RESPONSE_HEADER:
            inside_response = True
        elif inside_response and marker == RESPONSE_FOOTER:
            inside_response = False
            response_complete.set()
        elif marker.startswith("[ERROR]"):
            response_failed.set()

    output_closed.set()


def _wait_for_response(
    process: subprocess.Popen,
    response_complete: threading.Event,
    response_failed: threading.Event,
    output_closed: threading.Event,
) -> None:
    while True:
        if response_complete.wait(timeout=0.1):
            return
        if response_failed.is_set():
            raise RuntimeError("CLI reported an error before completing the response.")
        if output_closed.is_set() or process.poll() is not None:
            raise RuntimeError(
                f"CLI exited before finishing a response "
                f"(exit code: {process.poll()})."
            )


def main() -> int:
    questions = [question.strip() for question in QUESTIONS if question.strip()]
    if any("\n" in question or "\r" in question for question in questions):
        raise ValueError("Each question must fit on a single line.")
    if not questions:
        raise ValueError("Add at least one question to QUESTIONS.")

    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    project_root = Path(__file__).resolve().parents[1]
    child_environment = os.environ.copy()
    child_environment["PYTHONIOENCODING"] = "utf-8"
    process = subprocess.Popen(
        [
            sys.executable,
            "-u",
            "-m",
            "src.interface.cli",
            "--text-only",
        ],
        cwd=project_root,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        bufsize=1,
        env=child_environment,
    )

    response_complete = threading.Event()
    response_failed = threading.Event()
    output_closed = threading.Event()
    output_thread = threading.Thread(
        target=_relay_output,
        args=(process, response_complete, response_failed, output_closed),
        daemon=True,
    )
    output_thread.start()

    try:
        for index, question in enumerate(questions, start=1):
            print(f"\n[quick_test {index}/{len(questions)}] {question}", flush=True)
            response_complete.clear()
            response_failed.clear()
            process.stdin.write(question + "\n")
            process.stdin.flush()
            _wait_for_response(
                process,
                response_complete,
                response_failed,
                output_closed,
            )

        process.stdin.write("/exit\n")
        process.stdin.flush()
        process.stdin.close()
        return_code = process.wait()
        output_thread.join()
        return return_code
    finally:
        if process.poll() is None:
            process.terminate()
            process.wait()
        if not process.stdin.closed:
            process.stdin.close()


if __name__ == "__main__":
    raise SystemExit(main())

