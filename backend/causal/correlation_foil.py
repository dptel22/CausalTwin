"""Correlation foil using lazy-imported XGBoost native C++ TreeSHAP with immutable-window memoization."""

from __future__ import annotations

import hashlib
import threading
from collections import OrderedDict

import numpy as np
import pandas as pd

from backend.causal.scm_engine import LagAlignedInvertibleSCM
from backend.models.schemas import CorrelationFoilReport, FactoryManifest

_FOIL_CACHE_LOCK = threading.Lock()
_FOIL_CACHE_MAX = 64
_FOIL_CACHE: OrderedDict[str, tuple[dict[str, float], dict[str, float]]] = OrderedDict()


def _foil_fingerprint(factory_id: str, feature_cols: list[str], X_arr: np.ndarray, y_arr: np.ndarray, f_vec: np.ndarray) -> str:
    h = hashlib.blake2b(digest_size=16)
    h.update(factory_id.encode("utf-8"))
    h.update(("|".join(feature_cols)).encode("utf-8"))
    h.update(f"{X_arr.shape}".encode("ascii"))
    # Sample start, mid, end rows + factual row + summary checksum for fast collision-free keying
    if len(X_arr) > 0:
        h.update(np.ascontiguousarray(X_arr[0], dtype=np.float64).tobytes())
        h.update(np.ascontiguousarray(X_arr[len(X_arr) // 2], dtype=np.float64).tobytes())
        h.update(np.ascontiguousarray(X_arr[-1], dtype=np.float64).tobytes())
        h.update(np.array([float(np.sum(X_arr)), float(np.sum(y_arr)), float(np.std(y_arr))], dtype=np.float64).tobytes())
    h.update(np.ascontiguousarray(f_vec, dtype=np.float64).tobytes())
    return h.hexdigest()


def evaluate_correlation_foil(
    df: pd.DataFrame,
    factual_row: pd.Series,
    scm: LagAlignedInvertibleSCM,
    manifest: FactoryManifest,
) -> CorrelationFoilReport:
    """Rank features strictly via XGBoost + native C++ TreeSHAP without manifest label leakage."""
    target = manifest.target_metric
    exclude = {target, manifest.yield_metric}
    feature_cols = [a.id for a in manifest.assets if a.id not in exclude and a.id in df.columns]
    asset_map = {a.id: a for a in manifest.assets}

    if not feature_cols:
        baseline_risk = float(np.clip(factual_row[target], 0.0, 1.0))
        return CorrelationFoilReport(
            top_correlated_asset=target,
            top_correlated_label=asset_map[target].label,
            pearson_correlation=0.0,
            treeshap_score=0.0,
            proposed_delta=0.0,
            predicted_risk_after_foil=round(baseline_risk, 4),
            causal_relief_delta=0.0,
            explanation="No non-target feature columns available for correlation baseline.",
        )

    train_df = df.iloc[:-1] if len(df) > 20 else df
    X_arr = train_df[feature_cols].to_numpy(dtype=float, copy=False)
    y_arr = train_df[target].to_numpy(dtype=float, copy=False)
    y_std = float(np.std(y_arr, ddof=1)) if len(y_arr) > 1 else 0.0

    if y_std <= 1e-8:
        abs_shap = {col: 0.0 for col in feature_cols}
        corrs = {col: 0.0 for col in feature_cols}
    else:
        f_vec = np.asarray([float(factual_row[c]) for c in feature_cols], dtype=float)
        fp = _foil_fingerprint(manifest.factory_id, feature_cols, X_arr, y_arr, f_vec)
        cached: tuple[dict[str, float], dict[str, float]] | None = None
        with _FOIL_CACHE_LOCK:
            cached = _FOIL_CACHE.get(fp)
            if cached is not None:
                _FOIL_CACHE.move_to_end(fp)

        if cached is not None:
            abs_shap, corrs = cached
        else:
            import xgboost as xgb

            dtrain = xgb.DMatrix(X_arr, label=y_arr)
            booster = xgb.train(
                {
                    "max_depth": 2,
                    "eta": 0.1,
                    "colsample_bytree": 0.4,
                    "subsample": 0.8,
                    "tree_method": "exact",
                    "nthread": 1,
                    "seed": 42,
                },
                dtrain,
                num_boost_round=25,
            )
            dmat_factual = xgb.DMatrix(f_vec.reshape(1, -1))
            contribs = booster.predict(dmat_factual, pred_contribs=True)[0][:-1]
            abs_shap = {col: abs(float(val)) for col, val in zip(feature_cols, contribs)}
            y_c = y_arr - float(np.mean(y_arr))
            y_norm = float(np.sqrt(np.dot(y_c, y_c)))
            corrs = {}
            for idx, col in enumerate(feature_cols):
                col_v = X_arr[:, idx]
                c_c = col_v - float(np.mean(col_v))
                c_norm = float(np.sqrt(np.dot(c_c, c_c)))
                corrs[col] = float(np.dot(c_c, y_c) / (c_norm * y_norm)) if (c_norm > 1e-8 and y_norm > 1e-8) else 0.0

            with _FOIL_CACHE_LOCK:
                _FOIL_CACHE[fp] = (abs_shap, corrs)
                if len(_FOIL_CACHE) > _FOIL_CACHE_MAX:
                    _FOIL_CACHE.popitem(last=False)

    top_pick = max(feature_cols, key=lambda c: (abs_shap[c], abs(corrs[c])))

    factual_val = float(factual_row[top_pick])
    nominal_val = float(scm.baseline_medians.get(top_pick, asset_map[top_pick].nominal_value))
    proposed_delta = nominal_val - factual_val

    cf_state = scm.evaluate_counterfactual({top_pick: nominal_val}, factual_row)
    baseline_risk = float(np.clip(factual_row[target], 0.0, 1.0))
    risk_after = float(np.clip(cf_state[target], 0.0, 1.0))
    relief = baseline_risk - risk_after

    return CorrelationFoilReport(
        top_correlated_asset=top_pick,
        top_correlated_label=asset_map[top_pick].label,
        pearson_correlation=round(corrs[top_pick], 4),
        treeshap_score=round(abs_shap[top_pick], 4),
        proposed_delta=round(proposed_delta, 4),
        predicted_risk_after_foil=round(risk_after, 4),
        causal_relief_delta=round(relief, 4),
        explanation=(
            f"Standard Correlation AI (XGBoost + TreeSHAP) flags {asset_map[top_pick].label} "
            f"(r={corrs[top_pick]:.2f}, TreeSHAP={abs_shap[top_pick]:.3f}). "
            f"Intervening on it changes failure risk from {baseline_risk * 100:.1f}% to {risk_after * 100:.1f}% "
            f"({relief * 100:.1f}% causal relief)."
        ),
    )
