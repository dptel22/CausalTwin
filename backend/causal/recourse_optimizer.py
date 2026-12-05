"""Slack-regularized smooth two-sided shifted DT-CBF counterfactual recourse optimizer."""

from __future__ import annotations

import math

import networkx as nx
import numpy as np
import pandas as pd

from backend.causal.scm_engine import ACTIONABLE_DOMAINS, LagAlignedInvertibleSCM, _logit
from backend.models.schemas import AssetSpec, CbfMarginItem, CounterfactualResult, FactoryManifest

W_CBF_SLACK = 2000.0
DEFAULT_GAMMA_CBF = 0.35
DEFAULT_Z_ALPHA = 1.96
DEFAULT_TAU_DETECT = 1.0


def _safe_actuator_bounds(asset: AssetSpec) -> tuple[float, float]:
    """Derive actuator optimization bounds with additive 2% span-relative safety margins."""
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


def compute_slew_schedule(
    asset: AssetSpec,
    current_value: float,
    target_value: float,
    slew_fraction: float = 0.12,
) -> tuple[float, int]:
    """Compute per-tick actuator slew cap and multi-tick ramp step count for live PLC actuation."""
    span = max(float(asset.bounds.max - asset.bounds.min), 1e-4)
    slew_max = max(slew_fraction * span, 1e-3)
    delta = abs(float(target_value) - float(current_value))
    steps = 0 if delta <= 1e-4 else max(1, int(math.ceil(delta / slew_max)))
    return round(slew_max, 4), steps


def check_safety_violations(state: dict[str, float], manifest: FactoryManifest) -> list[str]:
    """Verify whether any asset in a counterfactual state violates physical [min, max] bounds."""
    violations: list[str] = []
    for asset in manifest.assets:
        if asset.id not in state or asset.id in (manifest.target_metric, manifest.yield_metric):
            continue
        val = float(state[asset.id])
        if val < asset.bounds.min - 1e-6 or val > asset.bounds.max + 1e-6:
            violations.append(f"{asset.label} ({val:.2f}) outside [{asset.bounds.min}, {asset.bounds.max}]")
    return violations


def _asset_headroom(asset: AssetSpec) -> float:
    """Compute nominal clearance between nominal operating value and active danger boundaries."""
    span = max(float(asset.bounds.max - asset.bounds.min), 1e-4)
    clearances: list[float] = []
    if asset.bounds.danger_above is not None:
        clearances.append(max(float(asset.bounds.danger_above) - float(asset.nominal_value), 0.05 * span))
    if asset.bounds.danger_below is not None:
        clearances.append(max(float(asset.nominal_value) - float(asset.bounds.danger_below), 0.05 * span))
    return min(clearances) if clearances else 0.25 * span


