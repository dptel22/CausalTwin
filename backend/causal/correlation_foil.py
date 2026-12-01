"""Correlation foil using XGBoost native C++ TreeSHAP (pred_contribs=True, zero shap/numba bloat)."""

from __future__ import annotations

import numpy as np
import pandas as pd
import xgboost as xgb

from backend.causal.scm_engine import LagAlignedInvertibleSCM
from backend.models.schemas import CorrelationFoilReport, FactoryManifest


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
    X = train_df[feature_cols].astype(float)
    y = train_df[target].astype(float)
    y_std = float(y.std())

    if y_std <= 1e-8:
        abs_shap = {col: 0.0 for col in feature_cols}
        corrs = {col: 0.0 for col in feature_cols}
    else:
        y_arr = y.to_numpy(dtype=float)
        dtrain = xgb.DMatrix(X.to_numpy(dtype=float), label=y_arr)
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
        dmat_factual = xgb.DMatrix(np.asarray([factual_row[feature_cols].to_numpy(dtype=float)], dtype=float))
        contribs = booster.predict(dmat_factual, pred_contribs=True)[0][:-1]
        abs_shap = {col: abs(float(val)) for col, val in zip(feature_cols, contribs)}
        corrs = {
            col: (
                float(np.corrcoef(X[col].to_numpy(), y_arr)[0, 1])
                if float(X[col].std()) > 1e-8
                else 0.0
            )
            for col in feature_cols
        }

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
