"""Lag-aligned invertible structural causal model with pure-NumPy closed-form Ridge/IRLS (zero sklearn)."""

from __future__ import annotations

import networkx as nx
import numpy as np
import pandas as pd

from backend.ingestion.factory_loader import compute_robust_baseline
from backend.models.schemas import (
    DomainActionType,
    FactoryManifest,
    RootCauseItem,
    ScmMechanismSpec,
    ScmSnapshot,
)

ACTIONABLE_DOMAINS = {
    DomainActionType.SOFTWARE_PLC_CONTROL,
    DomainActionType.HARDWARE_MAINTENANCE,
    DomainActionType.PROCESS_OPTIMIZATION,
}


def _logit(p: np.ndarray | float) -> np.ndarray | float:
    clipped = np.clip(p, 1e-4, 1.0 - 1e-4)
    return np.log(clipped / (1.0 - clipped))


def _sigmoid(z: np.ndarray | float) -> np.ndarray | float:
    z_clip = np.clip(z, -30.0, 30.0)
    return 1.0 / (1.0 + np.exp(-z_clip))


def _fit_ridge_closed_form(X_std: np.ndarray, y: np.ndarray, alpha: float = 0.5) -> tuple[np.ndarray, float]:
    """Exact closed-form standardized Ridge matching sklearn.linear_model.Ridge(alpha=0.5) to <1e-12."""
    y_mean = float(np.mean(y))
    y_centered = y - y_mean
    p = X_std.shape[1]
    XtX = X_std.T @ X_std
    XtX[np.diag_indices(p)] += alpha
    Xty = X_std.T @ y_centered
    try:
        w = np.linalg.solve(XtX, Xty)
    except np.linalg.LinAlgError:
        w = np.linalg.lstsq(XtX, Xty, rcond=None)[0]
    return w, y_mean


def _fit_logistic_irls(X_std: np.ndarray, y: np.ndarray, C: float = 2.0, max_iter: int = 25) -> tuple[np.ndarray, float]:
    """Damped L2-regularized Newton-Raphson IRLS matching sklearn LogisticRegression(C=2.0)."""
    n, p = X_std.shape
    reg_lambda = 1.0 / max(C, 1e-6)
    X_aug = np.column_stack([np.ones(n, dtype=float), X_std])
    beta = np.zeros(p + 1, dtype=float)
    p_init = float(np.clip(np.mean(y), 1e-4, 1.0 - 1e-4))
    beta[0] = float(np.log(p_init / (1.0 - p_init)))

    reg_diag = np.zeros(p + 1, dtype=float)
    reg_diag[1:] = reg_lambda

    for _ in range(max_iter):
        eta = np.clip(X_aug @ beta, -25.0, 25.0)
        prob = 1.0 / (1.0 + np.exp(-eta))
        w = np.maximum(prob * (1.0 - prob), 1e-6)
        grad = X_aug.T @ (prob - y) + reg_diag * beta
        H = (X_aug.T * w) @ X_aug
        H[np.diag_indices(p + 1)] += reg_diag + 1e-6
        try:
            step = np.linalg.solve(H, grad)
        except np.linalg.LinAlgError:
            step = np.linalg.lstsq(H, grad, rcond=None)[0]
        beta -= step
        if float(np.max(np.abs(step))) < 1e-6:
            break
    return beta[1:], float(beta[0])


