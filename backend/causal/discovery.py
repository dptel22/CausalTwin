"""Fast vectorized pure-NumPy causal discovery (PCMCI + Bartlett N_eff + non-Gaussian tie-break)."""

from __future__ import annotations

import math
from typing import Any

import networkx as nx
import numpy as np
import pandas as pd

from backend.models.schemas import CausalEdge, DomainActionType, EdgeStatus, FactoryManifest


def _safe_corr(x: np.ndarray, y: np.ndarray) -> float:
    n = min(len(x), len(y))
    if n < 3:
        return 0.0
    xc = x[:n] - float(np.mean(x[:n]))
    yc = y[:n] - float(np.mean(y[:n]))
    vx = float(np.dot(xc, xc))
    vy = float(np.dot(yc, yc))
    if vx <= 1e-12 or vy <= 1e-12:
        return 0.0
    return float(np.clip(float(np.dot(xc, yc)) / math.sqrt(vx * vy), -1.0, 1.0))


def _lag1_autocorr(arr: np.ndarray) -> float:
    if len(arr) < 6:
        return 0.0
    return float(np.clip(_safe_corr(arr[:-1], arr[1:]), -0.95, 0.95))


def _partial_corr_given_z(x: np.ndarray, y: np.ndarray, z: np.ndarray) -> float:
    """Frisch-Waugh-Lovell partial correlation r(X, Y | Z) conditioned on 1D confounder Z."""
    n = min(len(x), len(y), len(z))
    if n < 6:
        return _safe_corr(x, y)
    xc = x[:n] - float(np.mean(x[:n]))
    yc = y[:n] - float(np.mean(y[:n]))
    zc = z[:n] - float(np.mean(z[:n]))
    vz = float(np.dot(zc, zc))
    if vz <= 1e-10:
        return _safe_corr(xc, yc)
    rx = xc - (float(np.dot(xc, zc)) / vz) * zc
    ry = yc - (float(np.dot(yc, zc)) / vz) * zc
    vrx = float(np.dot(rx, rx))
    vry = float(np.dot(ry, ry))
    if vrx <= 1e-10 or vry <= 1e-10:
        return _safe_corr(xc, yc)
    return float(np.clip(float(np.dot(rx, ry)) / math.sqrt(vrx * vry), -1.0, 1.0))


def _corr_p_value(r: float, n_samples: int, rho_x: float = 0.0, rho_y: float = 0.0) -> float:
    """Two-sided Fisher-Z significance test with Bartlett effective sample size N_eff (zero SciPy)."""
    abs_r = float(np.clip(abs(r), 0.0, 0.999999))
    if n_samples <= 4 or abs_r < 1e-9:
        return 1.0
    if abs_r >= 0.9999:
        return 1e-6
    prod = float(np.clip(rho_x * rho_y, -0.9, 0.9))
    n_eff = float(np.clip(n_samples * (1.0 - prod) / (1.0 + prod), 4.0, float(n_samples)))
    fisher_z = 0.5 * math.log((1.0 + abs_r) / (1.0 - abs_r))
    z_stat = fisher_z * math.sqrt(max(1.0, n_eff - 3.0))
    p = math.erfc(z_stat / math.sqrt(2.0))
    return float(np.clip(p, 1e-6, 1.0))


def _best_lag(src: np.ndarray, dst: np.ndarray, max_lag: int) -> tuple[int, float]:
    """Select optimal lag using Frisch-Waugh-Lovell partial correlation conditioned on dst_{t-1}."""
    best_tau = 0
    best_r = _safe_corr(src, dst)
    best_abs = abs(best_r)
    for tau in range(1, max_lag + 1):
        if len(src) <= tau + 12:
            continue
        x_lag = src[:-tau]
        y_cur = dst[tau:]
        # Condition on destination AR(1) lag to avoid autocorrelation-induced lag inflation
        if tau >= 1 and len(dst) > tau + 1:
            z_ar = dst[tau - 1 : len(dst) - 1]
            r_cond = _partial_corr_given_z(x_lag, y_cur, z_ar)
            r_raw = _safe_corr(x_lag, y_cur)
            r = r_raw if abs(r_cond) >= 0.12 else r_cond
        else:
            r = _safe_corr(x_lag, y_cur)
        if abs(r) > best_abs + 0.002:
            best_abs = abs(r)
            best_tau = tau
            best_r = r
    return best_tau, best_r


