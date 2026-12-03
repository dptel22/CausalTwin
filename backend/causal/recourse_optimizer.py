"""Slack-regularized SciPy SLSQP counterfactual recourse optimizer (single & joint multi-lever)."""

from __future__ import annotations

from collections.abc import Mapping, Sequence

import networkx as nx
import numpy as np
import pandas as pd
from scipy.optimize import minimize

from backend.causal.scm_engine import ACTIONABLE_DOMAINS, LagAlignedInvertibleSCM, _logit
from backend.models.schemas import AssetSpec, CounterfactualResult, FactoryManifest

_CBF_SLACK_PENALTY = 2000.0
_CBF_GAMMA = 0.2


def compute_cbf_margins(
    assets: Sequence[AssetSpec],
    current_values: Mapping[str, float],
    *,
    sigma_est: Mapping[str, float] | None = None,
    vmax: Mapping[str, float] | None = None,
    tau_detect: float = 1.0,
    z_alpha: float = 2.0,
    slew_max: Mapping[str, float] | None = None,
) -> dict[str, dict[str, dict[str, float]]]:
    """Compute pure, two-sided dynamic barrier margins for assets with danger limits."""
    sigma_est = sigma_est or {}
    vmax = vmax or {}
    slew_max = slew_max or {}
    margins: dict[str, dict[str, dict[str, float]]] = {}
    for asset in assets:
        value = current_values.get(asset.id)
        if value is None:
            continue
        barriers: list[tuple[str, float, float]] = []
        if asset.bounds.danger_above is not None:
            barriers.append(("upper", float(asset.bounds.danger_above) - float(value),
                             float(asset.bounds.danger_above) - float(asset.bounds.min)))
        if asset.bounds.danger_below is not None:
            barriers.append(("lower", float(value) - float(asset.bounds.danger_below),
                             float(asset.bounds.max) - float(asset.bounds.danger_below)))
        for side, h_now, headroom in barriers:
            if headroom <= 0:
                continue
            span = max(float(asset.bounds.max - asset.bounds.min), 1e-4)
            raw_margin = (z_alpha * max(0.0, float(sigma_est.get(asset.id, 0.0)))
                          + max(0.0, float(vmax.get(asset.id, 0.0))) * max(0.0, tau_detect)
                          + 0.02 * span)
            margin = min(0.45 * headroom, raw_margin)
            entry = {
                "asset_id": asset.id,
                "side": side,
                "h_now": h_now,
                "m_dyn": margin,
                "headroom": headroom,
                "headroom_pct": 100.0 * max(0.0, h_now) / span,
                "slew_max": float(slew_max.get(asset.id, 0.0)),
            }
            margins.setdefault(asset.id, {})[side] = entry
    return margins


def _safe_actuator_bounds(asset: AssetSpec) -> tuple[float, float]:
    """Derive actuator optimization bounds with additive span-relative safety margins."""
    lo = float(asset.bounds.min)
    hi = float(asset.bounds.max)
    margin = 0.02 * max(hi - lo, 1e-4)
    if asset.bounds.danger_above is not None:
        hi = min(hi, float(asset.bounds.danger_above) - margin)
    if asset.bounds.danger_below is not None:
        lo = max(lo, float(asset.bounds.danger_below) + margin)
    if lo > hi:
        mid = 0.5 * (lo + hi)
        return mid, mid
    return lo, hi


def _effective_scale(scm: LagAlignedInvertibleSCM, asset: AssetSpec, bounds: tuple[float, float]) -> float:
    span = max(bounds[1] - bounds[0], 1e-3)
    return max(scm.feature_stds.get(asset.id, 0.0), 0.1 * span, 1e-2)


def check_safety_violations(state: dict[str, float], manifest: FactoryManifest) -> list[str]:
    """Verify whether any asset in a counterfactual state violates physical bounds."""
    violations: list[str] = []
    for asset in manifest.assets:
        if asset.id not in state or asset.id in (manifest.target_metric, manifest.yield_metric):
            continue
        val = float(state[asset.id])
        if val < asset.bounds.min - 1e-6 or val > asset.bounds.max + 1e-6:
            violations.append(f"{asset.label} ({val:.2f}) outside [{asset.bounds.min}, {asset.bounds.max}]")
    return violations


