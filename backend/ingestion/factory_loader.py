"""Load bundled real-world factories and onboard custom engineer CSV/manifest bundles."""

from __future__ import annotations

import copy
import csv
import io
import json
import re
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from backend.config import settings
from backend.models.schemas import (
    AssetBounds,
    AssetSpec,
    DomainActionType,
    FactoryManifest,
    ImportAssumptionsReport,
)

TIMESTAMP_CANDIDATES = ("timestamp", "datetime", "time", "date", "ts")
TARGET_CANDIDATES = ("failure_risk", "anomaly", "fault_prob", "risk", "fault", "label")
YIELD_CANDIDATES = ("production_yield", "yield", "oee", "throughput")


class CsvLimitExceededError(ValueError):
    """Raised when uploaded CSV exceeds max allowed rows or columns (HTTP 413)."""


class CsvValidationError(ValueError):
    """Raised when uploaded CSV fails structural/semantic onboarding rules (HTTP 422)."""


@dataclass
class LoadedFactory:
    """In-memory bundle containing a validated FactoryManifest, telemetry DataFrame, and optional truth."""

    manifest: FactoryManifest
    df: pd.DataFrame
    timestamp_col: str
    ground_truth: dict[str, Any] | None = None
    assumptions: ImportAssumptionsReport | None = None


def compute_robust_baseline(series: pd.Series) -> tuple[float, float]:
    """Return (median, robust_scale) using MAD*1.4826, std fallback, and 1e-4 floor."""
    arr = series.to_numpy(dtype=float)
    arr = arr[np.isfinite(arr)]
    if arr.size == 0:
        return 0.0, 1e-4
    med = float(np.median(arr))
    mad = float(np.median(np.abs(arr - med))) * 1.4826
    std = float(np.std(arr))
    return med, max(mad, std, 1e-4)


def _detect_delimiter(sample_text: str) -> str:
    non_empty = [ln for ln in sample_text.splitlines() if ln.strip()][:10]
    snippet = "\n".join(non_empty)
    if not snippet:
        return ","
    try:
        dialect = csv.Sniffer().sniff(snippet, delimiters=",;\t|")
        return dialect.delimiter
    except csv.Error:
        first = non_empty[0]
        for delim in (";", "\t", "|", ","):
            if first.count(delim) >= 1:
                return delim
        return ","


def _read_csv_bytes(raw_bytes: bytes) -> pd.DataFrame:
    text = raw_bytes.decode("utf-8-sig", errors="replace").strip()
    if not text:
        raise ValueError("Uploaded telemetry CSV is empty.")
    sep = _detect_delimiter(text)
    try:
        df = pd.read_csv(io.StringIO(text), sep=sep)
    except pd.errors.EmptyDataError as exc:
        raise ValueError("Uploaded telemetry CSV contains no readable columns.") from exc
    df.columns = [str(c).strip() for c in df.columns]
    return df


def _sanitize_numeric_columns(df: pd.DataFrame, cols: list[str]) -> pd.DataFrame:
    """Coerce declared numeric columns, replace +/-inf with NaN, and impute safely."""
    out = df.copy()
    for col in cols:
        coerced = pd.to_numeric(out[col], errors="coerce")
        coerced = coerced.replace([np.inf, -np.inf], np.nan)
        out[col] = coerced.ffill().bfill().fillna(0.0).astype(float)
    return out


def _ensure_timestamp_col(df: pd.DataFrame) -> tuple[pd.DataFrame, str]:
    lower_map = {c.lower(): c for c in df.columns}
    for cand in TIMESTAMP_CANDIDATES:
        if cand in lower_map:
            return df, lower_map[cand]
    out = df.copy()
    start = pd.Timestamp("2026-12-01T00:00:00Z")
    out.insert(0, "timestamp", [(start + pd.Timedelta(seconds=i)).isoformat() for i in range(len(out))])
    return out, "timestamp"


def _slugify(name: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9_]+", "_", name.strip().lower()).strip("_")
    return slug or "custom_factory"


