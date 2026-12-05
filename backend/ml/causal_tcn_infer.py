"""ONNX inference and shared causal window features for ChannelIndependentCausalTCN."""

from __future__ import annotations

import logging
import threading
from pathlib import Path
from typing import Sequence

import numpy as np
import onnxruntime as ort
import pandas as pd

from backend.ingestion.factory_loader import compute_robust_baseline

LOGGER = logging.getLogger(__name__)

WINDOW_LEN = 30
MIN_ROWS_FOR_TCN = 30
MIN_CHANNELS_FOR_TCN = 2
DEFAULT_ONNX_PATH = Path(__file__).resolve().parent / "causal_tcn.onnx"

_SESSION_LOCK = threading.Lock()
_SESSION_CACHE: dict[tuple[str, int], tuple[ort.InferenceSession, str]] = {}
_DEFAULT_SESSION_CACHE: dict[str, tuple[ort.InferenceSession, str]] = {}


def _get_session_cached(model_path: Path) -> tuple[ort.InferenceSession, str]:
    key = str(model_path)
    with _SESSION_LOCK:
        hit = _DEFAULT_SESSION_CACHE.get(key)
        if hit is not None:
            return hit
    session, input_name = _get_session(model_path)
    with _SESSION_LOCK:
        _DEFAULT_SESSION_CACHE[key] = (session, input_name)
    return session, input_name


def score_latest_window(
    recent_df: pd.DataFrame,
    sensor_cols: Sequence[str],
    baselines: dict[str, tuple[float, float]],
    model_path: Path | None = None,
) -> float | None:
    """Score only the trailing (1, C, 2, 30) window with frozen healthy baselines (<1 ms)."""
    cols = list(sensor_cols)
    if len(recent_df) < WINDOW_LEN or len(cols) < MIN_CHANNELS_FOR_TCN:
        return None
    path = model_path if model_path is not None else DEFAULT_ONNX_PATH
    if not path.exists():
        return None

    try:
        tail = recent_df.iloc[-WINDOW_LEN:]
        n_cols = len(cols)
        z = np.zeros((WINDOW_LEN, n_cols), dtype=np.float32)
        for idx, col in enumerate(cols):
            med, scale = baselines.get(col, (0.0, 1.0))
            safe_scale = max(float(scale), 1e-4)
            vals = (
                pd.to_numeric(tail[col], errors="coerce")
                .ffill()
                .bfill()
                .fillna(med)
                .to_numpy(dtype=np.float32)
            )
            z[:, idx] = np.clip((vals - np.float32(med)) / np.float32(safe_scale), -10.0, 10.0)

        dz = np.zeros_like(z)
        dz[1:] = np.clip(z[1:] - z[:-1], -10.0, 10.0)
        # Model expects (1, C, 2, WINDOW_LEN)
        tensor = np.ascontiguousarray(
            np.stack([z.T, dz.T], axis=1)[None, :, :, :],
            dtype=np.float32,
        )
        session, input_name = _get_session_cached(path)
        out = session.run(None, {input_name: tensor})[0]
        prob = float(np.asarray(out, dtype=np.float64).reshape(-1)[0])
        if not np.isfinite(prob):
            return None
        return float(np.clip(prob, 0.01, 0.99))
    except Exception as exc:  # pragma: no cover - defensive runtime fallback
        LOGGER.warning("CausalTCN single-window inference fallback triggered: %s", exc)
        return None