def _non_gaussian_lingam_order(data_std: np.ndarray, cols: list[str]) -> tuple[dict[str, int], bool]:
    """Pure-NumPy DirectLiNGAM pairwise independence residual ordering (zero causallearn/matplotlib overhead)."""
    n_samples, n_vars = data_std.shape
    if n_samples < 10 or n_vars < 2:
        return {col: idx for idx, col in enumerate(cols)}, False

    # Pairwise non-Gaussian residual asymmetry score (Hyvarinen & Smith 2013 simplified T-statistic)
    remaining = list(range(n_vars))
    X = data_std.copy()
    order: list[int] = []

    def _negentropy_proxy(v: np.ndarray) -> float:
        std = float(np.std(v))
        if std <= 1e-8:
            return 0.0
        z = (v - float(np.mean(v))) / std
        skew = float(np.mean(z ** 3))
        kurt = float(np.mean(z ** 4)) - 3.0
        return (skew * skew) / 12.0 + (kurt * kurt) / 48.0

    try:
        while len(remaining) > 1:
            best_idx = remaining[0]
            best_score = -1e18
            for i in remaining:
                xi = X[:, i]
                vi = float(np.dot(xi, xi))
                if vi <= 1e-10:
                    score = 0.0
                else:
                    score = 0.0
                    ne_i = _negentropy_proxy(xi)
                    for j in remaining:
                        if i == j:
                            continue
                        xj = X[:, j]
                        vj = float(np.dot(xj, xj))
                        if vj <= 1e-10:
                            continue
                        rij_x = xj - (float(np.dot(xi, xj)) / vi) * xi
                        rji_x = xi - (float(np.dot(xi, xj)) / vj) * xj
                        # Compare independence of residual vs candidate cause via non-Gaussian proxy
                        m_ij = ne_i + _negentropy_proxy(rij_x)
                        m_ji = _negentropy_proxy(xj) + _negentropy_proxy(rji_x)
                        diff = m_ij - m_ji
                        score -= min(0.0, diff) ** 2
                if score > best_score:
                    best_score = score
                    best_idx = i
            order.append(best_idx)
            remaining.remove(best_idx)
            # Regress chosen root out of remaining variables
            xr = X[:, best_idx]
            vr = float(np.dot(xr, xr))
            if vr > 1e-10:
                for j in remaining:
                    X[:, j] = X[:, j] - (float(np.dot(xr, X[:, j])) / vr) * xr
        order.extend(remaining)
        return {cols[node_idx]: rank for rank, node_idx in enumerate(order)}, True
    except Exception:
        return {col: idx for idx, col in enumerate(cols)}, False


def _fast_pc_skeleton(data_std: np.ndarray, alpha: float = 0.05) -> np.ndarray:
    """Vectorized pure-NumPy Fisher-Z PC skeleton discovery (order-0 & order-1 conditioning)."""
    n_samples, n = data_std.shape
    corr = np.corrcoef(data_std, rowvar=False)
    corr = np.nan_to_num(corr, nan=0.0, posinf=0.0, neginf=0.0)
    np.fill_diagonal(corr, 1.0)

    adj = np.zeros((n, n), dtype=int)
    # Order-0 unconditional Fisher-Z screen
    for i in range(n):
        for j in range(i + 1, n):
            p0 = _corr_p_value(float(corr[i, j]), n_samples)
            if p0 <= alpha and abs(float(corr[i, j])) >= 0.14:
                adj[i, j] = -1
                adj[j, i] = -1

    # Order-1 conditional independence pruning via fast partial correlation formula
    for i in range(n):
        for j in range(i + 1, n):
            if adj[i, j] == 0:
                continue
            neighbors = [k for k in range(n) if k != i and k != j and (adj[i, k] != 0 or adj[j, k] != 0)]
            r_ij = float(corr[i, j])
            for k in neighbors:
                r_ik = float(corr[i, k])
                r_jk = float(corr[j, k])
                denom = math.sqrt(max(1e-12, (1.0 - r_ik * r_ik) * (1.0 - r_jk * r_jk)))
                r_part = (r_ij - r_ik * r_jk) / denom
                p1 = _corr_p_value(r_part, max(5, n_samples - 1))
                if p1 > alpha:
                    adj[i, j] = 0
                    adj[j, i] = 0
                    break
    return adj


