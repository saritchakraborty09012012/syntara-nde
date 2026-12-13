"""Capability-based hardware detection with honest unknowns (AGENTS §13/§49).

Probes what this machine actually has - CPU, RAM, GPUs, storage, runtime
backends - using best-effort, short-timeout, optional tools. Nothing here
assumes a discrete GPU, a vendor tool, or an OS; anything not detectable
is reported in ``unknowns`` instead of being guessed (AGENTS §92).

Probes are cached for a few seconds: the CLI, gateway health and the
planner may all ask during one session without re-running subprocesses.
"""
from __future__ import annotations

import os
import platform
import re
import shutil
import subprocess
import sys
import time
from typing import Any

_CACHE_TTL_S = 15.0
_cache: dict[str, Any] = {"at": 0.0, "value": None}
_NO_WINDOW = {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)} \
    if sys.platform == "win32" else {}


def _run(argv: list[str], *, timeout: float) -> str | None:
    """Run a probe tool briefly; None on any failure (never raises)."""
    try:
        out = subprocess.run(  # noqa: S603 - fixed argv, no shell
            argv, capture_output=True, text=True, timeout=timeout,
            **_NO_WINDOW)
    except (OSError, subprocess.SubprocessError, ValueError):
        return None
    if out.returncode != 0:
        return None
    return out.stdout or ""


def _parse_meminfo_gb(text: str) -> tuple[float | None, float | None]:
    """(total, available) GiB from /proc/meminfo text, either may be None.

    MemAvailable is the kernel's own estimate of memory obtainable without
    swapping: free pages plus reclaimable page cache. That is the quantity
    the C engine budgets against (compat.h), unlike the free-page count.
    """
    def _gb(pattern: str) -> float | None:
        match = re.search(pattern, text, re.MULTILINE)
        # meminfo reports KiB despite the "kB" label.
        return int(match.group(1)) * 1024 / (1024 ** 3) if match else None

    return (_gb(r"^MemTotal:\s+(\d+)\s*kB"),
            _gb(r"^MemAvailable:\s+(\d+)\s*kB"))


def _parse_vm_stat_available_gb(text: str) -> float | None:
    """Reclaimable GiB from vm_stat output: free + inactive + purgeable pages.

    The same "reclaimable without swapping" definition the C engine uses on
    macOS (compat.h); speculative pages are deliberately not counted here.
    """
    page_match = re.search(r"page size of (\d+) bytes", text)
    if not page_match:
        return None
    page = int(page_match.group(1))
    pages = 0
    seen = False
    for key in ("Pages free", "Pages inactive", "Pages purgeable"):
        match = re.search(rf"^{re.escape(key)}:\s+(\d+)\.", text, re.MULTILINE)
        if match:
            seen = True
            pages += int(match.group(1))
    return pages * page / (1024 ** 3) if seen else None


def _ram() -> dict[str, Any]:
    """Total + available RAM in GB, or an honest partial result."""
    result: dict[str, Any] = {"total_gb": None, "available_gb": None,
                              "source": "unavailable"}
    try:
        if sys.platform.startswith("linux"):
            # SC_AVPHYS_PAGES counts only FREE pages and excludes the page
            # cache, so on a 4 GB box with 2.6 GB of reclaimable cache it
            # reports ~0.4 GB and pushes the gateway into constrained mode
            # for no reason. MemAvailable is what can actually be allocated.
            try:
                with open("/proc/meminfo", encoding="utf-8",
                          errors="replace") as fh:
                    text = fh.read()
            except (OSError, ValueError):
                text = ""
            total_gb, avail_gb = _parse_meminfo_gb(text)
            if total_gb is not None:
                result["total_gb"] = round(total_gb, 1)
                result["source"] = "/proc/meminfo"
            if avail_gb is not None:
                result["available_gb"] = round(avail_gb, 1)
                result["source"] = "/proc/meminfo"
            if result["total_gb"] is None:
                # Total from sysconf as a fallback only; available stays an
                # honest None rather than a free-pages under-count.
                try:
                    total = os.sysconf("SC_PHYS_PAGES")
                    page = os.sysconf("SC_PAGE_SIZE")
                    if total > 0 and page > 0:
                        result["total_gb"] = round(
                            total * page / (1024 ** 3), 1)
                        result["source"] = "sysconf"
                except (OSError, ValueError, AttributeError):
                    pass
        elif sys.platform == "darwin":
            # Same trap as Linux: free pages alone ignore inactive/purgeable
            # reclaimable memory. vm_stat gives the honest reclaimable sum;
            # total RAM still comes from sysconf when available.
            try:
                total = os.sysconf("SC_PHYS_PAGES")
                page = os.sysconf("SC_PAGE_SIZE")
                if total > 0 and page > 0:
                    result["total_gb"] = round(total * page / (1024 ** 3), 1)
                    result["source"] = "sysconf"
            except (OSError, ValueError, AttributeError):
                pass
            out = _run(["vm_stat"], timeout=5.0)
            avail_gb = _parse_vm_stat_available_gb(out) if out else None
            if avail_gb is not None:
                result["available_gb"] = round(avail_gb, 1)
                result["source"] = "vm_stat"
        elif os.name == "nt" or sys.platform == "win32":
            import ctypes

            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]

            stat = MEMORYSTATUSEX()
            stat.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(  # type: ignore[attr-defined]
                    ctypes.byref(stat)):
                result["total_gb"] = round(stat.ullTotalPhys / (1024 ** 3), 1)
                result["available_gb"] = round(
                    stat.ullAvailPhys / (1024 ** 3), 1)
                result["source"] = "GlobalMemoryStatusEx"
        else:
            # Other POSIX platforms have no MemAvailable/vm_stat equivalent
            # wired up above, so sysconf remains the honest last resort there.
            total = os.sysconf("SC_PHYS_PAGES")
            page = os.sysconf("SC_PAGE_SIZE")
            avail = os.sysconf("SC_AVPHYS_PAGES")
            if total > 0 and page > 0:
                result["total_gb"] = round(total * page / (1024 ** 3), 1)
                result["source"] = "sysconf"
            if avail > 0 and page > 0:
                result["available_gb"] = round(avail * page / (1024 ** 3), 1)
    except (OSError, ValueError, AttributeError):
        pass
    return result


