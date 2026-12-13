"""llama.cpp-compatible GGUF runtime adapter.

Spawns the pinned llama.cpp server binary on loopback with a per-run API key,
waits for its health endpoint, and translates OpenAI-style chat requests to
it. Nothing outside this module knows the binary, its flags or its wire
format (AGENTS §12); the binary is installed separately by
``tools/fetch_llama_cpp.ps1`` (pinned URL + SHA-256) or pointed at with
``SYNTARA_LLAMA_BIN``.

Why a subprocess backend instead of in-process: it matches ARCHITECTURE.md's
backend router (llama.cpp-compatible slot), keeps our package stdlib-only,
and inherits a production GGUF runtime instead of a re-implementation.
"""
from __future__ import annotations

import json
import os
import secrets
import subprocess
import sys
import threading
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Iterator

from .base import GenerationCancelled, RuntimeNotAvailable, RuntimeError
from .process import ManagedProcess, free_port, wait_until_healthy

from ..hardware import physical_cores

# Pinned release the installer script fetches; capabilities() reports it.
PINNED_RELEASE = "b11321"
BIN_NAME = "llama-server.exe" if sys.platform == "win32" else "llama-server"
_ENV_BIN = "SYNTARA_LLAMA_BIN"

# Request-body keys the engine gateway uses that llama.cpp does not know.
_DROP_KEYS = ("enable_thinking", "cache_slot")
_RENAME_KEYS = {"max_completion_tokens": "max_tokens"}

# Startup stderr markers that mean "not enough memory" rather than "broken
# model" - the OOM ladder retries a smaller context only for these.
OOM_MARKERS = ("out of memory", "outofmemory", "bad_alloc", "bad alloc",
               "failed to allocate", "cannot allocate", "not enough memory",
               "std::bad_alloc")


def looks_like_oom(text: str) -> bool:
    lowered = (text or "").lower()
    return any(marker in lowered for marker in OOM_MARKERS)