def _solve_slsqp_recourse(
    scm: LagAlignedInvertibleSCM,
    factual_row: pd.Series,
    levers: list[AssetSpec],
    manifest: FactoryManifest,
    safe_threshold: float,
    maxiter: int,
) -> CounterfactualResult:
    """Shared smooth logit-space SLSQP solver for 1 or N controllable levers."""
    baseline_risk = float(np.clip(factual_row[manifest.target_metric], 0.0, 1.0))
    ym = manifest.yield_metric
    base_y = round(float(factual_row[ym]), 4) if ym and ym in factual_row else None

    if not levers:
        return CounterfactualResult(
            interventions={},
            baseline_risk=round(baseline_risk, 4),
            predicted_risk=round(baseline_risk, 4),
            risk_reduction=0.0,
            baseline_yield=base_y,
            predicted_yield=base_y,
            predicted_state={k: round(float(factual_row[k]), 4) for k in scm.topo_order},
            safety_violations=[],
        )

    if baseline_risk < 0.15:
        interventions = {a.id: round(float(factual_row[a.id]), 4) for a in levers}
        cf_state = scm.evaluate_counterfactual(interventions, factual_row)
        return CounterfactualResult(
            interventions=interventions,
            baseline_risk=round(baseline_risk, 4),
            predicted_risk=round(baseline_risk, 4),
            risk_reduction=0.0,
            baseline_yield=base_y,
            predicted_yield=round(float(cf_state[ym]), 4) if ym and ym in cf_state else None,
            predicted_state={k: round(float(v), 4) for k, v in cf_state.items()},
            safety_violations=check_safety_violations(cf_state, manifest),
            cbf_certified=True,
            min_cbf_margin=None,
        )

    bounds_list = [_safe_actuator_bounds(a) for a in levers] + [(0.0, 20.0)]
    x_factual = np.array([float(factual_row[a.id]) for a in levers], dtype=float)
    scales = np.array(
        [_effective_scale(scm, a, b) for a, b in zip(levers, bounds_list[:-1])],
        dtype=float,
    )
    safe_logit = float(_logit(safe_threshold))

    if scm.dag is not None:
        descendants = set().union(*(nx.descendants(scm.dag, lever.id) for lever in levers))
    else:
        descendants = set(scm.topo_order) - {lever.id for lever in levers}
    barrier_assets = [
        asset for asset in manifest.assets
        if asset.id in descendants and asset.id not in {lever.id for lever in levers}
        and (asset.bounds.danger_above is not None or asset.bounds.danger_below is not None)
        and asset.id in factual_row
    ]
    margin_data = compute_cbf_margins(barrier_assets, factual_row.to_dict())
    barrier_specs = [
        (asset, side, values)
        for asset in barrier_assets
        for side in ("upper", "lower")
        if (values := margin_data.get(asset.id, {}).get(side))
    ]

    init_x = np.array(
        [np.clip(a.nominal_value, b[0], b[1]) for a, b in zip(levers, bounds_list[:-1])],
        dtype=float,
    )
    init_cf = scm.evaluate_counterfactual({a.id: float(v) for a, v in zip(levers, init_x)}, factual_row)
    init_logit = float(_logit(init_cf[manifest.target_metric]))
    init_slack = float(np.clip(max(0.0, init_logit - safe_logit), 0.0, 20.0))
    x_init = np.concatenate([init_x, [init_slack]])

    def _to_interventions(vec: np.ndarray) -> dict[str, float]:
        return {a.id: float(vec[idx]) for idx, a in enumerate(levers)}

    def objective(vec: np.ndarray) -> float:
        x_vals = vec[:len(levers)]
        slack = float(vec[len(levers)])
        cbf_slacks = vec[len(levers) + 1:]
        return (float(np.sum(((x_vals - x_factual) / scales) ** 2))
                + 500.0 * (slack ** 2) + _CBF_SLACK_PENALTY * float(cbf_slacks @ cbf_slacks))

    def risk_constraint(vec: np.ndarray) -> float:
        slack = float(vec[len(levers)])
        cf = scm.evaluate_counterfactual(_to_interventions(vec), factual_row)
        return (safe_logit + slack) - float(_logit(cf[manifest.target_metric]))

    def cbf_constraint(vec: np.ndarray) -> np.ndarray:
        cf = scm.evaluate_counterfactual(_to_interventions(vec), factual_row)
        slack_values = vec[len(levers) + 1:]
        values: list[float] = []
        for idx, (asset, side, margin) in enumerate(barrier_specs):
            danger = asset.bounds.danger_above if side == "upper" else asset.bounds.danger_below
            h_cf = (float(danger) - float(cf[asset.id])) if side == "upper" else (float(cf[asset.id]) - float(danger))
            threshold = max(0.0, (1.0 - _CBF_GAMMA) * margin["h_now"]) + _CBF_GAMMA * margin["m_dyn"]
            values.append(h_cf + float(slack_values[idx]) - threshold)
        return np.asarray(values, dtype=float)

    x_init = np.concatenate([x_init, np.zeros(len(barrier_specs), dtype=float)])
    bounds_list.extend([(0.0, max(20.0, item[2]["headroom"])) for item in barrier_specs])
    constraints = [{"type": "ineq", "fun": risk_constraint}]
    if barrier_specs:
        constraints.append({"type": "ineq", "fun": cbf_constraint})
    res = minimize(
        objective,
        x0=x_init,
        method="SLSQP",
        bounds=bounds_list,
        constraints=constraints,
        options={"maxiter": maxiter, "ftol": 1e-6},
    )

    use_res = res.success or (len(res.x) == len(bounds_list) and objective(res.x) <= objective(x_init))
    opt_vec = res.x if use_res else x_init
    interventions = {
        a.id: round(float(np.clip(opt_vec[idx], bounds_list[idx][0], bounds_list[idx][1])), 4)
        for idx, a in enumerate(levers)
    }
    cf_state = scm.evaluate_counterfactual(interventions, factual_row)
    cbf_slacks = opt_vec[len(levers) + 1:]
    cbf_margins_after: list[float] = []
    cbf_residuals: list[float] = []
    for idx, (asset, side, margin) in enumerate(barrier_specs):
        danger = asset.bounds.danger_above if side == "upper" else asset.bounds.danger_below
        h_cf = (float(danger) - float(cf_state[asset.id])) if side == "upper" else (float(cf_state[asset.id]) - float(danger))
        threshold = max(0.0, (1.0 - _CBF_GAMMA) * margin["h_now"]) + _CBF_GAMMA * margin["m_dyn"]
        cbf_margins_after.append(h_cf)
        cbf_residuals.append(h_cf - threshold)
    max_slack = float(np.max(cbf_slacks)) if len(cbf_slacks) else 0.0
    cbf_warnings = ([f"CBF slack required for {asset.id}:{side} ({cbf_slacks[i]:.4g})"
                     for i, (asset, side, _) in enumerate(barrier_specs) if cbf_slacks[i] > 1e-4])
    pred_risk = float(np.clip(cf_state[manifest.target_metric], 0.0, 1.0))

    if pred_risk > baseline_risk:
        interventions = {a.id: round(float(factual_row[a.id]), 4) for a in levers}
        cf_state = scm.evaluate_counterfactual(interventions, factual_row)
        pred_risk = float(np.clip(cf_state[manifest.target_metric], 0.0, 1.0))
        cbf_slacks = np.zeros(len(barrier_specs), dtype=float)
        cbf_margins_after = []
        cbf_residuals = []
        for asset, side, margin in barrier_specs:
            danger = asset.bounds.danger_above if side == "upper" else asset.bounds.danger_below
            h_cf = (float(danger) - float(cf_state[asset.id])) if side == "upper" else (float(cf_state[asset.id]) - float(danger))
            threshold = max(0.0, (1.0 - _CBF_GAMMA) * margin["h_now"]) + _CBF_GAMMA * margin["m_dyn"]
            cbf_margins_after.append(h_cf)
            cbf_residuals.append(h_cf - threshold)
        cbf_warnings = [
            f"CBF slack required for {asset.id}:{side} ({max(0.0, -residual):.4g})"
            for (asset, side, _), residual in zip(barrier_specs, cbf_residuals)
            if residual < -1e-4
        ]

    pred_y = round(float(cf_state[ym]), 4) if ym and ym in cf_state else None
    return CounterfactualResult(
        interventions=interventions,
        baseline_risk=round(baseline_risk, 4),
        predicted_risk=round(pred_risk, 4),
        risk_reduction=round(baseline_risk - pred_risk, 4),
        baseline_yield=base_y,
        predicted_yield=pred_y,
        predicted_state={k: round(float(v), 4) for k, v in cf_state.items()},
        safety_violations=check_safety_violations(cf_state, manifest),
        cbf_certified=not cbf_warnings and max_slack <= 1e-4 and (not cbf_residuals or min(cbf_residuals) >= -1e-4),
        min_cbf_margin=round(min(cbf_margins_after), 6) if cbf_margins_after else None,
        cbf_warnings=cbf_warnings,
    )


