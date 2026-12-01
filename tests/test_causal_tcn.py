"""Tests for channel-independent, permutation-invariant CausalTCN ONNX scoring and loader integration."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd

from backend.ingestion import import_custom_factory
from backend.ml.causal_tcn_infer import DEFAULT_ONNX_PATH, score_unlabeled_telemetry


def _make_synthetic_telemetry(rows: int = 80, channels: int = 6, seed: int = 7) -> tuple[pd.DataFrame, list[str]]:
    rng = np.random.default_rng(seed)
    cols = [f"sensor_{i}" for i in range(channels)]
    data = rng.normal(loc=10.0, scale=0.4, size=(rows, channels))
    if rows >= 40:
        data[rows // 2 :, 0] += 3.5
        if channels >= 2:
            data[rows // 2 :, 1] += 2.2
    df = pd.DataFrame(data, columns=cols)
    return df, cols


def test_causal_tcn_onnx_artifact_is_compact() -> None:
    assert DEFAULT_ONNX_PATH.exists(), f"Missing trained ONNX model at {DEFAULT_ONNX_PATH}"
    size_kb = DEFAULT_ONNX_PATH.stat().st_size / 1024.0
    assert 1.0 < size_kb < 250.0


def test_score_unlabeled_telemetry_handles_variable_channels_and_permutation_invariance() -> None:
    for channels in (4, 6, 8, 14):
        df, cols = _make_synthetic_telemetry(rows=64, channels=channels, seed=10 + channels)
        base_df = df.iloc[:24]
        scores = score_unlabeled_telemetry(df, cols, base_df)
        assert scores is not None
        assert scores.shape == (len(df),)
        assert np.all(np.isfinite(scores))
        assert float(np.min(scores)) >= 0.01
        assert float(np.max(scores)) <= 0.99

    # Permutation invariance: shuffling sensor columns must yield identical probabilities
    df6, cols6 = _make_synthetic_telemetry(rows=72, channels=6, seed=42)
    base6 = df6.iloc[:24]
    scores_orig = score_unlabeled_telemetry(df6, cols6, base6)
    permuted_cols = [cols6[4], cols6[1], cols6[5], cols6[0], cols6[3], cols6[2]]
    scores_perm = score_unlabeled_telemetry(df6[permuted_cols], permuted_cols, base6[permuted_cols])
    assert scores_orig is not None and scores_perm is not None
    assert float(np.max(np.abs(scores_orig - scores_perm))) < 1e-5


def test_score_unlabeled_telemetry_short_window_and_missing_model_fallback(tmp_path: Path) -> None:
    df_short, cols = _make_synthetic_telemetry(rows=25, channels=5, seed=9)
    assert score_unlabeled_telemetry(df_short, cols, df_short.iloc[:10]) is None

    df_one_col, one_col = _make_synthetic_telemetry(rows=50, channels=1, seed=9)
    assert score_unlabeled_telemetry(df_one_col, one_col, df_one_col.iloc[:20]) is None

    df_ok, cols_ok = _make_synthetic_telemetry(rows=50, channels=4, seed=9)
    missing_model = tmp_path / "does_not_exist.onnx"
    assert score_unlabeled_telemetry(df_ok, cols_ok, df_ok.iloc[:20], model_path=missing_model) is None


def test_import_custom_factory_routes_causal_tcn_and_short_fallback() -> None:
    df_long, cols = _make_synthetic_telemetry(rows=90, channels=5, seed=19)
    csv_long = df_long.to_csv(index=False).encode("utf-8")
    loaded_long = import_custom_factory(
        csv_bytes=csv_long,
        factory_name="Custom TCN Test",
    )
    assert loaded_long.assumptions is not None
    assert loaded_long.assumptions.target_source == "causal_tcn"
    assert loaded_long.manifest.target_metric == "failure_risk"
    assert float(loaded_long.df["failure_risk"].min()) >= 0.01
    assert float(loaded_long.df["failure_risk"].max()) <= 0.99

    df_short, _ = _make_synthetic_telemetry(rows=26, channels=4, seed=21)
    csv_short = df_short.to_csv(index=False).encode("utf-8")
    loaded_short = import_custom_factory(
        csv_bytes=csv_short,
        factory_name="Custom Short Test",
    )
    assert loaded_short.assumptions is not None
    assert loaded_short.assumptions.target_source == "heuristic_zscore"