def oom_context_ladder(context: int, *, max_attempts: int = 4) -> list[int]:
    """Context sizes to try after an OOM: current, halved, down to 512.

    Bounded so a hopeless startup fails in seconds, not minutes; the caller
    reports the lowest size actually tried (AGENTS §28).
    """
    rungs = [int(context)]
    while len(rungs) < max_attempts and rungs[-1] > 512:
        rungs.append(max(512, rungs[-1] // 2))
    return rungs


def default_bin_dir() -> Path:
    return Path(__file__).resolve().parent / "bin"


def discover_binary() -> Path | None:
    """Locate the backend binary: env override, then the installed bin dir."""
    override = os.environ.get(_ENV_BIN)
    if override:
        p = Path(override).expanduser()
        if p.is_file():
            return p
        return None
    candidate = default_bin_dir() / BIN_NAME
    return candidate if candidate.is_file() else None


def _translate(body: dict[str, Any]) -> dict[str, Any]:
    """Map the local API request body onto llama.cpp's accepted schema."""
    out = {k: v for k, v in body.items() if k not in _DROP_KEYS}
    thinking = body.get("enable_thinking")
    if isinstance(thinking, bool):
        # Qwen3/3.5 templates read enable_thinking from chat_template_kwargs.
        # Dropping the flag (as this used to) left thinking ON, so on a
        # reasoning model a small output budget was spent entirely on
        # reasoning_content and the answer came back empty.
        kwargs = dict(out.get("chat_template_kwargs") or {})
        kwargs.setdefault("enable_thinking", thinking)
        out["chat_template_kwargs"] = kwargs
    for old, new in _RENAME_KEYS.items():
        if old in out:
            out[new] = out.pop(old)
    out.setdefault("model", "syntara")
    return out


def _file_size_gb(path: str) -> float | None:
    """Size of a file in GiB, or None when it cannot be read."""
    try:
        return os.path.getsize(path) / (1024 ** 3)
    except OSError:
        return None


class LlamaCppRuntime:
    """Runtime adapter that drives one llama.cpp server process per model."""

    def __init__(self, model_path: str | os.PathLike[str], *,
                 binary: str | os.PathLike[str] | None = None,
                 context: int = 4096,
                 threads: int | None = None,
                 startup_timeout: float = 120.0) -> None:
        self.model_path = str(model_path)
        # build_runtime passes context=None through; fall back to the
        # same default the constructor documents.
        self.context = int(context) if context else 4096
        self.threads = threads
        self.startup_timeout = float(startup_timeout)
        self._binary = Path(binary).expanduser() if binary else discover_binary()
        self._proc: ManagedProcess | None = None
        self._port: int | None = None
        self._api_key = secrets.token_urlsafe(24)
        self._lock = threading.Lock()  # one generation at a time per backend
        self._version: str | None = None
        # Cancellation: in-flight backend responses are closed by cancel()
        # (a separate lock - cancel must never wait on the generation lock).
        self._active_lock = threading.Lock()
        self._active: set[Any] = set()
        self._cancelled = False
        # OOM ladder bookkeeping, surfaced through health().
        self.oom_attempts: list[int] = []
        # Cached llama-server --help text (see _supported_flags).
        self._help: str | None = None

    # ------------------------------------------------------------- lifecycle

    @property
    def loaded(self) -> bool:
        return self._proc is not None and self._proc.alive

    def _model_gb(self) -> float | None:
        return _file_size_gb(self.model_path)

    def _available_gb(self) -> float | None:
        try:
            from ..hardware import probe
            available = (probe().get("ram") or {}).get("available_gb")
        except Exception:  # noqa: BLE001 - a probe failure must not block a load
            return None
        return float(available) if available is not None else None

    def _repack_fits(self) -> bool:
        """Whether llama.cpp may keep its repacked weight copy in RAM.

        Repacking is a speed optimization that allocates a second,
        CPU-friendly copy of most weights. On a host where the model barely
        fits, that copy is the difference between running and a fatal OOM
        (an 18 GB Q4 27B on a 15 GB machine asked for 9.6 GB more before it
        had even loaded); --no-repack keeps the mmap layout instead.
        """
        model_gb = self._model_gb()
        available = self._available_gb()
        if model_gb is None or available is None:
            return True
        # Repack costs roughly another half of the weights; keep 2 GB for
        # the OS, KV cache and compute buffers.
        return model_gb * 1.55 + 2.0 <= available

    def _supported_flags(self) -> str:
        """The running binary's --help text (cached; '' when unreadable).

        Optional flags are added only when the binary lists them:
        SYNTARA_LLAMA_BIN may point at an older llama-server, and an
        unknown flag makes it exit instead of ignoring it.
        """
        if self._help is None:
            self._help = ""
            if self._binary is not None:
                try:
                    out = subprocess.run(  # noqa: S603 - trusted argv
                        [str(self._binary), "--help"], capture_output=True,
                        text=True, timeout=15, **_no_window_kwargs())
                    self._help = (out.stdout or "") + (out.stderr or "")
                except (OSError, subprocess.SubprocessError):
                    pass
        return self._help

    def _server_argv(self, ctx: int) -> list[str]:
        """Backend argv for one load attempt at context ``ctx``."""
        argv = [
            str(self._binary),
            "-m", self.model_path,
            "--host", "127.0.0.1",
            "--port", str(self._port),
            "-c", str(ctx),
            "--api-key", self._api_key,
            "--no-ui",
        ]
        if self.threads:
            # Explicit only: measured on a Ryzen 5700U, llama.cpp at the
            # logical count beat 8 physical threads by ~1.5x for both prefill
            # and decode, so the server's own default is left alone.
            argv += ["-t", str(self.threads), "-tb", str(self.threads)]
        # The gateway serializes generations behind one lock, so a single KV
        # slot is all this backend can use; auto-slot mode also switches on
        # unified KV and multiplies the context pool.
        argv += ["-np", "1"]
        help_text = self._supported_flags()
        tight = not self._repack_fits()
        if tight:
            argv.append("--no-repack")
        if ctx >= 8192:
            # q8_0 KV is near-lossless and halves the attention cache; at long
            # agent contexts it is also faster (less KV traffic per token).
            # Not on "tight RAM": the model's head width decides whether q8_0
            # is even legal (a 16-wide head cannot hold 32-value blocks), and
            # that is only worth trading when the context is actually long.
            if not help_text or "--cache-type-k" in help_text:
                argv += ["--cache-type-k", "q8_0",
                         "--cache-type-v", "q8_0"]
        if "--cache-ram" in help_text:
            # b11321 defaults the saved-prompt pool to 8 GiB. Cap it on small
            # hosts, but never to 0: agent turns reuse the whole prefix and a
            # disabled prompt cache turns every turn into a full re-prefill.
            argv += ["--cache-ram", "1024"]
        return argv

    def load(self) -> None:
        if self.loaded:
            return
        if self._binary is None:
            raise RuntimeNotAvailable(
                "the GGUF runtime binary is not installed; run "
                "tools/fetch_llama_cpp.ps1 (Windows) to fetch the pinned "
                f"release, or set {_ENV_BIN} to an existing llama-server "
                "binary")
        if not os.path.isfile(self.model_path):
            raise RuntimeError(
                f"model file not found: {self.model_path}")
        with open(self.model_path, "rb") as fh:
            if fh.read(4) != b"GGUF":
                raise RuntimeError(
                    f"{self.model_path} is not a GGUF file; run "
                    f"`syntara inspect {self.model_path}` for details")

        ladder = oom_context_ladder(self.context)
        for attempt, ctx in enumerate(ladder):
            self.context = ctx
            self._port = free_port()
            argv = self._server_argv(ctx)

            proc = ManagedProcess(argv)
            proc.spawn()
            proc.attach_stderr_drain()
            self._proc = proc
            healthy = wait_until_healthy(
                f"http://127.0.0.1:{self._port}/health",
                process=proc, timeout=self.startup_timeout,
                headers={"Authorization": f"Bearer {self._api_key}"})
            if healthy:
                return
            tail = self._stderr_tail()
            oom = looks_like_oom(tail)
            self.unload()  # never leave a half-started backend behind
            if oom and attempt + 1 < len(ladder):
                # Out of memory: retry with half the context (the OOM ladder).
                self.oom_attempts.append(ctx)
                continue
            if oom:
                tried = " -> ".join(str(c) for c in
                                    [*self.oom_attempts, self.context])
                raise RuntimeError(
                    "the backend ran out of memory even at a reduced context "
                    f"({tried}); close other applications or use a smaller "
                    "model/quantization", detail=tail)
            if "model loading error" in tail or "failed to load model" in tail:
                raise RuntimeError(
                    f"the runtime could not load {os.path.basename(self.model_path)}; "
                    "run `syntara inspect` on the file to see format/compatibility "
                    "findings", detail=tail)
            raise RuntimeError(
                "the GGUF runtime did not become ready in time; retry, or "
                "raise the timeout for a very large model",
                detail=tail)

    def unload(self) -> None:
        proc, self._proc = self._proc, None
        port, self._port = self._port, None
        if proc is not None:
            proc.terminate()
        # `port` kept for symmetry/debug; nothing to close here.

    def _stderr_tail(self) -> str:
        if self._proc is None:
            return ""
        return self._proc.read_stderr_tail()[-4000:]

    def capabilities(self) -> dict[str, Any]:
        return {
            "backend": "llama.cpp",
            "binary": str(self._binary) if self._binary else None,
            "available": self._binary is not None,
            "pinned_release": PINNED_RELEASE,
            "version": self.version(),
            "formats": ["gguf"],
            "streaming": True,
            "process_model": "one backend process per loaded model",
            "threading": self.threads or "backend default",
        }

    def version(self) -> str:
        if self._version or self._binary is None:
            return self._version or "unavailable"
        try:
            out = subprocess.run(  # noqa: S603 - trusted argv
                [str(self._binary), "--version"],
                capture_output=True, text=True, timeout=15,
                **_no_window_kwargs())
            line = (out.stdout or out.stderr or "").strip().splitlines()
            self._version = line[0] if line else "unknown"
        except (OSError, subprocess.SubprocessError):
            self._version = "unknown"
        return self._version

    def health(self) -> dict[str, Any]:
        info: dict[str, Any] = {
            "backend": "llama.cpp",
            "loaded": self.loaded,
            "model": os.path.basename(self.model_path) if self.model_path else None,
            "context": self.context,
        }
        if self.oom_attempts:
            info["oom_context_attempts"] = list(self.oom_attempts)
        if self._proc is not None and not self._proc.alive:
            info["exited"] = self._proc.returncode
            info["error_tail"] = self._proc.read_stderr_tail()[-800:]
        return info

    # ----------------------------------------------------------------- chat

    def _headers(self) -> dict[str, str]:
        return {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {self._api_key}",
        }

    def _require_ready(self) -> int:
        if not self.loaded or self._port is None:
            raise RuntimeError("no model is loaded in the runtime")
        return self._port

    def cancel(self) -> None:
        """Abort in-flight request(s) by closing their backend connection.

        llama.cpp stops generating when the client disconnects; a cancelled
        generation raises GenerationCancelled so callers can report a
        cancellation instead of a backend error (AGENTS §28).
        """
        with self._active_lock:
            self._cancelled = True
            actives = list(self._active)
        for resp in actives:
            try:
                resp.close()
            except OSError:
                pass

    def _release(self, resp: Any) -> None:
        with self._active_lock:
            self._active.discard(resp)
        try:
            resp.close()
        except OSError:
            pass

    def _post(self, path: str, payload: dict[str, Any], *,
              timeout: float) -> urllib.response.addinfourl:
        port = self._require_ready()
        url = f"http://127.0.0.1:{port}{path}"
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(url, data=data, headers=self._headers(),
                                     method="POST")
        with self._active_lock:
            if self._cancelled:
                raise GenerationCancelled()
        try:
            resp = urllib.request.urlopen(req, timeout=timeout)  # noqa: S310 - loopback
        except urllib.error.HTTPError as exc:
            detail = ""
            try:
                detail = exc.read().decode("utf-8", errors="replace")[:1000]
            except OSError:
                pass
            raise RuntimeError(
                f"the backend rejected the request (HTTP {exc.code})",
                detail=detail) from exc
        except OSError as exc:
            if self._cancelled:
                raise GenerationCancelled() from exc
            raise RuntimeError(
                "the backend connection failed; the model may have crashed - "
                "check `syntara health` and retry", detail=str(exc)) from exc
        with self._active_lock:
            if self._cancelled:
                resp.close()
                raise GenerationCancelled()
            self._active.add(resp)
        return resp

    def chat(self, body: dict[str, Any]) -> dict[str, Any]:
        payload = _translate(body)
        payload["stream"] = False
        with self._lock:
            self._cancelled = False  # a cancel only applies to its generation
            resp = self._post("/v1/chat/completions", payload, timeout=600.0)
            try:
                raw = resp.read(_MAX_BODY_BYTES + 1)
                if len(raw) > _MAX_BODY_BYTES:
                    raise RuntimeError(
                        "the backend response exceeded the "
                        f"{_MAX_BODY_BYTES // (1024 * 1024)} MiB cap; lower "
                        "max_tokens or use streaming",
                        detail=f"read at least {len(raw)} bytes")
            except OSError as exc:
                if self._cancelled:
                    raise GenerationCancelled() from exc
                raise RuntimeError(
                    "the backend connection broke mid-response; retry the "
                    "request", detail=str(exc)) from exc
            finally:
                self._release(resp)
        try:
            return json.loads(raw)
        except json.JSONDecodeError as exc:
            raise RuntimeError("the backend returned a non-JSON response",
                               detail=raw[:500].decode("utf-8", "replace")) from exc

    def stream(self, body: dict[str, Any]) -> Iterator[bytes]:
        payload = _translate(body)
        payload["stream"] = True
        payload.setdefault("stream_options", {"include_usage": True})
        with self._lock:
            self._cancelled = False
            resp = self._post("/v1/chat/completions", payload, timeout=600.0)
            try:
                yield from _iter_sse_frames(resp)
            except OSError as exc:
                if self._cancelled:
                    raise GenerationCancelled() from exc
                raise RuntimeError(
                    "the stream to the backend broke mid-generation; retry "
                    "the request", detail=str(exc)) from exc
            finally:
                self._release(resp)


# A backend that ignores max_tokens (or a runaway generation) must not be able
# to allocate without bound on the gateway host: 256 MiB is far beyond any
# legitimate non-streaming answer, and a single SSE frame past 8 MiB means the
# stream is not SSE at all (see _iter_sse_frames).
_MAX_BODY_BYTES = 256 * 1024 * 1024
_MAX_FRAME_BYTES = 8 * 1024 * 1024


def _iter_sse_frames(resp: Any) -> Iterator[bytes]:
    """Yield complete ``data: ...\\n\\n`` frames from an SSE response."""
    buffer = b""
    while True:
        chunk = resp.read(65536)
        if not chunk:
            break
        buffer += chunk
        while True:
            idx = buffer.find(b"\n\n")
            if idx < 0:
                break
            frame, buffer = buffer[:idx + 2], buffer[idx + 2:]
            yield frame
        # Complete frames are drained above, so what is left is one partial
        # frame: past the cap it can never become a frame, and growing the
        # buffer would be an unbounded allocation on a small host.
        if len(buffer) > _MAX_FRAME_BYTES:
            raise RuntimeError(
                "the backend stream is not SSE: no frame boundary in "
                f"{_MAX_FRAME_BYTES // (1024 * 1024)} MiB of data",
                detail=buffer[:200].decode("utf-8", "replace"))
    if buffer.strip():
        if not buffer.endswith(b"\n"):
            buffer += b"\n"
        yield buffer


def _no_window_kwargs() -> dict:
    if sys.platform == "win32":
        return {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)}
    return {}