def optimize_single_lever(
    scm: LagAlignedInvertibleSCM,
    factual_row: pd.Series,
    asset: AssetSpec,
    manifest: FactoryManifest,
    safe_threshold: float = 0.05,
) -> CounterfactualResult:
    """Find the smallest physical intervention on a single actuator to minimize failure risk."""
    return _solve_slsqp_recourse(scm, factual_row, [asset], manifest, safe_threshold, maxiter=60)


def optimize_joint_multi_lever(
    scm: LagAlignedInvertibleSCM,
    factual_row: pd.Series,
    manifest: FactoryManifest,
    lever_ids: list[str] | None = None,
    safe_threshold: float = 0.05,
) -> CounterfactualResult:
    """Solve joint minimum-effort intervention across multiple concurrent stage levers via SLSQP."""
    asset_map = {a.id: a for a in manifest.assets}
    excluded = {manifest.target_metric, manifest.yield_metric}
    if lever_ids is None:
        levers = [a for a in manifest.assets if a.domain_type in ACTIONABLE_DOMAINS and a.id not in excluded]
    else:
        levers = [
            asset_map[lid]
            for lid in lever_ids
            if lid in asset_map and lid not in excluded and asset_map[lid].domain_type in ACTIONABLE_DOMAINS
        ]
    return _solve_slsqp_recourse(scm, factual_row, levers, manifest, safe_threshold, maxiter=80)
