"""Causal skeleton discovery (PC/Fisher-Z + lag scan) with DirectLiNGAM tie-breaking."""

from __future__ import annotations

import networkx as nx
import numpy as np
import pandas as pd
from causallearn.search.ConstraintBased.PC import pc
from causallearn.search.FCMBased.lingam import DirectLiNGAM
from scipy.stats import t as t_dist

from backend.models.schemas import CausalEdge, DomainActionType, EdgeStatus, FactoryManifest


def _safe_corr(x: np.ndarray, y: np.ndarray) -> float:
    sx = float(np.std(x))
    sy = float(np.std(y))
    if sx < 1e-8 or sy < 1e-8:
        return 0.0
    return float(np.corrcoef(x, y)[0, 1])


def _corr_p_value(r: float, n_samples: int) -> float:
    """Compute exact two-sided Student-t p-value for Pearson correlation."""
    if n_samples <= 3 or abs(r) >= 1.0 - 1e-12:
        return 1e-6 if abs(r) >= 0.99 else 1.0
    t_stat = abs(r) * np.sqrt((n_samples - 2) / max(1e-12, 1.0 - r * r))
    p = float(2.0 * t_dist.sf(t_stat, df=n_samples - 2))
    return float(np.clip(p, 1e-6, 1.0))


def _best_lag(src: np.ndarray, dst: np.ndarray, max_lag: int) -> tuple[int, float]:
    best_tau = 0
    best_r = _safe_corr(src, dst)
    best_abs = abs(best_r)
    for tau in range(1, max_lag + 1):
        if len(src) <= tau + 12:
            continue
        r = _safe_corr(src[:-tau], dst[tau:])
        if abs(r) > best_abs + 0.002:
            best_abs = abs(r)
            best_tau = tau
            best_r = r
    return best_tau, best_r


def _fit_lingam_order(data_std: np.ndarray, cols: list[str]) -> tuple[dict[str, int], bool]:
    """Return (topological rank from DirectLiNGAM, succeeded_flag)."""
    try:
        model = DirectLiNGAM()
        model.fit(data_std)
        return {cols[node_idx]: rank for rank, node_idx in enumerate(model.causal_order_)}, True
    except Exception:
        return {col: idx for idx, col in enumerate(cols)}, False


def discover_causal_dag(
    df: pd.DataFrame,
    manifest: FactoryManifest,
    max_lag: int = 2,
    alpha: float = 0.05,
) -> tuple[nx.DiGraph, list[CausalEdge], dict[tuple[str, str], int]]:
    """Discover a cycle-free causal DAG from factory telemetry using PC + lag scan + DirectLiNGAM."""
    cols = [a.id for a in manifest.assets if a.id in df.columns]
    asset_map = {a.id: a for a in manifest.assets}
    target_id = manifest.target_metric
    yield_id = manifest.yield_metric

    raw_work = df[cols].copy().astype(float)
    raw_stds = raw_work.std()
    constant_cols = {c for c in cols if float(raw_stds[c]) < 1e-7}
    active_cols = [c for c in cols if c not in constant_cols]

    dag = nx.DiGraph()
    for col in cols:
        dag.add_node(col)

    if len(active_cols) < 2:
        return dag, [], {}

    normed = (raw_work[active_cols] - raw_work[active_cols].mean()) / raw_stds[active_cols]
    data_mat = normed.to_numpy(dtype=float)

    try:
        cg = pc(data_mat, alpha=alpha, indep_test="fisherz", stable=True, show_progress=False)
        adj = cg.G.graph
    except np.linalg.LinAlgError:
        adj = np.zeros((len(active_cols), len(active_cols)), dtype=int)

    lingam_rank: dict[str, int] | None = None
    lingam_ok = False
    use_manifest_pipes = not manifest.is_auto_inferred
    pipe_set = set(manifest.pipes) if use_manifest_pipes else set()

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
                    candidate_pairs[(u, v)] = (EdgeStatus.VERIFIED_CAUSAL, "PC + plant topology verified")
                    continue
                if (v, u) in pipe_set and (u, v) not in pipe_set:
                    candidate_pairs[(v, u)] = (EdgeStatus.VERIFIED_CAUSAL, "PC + plant topology verified")
                    continue

            if a_uv == -1 and a_vu == 1:
                candidate_pairs[(u, v)] = (EdgeStatus.VERIFIED_CAUSAL, "PC Fisher-Z directed")
            elif a_vu == -1 and a_uv == 1:
                candidate_pairs[(v, u)] = (EdgeStatus.VERIFIED_CAUSAL, "PC Fisher-Z directed")
            else:
                tau_uv, r_uv = _best_lag(data_mat[:, i], data_mat[:, j], max_lag)
                tau_vu, r_vu = _best_lag(data_mat[:, j], data_mat[:, i], max_lag)
                if tau_uv > 0 and abs(r_uv) >= abs(r_vu):
                    candidate_pairs[(u, v)] = (EdgeStatus.VERIFIED_CAUSAL, f"Time-lagged transfer (lag={tau_uv})")
                elif tau_vu > 0 and abs(r_vu) > abs(r_uv):
                    candidate_pairs[(v, u)] = (EdgeStatus.VERIFIED_CAUSAL, f"Time-lagged transfer (lag={tau_vu})")
                else:
                    if lingam_rank is None:
                        lingam_rank, lingam_ok = _fit_lingam_order(data_mat, active_cols)
                    status = EdgeStatus.VERIFIED_CAUSAL if lingam_ok else EdgeStatus.AMBIGUOUS_MEC
                    proof = "DirectLiNGAM non-Gaussian residual tie-break" if lingam_ok else "Undirected MEC fallback"
                    if lingam_rank.get(u, i) <= lingam_rank.get(v, j):
                        candidate_pairs[(u, v)] = (status, proof)
                    else:
                        candidate_pairs[(v, u)] = (status, proof)

    if use_manifest_pipes:
        for src, dst in manifest.pipes:
            if src in constant_cols or dst in constant_cols or src not in asset_map or dst not in asset_map:
                continue
            if (src, dst) not in candidate_pairs and (dst, src) not in candidate_pairs:
                r = _safe_corr(raw_work[src].to_numpy(), raw_work[dst].to_numpy())
                if abs(r) >= 0.25:
                    candidate_pairs[(src, dst)] = (EdgeStatus.VERIFIED_CAUSAL, "Plant pipe verified by telemetry")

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

        src_arr = raw_work[src].to_numpy()
        dst_arr = raw_work[dst].to_numpy()
        tau, corr_val = _best_lag(src_arr, dst_arr, max_lag)
        weight = round(abs(corr_val), 4)
        p_val = round(_corr_p_value(corr_val, len(raw_work) - tau), 6)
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
