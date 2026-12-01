"""Multimodal P&ID diagram parser grounded strictly to uploaded telemetry CSV headers."""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import os
import tempfile
from pathlib import Path
from typing import Any

import pandas as pd
from pydantic import ValidationError

from backend.config import settings
from backend.ingestion.factory_loader import CsvValidationError, LoadedFactory, import_custom_factory
from backend.llm.meta_client import CompletionCallable, chat_completion_json
from backend.models.schemas import AssetBounds, AssetSpec, FactoryManifest, PidImportResponse, TokenUsageRecord

logger = logging.getLogger(__name__)

_ALLOWED_IMAGE_MIMES = {"image/png", "image/jpeg", "image/jpg", "image/webp"}
_PID_SCHEMA = {
    "type": "object",
    "properties": {
        "assets": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "csv_column": {"type": "string"},
                    "label": {"type": "string"},
                    "asset_type": {"type": "string"},
                    "domain_type": {
                        "type": "string",
                        "enum": [
                            "SOFTWARE_PLC_CONTROL",
                            "HARDWARE_MAINTENANCE",
                            "PROCESS_OPTIMIZATION",
                            "OBSERVABLE_ONLY",
                        ],
                    },
                    "stage": {"type": "string", "enum": ["start", "middle", "end", "output"]},
                    "unit": {"type": "string"},
                },
                "required": ["csv_column"],
            },
        },
        "pipes": {
            "type": "array",
            "items": {"type": "array", "items": {"type": "string"}},
        },
        "column_mapping_confidence": {"type": "object"},
    },
    "required": ["assets", "pipes"],
}


def compute_pid_cache_key(image_bytes: bytes, csv_columns: list[str]) -> str:
    """Hash both diagram bytes and sorted CSV headers so swapped CSVs never reuse stale mappings."""
    h = hashlib.sha256()
    h.update(image_bytes)
    h.update(b"|")
    h.update("|".join(sorted(csv_columns)).encode("utf-8"))
    return h.hexdigest()


def _validate_image_mime(content_type: str | None, filename: str | None) -> str:
    ct = (content_type or "").split(";")[0].strip().lower()
    if ct in _ALLOWED_IMAGE_MIMES:
        return "image/jpeg" if ct == "image/jpg" else ct
    ext = Path(filename or "").suffix.lower()
    if ct in ("", "application/octet-stream") and ext in (".png", ".jpg", ".jpeg", ".webp"):
        return "image/jpeg" if ext in (".jpg", ".jpeg") else f"image/{ext.lstrip('.')}"
    raise CsvValidationError("pid_image must be PNG, JPG, or WebP.")


def _bounds_from_stats(col_stats: dict[str, float]) -> tuple[AssetBounds, float]:
    lo = float(col_stats.get("min", 0.0))
    hi = float(col_stats.get("max", 1.0))
    nom = float(col_stats.get("median", 0.5 * (lo + hi)))
    if hi > lo:
        span = hi - lo
        b_min = round(lo - 0.15 * span, 4)
        b_max = round(hi + 0.15 * span, 4)
        danger_above = round(hi - 0.05 * span if (hi - 0.05 * span) > nom else hi + 0.05 * span, 4)
    else:
        pad = max(abs(nom) * 0.1, 0.5)
        b_min = round(nom - pad, 4)
        b_max = round(nom + pad, 4)
        danger_above = round(nom + 0.8 * pad, 4)
    return AssetBounds(min=b_min, max=b_max, danger_above=danger_above), round(nom, 4)