def _infer_domain_type(col_name: str, is_target: bool) -> tuple[DomainActionType, str]:
    if is_target:
        return DomainActionType.TARGET_METRIC, "risk_monitor"
    low = col_name.lower()
    if any(k in low for k in ("pid", "setpoint", "plc", "voltage", "ctrl", "bias")):
        return DomainActionType.SOFTWARE_PLC_CONTROL, "plc_controller"
    if any(k in low for k in ("pump", "bearing", "motor", "current", "valve", "seal")):
        return DomainActionType.HARDWARE_MAINTENANCE, "pump"
    if any(k in low for k in ("feed", "rate", "speed", "flow", "oven", "rpm")):
        return DomainActionType.PROCESS_OPTIMIZATION, "feed_drive"
    if any(k in low for k in ("gauge", "exhaust", "vibration", "acc")):
        return DomainActionType.OBSERVABLE_ONLY, "gauge"
    return DomainActionType.OBSERVABLE_ONLY, "sensor"


def _apply_yield_auto_detect(manifest: FactoryManifest) -> None:
    if manifest.yield_metric is None:
        for asset in manifest.assets:
            if asset.csv_column.lower() in YIELD_CANDIDATES:
                manifest.yield_metric = asset.id
                break


_SAFE_ID_RE = re.compile(r"\A[a-zA-Z0-9_-]+\Z")
_BUNDLED_CACHE_LOCK = threading.Lock()
_BUNDLED_CACHE: dict[tuple[str, str], tuple[FactoryManifest, pd.DataFrame, str, dict[str, Any] | None]] = {}
_BUNDLED_LIST_CACHE: dict[str, list[dict[str, Any]]] = {}


def list_bundled_factories(datasets_dir: Path | None = None) -> list[dict[str, Any]]:
    """Return cached metadata summaries for all bundled factories under backend/datasets."""
    root = (datasets_dir or settings.datasets_dir).resolve()
    key = str(root)
    with _BUNDLED_CACHE_LOCK:
        cached = _BUNDLED_LIST_CACHE.get(key)
    if cached is not None:
        return [dict(item) for item in cached]

    summaries: list[dict[str, Any]] = []
    for manifest_path in sorted(root.glob("*/factory.json")):
        data = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
        summaries.append(
            {
                "factory_id": data["factory_id"],
                "factory_name": data["factory_name"],
                "description": data.get("description", ""),
                "asset_count": len(data.get("assets", [])),
                "target_metric": data["target_metric"],
            }
        )
    with _BUNDLED_CACHE_LOCK:
        _BUNDLED_LIST_CACHE[key] = summaries
    return [dict(item) for item in summaries]


def load_bundled_factory(factory_id: str, datasets_dir: Path | None = None) -> LoadedFactory:
    """Load a bundled factory manifest, telemetry CSV, and optional ground truth."""
    if not _SAFE_ID_RE.match(factory_id):
        raise FileNotFoundError(f"Invalid factory_id '{factory_id}'.")
    root = (datasets_dir or settings.datasets_dir).resolve()
    cache_key = (str(root), factory_id)

    with _BUNDLED_CACHE_LOCK:
        cached = _BUNDLED_CACHE.get(cache_key)

    if cached is None:
        factory_dir = (root / factory_id).resolve()
        if factory_dir.parent != root:
            raise FileNotFoundError(f"Invalid factory path '{factory_id}'.")
        manifest_path = factory_dir / "factory.json"
        csv_path = factory_dir / "telemetry.csv"
        if not manifest_path.exists() or not csv_path.exists():
            raise FileNotFoundError(f"Bundled factory '{factory_id}' not found in {root}")

        manifest = FactoryManifest.model_validate_json(manifest_path.read_text(encoding="utf-8-sig"))
        df = _read_csv_bytes(csv_path.read_bytes())
        if len(df) < 25:
            raise ValueError(f"Bundled factory '{factory_id}' telemetry has fewer than 25 rows.")
        df, ts_col = _ensure_timestamp_col(df)
        _apply_yield_auto_detect(manifest)
        df = _sanitize_numeric_columns(df, [a.csv_column for a in manifest.assets])

        gt_path = factory_dir / "ground_truth.json"
        ground_truth = json.loads(gt_path.read_text(encoding="utf-8-sig")) if gt_path.exists() else None
        cached = (manifest, df, ts_col, ground_truth)
        with _BUNDLED_CACHE_LOCK:
            _BUNDLED_CACHE[cache_key] = cached

    c_manifest, c_df, c_ts, c_gt = cached
    # Deep-copy mutable manifest/ground_truth per session while sharing immutable df read-only.
    return LoadedFactory(
        manifest=c_manifest.model_copy(deep=True),
        df=c_df,
        timestamp_col=c_ts,
        ground_truth=copy.deepcopy(c_gt),
    )