def compute_cbf_margins(
    state: dict[str, float],
    manifest: FactoryManifest,
    sigma_est: dict[str, float] | None = None,
    tau_detect: float = DEFAULT_TAU_DETECT,
    z_alpha: float = DEFAULT_Z_ALPHA,
) -> tuple[dict[str, CbfMarginItem], float | None, list[str]]:
    """Evaluate smooth two-sided DT-CBF barrier values h_now and bounded dynamic margins m_dyn."""
    margins: dict[str, CbfMarginItem] = {}
    warnings: list[str] = []
    min_margin: float | None = None

    for asset in manifest.assets:
        if asset.id not in state or asset.id in (manifest.target_metric, manifest.yield_metric):
            continue
        val = float(state[asset.id])
        span = max(float(asset.bounds.max - asset.bounds.min), 1e-4)
        headroom = _asset_headroom(asset)
        sigma_i = float((sigma_est or {}).get(asset.id, 0.02 * span))
        v_max = 0.03 * span
        raw_m = z_alpha * sigma_i + v_max * tau_detect + 0.02 * span
        m_dyn = min(0.45 * headroom, raw_m)

        h_candidates: list[float] = []
        if asset.bounds.danger_above is not None:
            h_candidates.append(float(asset.bounds.danger_above) - val)
        if asset.bounds.danger_below is not None:
            h_candidates.append(val - float(asset.bounds.danger_below))
        if not h_candidates:
            h_candidates.append(min(float(asset.bounds.max) - val, val - float(asset.bounds.min)))

        h_now = min(h_candidates)
        slew_max, _ = compute_slew_schedule(asset, val, asset.nominal_value)
        headroom_pct = float(np.clip((h_now / max(headroom, 1e-4)) * 100.0, 0.0, 100.0))
        certified = h_now >= -1e-4

        if not certified:
            warnings.append(f"{asset.label} barrier breached (h={h_now:.3f} {asset.unit}, m_dyn={m_dyn:.3f})")
        elif h_now < m_dyn:
            warnings.append(f"{asset.label} inside dynamic DT-CBF buffer (h={h_now:.3f} < m_dyn={m_dyn:.3f})")

        item = CbfMarginItem(
            asset_id=asset.id,
            h_now=round(h_now, 4),
            m_dyn=round(m_dyn, 4),
            headroom_pct=round(headroom_pct, 2),
            slew_max=slew_max,
            certified=certified,
        )
        margins[asset.id] = item
        if min_margin is None or h_now < min_margin:
            min_margin = h_now

    return margins, (round(min_margin, 4) if min_margin is not None else None), warnings


