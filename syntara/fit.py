"""Hardware-aware model fitting: decide first, quantize only when needed.

A downloaded GGUF was quantized for someone else's machine. Before running
it, ask whether it fits THIS host (available RAM minus the runtime's
reserve); only when it does not, choose the smallest quantization that does
and produce it as a NEW sibling file. The source is never modified, and
nothing is downloaded: the quantizer is the llama.cpp tool the runtime
already installs next to its server binary.

The split is deliberate:

* :func:`plan_fit` is pure (bytes in, plan out) so the policy is unit-tested
  without a model, a disk or a 15 GB download;
* :func:`quantize` performs the conversion with a bounded working buffer
  (``--max-buffer-size``), so it runs on a 4 GB laptop as well as a server,
  and verifies the output before reporting success.

This is not a replacement for model choice: quantization trades quality for
size. The plan says so explicitly when even the smallest rung is estimated
not to fit.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any, Callable, Sequence

# Approximate bits per weight of llama.cpp's K-quants. Used only to CHOOSE a
# rung; the real size is measured on the produced file.
QUANT_BPW: dict[str, float] = {
    "Q8_0": 8.50,
    "Q6_K": 6.56,
    "Q5_K_M": 5.69,
    "Q4_K_M": 4.85,
    "Q3_K_M": 3.91,
    "Q2_K": 2.96,
}

# Largest -> smallest. A plan only ever moves DOWN this list.
QUANT_LADDER: tuple[str, ...] = ("Q4_K_M", "Q3_K_M", "Q2_K")

# The runtime needs more than the weights: KV cache, compute buffers, the
# gateway and the OS. Mirrors the reserve the native planner charges
# (c/resource_plan.py: runtime + page cache).
RESERVE_GB = 2.5

# Plan against a fraction of the usable budget instead of exactly at it:
# other applications move in and out of RAM while a model loads.
SAFETY = 0.90

_GGUF_MAGIC = b"GGUF"


class FitError(ValueError):
    """A fit/quantize request that cannot be carried out."""


def _gb(n_bytes: float) -> float:
    return n_bytes / (1024 ** 3)


def available_ram_gb() -> float | None:
    """Available RAM in GB from the shared hardware probe, or None."""
    try:
        from .hardware import probe
        value = (probe().get("ram") or {}).get("available_gb")
    except Exception:  # noqa: BLE001 - planning must not fail on a probe error
        return None
    return float(value) if value is not None else None


def nearest_quant(bpw: float) -> str | None:
    """The ladder-less label closest to a measured bits-per-weight."""
    if bpw <= 0:
        return None
    return min(QUANT_BPW, key=lambda name: abs(QUANT_BPW[name] - bpw))


def plan_fit(model_bytes: int, available_gb: float | None, *,
             params: int | None = None,
             weight_bytes: int | None = None,
             current_quant: str | None = None,
             reserve_gb: float = RESERVE_GB,
             ladder: Sequence[str] = QUANT_LADDER) -> dict[str, Any]:
    """Decide whether ``model_bytes`` fits, and if not, what to do.

    Pure: no filesystem, no hardware probe. ``available_gb=None`` (RAM could
    not be measured) always means "keep it": never destroy information based
    on a guess. ``params``/``weight_bytes`` sharpen the target-size estimate;
    without them the source is assumed to be a typical Q4_K_M.

    Returns a dict with ``fits`` (True/False/None), ``action``
    (``keep``/``quantize``/``too_large``), ``target_quant``, the size
    accounting and a human ``reason``.
    """
    if model_bytes <= 0:
        raise FitError("model_bytes must be positive")
    model_gb = _gb(model_bytes)
    base: dict[str, Any] = {"model_gb": round(model_gb, 2),
                           "available_gb": None if available_gb is None
                           else round(float(available_gb), 2)}
    if available_gb is None:
        return {**base, "fits": None, "action": "keep", "target_quant": None,
                "reason": "available RAM could not be measured; keeping the "
                          "model as-is"}
    usable = max(0.0, (float(available_gb) - reserve_gb)) * SAFETY
    base.update({"usable_gb": round(usable, 2),
                 "reserve_gb": reserve_gb,
                 "headroom_gb": round(usable - model_gb, 2)})
    if model_gb <= usable:
        return {**base, "fits": True, "action": "keep", "target_quant": None,
                "reason": f"fits: {model_gb:.1f} GB model within "
                          f"{usable:.1f} GB usable"}

    # The source's real bpw, so targets scale from what is on disk rather
    # than from an assumed quant.
    source_bpw = None
    if weight_bytes and params:
        source_bpw = weight_bytes * 8 / params
    if current_quant and current_quant.upper() in QUANT_BPW:
        source_bpw = QUANT_BPW[current_quant.upper()]
    if source_bpw is None:
        source_bpw = QUANT_BPW["Q4_K_M"]

    chosen: str | None = None
    estimate_gb: float | None = None
    for quant in ladder:
        bpw = QUANT_BPW[quant]
        if bpw >= source_bpw:
            continue          # never propose the same or a larger file
        candidate = model_gb * bpw / source_bpw
        if candidate <= usable:
            chosen, estimate_gb = quant, candidate
            break
    if chosen is None:
        smallest = ladder[-1]
        chosen = smallest
        estimate_gb = model_gb * QUANT_BPW[smallest] / source_bpw
        return {**base, "fits": False, "action": "too_large",
                "target_quant": chosen,
                "estimated_gb": round(estimate_gb, 2),
                "reason": f"does not fit, and even {smallest} is estimated at "
                          f"{estimate_gb:.1f} GB > {usable:.1f} GB usable; use a "
                          "smaller model or a machine with more RAM"}
    return {**base, "fits": False, "action": "quantize",
            "target_quant": chosen, "estimated_gb": round(estimate_gb, 2),
            "reason": f"does not fit ({model_gb:.1f} GB > {usable:.1f} GB "
                      f"usable); {chosen} is estimated at {estimate_gb:.1f} GB"}


def inspect_model(path: str | os.PathLike[str]) -> dict[str, Any]:
    """GGUF metadata for a fit decision (header only - weights are not read)."""
    from .gguf_inspect import GgufError, inspect_file
    p = Path(path).expanduser()
    if not p.is_file():
        raise FitError(f"model file not found: {p}")
    try:
        report = inspect_file(p)
    except GgufError as error:
        raise FitError(str(error)) from error
    tensors = report.get("tensors") or {}
    return {
        "path": str(p.resolve()),
        "file_size": int(report.get("file_size") or p.stat().st_size),
        "architecture": (report.get("model") or {}).get("architecture"),
        "params": tensors.get("parameters"),
        "weight_bytes": tensors.get("weight_bytes"),
    }


def plan_for_model(path: str | os.PathLike[str], *,
                   available_gb: float | None = None,
                   current_quant: str | None = None) -> dict[str, Any]:
    """Inspect ``path`` and plan a fit for it (no files are written)."""
    info = inspect_model(path)
    if available_gb is None:
        available_gb = available_ram_gb()
    source_bpw = None
    if info["weight_bytes"] and info["params"]:
        source_bpw = info["weight_bytes"] * 8 / info["params"]
    plan = plan_fit(info["file_size"], available_gb,
                    params=info["params"], weight_bytes=info["weight_bytes"],
                    current_quant=current_quant)
    plan.update({"path": info["path"],
                 "architecture": info["architecture"],
                 "source_bpw": None if source_bpw is None
                 else round(source_bpw, 2),
                 "params_billion": None if not info["params"]
                 else round(info["params"] / 1e9, 2)})
    return plan


def find_quantizer() -> Path | None:
    """llama-quantize next to the runtime binary (or SYNTARA_QUANTIZE_BIN)."""
    env = os.environ.get("SYNTARA_QUANTIZE_BIN", "").strip()
    if env:
        p = Path(env).expanduser()
        return p if p.is_file() else None
    from .runtime.llama_cpp import default_bin_dir
    name = "llama-quantize.exe" if os.name == "nt" else "llama-quantize"
    candidate = default_bin_dir() / name
    return candidate if candidate.is_file() else None


def _is_gguf(path: Path) -> bool:
    try:
        with open(path, "rb") as fh:
            return fh.read(4) == _GGUF_MAGIC
    except OSError:
        return False


def quantize(model_path: str | os.PathLike[str], target_quant: str, *,
             output: str | os.PathLike[str] | None = None,
             max_buffer_mb: int = 256,
             threads: int | None = None,
             force: bool = False,
             runner: Callable[[Sequence[str]], int] | None = None,
             ) -> dict[str, Any]:
    """Requantize ``model_path`` to ``target_quant`` as a NEW file.

    Never modifies the source. The working buffer is bounded
    (``--max-buffer-size``) so the quantizer does not try to hold the whole
    model: that is what makes this usable on a small host. The output is
    verified (GGUF magic, size) and deleted on failure.
    """
    source = Path(model_path).expanduser().resolve()
    if not source.is_file():
        raise FitError(f"model file not found: {source}")
    if not _is_gguf(source):
        raise FitError(f"{source} is not a GGUF file")
    target = target_quant.upper()
    if target not in QUANT_BPW:
        raise FitError(f"unknown quantization {target_quant!r}; known: "
                       + ", ".join(QUANT_BPW))
    if output is None:
        dest = source.with_name(f"{source.stem}-{target}.gguf")
    else:
        dest = Path(output).expanduser().resolve()
    if dest == source:
        raise FitError("refusing to overwrite the source model; pick another "
                       "--out")
    if dest.exists() and not force:
        raise FitError(f"output already exists: {dest} (use --force to "
                       "replace it)")
    quantizer = find_quantizer()
    if quantizer is None:
        raise FitError(
            "llama-quantize was not found next to the runtime; run "
            "tools/fetch_llama_cpp.ps1 (Windows) or set SYNTARA_QUANTIZE_BIN")
    dest.parent.mkdir(parents=True, exist_ok=True)
    # The output is smaller than the source for any down-quant, but the
    # quantizer may need scratch space; keep a GB of slack.
    free = shutil.disk_usage(dest.parent).free
    if free < source.stat().st_size + (1 << 30):
        raise FitError(
            f"not enough disk space in {dest.parent}: need about "
            f"{_gb(source.stat().st_size + (1 << 30)):.1f} GB, "
            f"{_gb(free):.1f} GB free")

    if threads is None:
        from .hardware import physical_cores
        threads = physical_cores() or os.cpu_count() or 4
    argv = [str(quantizer), "--allow-requantize",
            "--max-buffer-size", str(max(16, int(max_buffer_mb))),
            str(source), str(dest), target, str(max(1, int(threads)))]
    if runner is None:
        def runner(cmd: Sequence[str]) -> int:  # noqa: E306 - tiny shim
            proc = subprocess.run(  # noqa: S603 - fixed argv, no shell
                list(cmd), stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                text=True, errors="replace")
            return proc.returncode if proc.returncode is not None else -1
    try:
        code = runner(argv)
    except OSError as error:
        raise FitError(f"could not run the quantizer: {error}") from error
    if code != 0 or not dest.is_file() or not _is_gguf(dest):
        if dest.exists():
            dest.unlink()          # never leave a half-written model behind
        raise FitError(f"quantization failed (exit {code}); the source was "
                       "not touched")
    size = dest.stat().st_size
    if size <= 0:
        dest.unlink()
        raise FitError("the quantizer produced an empty file")
    return {"source": str(source), "output": str(dest), "quant": target,
            "bytes": size, "gb": round(_gb(size), 2),
            "saved_gb": round(_gb(source.stat().st_size - size), 2)}


def main(argv: list[str] | None = None) -> int:  # pragma: no cover - CLI glue
    import argparse
    import json
    parser = argparse.ArgumentParser(
        prog="syntara-fit",
        description="Fit a GGUF model to this machine's RAM.")
    parser.add_argument("--model", required=True)
    parser.add_argument("--quant", default=None)
    parser.add_argument("--yes", action="store_true")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    plan = plan_for_model(args.model, current_quant=args.quant)
    if args.quant:
        plan["target_quant"] = args.quant.upper()
        plan["action"] = "quantize"
    if args.json:
        print(json.dumps(plan, indent=2))
    else:
        print(f"model : {plan['path']}  ({plan['model_gb']:.1f} GB, "
              f"~{plan['source_bpw'] or '?'} bpw)")
        print(f"host  : {plan['available_gb']} GB available RAM -> "
              f"{plan['usable_gb']} GB usable")
        print(f"verdict: {plan['reason']}")
    if plan["action"] != "quantize" or not args.yes:
        return 0
    result = quantize(args.model, plan["target_quant"])
    print(f"wrote {result['output']} ({result['gb']} GB, saved "
          f"{result['saved_gb']} GB)")
    return 0
