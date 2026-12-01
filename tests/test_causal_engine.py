"""Tests for causal discovery, lag-aligned SCM, multi-root decomposition, SLSQP, and TreeSHAP foil."""

import io
import math
import time

import networkx as nx
import numpy as np
import pandas as pd

from backend.causal import (
    LagAlignedInvertibleSCM,
    discover_causal_dag,
    evaluate_correlation_foil,
    optimize_joint_multi_lever,
    optimize_single_lever,
)
from backend.causal.recourse_optimizer import _safe_actuator_bounds
from backend.ingestion import LiveFactoryReplayer, import_custom_factory, load_bundled_factory
from backend.models.schemas import AssetBounds, AssetSpec, DomainActionType, ScmSnapshot


def _client_mirror_eval(snapshot: ScmSnapshot, interventions: dict[str, float]) -> dict[str, float]:
    """Exact TypeScript-equivalent topological counterfactual mirror (<0.05ms in JS)."""
    deltas: dict[str, float] = {}
    cf: dict[str, float] = {}

    def logit(p: float) -> float:
        c = min(max(p, 1e-4), 1.0 - 1e-4)
        return math.log(c / (1.0 - c))

    def sigmoid(z: float) -> float:
        zc = min(max(z, -30.0), 30.0)
        return 1.0 / (1.0 + math.exp(-zc))

    for node in snapshot.topo_order:
        f_val = snapshot.factual_values[node]
        mech = snapshot.mechanisms[node]
        if node in interventions:
            n_val = interventions[node]
            cf[node] = n_val
            deltas[node] = (logit(n_val) - logit(f_val)) if mech.is_logit else (n_val - f_val)
            continue
        if not mech.weights:
            cf[node] = f_val
            deltas[node] = 0.0
            continue
        lin = mech.gamma * sum(w * deltas.get(p, 0.0) for p, w in mech.weights.items())
        deltas[node] = lin
        cf[node] = sigmoid(logit(f_val) + lin) if mech.is_logit else (f_val + lin)
    return cf


def test_multistage_line_causal_decomposition_joint_slsqp_and_foil() -> None:
    loaded = load_bundled_factory("multistage_line")
    replayer = LiveFactoryReplayer(loaded)
    replayer.seek(350)
    window = replayer.get_window(window_size=260)
    factual_row = window.iloc[-1]

    import xgboost as xgb

    _dm = xgb.DMatrix(np.zeros((4, 2), dtype=float), label=np.zeros(4, dtype=float))
    _ = xgb.train({"max_depth": 1, "nthread": 1}, _dm, num_boost_round=1)

    t0 = time.perf_counter()
    dag, edges, eff_lags = discover_causal_dag(window, loaded.manifest, max_lag=2)
    assert nx.is_directed_acyclic_graph(dag) is True
    assert len(edges) >= 5

    scm = LagAlignedInvertibleSCM(loaded.manifest.target_metric, loaded.manifest.yield_metric)
    scm.fit(dag, window, effective_lags=eff_lags)
    abducted = scm.abduct_noise(factual_row)
    assert set(abducted.keys()) == set(scm.topo_order)

    roots = scm.decompose_root_causes(factual_row, loaded.manifest)
    root_ids = {r.asset_id for r in roots if r.attribution_share >= 0.05}
    expected_roots = {item["asset_id"] for item in loaded.ground_truth["true_root_causes"]}
    assert expected_roots.issubset(root_ids), f"Expected {expected_roots}, got {root_ids}"

    for trap_id in loaded.ground_truth["spurious_traps"]:
        cf_trap = scm.evaluate_counterfactual({trap_id: float(scm.baseline_medians[trap_id])}, factual_row, abducted)
        relief = abs(float(factual_row["failure_risk"]) - float(cf_trap["failure_risk"]))
        assert relief < 0.02, f"Spurious trap {trap_id} showed unexpected causal relief {relief}"

    foil = evaluate_correlation_foil(window, factual_row, scm, loaded.manifest)
    assert np.isfinite(foil.pearson_correlation) and foil.treeshap_score >= 0.0

    joint_res = optimize_joint_multi_lever(scm, factual_row, loaded.manifest, safe_threshold=0.05)
    elapsed = time.perf_counter() - t0
    assert elapsed < 1.5, f"Causal pipeline took {elapsed:.3f}s"
    assert joint_res.predicted_risk < 0.10
    assert joint_res.risk_reduction > 0.70
    assert joint_res.predicted_yield is not None and joint_res.predicted_yield > joint_res.baseline_yield
    assert joint_res.safety_violations == []

    pid_asset = next(a for a in loaded.manifest.assets if a.id == "Inlet_PID_Setpoint")
    single_res = optimize_single_lever(scm, factual_row, pid_asset, loaded.manifest)
    assert single_res.risk_reduction > 0.05

    snapshot = scm.export_scm_snapshot(factual_row)
    assert len(snapshot.model_dump_json().encode("utf-8")) < 2048
    mirror_cf = _client_mirror_eval(snapshot, joint_res.interventions)
    py_cf = scm.evaluate_counterfactual(joint_res.interventions, factual_row, abducted)
    max_err = max(abs(mirror_cf[k] - py_cf[k]) for k in snapshot.topo_order)
    assert max_err < 1e-4


