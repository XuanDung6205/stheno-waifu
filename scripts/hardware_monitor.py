from __future__ import annotations

import ctypes
import os
import platform
import subprocess
import threading
from datetime import datetime
from pathlib import Path
from typing import Callable

PROJECT_ROOT = Path(__file__).resolve().parents[1]
PROCESS_QUERY_INFORMATION = 0x0400
PROCESS_VM_READ = 0x0010
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000


class _MemoryStatus(ctypes.Structure):
    _fields_ = [
        ("dwLength", ctypes.c_ulong),
        ("dwMemoryLoad", ctypes.c_ulong),
        ("ullTotalPhys", ctypes.c_ulonglong),
        ("ullAvailPhys", ctypes.c_ulonglong),
        ("ullTotalPageFile", ctypes.c_ulonglong),
        ("ullAvailPageFile", ctypes.c_ulonglong),
        ("ullTotalVirtual", ctypes.c_ulonglong),
        ("ullAvailVirtual", ctypes.c_ulonglong),
        ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
    ]


class _FileTime(ctypes.Structure):
    _fields_ = [("low", ctypes.c_ulong), ("high", ctypes.c_ulong)]


class _ProcessMemoryCounters(ctypes.Structure):
    _fields_ = [
        ("cb", ctypes.c_ulong),
        ("PageFaultCount", ctypes.c_ulong),
        ("PeakWorkingSetSize", ctypes.c_size_t),
        ("WorkingSetSize", ctypes.c_size_t),
        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
        ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
        ("PagefileUsage", ctypes.c_size_t),
        ("PeakPagefileUsage", ctypes.c_size_t),
    ]


def _format_mib(value: int | float) -> str:
    return f"{value / (1024 * 1024):,.0f} MiB"


def _file_size(path: Path) -> int:
    try:
        return path.stat().st_size
    except OSError:
        return 0


def _model_files() -> list[tuple[str, int, bool]]:
    files: dict[Path, tuple[str, bool]] = {}

    for path in PROJECT_ROOT.glob("models/*.gguf"):
        if path.is_file():
            files[path] = (f"LLM GGUF ({path.name})", False)

    patterns = (
        ("VietNote STT", "models/vietnote/streaming/fp32/*.onnx", False),
        ("GLiNER NER", "models/gliner_multi-v2.1-onnx/model_emb_w4.onnx", True),
        ("Horizon embedding", "models/horizon-small/onnx/model_quantized.onnx", False),
        ("Memory reranker", "models/vietnamese_reranker_int8/model_quantized.onnx", False),
        ("VieNeu TTS", "models/stheno_voice_v4_4/merged/**/*", False),
    )
    for label, pattern, is_ner in patterns:
        for path in PROJECT_ROOT.glob(pattern):
            if path.is_file():
                file_label = f"{label} ({path.name})" if label in {
                    "VietNote STT",
                    "VieNeu TTS",
                } else label
                files[path] = (file_label, is_ner)

    model_files = []
    for path, (label, is_ner) in files.items():
        size = _file_size(path)
        if size >= 1024 * 1024:
            model_files.append((label, size, is_ner))
    return model_files


def _windows_system_memory() -> tuple[int, int, int] | None:
    if os.name != "nt":
        return None

    kernel32 = ctypes.windll.kernel32
    kernel32.GlobalMemoryStatusEx.argtypes = [ctypes.POINTER(_MemoryStatus)]
    kernel32.GlobalMemoryStatusEx.restype = ctypes.c_int
    status = _MemoryStatus()
    status.dwLength = ctypes.sizeof(status)
    if not kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
        return None
    return status.ullTotalPhys, status.ullAvailPhys, status.dwMemoryLoad


def _filetime_value(value: _FileTime) -> int:
    return (value.high << 32) | value.low


def _cpu_times() -> tuple[int, int, int] | None:
    if os.name != "nt":
        return None

    kernel32 = ctypes.windll.kernel32
    kernel32.GetSystemTimes.argtypes = [
        ctypes.POINTER(_FileTime),
        ctypes.POINTER(_FileTime),
        ctypes.POINTER(_FileTime),
    ]
    kernel32.GetSystemTimes.restype = ctypes.c_int
    idle, kernel, user = _FileTime(), _FileTime(), _FileTime()
    if not kernel32.GetSystemTimes(
        ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user)
    ):
        return None
    return (
        _filetime_value(idle),
        _filetime_value(kernel),
        _filetime_value(user),
    )


def _cpu_percent(
    previous: tuple[int, int, int] | None,
    current: tuple[int, int, int] | None,
) -> float | None:
    if previous is None or current is None:
        return None
    idle_delta = current[0] - previous[0]
    total_delta = (
        current[1] - previous[1]
        + current[2] - previous[2]
    )
    if total_delta <= 0:
        return None
    return max(0.0, min(100.0, 100.0 * (1.0 - idle_delta / total_delta)))


