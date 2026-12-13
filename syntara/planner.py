"""Diagnostic resource planner: ranked execution plans, no control effects.

Combines a model's real metadata (:mod:`syntara.model_inspect`) with the
machine's real hardware (:mod:`syntara.hardware`) and produces ranked,
deterministic execution plans with explicit assumptions and memory risks
(AGENTS §14/§15). Nothing here loads a model, changes a setting, or claims
a model will run - it says what is likely, why, and what to do next
(AGENTS §92: estimates are labeled estimates).

Sizing convention (same as gguf_inspect): weights x 1.25 headroom is the
RAM floor; KV cache and runtime overhead are flagged as unknowns unless
the config provides enough fields to bound them.
"""
from __future__ import annotations

from typing import Any

from .routing import rank

_OVERHEAD_GB = 0.75          # interpreter + runtime bookkeeping floor
_TRANSFORMERS_OVERHEAD = 1.15  # in-process fallback needs extra headroom
# The C engine (syntara-engine-suite) reserves ~3.7 GB before it can cache a
# single expert -- 1.2 GB runtime plus a 2.5 GB page cache (the same figures
# resource_plan.py charges as runtime_bytes), plus workspace/KV -- so the
# weights alone are not the fit question on a small host. ~3.9 GB rounds that
# reservation up; it is NOT charged to transformers, which loads in-process
# and already pays _TRANSFORMERS_OVERHEAD instead.
_ENGINE_RESERVE_GB = 3.9


def _f(value: Any) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _kv_gb(report: dict[str, Any], estimates: dict[str, Any]) -> float:
    """KV-cache RAM in GB when an inspect estimate actually provides one.

    No producer emits a KV estimate today, so an absent term is 0.0 here and
    the 70% "yes" threshold in _plan_for supplies the headroom for the KV
    that must exist but was not measured -- rather than inventing a formula
    from a partial config and presenting it as a measurement.
    """
    for source in (estimates, report):
        if not isinstance(source, dict):
            continue
        for key in ("kv_gb", "kv_cache_gb", "kv_ram_gb"):
            value = _f(source.get(key))
            if value is not None and value >= 0:
                return value
        for key in ("kv_bytes", "kv_cache_bytes"):
            value = _f(source.get(key))
            if value is not None and value >= 0:
                return value / (1024 ** 3)
    return 0.0


def _extra_overhead_gb(candidate_id: str, kv_gb: float) -> float:
    """Per-candidate RAM on top of the weights estimate: bookkeeping floor,
    the engine reserve for the C engine suite only, plus any known KV."""
    extra = _OVERHEAD_GB
    if candidate_id == "transformers":
        extra *= _TRANSFORMERS_OVERHEAD
    elif candidate_id == "syntara-engine-suite":
        extra += _ENGINE_RESERVE_GB
    return extra + kv_gb


def _risks(est_ram_gb: float | None, free_ram_gb: float | None,
           decision: dict[str, Any], report: dict[str, Any]) -> list[dict[str, Any]]:
    risks: list[dict[str, Any]] = []
    if decision.get("selected") is None:
        risks.append({
            "id": "runtime",
            "level": "high",
            "message": f"no runtime can run this model yet: "
                       f"{decision.get('error') or 'unknown reason'}",
        })
    # Judge the margin against the selected runtime's real need (engine
    # reserve + known KV included), not the bare weights, so a risk list
    # cannot call a load "low risk" that the plan below calls "no".
    effective_overhead = _extra_overhead_gb(
        str(decision.get("selected") or ""),
        _kv_gb(report, report.get("estimates") or {}))
    if est_ram_gb is not None and free_ram_gb is not None:
        if est_ram_gb > free_ram_gb:
            risks.append({
                "id": "memory",
                "level": "high",
                "message": (f"weights alone need about {est_ram_gb:.1f} GB "
                            f"but only {free_ram_gb:.1f} GB RAM is free; a "
                            "smaller quantization is required"),
            })
        elif est_ram_gb + effective_overhead > free_ram_gb:
            risks.append({
                "id": "memory",
                "level": "medium",
                "message": (f"{est_ram_gb:.1f} GB weights plus runtime "
                            f"overhead may not fit in {free_ram_gb:.1f} GB "
                            "free RAM; expect swapping or a load failure"),
            })
        elif est_ram_gb > 0.7 * free_ram_gb:
            risks.append({
                "id": "memory",
                "level": "low",
                "message": (f"the model wants {est_ram_gb:.1f} GB of "
                            f"{free_ram_gb:.1f} GB free RAM; other heavy "
                            "applications may interfere"),
            })
    if report.get("data_complete") is False:
        risks.append({
            "id": "integrity",
            "level": "high",
            "message": "the checkpoint is incomplete (missing shards); "
                       "finish or re-fetch it before loading",
        })
    for warning in (report.get("warnings") or [])[:4]:
        risks.append({"id": "metadata", "level": "low", "message": warning})
    return risks