def get_factory_template() -> dict[str, Any]:
    """Return a clean starter manifest + CSV header template for factory onboarding."""
    sample_manifest = {
        "factory_id": "my_factory_line",
        "factory_name": "My Production Line",
        "description": "Custom telemetry + optional SOP bundle",
        "target_metric": "failure_risk",
        "yield_metric": "production_yield",
        "sampling_interval_sec": 1.0,
        "assets": [
            {
                "id": "Inlet_Valve_Setpoint",
                "label": "Inlet Valve PLC Setpoint",
                "csv_column": "Inlet_Valve_Setpoint",
                "asset_type": "plc_controller",
                "domain_type": "SOFTWARE_PLC_CONTROL",
                "stage": "start",
                "unit": "%",
                "bounds": {"min": 10.0, "max": 90.0, "danger_above": 80.0},
                "nominal_value": 50.0,
                "position_3d": [-4.0, 0.0, 0.0],
            },
            {
                "id": "Main_Pump_Vibration",
                "label": "Main Pump Bearing Vibration",
                "csv_column": "Main_Pump_Vibration",
                "asset_type": "pump",
                "domain_type": "HARDWARE_MAINTENANCE",
                "stage": "middle",
                "unit": "mm/s",
                "bounds": {"min": 0.05, "max": 3.0, "danger_above": 1.2},
                "nominal_value": 0.25,
                "position_3d": [0.0, 0.0, 0.0],
            },
            {
                "id": "production_yield",
                "label": "Production Yield",
                "csv_column": "production_yield",
                "asset_type": "yield_meter",
                "domain_type": "OBSERVABLE_ONLY",
                "stage": "output",
                "unit": "%",
                "bounds": {"min": 0.0, "max": 100.0, "danger_below": 85.0},
                "nominal_value": 96.0,
                "position_3d": [4.0, 0.0, -1.5],
            },
            {
                "id": "failure_risk",
                "label": "Line Failure Risk",
                "csv_column": "failure_risk",
                "asset_type": "risk_monitor",
                "domain_type": "TARGET_METRIC",
                "stage": "output",
                "unit": "prob",
                "bounds": {"min": 0.0, "max": 1.0, "danger_above": 0.2},
                "nominal_value": 0.02,
                "position_3d": [4.0, 0.0, 1.5],
            },
        ],
        "pipes": [
            ["Inlet_Valve_Setpoint", "Main_Pump_Vibration"],
            ["Main_Pump_Vibration", "failure_risk"],
            ["failure_risk", "production_yield"],
        ],
    }
    sample_csv = (
        "timestamp,Inlet_Valve_Setpoint,Main_Pump_Vibration,production_yield,failure_risk\n"
        "2026-12-01T00:00:00Z,50.0,0.25,96.0,0.02\n"
        "2026-12-01T00:00:01Z,49.8,0.26,95.8,0.02\n"
    )
    return {"manifest_template": sample_manifest, "sample_csv": sample_csv}