def _merge_vision_manifest(
    raw: dict[str, Any],
    baseline: FactoryManifest,
    csv_columns: set[str],
    stats: dict[str, dict[str, float]],
) -> tuple[FactoryManifest, dict[str, float]]:
    assets_raw = raw.get("assets")
    if not isinstance(assets_raw, list) or len(assets_raw) < 2:
        raise ValueError("Vision output must return at least 2 assets.")

    base_by_col = {a.csv_column: a for a in baseline.assets}
    merged_assets: list[AssetSpec] = []
    confidence: dict[str, float] = {}
    raw_conf = raw.get("column_mapping_confidence") if isinstance(raw.get("column_mapping_confidence"), dict) else {}

    for item in assets_raw:
        if not isinstance(item, dict):
            raise ValueError("Invalid asset entry from vision model.")
        col = str(item.get("csv_column", "")).strip()
        if col not in csv_columns:
            raise ValueError(f"Vision hallucinated unknown csv_column '{col}'.")
        tmpl = base_by_col.get(col)
        if tmpl is not None:
            bounds = tmpl.bounds
            nominal_val = tmpl.nominal_value
        else:
            bounds, nominal_val = _bounds_from_stats(stats.get(col, {}))

        merged_assets.append(
            AssetSpec(
                id=col,
                label=str(item.get("label") or (tmpl.label if tmpl else col)),
                csv_column=col,
                asset_type=str(item.get("asset_type") or (tmpl.asset_type if tmpl else "sensor")),
                domain_type=item.get("domain_type") or (tmpl.domain_type if tmpl else "OBSERVABLE_ONLY"),
                stage=str(item.get("stage") or (tmpl.stage if tmpl else "middle")),
                unit=str(item.get("unit") or (tmpl.unit if tmpl else "")),
                bounds=bounds,
                nominal_value=nominal_val,
                position_3d=tmpl.position_3d if tmpl else (0.0, 0.0, 0.0),
            )
        )
        confidence[col] = round(float(raw_conf.get(col, 0.9)), 3)

    valid_ids = {a.id for a in merged_assets}
    if baseline.target_metric not in valid_ids:
        target_base = base_by_col[baseline.target_metric]
        merged_assets.append(target_base)
        valid_ids.add(target_base.id)

    pipes: list[tuple[str, str]] = []
    for edge in raw.get("pipes", []):
        if isinstance(edge, (list, tuple)) and len(edge) >= 2:
            src, dst = str(edge[0]).strip(), str(edge[1]).strip()
        elif isinstance(edge, dict):
            src = str(edge.get("source") or edge.get("from") or edge.get("src") or "").strip()
            dst = str(edge.get("target") or edge.get("to") or edge.get("dst") or "").strip()
        else:
            continue
        if src in valid_ids and dst in valid_ids and src != dst and (src, dst) not in pipes:
            pipes.append((src, dst))

    manifest = FactoryManifest(
        factory_id=baseline.factory_id,
        factory_name=baseline.factory_name,
        description="Multimodal P&ID + CSV grounded factory manifest.",
        target_metric=baseline.target_metric,
        yield_metric=baseline.yield_metric if baseline.yield_metric in valid_ids else None,
        sampling_interval_sec=baseline.sampling_interval_sec,
        assets=merged_assets,
        pipes=pipes,
        is_auto_inferred=True,
    )
    return manifest, confidence


def _build_pid_response(
    loaded: LoadedFactory,
    confidence: dict[str, float],
    vision_model: str,
    *,
    cache_hit: bool,
    fallback_used: bool,
    token_usage: TokenUsageRecord | None,
) -> PidImportResponse:
    return PidImportResponse(
        session_id="",
        committed=False,
        factory_id=loaded.manifest.factory_id,
        draft_manifest=loaded.manifest,
        total_ticks=len(loaded.df),
        sop_chunks_indexed=0,
        extracted_pipes=loaded.manifest.pipes,
        column_mapping_confidence=confidence,
        vision_model_used=vision_model,
        cache_hit=cache_hit,
        fallback_used=fallback_used,
        token_usage=token_usage,
        assumptions=loaded.assumptions,
    )


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    tmp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=path.parent,
            prefix=".pid_cache_",
            suffix=".tmp",
            delete=False,
        ) as fh:
            tmp_path = fh.name
            json.dump(payload, fh, indent=2)
        os.replace(tmp_path, path)
    except OSError as exc:
        logger.warning("Failed to write P&ID cache atomically (%s): %s", path, exc)
        if tmp_path and os.path.exists(tmp_path):
            os.unlink(tmp_path)