def build_tcn_windows(
    df: pd.DataFrame,
    sensor_cols: Sequence[str],
    base_df: pd.DataFrame,
    window_len: int = WINDOW_LEN,
) -> np.ndarray:
    """Build causal left-padded (T, C, 2, window_len) robust z and delta-z windows."""
    cols = list(sensor_cols)
    n_rows = len(df)
    n_cols = len(cols)
    if n_rows == 0 or n_cols == 0:
        return np.zeros((0, n_cols, 2, window_len), dtype=np.float32)

    z = np.zeros((n_rows, n_cols), dtype=np.float32)
    for idx, col in enumerate(cols):
        med, scale = compute_robust_baseline(base_df[col])
        vals = (
            pd.to_numeric(df[col], errors="coerce")
            .ffill()
            .bfill()
            .fillna(med)
            .to_numpy(dtype=np.float32)
        )
        z[:, idx] = np.clip((vals - np.float32(med)) / np.float32(scale), -10.0, 10.0)

    dz = np.zeros_like(z)
    if n_rows > 1:
        dz[1:] = np.clip(z[1:] - z[:-1], -10.0, 10.0)

    pad = np.zeros((window_len - 1, n_cols), dtype=np.float32)
    z_pad = np.vstack([pad, z])
    dz_pad = np.vstack([pad, dz])

    win_z = np.lib.stride_tricks.sliding_window_view(z_pad, window_shape=window_len, axis=0)
    win_dz = np.lib.stride_tricks.sliding_window_view(dz_pad, window_shape=window_len, axis=0)
    return np.ascontiguousarray(np.stack([win_z, win_dz], axis=2), dtype=np.float32)


def _get_session(model_path: Path) -> tuple[ort.InferenceSession, str]:
    resolved = model_path.resolve()
    mtime_ns = resolved.stat().st_mtime_ns
    key = (str(resolved), mtime_ns)
    with _SESSION_LOCK:
        cached = _SESSION_CACHE.get(key)
        if cached is not None:
            return cached
        opts = ort.SessionOptions()
        opts.inter_op_num_threads = 1
        opts.intra_op_num_threads = 2
        session = ort.InferenceSession(str(resolved), sess_options=opts, providers=["CPUExecutionProvider"])
        input_name = session.get_inputs()[0].name
        _SESSION_CACHE.clear()
        _SESSION_CACHE[key] = (session, input_name)
        return session, input_name


def apply_causal_cusum_hysteresis(
    probs: np.ndarray,
    alpha_ema: float = 0.42,
    theta_on: float = 0.56,
    theta_off: float = 0.38,
    min_persistence: int = 3,
    file_lengths: Sequence[int] | None = None,
) -> tuple[np.ndarray, np.ndarray]:
    """Strictly causal (t-only) EMA + dual-threshold Schmitt/CUSUM persistence filter.

    Suppresses isolated 1-2 tick noise spikes on healthy sensor streams while preserving
    sustained anomaly windows. Resets state cleanly at file boundaries when file_lengths
    is provided.
    """
    n = len(probs)
    if n == 0:
        return np.zeros(0, dtype=np.float64), np.zeros(0, dtype=np.int32)

    bounds: set[int] = set()
    if file_lengths:
        acc = 0
        for length in file_lengths:
            acc += int(length)
            bounds.add(acc)

    cal_probs = np.zeros(n, dtype=np.float64)
    preds = np.zeros(n, dtype=np.int32)
    ema = float(probs[0])
    above_count = 0
    latched = False

    for idx in range(n):
        if idx in bounds:
            ema = float(probs[idx])
            above_count = 0
            latched = False
        else:
            p = float(probs[idx])
            ema = alpha_ema * p + (1.0 - alpha_ema) * ema

        if not latched:
            if ema >= theta_on:
                above_count += 1
                if above_count >= min_persistence:
                    latched = True
            else:
                above_count = max(0, above_count - 1)
        else:
            if ema < theta_off:
                latched = False
                above_count = 0

        if latched:
            preds[idx] = 1
            cal_probs[idx] = float(np.clip(0.50 + 0.48 * ((ema - theta_off) / max(1.0 - theta_off, 1e-4)), 0.50, 0.99))
        else:
            preds[idx] = 0
            cal_probs[idx] = float(np.clip(0.49 * (ema / max(theta_on, 1e-4)), 0.01, 0.49))

    return cal_probs, preds