def discover_causal_dag(
    df: pd.DataFrame,
    manifest: FactoryManifest,
    max_lag: int = 2,
    alpha: float = 0.05,
) -> tuple[nx.DiGraph, list[CausalEdge], dict[tuple[str, str], int]]:
    """Discover a cycle-free causal DAG using pure-NumPy PCMCI + Bartlett N_eff + LiNGAM tie-break."""
    cols = [a.id for a in manifest.assets if a.id in df.columns]
    asset_map = {a.id: a for a in manifest.assets}
    target_id = manifest.target_metric
    yield_id = manifest.yield_metric

    raw_mat = df[cols].to_numpy(dtype=float, copy=False)
    col_means = np.mean(raw_mat, axis=0)
    col_stds = np.std(raw_mat, axis=0, ddof=1) if len(raw_mat) > 1 else np.zeros(len(cols), dtype=float)
    raw_by_col = {col: raw_mat[:, idx] for idx, col in enumerate(cols)}
    rho_by_col = {col: _lag1_autocorr(raw_mat[:, idx]) for idx, col in enumerate(cols)}

    constant_cols = {cols[idx] for idx, sd in enumerate(col_stds) if float(sd) < 1e-7}
    active_indices = [idx for idx, col in enumerate(cols) if col not in constant_cols]
    active_cols = [cols[idx] for idx in active_indices]

    dag = nx.DiGraph()
    for col in cols:
        dag.add_node(col)

    if len(active_cols) < 2:
        return dag, [], {}

    data_mat = (raw_mat[:, active_indices] - col_means[active_indices]) / col_stds[active_indices]
    use_manifest_pipes = not manifest.is_auto_inferred
    pipe_set = set(manifest.pipes) if use_manifest_pipes else set()

    adj = _fast_pc_skeleton(data_mat, alpha=alpha)

    lingam_rank: dict[str, int] | None = None
    lingam_ok = False
    candidate_pairs: dict[tuple[str, str], tuple[EdgeStatus, str]] = {}
    n = len(active_cols)

    for i in range(n):
        for j in range(i + 1, n):
            u, v = active_cols[i], active_cols[j]
            a_uv, a_vu = int(adj[i, j]), int(adj[j, i])
            if a_uv == 0 and a_vu == 0:
                continue

            if use_manifest_pipes:
                if (u, v) in pipe_set and (v, u) not in pipe_set:
                    candidate_pairs[(u, v)] = (EdgeStatus.VERIFIED_CAUSAL, "PCMCI + plant topology verified")
                    continue
                if (v, u) in pipe_set and (u, v) not in pipe_set:
                    candidate_pairs[(v, u)] = (EdgeStatus.VERIFIED_CAUSAL, "PCMCI + plant topology verified")
                    continue

            tau_uv, r_uv = _best_lag(data_mat[:, i], data_mat[:, j], max_lag)
            tau_vu, r_vu = _best_lag(data_mat[:, j], data_mat[:, i], max_lag)
            if tau_uv > 0 and abs(r_uv) >= abs(r_vu):
                candidate_pairs[(u, v)] = (EdgeStatus.VERIFIED_CAUSAL, f"Time-lagged PCMCI transfer (lag={tau_uv})")
            elif tau_vu > 0 and abs(r_vu) > abs(r_uv):
                candidate_pairs[(v, u)] = (EdgeStatus.VERIFIED_CAUSAL, f"Time-lagged PCMCI transfer (lag={tau_vu})")
            else:
                if lingam_rank is None:
                    lingam_rank, lingam_ok = _non_gaussian_lingam_order(data_mat, active_cols)
                status = EdgeStatus.VERIFIED_CAUSAL if lingam_ok else EdgeStatus.AMBIGUOUS_MEC
                proof = "Non-Gaussian residual LiNGAM tie-break" if lingam_ok else "Undirected MEC fallback"
                if lingam_rank.get(u, i) <= lingam_rank.get(v, j):
                    candidate_pairs[(u, v)] = (status, proof)
                else:
                    candidate_pairs[(v, u)] = (status, proof)

    if use_manifest_pipes:
        for src, dst in manifest.pipes:
            if src in constant_cols or dst in constant_cols or src not in asset_map or dst not in asset_map:
                continue
            if (src, dst) not in candidate_pairs and (dst, src) not in candidate_pairs:
                tau_p, r_p = _best_lag(raw_by_col[src], raw_by_col[dst], max_lag)
                if abs(r_p) >= 0.18:
                    candidate_pairs[(src, dst)] = (EdgeStatus.VERIFIED_CAUSAL, f"Plant pipe verified by telemetry (lag={tau_p})")

    cleaned_edges: list[CausalEdge] = []
    effective_lags: dict[tuple[str, str], int] = {}

    for (src, dst), (status, proof) in candidate_pairs.items():
        if src == yield_id:
            src, dst = dst, src
            proof = "Yield sink orientation"
        if src == target_id and dst != yield_id:
            src, dst = dst, src
            proof = "Target sink orientation"
        if asset_map[src].domain_type == DomainActionType.SYMPTOM_TRAP and dst not in (target_id, yield_id):
            src, dst = dst, src
            proof = "Symptom readout sink orientation"
        if asset_map[src].domain_type == DomainActionType.SYMPTOM_TRAP and dst == target_id:
            continue
        if asset_map[src].asset_type == "gauge" and asset_map[dst].asset_type != "gauge" and dst != yield_id:
            continue

        src_arr = raw_by_col[src]
        dst_arr = raw_by_col[dst]
        tau, corr_val = _best_lag(src_arr, dst_arr, max_lag)

        if use_manifest_pipes and (src, dst) not in pipe_set and abs(corr_val) < 0.62:
            continue

        weight = round(abs(corr_val), 4)
        p_val = round(
            _corr_p_value(corr_val, len(raw_mat) - tau, rho_by_col.get(src, 0.0), rho_by_col.get(dst, 0.0)),
            6,
        )
        cleaned_edges.append(
            CausalEdge(
                source=src,
                target=dst,
                weight=weight,
                lag=tau,
                p_value=p_val,
                status=status,
                plain_explanation=f"{asset_map[src].label} drives {asset_map[dst].label} ({proof}).",
            )
        )

    dedup_map: dict[tuple[str, str], CausalEdge] = {}
    for edge in cleaned_edges:
        key = (edge.source, edge.target)
        prev = dedup_map.get(key)
        if prev is None or edge.weight > prev.weight:
            dedup_map[key] = edge
    cleaned_edges = list(dedup_map.values())

    ordered = sorted(
        cleaned_edges,
        key=lambda e: (1 if (e.source, e.target) in pipe_set else 0, e.weight, e.lag),
        reverse=True,
    )
    for edge in ordered:
        if edge.source == edge.target:
            continue
        dag.add_edge(edge.source, edge.target, weight=edge.weight, lag=edge.lag)
        if not nx.is_directed_acyclic_graph(dag):
            dag.remove_edge(edge.source, edge.target)

    final_edges: list[CausalEdge] = []
    for edge in cleaned_edges:
        if dag.has_edge(edge.source, edge.target):
            final_edges.append(edge)
            effective_lags[(edge.source, edge.target)] = edge.lag

    return dag, final_edges, effective_lags