def _plan_for(candidate: dict[str, Any], report: dict[str, Any],
              hardware: dict[str, Any], est_ram_gb: float | None,
              context: int) -> dict[str, Any]:
    """One ranked execution plan for one runtime candidate."""
    ram = hardware.get("ram") or {}
    free_ram_gb = _f(ram.get("available_gb"))
    gpus = hardware.get("gpus") or []
    vram_gb = max((g for g in (_f(g.get("vram_gb")) for g in gpus)
                   if g is not None), default=None)
    candidate_id = candidate["id"]
    kv_gb = _kv_gb(report, report.get("estimates") or {})
    need_gb = (est_ram_gb + _extra_overhead_gb(candidate_id, kv_gb)
               if est_ram_gb is not None else None)

    # Three-way verdict: "yes" is reserved for a comfortable fit. Merely
    # squeezing under free RAM is "unknown", because KV/workspace estimates
    # and other applications can still push the load over the edge -- on a
    # 4 GB host that margin is the whole ballgame, and a confident "yes"
    # there sent models to a load failure (see _ENGINE_RESERVE_GB).
    fits: str = "unknown"
    if need_gb is not None and free_ram_gb is not None:
        if need_gb <= 0.7 * free_ram_gb:
            fits = "yes"
        elif need_gb <= free_ram_gb:
            fits = "unknown"
        else:
            fits = "no"

    if candidate_id == "llama.cpp":
        residency = "llama.cpp managed (GPU if its build has one, else CPU)"
        quantization = report.get("quantization") or "GGUF (as stored)"
    elif candidate_id == "syntara-engine-suite":
        residency = ("hybrid/managed by the engine (CUDA/Vulkan when the "
                     "engine was built for it, CPU otherwise)")
        quantization = report.get("quantization") or (
            "engine format; run `syntara convert` if this is a raw "
            "checkpoint")
    elif candidate_id == "transformers":
        if fits == "yes" and vram_gb is not None and need_gb is not None \
                and need_gb <= vram_gb:
            residency = "GPU (fits in detected VRAM)"
        else:
            residency = "CPU (GPU either absent or too small)"
        quantization = report.get("quantization") or "as stored (fp32/bf16)"
    elif candidate_id == "diffusers":
        residency = "GPU if present, else CPU (slow)"
        quantization = report.get("quantization") or "pipeline default"
    else:
        residency = "unknown"
        quantization = report.get("quantization") or "unknown"

    reasons = []
    if candidate.get("primary"):
        reasons.append("primary runtime for this artifact kind")
    if candidate.get("detail"):
        reasons.append(str(candidate["detail"]))
    if fits == "no":
        reasons.append("does not fit free RAM as estimated")
    elif fits == "yes":
        reasons.append("fits free RAM as estimated")
    elif need_gb is not None and free_ram_gb is not None:
        reasons.append(
            "fit uncertain: estimated need is within free RAM but above "
            "the 70% comfort threshold; KV/workspace and other "
            "applications may push it over")
    else:
        reasons.append("fit unknown: RAM could not be measured")

    return {
        "runtime": candidate_id,
        "label": candidate.get("label"),
        "available": bool(candidate.get("available")),
        "unavailable_reason": candidate.get("reason") or None,
        "residency": residency,
        "quantization": quantization,
        "context": context,
        "est_ram_gb": round(need_gb, 2) if need_gb is not None else None,
        "fits_free_ram": fits,
        "reasons": reasons,
    }