class LagAlignedInvertibleSCM:
    """Deterministic Pearl Level-3 SCM with pure-NumPy Ridge/IRLS mechanisms and 1-pass analytic Jacobian."""

    def __init__(self, target_metric: str, yield_metric: str | None = None) -> None:
        self.target_metric = target_metric
        self.yield_metric = yield_metric
        self.dag: nx.DiGraph | None = None
        self.topo_order: list[str] = []
        self.parents: dict[str, list[str]] = {}
        self.weights: dict[str, dict[str, float]] = {}
        self.intercepts: dict[str, float] = {}
        self.gammas: dict[str, float] = {}
        self.is_logit: dict[str, bool] = {}
        self.baseline_medians: dict[str, float] = {}
        self.feature_stds: dict[str, float] = {}

    def fit(
        self,
        dag: nx.DiGraph,
        df: pd.DataFrame,
        effective_lags: dict[tuple[str, str], int] | None = None,
    ) -> None:
        """Fit standardized lag-aligned structural equations on the observed window."""
        if not nx.is_directed_acyclic_graph(dag):
            raise ValueError("SCM requires a directed acyclic graph.")

        self.dag = dag
        self.topo_order = list(nx.topological_sort(dag))
        lags = effective_lags or {}

        if self.target_metric in df.columns and int((df[self.target_metric] < 0.2).sum()) >= 15:
            base_df = df[df[self.target_metric] < 0.2]
        else:
            base_df = df.iloc[: min(100, max(20, len(df) // 4))]

        col_cache = {node: df[node].to_numpy(dtype=float, copy=False) for node in self.topo_order}
        for node in self.topo_order:
            med, scale = compute_robust_baseline(base_df[node])
            self.baseline_medians[node] = med
            arr = col_cache[node]
            sd = float(np.std(arr, ddof=1)) if len(arr) > 1 else 0.0
            self.feature_stds[node] = max(sd, scale, 1e-4)

        max_lag = max([lags.get((u, v), 0) for u, v in dag.edges()] + [1])
        start_idx = min(max_lag, max(0, len(df) - 10))

        for node in self.topo_order:
            pa = list(dag.predecessors(node))
            self.parents[node] = pa
            is_prob = node == self.target_metric
            self.is_logit[node] = is_prob

            raw_y = col_cache[node]
            y_slice = raw_y[start_idx:]
            unique_vals = set(np.unique(np.round(y_slice, 6)).tolist())
            is_binary_target = is_prob and unique_vals.issubset({0.0, 1.0}) and len(unique_vals) == 2

            if not pa:
                y_target = (_logit(raw_y) if is_prob else raw_y)[start_idx:]
                self.weights[node] = {}
                self.intercepts[node] = float(np.mean(y_target))
                self.gammas[node] = 1.0
                continue

            if is_binary_target:
                cols_x: list[np.ndarray] = []
                for p in pa:
                    tau = min(lags.get((p, node), 0), start_idx)
                    p_arr = col_cache[p]
                    end = len(df) - tau if tau > 0 else len(df)
                    cols_x.append(p_arr[start_idx - tau : end])
                X_raw = np.column_stack(cols_x)
                x_mean = X_raw.mean(axis=0)
                raw_std = X_raw.std(axis=0)
                active_mask = raw_std > 1e-8
                x_std = np.where(active_mask, raw_std, 1.0)
                X_std = np.where(active_mask, (X_raw - x_mean) / x_std, 0.0)

                coef_std, intercept_std = _fit_logistic_irls(X_std, y_slice.astype(float), C=2.0)
                unscaled_coefs = np.where(active_mask, coef_std / x_std, 0.0)
                self.weights[node] = {p: float(c) for p, c in zip(pa, unscaled_coefs)}
                self.intercepts[node] = float(intercept_std - float(np.sum(unscaled_coefs * x_mean)))
                self.gammas[node] = 1.0
                continue

            y_series = _logit(raw_y) if is_prob else raw_y
            y_target = y_series[start_idx:]

            cols_x = []
            col_names: list[str] = []
            has_lagged_parent = (not is_prob) and any(lags.get((p, node), 0) >= 1 for p in pa)
            if has_lagged_parent and start_idx >= 1:
                cols_x.append(y_series[start_idx - 1 : len(df) - 1])
                col_names.append("__self_lag__")

            for p in pa:
                tau = min(lags.get((p, node), 0), start_idx)
                p_arr = col_cache[p]
                if p == self.target_metric:
                    p_arr = _logit(p_arr)
                end = len(df) - tau if tau > 0 else len(df)
                cols_x.append(p_arr[start_idx - tau : end])
                col_names.append(p)

            X_raw = np.column_stack(cols_x)
            x_mean = X_raw.mean(axis=0)
            raw_std = X_raw.std(axis=0)
            active_mask = raw_std > 1e-8
            x_std = np.where(active_mask, raw_std, 1.0)
            X_std = np.where(active_mask, (X_raw - x_mean) / x_std, 0.0)

            coef_std, intercept_std = _fit_ridge_closed_form(X_std, y_target, alpha=0.5)
            unscaled_coefs = np.where(active_mask, coef_std / x_std, 0.0)
            self.intercepts[node] = float(intercept_std - float(np.sum(unscaled_coefs * x_mean)))

            rho = 0.0
            w_map: dict[str, float] = {}
            for cname, coef in zip(col_names, unscaled_coefs):
                if cname == "__self_lag__":
                    rho = float(np.clip(coef, -0.75, 0.75))
                else:
                    w_map[cname] = float(coef)
            self.gammas[node] = 1.0 / (1.0 - rho)
            self.weights[node] = w_map

    def compute_sensitivity_matrix(self, lever_ids: list[str]) -> dict[str, np.ndarray]:
        """Compute exact analytic sensitivity d(node_linear_delta)/d(lever_k) in ONE O(|E|) topological pass."""
        n_levers = len(lever_ids)
        lever_pos = {lid: idx for idx, lid in enumerate(lever_ids)}
        sens: dict[str, np.ndarray] = {}
        for node in self.topo_order:
            if node in lever_pos:
                vec = np.zeros(n_levers, dtype=float)
                vec[lever_pos[node]] = 1.0
                sens[node] = vec
                continue
            pa = self.parents.get(node, [])
            if not pa:
                sens[node] = np.zeros(n_levers, dtype=float)
                continue
            gamma = self.gammas.get(node, 1.0)
            w_map = self.weights.get(node, {})
            acc = np.zeros(n_levers, dtype=float)
            for p in pa:
                w = w_map.get(p, 0.0)
                if w != 0.0 and p in sens:
                    acc += (gamma * w) * sens[p]
            sens[node] = acc
        return sens

    def abduct_noise(self, factual_row: pd.Series) -> dict[str, float]:
        """Step 1 (Abduction): compute structural noise offsets U_j = x_j - (c_j + gamma_j * sum w_ji * x_i)."""
        noise: dict[str, float] = {}
        for node in self.topo_order:
            val = float(factual_row[node])
            if self.is_logit.get(node, False):
                val = float(_logit(val))
            pa = self.parents.get(node, [])
            if not pa:
                noise[node] = val
                continue
            gamma = self.gammas.get(node, 1.0)
            w_map = self.weights.get(node, {})
            pred = self.intercepts.get(node, 0.0) + gamma * sum(
                w_map.get(p, 0.0) * (float(_logit(factual_row[p])) if self.is_logit.get(p, False) else float(factual_row[p]))
                for p in pa
            )
            noise[node] = val - pred
        return noise

    def evaluate_counterfactual(
        self,
        interventions: dict[str, float],
        factual_row: pd.Series | dict[str, float],
        abducted_noise: dict[str, float] | None = None,
        exogenous_offsets: dict[str, float] | None = None,
    ) -> dict[str, float]:
        """Steps 2-3 (Action & Prediction): exact deterministic topological counterfactual pass (<0.1ms)."""
        _ = abducted_noise
        deltas: dict[str, float] = {}
        cf_values: dict[str, float] = {}

        for node in self.topo_order:
            factual_val = float(factual_row[node])
            if node in interventions:
                new_val = float(interventions[node])
                cf_values[node] = new_val
                deltas[node] = (
                    float(_logit(new_val) - _logit(factual_val))
                    if self.is_logit.get(node, False)
                    else (new_val - factual_val)
                )
                continue

            exo = float((exogenous_offsets or {}).get(node, 0.0))
            pa = self.parents.get(node, [])
            if not pa:
                parent_shift = 0.0
            else:
                gamma = self.gammas.get(node, 1.0)
                w_map = self.weights.get(node, {})
                parent_shift = gamma * sum(w_map.get(p, 0.0) * deltas.get(p, 0.0) for p in pa)

            lin_shift = parent_shift + exo
            if lin_shift == 0.0:
                cf_values[node] = factual_val
                deltas[node] = 0.0
                continue

            deltas[node] = lin_shift
            if self.is_logit.get(node, False):
                cf_values[node] = float(_sigmoid(_logit(factual_val) + lin_shift))
            else:
                cf_values[node] = factual_val + lin_shift

        return cf_values

    def export_scm_snapshot(self, factual_row: pd.Series | dict[str, float]) -> ScmSnapshot:
        """Export lightweight (<2 KB) snapshot enabling exact 60-FPS client-side mirror."""
        factual_values = {node: round(float(factual_row[node]), 6) for node in self.topo_order}
        mechanisms = {
            node: ScmMechanismSpec(
                gamma=round(self.gammas.get(node, 1.0), 8),
                is_logit=self.is_logit.get(node, False),
                weights={p: round(w, 8) for p, w in self.weights.get(node, {}).items()},
            )
            for node in self.topo_order
        }
        return ScmSnapshot(
            topo_order=list(self.topo_order),
            factual_values=factual_values,
            mechanisms=mechanisms,
        )

    def decompose_root_causes(
        self,
        factual_row: pd.Series,
        manifest: FactoryManifest,
        min_share: float = 0.05,
    ) -> list[RootCauseItem]:
        """Quantify each actionable/root ancestor's causal share without non-ancestor leaks."""
        if self.dag is None:
            raise RuntimeError("SCM must be fitted before decomposing root causes.")

        asset_map = {a.id: a for a in manifest.assets}
        baseline_risk = float(np.clip(factual_row[self.target_metric], 0.0, 1.0))
        if baseline_risk < 0.15:
            return []
        ancestors = nx.ancestors(self.dag, self.target_metric)

        raw_contributions: list[tuple[str, float, float, float]] = []
        factual_logit = float(_logit(baseline_risk)) if self.is_logit.get(self.target_metric, False) else baseline_risk

        for asset in manifest.assets:
            aid = asset.id
            if aid in (self.target_metric, self.yield_metric) or aid not in ancestors:
                continue

            factual_val = float(factual_row[aid])
            nominal_val = float(self.baseline_medians.get(aid, asset.nominal_value))
            z_score = abs(factual_val - nominal_val) / max(self.feature_stds.get(aid, 1.0), 1e-4)

            is_actionable = asset.domain_type in ACTIONABLE_DOMAINS
            is_root = self.dag.in_degree(aid) == 0
            if not (is_actionable or is_root):
                continue

            cf = self.evaluate_counterfactual({aid: nominal_val}, factual_row)
            risk_after = float(np.clip(cf[self.target_metric], 0.0, 1.0))
            cf_logit = float(_logit(risk_after)) if self.is_logit.get(self.target_metric, False) else risk_after
            effect_mag = max(0.0, factual_logit - cf_logit)
            raw_contributions.append((aid, effect_mag, risk_after, z_score))

        total_effect = sum(item[1] for item in raw_contributions)
        if total_effect < 0.05:
            return []
        items: list[RootCauseItem] = []
        for aid, eff, risk_after, z_score in raw_contributions:
            share = (eff / total_effect) if total_effect > 1e-6 else 0.0
            asset = asset_map[aid]
            if share < min_share and not (asset.domain_type in ACTIONABLE_DOMAINS and z_score >= 1.5 and eff > 1e-4):
                continue

            items.append(
                RootCauseItem(
                    asset_id=aid,
                    label=asset.label,
                    domain_type=asset.domain_type,
                    stage=asset.stage,
                    current_value=round(float(factual_row[aid]), 4),
                    nominal_value=round(float(self.baseline_medians.get(aid, asset.nominal_value)), 4),
                    z_score=round(float(z_score), 3),
                    attribution_share=round(float(np.clip(share, 0.0, 1.0)), 4),
                    predicted_risk_if_fixed_alone=round(float(risk_after), 4),
                    plain_reason=(
                        f"{asset.label} shifted from {self.baseline_medians.get(aid, asset.nominal_value):.2f} "
                        f"to {float(factual_row[aid]):.2f} {asset.unit}; restoring it alone cuts risk to {risk_after * 100:.1f}%."
                    ),
                )
            )

        items.sort(key=lambda r: (r.attribution_share, r.z_score), reverse=True)
        return items


def evaluate_scm_snapshot(
    snapshot: ScmSnapshot,
    interventions: dict[str, float],
    exogenous_offsets: dict[str, float] | None = None,
) -> dict[str, float]:
    """Evaluate a serialized ScmSnapshot deterministically with optional exogenous offsets."""
    deltas: dict[str, float] = {}
    cf: dict[str, float] = {}

    for node in snapshot.topo_order:
        f_val = float(snapshot.factual_values.get(node, 0.0))
        mech = snapshot.mechanisms.get(node)
        if mech is None:
            cf[node] = f_val
            deltas[node] = 0.0
            continue
        if node in interventions:
            n_val = float(interventions[node])
            cf[node] = n_val
            deltas[node] = float(_logit(n_val) - _logit(f_val)) if mech.is_logit else (n_val - f_val)
            continue

        exo = float((exogenous_offsets or {}).get(node, 0.0))
        if not mech.weights:
            parent_shift = 0.0
        else:
            weighted_sum = sum(weight * deltas.get(parent_id, 0.0) for parent_id, weight in mech.weights.items())
            parent_shift = mech.gamma * weighted_sum

        lin = parent_shift + exo
        if lin == 0.0:
            cf[node] = f_val
            deltas[node] = 0.0
            continue

        deltas[node] = lin
        cf[node] = float(_sigmoid(_logit(f_val) + lin)) if mech.is_logit else (f_val + lin)

    return cf