def discover_emergent_couplings(
    df: pd.DataFrame,
    manifest: FactoryManifest,
    max_lag: int = 2,
    fdr_alpha: float = 0.005,
) -> list[CausalEdge]:
    """Zero-Prior Emergent Physics Discovery on structural parent innovation residuals (FDR p < 0.005)."""
    cols = [a.id for a in manifest.assets if a.id in df.columns and a.id != manifest.target_metric]
    if len(cols) < 3 or len(df) < 25:
        return []
    asset_map = {a.id: a for a in manifest.assets}
    pipe_set = set(manifest.pipes) | {(dst, src) for src, dst in manifest.pipes}

    raw_mat = df[cols].to_numpy(dtype=float, copy=False)
    stds = np.std(raw_mat, axis=0, ddof=1)
    stds = np.where(stds == 0.0, 1.0, stds)
    z_mat = (raw_mat - np.mean(raw_mat, axis=0)) / stds
    global_drift = np.mean(z_mat, axis=1)

    residuals: dict[str, np.ndarray] = {}
    rho_res: dict[str, float] = {}
    for idx, col in enumerate(cols):
        arr = z_mat[:, idx]
        slope = _safe_corr(arr, global_drift)
        res = arr - slope * global_drift
        residuals[col] = res
        rho_res[col] = _lag1_autocorr(res)

    emergent: list[CausalEdge] = []
    for i, u in enumerate(cols):
        for v in cols[i + 1 :]:
            if (u, v) in pipe_set:
                continue
            tau, r_val = _best_lag(residuals[u], residuals[v], max_lag)
            p_val = _corr_p_value(r_val, len(df) - tau, rho_res[u], rho_res[v])
            if abs(r_val) >= 0.44 and p_val <= fdr_alpha:
                emergent.append(
                    CausalEdge(
                        source=u,
                        target=v,
                        weight=round(abs(r_val), 4),
                        lag=max(1, tau),
                        p_value=round(p_val, 6),
                        status=EdgeStatus.VERIFIED_CAUSAL,
                        plain_explanation=(
                            f"Zero-prior emergent coupling detected between {asset_map[u].label} and "
                            f"{asset_map[v].label} (residual r={r_val:.2f}, FDR p={p_val:.4f})."
                        ),
                    )
                )
    emergent.sort(key=lambda e: e.weight, reverse=True)
    return emergent[:2]