def import_pid_factory(
    image_bytes: bytes,
    content_type: str | None,
    csv_bytes: bytes,
    factory_name: str,
    filename: str | None = None,
    completion_fn: CompletionCallable | None = None,
    cache_dir: Path | None = None,
) -> tuple[PidImportResponse, LoadedFactory]:
    """Parse an uploaded P&ID image grounded on exact numeric CSV headers, with cache and offline fallback."""
    mime = _validate_image_mime(content_type, filename)
    loaded = import_custom_factory(csv_bytes, factory_name=factory_name)
    csv_cols = [
        c
        for c in loaded.df.columns
        if c != loaded.timestamp_col and pd.api.types.is_numeric_dtype(loaded.df[c])
    ]
    csv_col_set = set(csv_cols)

    stats = {
        col: {
            "min": round(float(loaded.df[col].min()), 4),
            "max": round(float(loaded.df[col].max()), 4),
            "median": round(float(loaded.df[col].median()), 4),
        }
        for col in csv_cols[:64]
    }

    cdir = cache_dir or settings.pid_cache_dir
    cdir.mkdir(parents=True, exist_ok=True)
    cache_key = compute_pid_cache_key(image_bytes, csv_cols)
    cache_file = cdir / f"{cache_key}.json"

    if cache_file.exists():
        try:
            cached = json.loads(cache_file.read_text(encoding="utf-8"))
            cached_raw = dict(cached.get("draft_manifest") or {})
            cached_raw["column_mapping_confidence"] = cached.get("column_mapping_confidence") or {}
            manifest, conf_out = _merge_vision_manifest(cached_raw, loaded.manifest, csv_col_set, stats)
            loaded.manifest = manifest
            return (
                _build_pid_response(
                    loaded,
                    conf_out,
                    cached.get("vision_model_used", settings.causaltwin_vision_model),
                    cache_hit=True,
                    fallback_used=False,
                    token_usage=None,
                ),
                loaded,
            )
        except (OSError, json.JSONDecodeError, ValidationError, ValueError, KeyError) as exc:
            logger.warning("Ignoring corrupt P&ID cache entry %s: %s", cache_file.name, exc)

    b64 = base64.b64encode(image_bytes).decode("ascii")
    messages: list[dict[str, Any]] = [
        {
            "role": "system",
            "content": (
                "Map ALL sensor nodes and ALL directed arrows/pipes visible in this P&ID image strictly onto the exact "
                "csv_columns provided. Every asset.csv_column and every pipe [source_csv_column, target_csv_column] "
                "MUST use exact strings from csv_columns. Follow every arrow from source box to target box."
            ),
        },
        {
            "role": "user",
            "content": [
                {
                    "type": "text",
                    "text": f"Exact csv_columns: {json.dumps(csv_cols)}\nColumn stats: {json.dumps(stats)}",
                },
                {"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64}", "detail": "high"}},
            ],
        },
    ]

    caller = completion_fn or chat_completion_json
    last_usage: TokenUsageRecord | None = None
    manifest_out: FactoryManifest | None = None
    conf_out: dict[str, float] = {}

    for attempt in range(2):
        parsed, usage = caller(
            messages=messages,
            model=settings.causaltwin_vision_model,
            json_schema=_PID_SCHEMA,
            timeout_sec=45.0,
        )
        last_usage = usage
        if parsed is None:
            break
        try:
            manifest_out, conf_out = _merge_vision_manifest(parsed, loaded.manifest, csv_col_set, stats)
            break
        except (ValueError, ValidationError, KeyError) as exc:
            if attempt == 0:
                messages.append(
                    {
                        "role": "user",
                        "content": f"Validation error ({exc}). Fix csv_column values strictly from {json.dumps(csv_cols)}.",
                    }
                )
            else:
                manifest_out = None

    fallback = manifest_out is None
    if manifest_out is not None:
        loaded.manifest = manifest_out
    if not conf_out:
        conf_out = {a.csv_column: (0.75 if fallback else 0.9) for a in loaded.manifest.assets}

    vision_name = last_usage.model if last_usage else settings.causaltwin_vision_model
    if not fallback:
        _atomic_write_json(
            cache_file,
            {
                "draft_manifest": loaded.manifest.model_dump(),
                "column_mapping_confidence": conf_out,
                "vision_model_used": vision_name,
            },
        )

    return (
        _build_pid_response(
            loaded,
            conf_out,
            vision_name,
            cache_hit=False,
            fallback_used=fallback,
            token_usage=last_usage,
        ),
        loaded,
    )