def score_unlabeled_telemetry(
    df: pd.DataFrame,
    sensor_cols: Sequence[str],
    base_df: pd.DataFrame,
    model_path: Path | None = None,
    batch_size: int = 1024,
) -> np.ndarray | None:
    """Score unlabeled CSV telemetry with ChannelIndependentCausalTCN ONNX, or return None to fall back."""
    if len(df) < MIN_ROWS_FOR_TCN or len(sensor_cols) < MIN_CHANNELS_FOR_TCN:
        return None

    path = Path(model_path) if model_path is not None else DEFAULT_ONNX_PATH
    if not path.exists():
        return None

    try:
        windows = build_tcn_windows(df, sensor_cols, base_df, window_len=WINDOW_LEN)
        session, input_name = _get_session(path)
        chunks: list[np.ndarray] = []
        for start in range(0, len(windows), batch_size):
            batch = np.ascontiguousarray(windows[start : start + batch_size], dtype=np.float32)
            out = session.run(None, {input_name: batch})[0]
            chunks.append(np.asarray(out, dtype=np.float64).reshape(-1))
        probs = np.concatenate(chunks) if chunks else np.zeros(0, dtype=np.float64)
        if probs.shape != (len(df),) or not np.all(np.isfinite(probs)):
            return None
        cal_probs, _ = apply_causal_cusum_hysteresis(np.clip(probs, 0.01, 0.99))
        return np.clip(cal_probs, 0.01, 0.99)
    except Exception as exc:  # pragma: no cover - defensive runtime fallback
        LOGGER.warning("CausalTCN inference fallback triggered: %s", exc)
        return None


def predict_causal_tcn_risk(
    hist_df: pd.DataFrame,
    manifest: object,
    model_path: Path | None = None,
) -> float:
    """Score the latest live telemetry window for a factory manifest using CausalTCN ONNX.

    Falls back smoothly to the latest target_metric value when fewer than WINDOW_LEN ticks
    have accumulated or when ONNX weights are unavailable.
    """
    target_metric = getattr(manifest, "target_metric", "failure_risk")
    yield_metric = getattr(manifest, "yield_metric", None)
    assets = list(getattr(manifest, "assets", []) or [])

    fallback_risk = 0.05
    if isinstance(hist_df, pd.DataFrame) and len(hist_df) > 0 and target_metric in hist_df.columns:
        try:
            raw_val = float(pd.to_numeric(hist_df[target_metric].iloc[-1], errors="coerce"))
            if np.isfinite(raw_val):
                fallback_risk = float(np.clip(raw_val, 0.0, 1.0))
        except Exception:
            pass

    if not isinstance(hist_df, pd.DataFrame) or len(hist_df) < WINDOW_LEN:
        return fallback_risk

    sensor_cols: list[str] = []
    baselines: dict[str, tuple[float, float]] = {}
    for asset in assets:
        aid = getattr(asset, "id", None)
        if not aid or aid in (target_metric, yield_metric) or aid not in hist_df.columns:
            continue
        sensor_cols.append(aid)
        med, scale = compute_robust_baseline(hist_df[aid])
        if not np.isfinite(scale) or scale <= 1e-4:
            nom = float(getattr(asset, "nominal_value", med) or med)
            bounds = getattr(asset, "bounds", None)
            span = (
                max(1.0, float(getattr(bounds, "max", nom + 1.0)) - float(getattr(bounds, "min", nom - 1.0)))
                if bounds is not None
                else 1.0
            )
            med, scale = nom, max(span * 0.15, 1e-3)
        baselines[aid] = (float(med), float(scale))

    if len(sensor_cols) < MIN_CHANNELS_FOR_TCN:
        return fallback_risk

    scored = score_latest_window(
        recent_df=hist_df,
        sensor_cols=sensor_cols,
        baselines=baselines,
        model_path=model_path,
    )
    if scored is None or not np.isfinite(scored):
        return fallback_risk
    return float(np.clip(scored, 0.0, 1.0))