def _solve_slsqp_recourse(
    scm: LagAlignedInvertibleSCM,
    factual_row: pd.Series,
    levers: list[AssetSpec],
    manifest: FactoryManifest,
    safe_threshold: float,
    maxiter: int,
    sigma_est: dict[str, float] | None = None,
    gamma_cbf: float = DEFAULT_GAMMA_CBF,
    exogenous_offsets: dict[str, float] | None = None,
) -> CounterfactualResult:
    """Smooth logit-space SLSQP solver with two-sided shifted DT-CBF downstream constraints."""
    baseline_risk = float(np.clip(factual_row[manifest.target_metric], 0.0, 1.0))
    ym = manifest.yield_metric
    base_y = round(float(factual_row[ym]), 4) if ym and ym in factual_row else None

    factual_dict = {k: float(factual_row[k]) for k in scm.topo_order}
    if not levers:
        margins, min_m, cbf_warns = compute_cbf_margins(factual_dict, manifest, sigma_est=sigma_est)
        return CounterfactualResult(
            interventions={},
            baseline_risk=round(baseline_risk, 4),
            predicted_risk=round(baseline_risk, 4),
            risk_reduction=0.0,
            baseline_yield=base_y,
            predicted_yield=base_y,
            predicted_state={k: round(v, 4) for k, v in factual_dict.items()},
            safety_violations=check_safety_violations(factual_dict, manifest),
            cbf_certified=all(m.certified for m in margins.values()),
            min_cbf_margin=min_m,
            cbf_warnings=cbf_warns,
            cbf_margins=margins,
        )

    lever_id_set = {a.id for a in levers}
    asset_map = {a.id: a for a in manifest.assets}

    # Identify DAG-descendant downstream sensors (j not in levers) with danger limits for two-sided DT-CBF
    descendants: set[str] = set()
    if scm.dag is not None:
        for lid in lever_id_set:
            if lid in scm.dag:
                descendants.update(nx.descendants(scm.dag, lid))

    cbf_targets: list[tuple[str, str, float, float]] = []
    factual_margins, _, _ = compute_cbf_margins(factual_dict, manifest, sigma_est=sigma_est)
    for aid in scm.topo_order:
        if aid in lever_id_set or aid in (manifest.target_metric, manifest.yield_metric):
            continue
        if descendants and aid not in descendants:
            continue
        asset = asset_map.get(aid)
        if asset is None:
            continue
        m_dyn = factual_margins[aid].m_dyn if aid in factual_margins else 0.02 * max(asset.bounds.max - asset.bounds.min, 1e-4)
        f_val = factual_dict[aid]
        if asset.bounds.danger_above is not None:
            h_now_hi = float(asset.bounds.danger_above) - f_val
            rhs_hi = max(0.0, (1.0 - gamma_cbf) * h_now_hi) + gamma_cbf * m_dyn
            cbf_targets.append((aid, "hi", float(asset.bounds.danger_above), rhs_hi))
        if asset.bounds.danger_below is not None:
            h_now_lo = f_val - float(asset.bounds.danger_below)
            rhs_lo = max(0.0, (1.0 - gamma_cbf) * h_now_lo) + gamma_cbf * m_dyn
            cbf_targets.append((aid, "lo", float(asset.bounds.danger_below), rhs_lo))

    n_levers = len(levers)
    n_cbf = len(cbf_targets)
    bounds_list = [_safe_actuator_bounds(a) for a in levers] + [(0.0, 20.0)] + [(0.0, 500.0)] * n_cbf
    x_factual = np.array([float(factual_row[a.id]) for a in levers], dtype=float)
    scales = np.array(
        [_effective_scale(scm, a, b) for a, b in zip(levers, bounds_list[:n_levers])],
        dtype=float,
    )
    safe_logit = float(_logit(safe_threshold))

    init_x = np.array(
        [np.clip(a.nominal_value, b[0], b[1]) for a, b in zip(levers, bounds_list[:n_levers])],
        dtype=float,
    )
    init_cf = scm.evaluate_counterfactual(
        {a.id: float(v) for a, v in zip(levers, init_x)},
        factual_row,
        exogenous_offsets=exogenous_offsets,
    )
    init_logit = float(_logit(init_cf[manifest.target_metric]))
    init_risk_slack = float(np.clip(max(0.0, init_logit - safe_logit), 0.0, 20.0))

    init_cbf_slacks: list[float] = []
    for aid, side, limit_v, rhs in cbf_targets:
        cf_v = float(init_cf[aid])
        h_cf = (limit_v - cf_v) if side == "hi" else (cf_v - limit_v)
        init_cbf_slacks.append(float(np.clip(max(0.0, rhs - h_cf), 0.0, 500.0)))

    x_init = np.concatenate([init_x, [init_risk_slack], init_cbf_slacks])
    n_total = len(x_init)
    inv_scales_sq = 1.0 / (scales ** 2)

    # Exact 1-pass analytic sensitivity Jacobian: since SCM mechanisms are affine in state/logit space,
    # delta_node(x) = delta_node(init_x) + sens[node] . (x - init_x)
    sens = scm.compute_sensitivity_matrix([a.id for a in levers])
    target_sens = sens.get(manifest.target_metric, np.zeros(n_levers, dtype=float))
    base_target_logit = float(_logit(init_cf[manifest.target_metric]))

    def objective(vec: np.ndarray) -> float:
        dx = vec[:n_levers] - x_factual
        r_slack = float(vec[n_levers])
        c_slacks = vec[n_levers + 1 :]
        cbf_pen = W_CBF_SLACK * float(np.dot(c_slacks, c_slacks)) if n_cbf > 0 else 0.0
        return float(np.dot(dx * dx, inv_scales_sq)) + 500.0 * (r_slack * r_slack) + cbf_pen

    def objective_jac(vec: np.ndarray) -> np.ndarray:
        grad = np.zeros(n_total, dtype=float)
        grad[:n_levers] = 2.0 * (vec[:n_levers] - x_factual) * inv_scales_sq
        grad[n_levers] = 1000.0 * float(vec[n_levers])
        if n_cbf > 0:
            grad[n_levers + 1 :] = (2.0 * W_CBF_SLACK) * vec[n_levers + 1 :]
        return grad

    risk_jac_vec = np.zeros(n_total, dtype=float)
    risk_jac_vec[:n_levers] = -target_sens
    risk_jac_vec[n_levers] = 1.0

    def risk_constraint(vec: np.ndarray) -> float:
        r_slack = float(vec[n_levers])
        pred_logit = base_target_logit + float(np.dot(target_sens, vec[:n_levers] - init_x))
        return (safe_logit + r_slack) - pred_logit

    constraints: list[dict[str, object]] = [
        {"type": "ineq", "fun": risk_constraint, "jac": lambda _v, j=risk_jac_vec: j}
    ]

    for c_idx, (aid, side, limit_v, rhs) in enumerate(cbf_targets):
        base_val = float(init_cf[aid])
        node_sens = sens.get(aid, np.zeros(n_levers, dtype=float))
        sign = -1.0 if side == "hi" else 1.0
        slack_pos = n_levers + 1 + c_idx
        c_jac = np.zeros(n_total, dtype=float)
        c_jac[:n_levers] = sign * node_sens
        c_jac[slack_pos] = 1.0
        base_h = (limit_v - base_val) if side == "hi" else (base_val - limit_v)

        def _make_cbf_con(b_h: float, s_vec: np.ndarray, s_sign: float, t_rhs: float, s_pos: int):
            def _con(vec: np.ndarray) -> float:
                h_cf = b_h + s_sign * float(np.dot(s_vec, vec[:n_levers] - init_x))
                return h_cf + float(vec[s_pos]) - t_rhs
            return _con

        constraints.append(
            {
                "type": "ineq",
                "fun": _make_cbf_con(base_h, node_sens, sign, rhs, slack_pos),
                "jac": lambda _v, j=c_jac: j,
            }
        )

    from scipy.optimize import minimize

    res = minimize(
        objective,
        x0=x_init,
        jac=objective_jac,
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
    cf_state = scm.evaluate_counterfactual(interventions, factual_row, exogenous_offsets=exogenous_offsets)
    pred_risk = float(np.clip(cf_state[manifest.target_metric], 0.0, 1.0))

    if pred_risk > baseline_risk:
        interventions = {a.id: round(float(factual_row[a.id]), 4) for a in levers}
        cf_state = scm.evaluate_counterfactual(interventions, factual_row, exogenous_offsets=exogenous_offsets)
        pred_risk = float(np.clip(cf_state[manifest.target_metric], 0.0, 1.0))

    max_slack = 0.0
    for aid, side, limit_v, rhs in cbf_targets:
        val = float(cf_state[aid])
        h_cf = (limit_v - val) if side == "hi" else (val - limit_v)
        max_slack = max(max_slack, max(0.0, rhs - h_cf))

    post_margins, min_margin, cbf_warnings = compute_cbf_margins(cf_state, manifest, sigma_est=sigma_est)
    cbf_certified = (max_slack <= 1e-4) and all(m.certified for m in post_margins.values())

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
        cbf_certified=cbf_certified,
        min_cbf_margin=min_margin,
        cbf_warnings=cbf_warnings,
        cbf_margins=post_margins,
    )