def physical_cores() -> int | None:
    """Physical CPU cores, or None when the platform cannot say.

    SMT siblings share the execution units, so a decode loop sized to the
    logical count is slower than one sized to the physical count (the C
    engine measured this, #718). None means "do not guess": callers must
    leave the scheduler default alone rather than derive logical // 2,
    which is wrong on hybrid (P+E) CPUs.
    """
    if sys.platform == "win32":
        try:
            import ctypes

            class _GroupMask(ctypes.Structure):
                _fields_ = [("Mask", ctypes.c_size_t)]

            class _ProcessorCore(ctypes.Structure):
                _fields_ = [("Flags", ctypes.c_ubyte),
                            ("GroupMask", _GroupMask)]

            class _Entry(ctypes.Structure):
                _fields_ = [("Relationship", ctypes.c_uint),
                            ("Size", ctypes.c_uint),
                            ("Core", _ProcessorCore)]

            kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
            length = ctypes.c_ulong(0)
            kernel32.GetLogicalProcessorInformationEx(
                0, None, ctypes.byref(length))
            if not length.value:
                return None
            buffer = ctypes.create_string_buffer(length.value)
            if not kernel32.GetLogicalProcessorInformationEx(
                    0, buffer, ctypes.byref(length)):
                return None
            cores = 0
            offset = 0
            while offset < length.value:
                entry = ctypes.cast(ctypes.byref(buffer, offset),
                                   ctypes.POINTER(_Entry)).contents
                if entry.Relationship == 0:  # RelationProcessorCore
                    cores += 1
                offset += entry.Size
            return cores or None
        except (AttributeError, OSError, ValueError):
            return None
    if sys.platform.startswith("linux"):
        try:
            with open("/proc/cpuinfo", encoding="utf-8",
                      errors="replace") as fh:
                text = fh.read()
        except OSError:
            return None
        cores = set()
        for block in text.split("\n\n"):
            package = core = None
            for line in block.splitlines():
                if line.startswith("physical id"):
                    package = line.split(":", 1)[-1].strip()
                elif line.startswith("core id"):
                    core = line.split(":", 1)[-1].strip()
            if package is not None and core is not None:
                cores.add((package, core))
        return len(cores) or None
    if sys.platform == "darwin":
        out = _run(["sysctl", "-n", "hw.physicalcpu"], timeout=5)
        try:
            return int((out or "").strip()) or None
        except ValueError:
            return None
    return None


def _cpu() -> dict[str, Any]:
    info: dict[str, Any] = {
        "arch": platform.machine() or None,
        "name": platform.processor() or None,
        "cores_logical": os.cpu_count(),
        "cores_physical": physical_cores(),
        "flags": [],
    }
    if sys.platform.startswith("linux"):
        try:
            with open("/proc/cpuinfo", encoding="utf-8", errors="replace") as fh:
                text = fh.read()
        except OSError:
            text = ""
        for line in text.splitlines():
            if line.lower().startswith("flags") or line.lower().startswith(
                    "features"):
                features = set(line.split(":", 1)[-1].split())
                info["flags"] = sorted(
                    f for f in ("avx2", "avx512f", "avx512_bf16", "f16c",
                                "amx_tile", "neon", "asimd")
                    if f in features)
                break
        if not info["name"]:
            for line in text.splitlines():
                if line.lower().startswith("model name"):
                    info["name"] = line.split(":", 1)[-1].strip()
                    break
    return info