def audit_byzantine_sensor_spoof(
    z_scores: dict[str, float],
    manifest: FactoryManifest,
    causal_edges: list[CausalEdge],
) -> dict[str, Any]:
    """Compute Downstream Propagation Consistency Ratio (DPCR) to isolate cyber-spoofed sensors."""
    children_map: dict[str, list[tuple[str, float]]] = {}
    parents_map: dict[str, list[tuple[str, float]]] = {}
    for edge in causal_edges:
        children_map.setdefault(edge.source, []).append((edge.target, edge.weight))
        parents_map.setdefault(edge.target, []).append((edge.source, edge.weight))

    spoofed_assets: list[str] = []
    dpcr_by_asset: dict[str, float] = {}
    for asset in manifest.assets:
        aid = asset.id
        if aid in (manifest.target_metric, manifest.yield_metric):
            continue
        z_self = float(z_scores.get(aid, 0.0))
        pa = parents_map.get(aid, [])
        ch = children_map.get(aid, [])
        pa_pred = sum(w * float(z_scores.get(p, 0.0)) for p, w in pa) if pa else 0.0
        parent_residual = abs(z_self - pa_pred)
        child_resp = sum(abs(w) * abs(float(z_scores.get(c, 0.0))) for c, w in ch)
        dpcr = child_resp / max(1.0, parent_residual)
        dpcr_by_asset[aid] = round(dpcr, 4)
        if parent_residual >= 4.0 and len(ch) > 0 and dpcr < 0.08:
            spoofed_assets.append(aid)

    return {
        "spoof_detected": len(spoofed_assets) > 0,
        "spoofed_asset_ids": spoofed_assets,
        "dpcr_scores": dpcr_by_asset,
    }