def test_real_skab_water_loop_binary_target_and_healthy_window() -> None:
    loaded = load_bundled_factory("skab_water_loop")
    replayer = LiveFactoryReplayer(loaded)

    replayer.seek(650)
    window = replayer.get_window(window_size=260)
    factual_row = window.iloc[-1]

    dag, edges, eff_lags = discover_causal_dag(window, loaded.manifest, max_lag=2)
    assert nx.is_directed_acyclic_graph(dag) is True
    assert len(edges) >= 3

    scm = LagAlignedInvertibleSCM(loaded.manifest.target_metric)
    scm.fit(dag, window, effective_lags=eff_lags)
    assert any(abs(w) > 1e-4 for w in scm.weights[loaded.manifest.target_metric].values())

    foil = evaluate_correlation_foil(window, factual_row, scm, loaded.manifest)
    assert np.isfinite(foil.pearson_correlation) and np.isfinite(foil.treeshap_score)

    joint_res = optimize_joint_multi_lever(scm, factual_row, loaded.manifest, safe_threshold=0.10)
    assert joint_res.safety_violations == []
    assert joint_res.risk_reduction > 0.10

    replayer.seek(200)
    healthy_win = replayer.get_window(window_size=150)
    h_dag, _, h_lags = discover_causal_dag(healthy_win, loaded.manifest, max_lag=1)
    h_scm = LagAlignedInvertibleSCM(loaded.manifest.target_metric)
    h_scm.fit(h_dag, healthy_win, effective_lags=h_lags)
    h_foil = evaluate_correlation_foil(healthy_win, healthy_win.iloc[-1], h_scm, loaded.manifest)
    assert np.isfinite(h_foil.pearson_correlation) and h_foil.pearson_correlation == 0.0


def test_auto_inferred_csv_discovery_and_negative_bounds() -> None:
    rng = np.random.default_rng(11)
    n = 180
    cause_a = np.concatenate([np.full(90, 50.0), np.linspace(50.0, 25.0, 90)]) + rng.normal(0, 0.2, n)
    mid_b = 10.0 + 0.8 * (50.0 - cause_a) + rng.normal(0, 0.2, n)
    risk = np.clip(1.0 / (1.0 + np.exp(-(mid_b - 18.0) * 0.4)), 0.01, 0.99)
    df = pd.DataFrame({"failure_risk": risk, "mid_sensor": mid_b, "pid_setpoint": cause_a})
    buf = io.StringIO()
    df.to_csv(buf, index=False)

    custom = import_custom_factory(buf.getvalue().encode("utf-8"), "Scrambled Auto Factory")
    assert custom.manifest.pipes == []
    dag, edges, _ = discover_causal_dag(custom.df, custom.manifest)
    assert nx.is_directed_acyclic_graph(dag) is True
    assert len(edges) >= 1

    neg_asset = AssetSpec(
        id="vac",
        label="Vacuum",
        csv_column="vac",
        domain_type=DomainActionType.PROCESS_OPTIMIZATION,
        bounds=AssetBounds(min=-2.0, max=0.0, danger_above=-0.5),
        nominal_value=-1.0,
    )
    lo, hi = _safe_actuator_bounds(neg_asset)
    assert lo >= -2.0 and hi < -0.5