def _windows_processes() -> list[tuple[int, str, int, int]]:
    if os.name != "nt":
        return []

    kernel32 = ctypes.windll.kernel32
    psapi = ctypes.windll.psapi
    kernel32.OpenProcess.argtypes = [
        ctypes.c_ulong,
        ctypes.c_int,
        ctypes.c_ulong,
    ]
    kernel32.OpenProcess.restype = ctypes.c_void_p
    kernel32.QueryFullProcessImageNameW.argtypes = [
        ctypes.c_void_p,
        ctypes.c_ulong,
        ctypes.c_wchar_p,
        ctypes.POINTER(ctypes.c_ulong),
    ]
    kernel32.QueryFullProcessImageNameW.restype = ctypes.c_int
    kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
    kernel32.CloseHandle.restype = ctypes.c_int
    psapi.EnumProcesses.argtypes = [
        ctypes.POINTER(ctypes.c_ulong),
        ctypes.c_ulong,
        ctypes.POINTER(ctypes.c_ulong),
    ]
    psapi.EnumProcesses.restype = ctypes.c_int
    psapi.GetProcessMemoryInfo.argtypes = [
        ctypes.c_void_p,
        ctypes.POINTER(_ProcessMemoryCounters),
        ctypes.c_ulong,
    ]
    psapi.GetProcessMemoryInfo.restype = ctypes.c_int
    pids = (ctypes.c_ulong * 4096)()
    bytes_returned = ctypes.c_ulong()
    if not psapi.EnumProcesses(
        pids, ctypes.sizeof(pids), ctypes.byref(bytes_returned)
    ):
        return []

    processes = []
    count = bytes_returned.value // ctypes.sizeof(ctypes.c_ulong)
    for pid in pids[:count]:
        if not pid:
            continue

        handle = kernel32.OpenProcess(
            PROCESS_QUERY_INFORMATION
            | PROCESS_VM_READ
            | PROCESS_QUERY_LIMITED_INFORMATION,
            False,
            pid,
        )
        if not handle:
            continue

        try:
            image_buffer = ctypes.create_unicode_buffer(32768)
            image_size = ctypes.c_ulong(len(image_buffer))
            if not kernel32.QueryFullProcessImageNameW(
                handle, 0, image_buffer, ctypes.byref(image_size)
            ):
                continue

            counters = _ProcessMemoryCounters()
            counters.cb = ctypes.sizeof(counters)
            if not psapi.GetProcessMemoryInfo(
                handle, ctypes.byref(counters), counters.cb
            ):
                continue

            processes.append(
                (
                    pid,
                    image_buffer.value,
                    counters.WorkingSetSize,
                    counters.PagefileUsage,
                )
            )
        finally:
            kernel32.CloseHandle(handle)

    return processes


def _run_nvidia_smi(query: str) -> list[str]:
    try:
        result = subprocess.run(
            ["nvidia-smi", query, "--format=csv,noheader,nounits"],
            capture_output=True,
            check=False,
            text=True,
            timeout=3,
            encoding="utf-8",
            errors="replace",
        )
    except (OSError, subprocess.TimeoutExpired):
        return []
    if result.returncode != 0:
        return []
    return [line.strip() for line in result.stdout.splitlines() if line.strip()]