def optimize_single_lever(
    scm: LagAlignedInvertibleSCM,
    factual_row: pd.Series,
    asset: AssetSpec,
    manifest: FactoryManifest,
    safe_threshold: float = 0.05,
    sigma_est: dict[str, float] | None = None,
    exogenous_offsets: dict[str, float] | None = None,
) -> CounterfactualResult:
    """Find the smallest DT-CBF certified physical intervention on a single actuator."""
    return _solve_slsqp_recourse(
        scm,
        factual_row,
        [asset],
        manifest,
        safe_threshold,
        maxiter=60,
        sigma_est=sigma_est,
        exogenous_offsets=exogenous_offsets,
    )


def optimize_joint_multi_lever(
    scm: LagAlignedInvertibleSCM,
    factual_row: pd.Series,
    manifest: FactoryManifest,
    lever_ids: list[str] | None = None,
    safe_threshold: float = 0.05,
    sigma_est: dict[str, float] | None = None,
    exogenous_offsets: dict[str, float] | None = None,
) -> CounterfactualResult:
    """Solve joint minimum-effort DT-CBF intervention across concurrent stage levers via SLSQP."""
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
    return _solve_slsqp_recourse(
        scm,
        factual_row,
        levers,
        manifest,
        safe_threshold,
        maxiter=80,
        sigma_est=sigma_est,
        exogenous_offsets=exogenous_offsets,
    )