def plan(report: dict[str, Any],
         hardware: dict[str, Any],
         *, context: int | None = None) -> dict[str, Any]:
    """Rank execution plans for an inspect report on this hardware.

    Returns model facts, ranked ``plans``, memory ``risks``, explicit
    ``assumptions`` and the ``recommended`` plan (first that fits, else
    first available). Deterministic for identical inputs.
    """
    config = report.get("config") or {}
    estimates = report.get("estimates") or {}
    est_ram_gb = _f(estimates.get("ram_gb_min"))
    model_ctx = _f(config.get("context_length")) or _f(
        config.get("max_position_embeddings"))
    chosen_ctx = int(context or min(4096, int(model_ctx) if model_ctx else 4096))

    decision = rank(report)
    ram = hardware.get("ram") or {}
    free_ram_gb = _f(ram.get("available_gb"))

    plans = [_plan_for(candidate, report, hardware, est_ram_gb, chosen_ctx)
             for candidate in decision.get("candidates", [])]

    # Rank: available first, then fits (yes > unknown > no), input order.
    fits_rank = {"yes": 0, "unknown": 1, "no": 2}
    ordered = sorted(range(len(plans)),
                     key=lambda i: (not plans[i]["available"],
                                    fits_rank.get(plans[i]["fits_free_ram"], 1),
                                    i))
    plans = [plans[i] for i in ordered]
    for rank_no, entry in enumerate(plans, start=1):
        entry["rank"] = rank_no

    recommended = next((p for p in plans if p["available"]
                        and p["fits_free_ram"] != "no"), None)
    if recommended is None:
        recommended = next((p for p in plans if p["available"]), None)

    risks = _risks(est_ram_gb, free_ram_gb, decision, report)
    assumptions = [
        "RAM floor = weights x 1.25 (gguf_inspect convention); KV cache "
        "and backend overhead are extra unless noted",
        f"engine-suite plans add a ~{_ENGINE_RESERVE_GB} GB reserve (the C "
        "engine's runtime + page cache, held before expert caching) and a "
        "KV term when one is estimated; 'yes' requires estimated need "
        "<= 70% of free RAM, a merely-fitting plan is 'unknown'",
        "GPU fit uses detected VRAM only; integrated GPUs share system RAM",
        "plans are advisory: the runtime itself still validates the model "
        "at load time",
    ]
    storage = hardware.get("storage") or {}
    free_disk = _f(storage.get("free_gb"))
    if (est_ram_gb is not None and free_disk is not None
            and report.get("kind") != "gguf-file"):
        weight_gb = _f(estimates.get("weight_mb"))
        if weight_gb is not None:
            weight_gb /= 1024.0
            if weight_gb is not None and weight_gb > free_disk:
                risks.append({
                    "id": "disk",
                    "level": "high",
                    "message": (f"weights (~{weight_gb:.1f} GB) exceed free "
                                f"disk ({free_disk:.1f} GB) at "
                                f"{storage.get('path')}"),
                })

    suggestions: list[str] = []
    if any(r["id"] == "memory" and r["level"] == "high" for r in risks):
        suggestions.append(
            "use a smaller quantization (for example a 4-bit GGUF of this "
            "model) or free RAM before loading")
    if recommended and recommended["runtime"] == "syntara-engine-suite" \
            and report.get("kind") == "hf-checkpoint":
        suggestions.append(
            "this is a raw checkpoint: if the engine rejects its weights at "
            "load time, prepare it with `syntara convert --repo <dir> "
            "--outdir <fresh-dir>` (or `syntara prepare` for the guided "
            "pipeline)")
    if decision.get("selected") is None and decision.get("error"):
        suggestions.append(str(decision["error"]))

    return {
        "model": {
            "path": report.get("path"),
            "kind": report.get("kind"),
            "architecture": report.get("architecture"),
            "model_type": report.get("model_type"),
            "modalities": report.get("modalities"),
            "estimates": estimates,
            "context": chosen_ctx,
        },
        "hardware": {
            "cpu": (hardware.get("cpu") or {}).get("arch"),
            "cores": (hardware.get("cpu") or {}).get("cores_logical"),
            "ram_free_gb": free_ram_gb,
            "ram_total_gb": (ram.get("total_gb")),
            "gpus": hardware.get("gpus") or [],
            "unknowns": hardware.get("unknowns") or [],
        },
        "plans": plans,
        "recommended": recommended,
        "risks": risks,
        "suggestions": suggestions,
        "assumptions": assumptions,
        "decision": {"selected": decision.get("selected"),
                     "error": decision.get("error")},
    }