def _snapshot(
    previous_cpu: tuple[int, int, int] | None,
    ner_enabled: bool | None,
    show_models: bool,
) -> tuple[tuple[int, int, int] | None, bool]:
    now = datetime.now().astimezone().strftime("%Y-%m-%d %H:%M:%S %Z")
    current_cpu = _cpu_times()
    cpu_percent = _cpu_percent(previous_cpu, current_cpu)
    memory = _windows_system_memory()
    processes = _windows_processes()
    process_by_pid = {pid: image for pid, image, _, _ in processes}

    lines = [
        "",
        f"===== Hardware snapshot | {now} | PID={os.getpid()} =====",
        (
            f"CPU: {cpu_percent:.1f}% | logical cores: {os.cpu_count() or 'N/A'}"
            if cpu_percent is not None
            else f"CPU: N/A | logical cores: {os.cpu_count() or 'N/A'}"
        ),
    ]
    if memory:
        total, available, load = memory
        lines.append(
            f"RAM: {load}% used | {_format_mib(total - available)} / "
            f"{_format_mib(total)} | available {_format_mib(available)}"
        )
    else:
        lines.append(f"RAM: system-wide query unavailable on {platform.system()}")

    if processes:
        lines.append("Top processes by resident RAM (RSS) / commit:")
        ranked = sorted(processes, key=lambda row: row[2], reverse=True)
        priority = [
            row for row in ranked
            if (
                str(PROJECT_ROOT).lower() in row[1].lower()
                or Path(row[1]).name.lower() in {"python.exe", "llama-server.exe"}
            )
        ]
        other_top = [
            row for row in ranked
            if row not in priority
        ][:8]
        displayed = (priority + other_top)[:20]
        for pid, image, working_set, commit_bytes in displayed:
            exe = Path(image).name
            project_mark = " [project]" if str(PROJECT_ROOT).lower() in image.lower() else ""
            self_mark = " [this CLI]" if pid == os.getpid() else ""
            lines.append(
                f"  PID {pid:<7} {exe:<22} RSS {_format_mib(working_set):>10} | "
                f"commit {_format_mib(commit_bytes):>10}{project_mark}{self_mark}"
            )
            if exe.lower() in {"python.exe", "llama-server.exe"}:
                lines.append(f"    image: {image}")
    else:
        lines.append("Process RAM: Windows process query unavailable.")

    gpu_lines = _run_nvidia_smi(
        "--query-gpu=name,utilization.gpu,utilization.memory,"
        "memory.used,memory.total,temperature.gpu,power.draw,power.max_limit"
    )
    if gpu_lines:
        lines.append("GPU (load, VRAM used/total, temperature, power):")
        for row in gpu_lines:
            fields = [field.strip() for field in row.split(",")]
            if len(fields) >= 8:
                name, gpu_load, memory_load, used, total, temp, power, limit = fields[:8]
                power_text = f"{power} W"
                try:
                    if float(power) > float(limit) * 1.25:
                        power_text = (
                            f"{power} W (reported limit {limit} W; "
                            "likely an invalid driver reading)"
                        )
                except ValueError:
                    pass
                lines.append(
                    f"  {name}: load {gpu_load}%, memory-controller {memory_load}%, "
                    f"VRAM {used}/{total} MiB, {temp} C, power {power_text}"
                )
            else:
                lines.append(f"  {row}")
        gpu_process_lines = _run_nvidia_smi(
            "--query-compute-apps=pid,process_name,used_memory"
        )
        if gpu_process_lines:
            lines.append("GPU memory by process (nvidia-smi):")
            for row in gpu_process_lines:
                try:
                    pid = int(row.split(",", 1)[0].strip())
                except ValueError:
                    pid = -1
                image = process_by_pid.get(pid)
                suffix = f" | {image}" if image else ""
                lines.append(f"  {row}{suffix}")
        else:
            lines.append(
                "  Per-process VRAM: no compute-process data reported "
                "(Windows WDDM may hide it)."
            )
    else:
        lines.append("GPU: nvidia-smi unavailable or no NVIDIA GPU detected.")

    if show_models:
        lines.append("Model file sizes on disk (NOT measured RAM; some may be unloaded):")
        model_files = _model_files()
        if model_files:
            for label, size, is_ner in model_files:
                state = "disabled by CLI setting" if is_ner and ner_enabled is False else "file total"
                lines.append(f"  {label:<20} {_format_mib(size):>10} | {state}")
        else:
            lines.append("  No matching model files found.")
        if ner_enabled is None:
            lines.append(
                "  NER state: pass ner_enabled=True/False to report the CLI setting."
            )
        elif ner_enabled:
            lines.append("  NER state: enabled by CLI setting.")
        else:
            lines.append("  NER state: disabled by CLI setting.")
        lines.append(
            "  CPU model memory is included in its process RSS; Windows cannot "
            "reliably split it by model."
        )
        lines.append("  Process RSS can include shared DLL pages; avoid summing rows.")

    print("\n".join(lines), flush=True)
    return current_cpu, show_models


def start_hardware_monitor(
    interval_seconds: float = 10.0,
    *,
    ner_enabled: bool | None = None,
) -> Callable[[], None]:
    """Print periodic system, process, GPU, and model-file usage to the terminal."""
    if interval_seconds <= 0:
        raise ValueError("interval_seconds must be positive")

    stop_event = threading.Event()

    def run() -> None:
        previous_cpu = _cpu_times()
        if stop_event.wait(1):
            return
        show_models = True
        while not stop_event.is_set():
            previous_cpu, show_models = _snapshot(
                previous_cpu,
                ner_enabled,
                show_models,
            )
            stop_event.wait(interval_seconds)

    thread = threading.Thread(
        target=run,
        name="hardware-monitor",
        daemon=True,
    )
    thread.start()

    def stop() -> None:
        stop_event.set()
        thread.join(timeout=8)

    return stop