def _gpus(unknowns: list[str]) -> list[dict[str, Any]]:
    gpus: list[dict[str, Any]] = []
    # NVIDIA: nvidia-smi gives name + VRAM in one trustworthy query.
    out = _run(["nvidia-smi",
                "--query-gpu=name,memory.total",
                "--format=csv,noheader,nounits"], timeout=4.0)
    if out:
        for line in out.splitlines():
            parts = [p.strip() for p in line.rsplit(",", 1)]
            if len(parts) == 2:
                try:
                    mib = float(parts[1])
                except ValueError:
                    continue
                gpus.append({"vendor": "nvidia", "name": parts[0],
                             "vram_gb": round(mib / 1024, 1)})
    # AMD on Linux: rocm-smi is optional; absence is an unknown, not a "no".
    if not gpus and sys.platform.startswith("linux"):
        import re
        out = _run(["rocm-smi", "--showmeminfo", "vram", "--csv"],
                   timeout=4.0)
        if out:
            # Parse conservatively: only claim a GPU when the CSV clearly
            # carries a memory value in MiB.
            match = re.search(r"(\d+)\s*(MiB|MB)", out)
            if match:
                gpus.append({"vendor": "amd", "name": "AMD GPU (rocm-smi)",
                             "vram_gb": round(int(match.group(1)) / 1024, 1)})
    if sys.platform == "darwin":
        # Apple Silicon: unified memory, Metal is the engine's path.
        gpus.append({"vendor": "apple",
                     "name": platform.processor() or "Apple silicon",
                     "vram_gb": None, "unified_memory": True})
    if not gpus:
        unknowns.append("no GPU detected (nvidia-smi/rocm-smi not found or "
                        "no device reported); CPU execution assumed")
    return gpus


def _storage(path: str | os.PathLike[str] | None) -> dict[str, Any]:
    if path is None:
        return {}
    target = _existing_parent(path)
    if target is None:
        return {}
    try:
        usage = shutil.disk_usage(target)
    except OSError:
        return {"path": str(target), "free_gb": None, "total_gb": None,
                "note": "disk usage unreadable"}
    return {"path": str(target),
            "free_gb": round(usage.free / (1024 ** 3), 1),
            "total_gb": round(usage.total / (1024 ** 3), 1)}


def _existing_parent(path: str | os.PathLike[str]) -> Any:
    """Existing directory (or nearest existing parent) for disk_usage."""
    from pathlib import Path
    p = Path(path).expanduser()
    try:
        if p.exists():
            return p if p.is_dir() else p.parent
        parent = p.parent
        while not parent.exists() and parent != parent.parent:
            parent = parent.parent
        return parent
    except OSError:
        return None


def _backends() -> dict[str, Any]:
    from .routing import (diffusers_availability, discover_openai_server,
                          transformers_availability)
    from .runtime.llama_cpp import discover_binary
    llama = discover_binary()
    try:
        tf_ok, tf_reason = transformers_availability()
    except Exception:  # noqa: BLE001 - diagnostics only
        tf_ok, tf_reason = False, "availability check failed"
    try:
        img_ok, img_reason = diffusers_availability()
    except Exception:  # noqa: BLE001
        img_ok, img_reason = False, "availability check failed"
    server = discover_openai_server()
    return {
        "llama_cpp": {"available": llama is not None,
                      "binary": str(llama) if llama else None},
        "engine_suite": {"available": server is not None,
                         "script": str(server) if server else None},
        "transformers": {"available": tf_ok, "reason": tf_reason or None},
        "diffusers": {"available": img_ok, "reason": img_reason or None},
    }


def probe(*, path: str | os.PathLike[str] | None = None,
          refresh: bool = False) -> dict[str, Any]:
    """A hardware/backend profile of this machine.

    Returns cpu/ram/gpus/storage/backends plus an ``unknowns`` list of
    things that could not be determined. Cached for _CACHE_TTL_S seconds
    (``refresh=True`` bypasses the cache).
    """
    now = time.monotonic()
    cache_key = str(path or "")
    if (not refresh and _cache["value"] is not None
            and now - float(_cache["at"]) < _CACHE_TTL_S
            and _cache.get("key") == cache_key):
        return _cache["value"]
    unknowns: list[str] = []
    ram = _ram()
    if ram.get("available_gb") is None:
        unknowns.append("available RAM could not be read on this platform")
    gpus = _gpus(unknowns)
    profile = {
        "platform": {
            "system": platform.system(),
            "release": platform.release(),
            "machine": platform.machine(),
        },
        "cpu": _cpu(),
        "ram": ram,
        "gpus": gpus,
        "storage": _storage(path),
        "backends": _backends(),
        "probed_at": time.time(),
        "unknowns": unknowns,
    }
    _cache.update({"at": now, "value": profile, "key": cache_key})
    return profile


def clear_cache() -> None:
    _cache.update({"at": 0.0, "value": None, "key": None})


def gpu_summary(profile: dict[str, Any]) -> str:
    """Short label for gateway hwinfo (replaces 'not probed')."""
    gpus = profile.get("gpus") or []
    if not gpus:
        return "none detected (CPU)"
    parts = []
    for gpu in gpus:
        vram = gpu.get("vram_gb")
        label = f"{gpu.get('name', 'GPU')} ({vram} GB)" if vram \
            else str(gpu.get("name", "GPU"))
        if gpu.get("unified_memory"):
            label += ", unified memory"
        parts.append(label)
    return "; ".join(parts)