def import_custom_factory(
    csv_bytes: bytes,
    factory_name: str,
    manifest_bytes: bytes | None = None,
    max_auto_assets: int = 10,
) -> LoadedFactory:
    """Import an engineer's factory from raw CSV (+ optional factory.json manifest)."""
    df = _read_csv_bytes(csv_bytes)
    raw_columns = list(df.columns)
    raw_row_count = len(df)
    if raw_row_count > settings.max_csv_rows:
        raise CsvLimitExceededError(
            f"Uploaded CSV exceeds maximum allowed rows ({settings.max_csv_rows})."
        )
    if len(raw_columns) > settings.max_csv_cols:
        raise CsvLimitExceededError(
            f"Uploaded CSV exceeds maximum allowed columns ({settings.max_csv_cols})."
        )
    if raw_row_count < 25:
        raise CsvValidationError("Uploaded CSV must contain at least 25 telemetry rows for causal discovery.")
    df, ts_col = _ensure_timestamp_col(df)

    if manifest_bytes is not None:
        manifest = FactoryManifest.model_validate_json(manifest_bytes.decode("utf-8-sig"))
        missing = [a.csv_column for a in manifest.assets if a.csv_column not in df.columns]
        if missing:
            raise CsvValidationError(f"Telemetry CSV is missing columns declared in manifest: {missing}")
        _apply_yield_auto_detect(manifest)
        df = _sanitize_numeric_columns(df, [a.csv_column for a in manifest.assets])
        used_cols = {a.csv_column for a in manifest.assets}
        assumptions = ImportAssumptionsReport(
            row_count=raw_row_count,
            raw_column_count=len(raw_columns),
            selected_asset_ids=[a.id for a in manifest.assets],
            dropped_columns=[c for c in raw_columns if c not in used_cols and c != ts_col],
            target_source="real_column",
            target_column_name=next(
                (a.csv_column for a in manifest.assets if a.id == manifest.target_metric),
                manifest.target_metric,
            ),
            bounds_inferred_from_percentile=False,
            warnings=[],
        )
        return LoadedFactory(manifest=manifest, df=df, timestamp_col=ts_col, assumptions=assumptions)

    df = df.copy()
    numeric_cols: list[str] = []
    for col in df.columns:
        if col == ts_col or col.lower() in ("changepoint",):
            continue
        coerced = pd.to_numeric(df[col], errors="coerce").replace([np.inf, -np.inf], np.nan)
        if coerced.notna().sum() >= max(5, int(0.5 * len(df))):
            df[col] = coerced.ffill().bfill().fillna(0.0).astype(float)
            numeric_cols.append(col)

    if len(numeric_cols) < 2:
        raise CsvValidationError("Uploaded CSV must contain at least 2 numeric sensor columns.")

    lower_num = {c.lower(): c for c in numeric_cols}
    target_col = next((lower_num[c] for c in TARGET_CANDIDATES if c in lower_num), None)
    yield_col = next((lower_num[c] for c in YIELD_CANDIDATES if c in lower_num), None)

    sensor_cols = [c for c in numeric_cols if c not in (target_col, yield_col)]
    if not sensor_cols:
        raise CsvValidationError("Uploaded CSV must include at least 1 non-target sensor column.")

    if target_col is not None:
        raw_t = df[target_col].astype(float)
        if float(raw_t.max()) > 1.0 and float(raw_t.max()) <= 100.0:
            raw_t = raw_t / 100.0
        df[target_col] = np.clip(raw_t, 0.0, 1.0)
        healthy_mask = df[target_col] < 0.2
        base_df = df[healthy_mask] if int(healthy_mask.sum()) >= 10 else df.iloc[: max(10, len(df) // 3)]
        late_df = df[~healthy_mask] if int((~healthy_mask).sum()) >= 5 else df.iloc[max(10, len(df) // 3) :]
    else:
        split_idx = max(10, len(df) // 3)
        base_df = df.iloc[:split_idx]
        late_df = df.iloc[split_idx:]

    anomaly_scores: dict[str, float] = {}
    for col in sensor_cols:
        med, scale = compute_robust_baseline(base_df[col])
        shift = float(np.percentile(np.abs(late_df[col].to_numpy() - med) / scale, 90))
        anomaly_scores[col] = shift

    ranked_sensors = sorted(sensor_cols, key=lambda c: anomaly_scores[c], reverse=True)
    reserved = 1 + (1 if yield_col is not None else 0)
    sensor_cap = max(1, max_auto_assets - reserved)
    selected_sensors = ranked_sensors[:sensor_cap]

    target_source: str = "real_column"
    if target_col is None:
        from backend.ml.causal_tcn_infer import score_unlabeled_telemetry

        target_col = "failure_risk"
        tcn_scores = score_unlabeled_telemetry(df, selected_sensors, base_df)
        if tcn_scores is not None:
            target_source = "causal_tcn"
            df[target_col] = tcn_scores
        else:
            target_source = "heuristic_zscore"
            z_matrix = np.zeros(len(df), dtype=float)
            for col in selected_sensors:
                med, scale = compute_robust_baseline(base_df[col])
                z_matrix += np.clip(np.abs(df[col].to_numpy() - med) / scale, 0.0, 8.0)
            mean_z = z_matrix / max(len(selected_sensors), 1)
            df[target_col] = np.clip(1.0 / (1.0 + np.exp(-1.5 * (mean_z - 2.0))), 0.01, 0.99)

    selected_all = list(selected_sensors)
    if yield_col is not None and yield_col not in selected_all:
        selected_all.append(yield_col)
    selected_all.append(target_col)

    assets: list[AssetSpec] = []
    n_sensors = len(selected_sensors)
    stages = ["start", "middle", "end"]
    for idx, col in enumerate(selected_all):
        is_target = col == target_col
        is_yield = col == yield_col
        domain_type, asset_type = _infer_domain_type(col, is_target)
        if is_yield:
            asset_type = "yield_meter"
        series = df[col].astype(float)
        lo, hi = float(series.min()), float(series.max())
        nominal = float(base_df[col].median()) if not is_target else 0.02

        if is_target:
            bounds = AssetBounds(min=0.0, max=1.0, danger_above=0.2)
            stage = "output"
            pos = (6.0, 0.0, 0.0)
        elif is_yield:
            bounds = AssetBounds(min=0.0, max=100.0, danger_below=85.0)
            stage = "output"
            pos = (6.0, 0.0, -2.0)
        else:
            if hi > lo:
                span = hi - lo
                margin = 0.15 * span
                b_min = lo - margin
                b_max = hi + margin
                danger_above = hi - 0.05 * span
                if danger_above <= nominal:
                    danger_above = hi + 0.05 * span
            else:
                pad = max(abs(nominal) * 0.1, 0.5)
                b_min = nominal - pad
                b_max = nominal + pad
                danger_above = nominal + 0.8 * pad
            bounds = AssetBounds(
                min=round(b_min, 4),
                max=round(b_max, 4),
                danger_above=round(danger_above, 4),
            )
            stage = stages[min(2, (idx * 3) // max(n_sensors, 1))]
            x_coord = -5.0 + 9.0 * (idx / max(n_sensors - 1, 1))
            z_coord = (-2.0 if idx % 2 == 0 else 2.0) * (1.0 if n_sensors > 3 else 0.0)
            pos = (round(x_coord, 2), 0.0, round(z_coord, 2))

        assets.append(
            AssetSpec(
                id=col,
                label=col.replace("_", " "),
                csv_column=col,
                asset_type=asset_type,
                domain_type=domain_type,
                stage=stage,
                unit="prob" if is_target else ("%" if is_yield else ""),
                bounds=bounds,
                nominal_value=round(nominal, 4),
                position_3d=pos,
            )
        )

    pipes: list[tuple[str, str]] = []

    manifest = FactoryManifest(
        factory_id=_slugify(factory_name),
        factory_name=factory_name.strip() or "Custom Imported Factory",
        description="Auto-inferred factory manifest from uploaded CSV telemetry.",
        target_metric=target_col,
        yield_metric=yield_col,
        sampling_interval_sec=1.0,
        assets=assets,
        pipes=pipes,
        is_auto_inferred=True,
    )
    dropped = [c for c in raw_columns if c not in selected_all and c != ts_col]
    warnings = [
        "Safety bounds were inferred from observed min/max telemetry; verify danger limits before actuator dispatch.",
    ]
    if target_source == "causal_tcn":
        warnings.append(
            "No explicit failure column detected; synthesized Failure_Risk via CausalTCN ONNX (trained on 1 Hz SKAB water-loop physics)."
        )
    elif target_source != "real_column":
        warnings.append("No explicit failure column detected; synthesized Failure_Risk from early-window MAD z-score drift.")
    if dropped:
        warnings.append(f"Excluded {len(dropped)} timestamp/auxiliary/excess columns: {', '.join(dropped[:6])}.")
    assumptions = ImportAssumptionsReport(
        row_count=raw_row_count,
        raw_column_count=len(raw_columns),
        selected_asset_ids=[a.id for a in assets],
        dropped_columns=dropped,
        target_source=target_source,  # type: ignore[arg-type]
        target_column_name=target_col,
        bounds_inferred_from_percentile=True,
        warnings=warnings,
    )
    return LoadedFactory(manifest=manifest, df=df, timestamp_col=ts_col, assumptions=assumptions)
