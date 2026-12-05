"""LangGraph StateGraph with Send() parallel agent fan-out for multi-root factory diagnosis."""

from __future__ import annotations

import hashlib
import operator
import re
import threading
import time
from typing import Annotated, Any, TypedDict

import numpy as np
import pandas as pd

from backend.causal import (
    LagAlignedInvertibleSCM,
    discover_causal_dag,
    evaluate_correlation_foil,
    optimize_joint_multi_lever,
)
from backend.causal.recourse_optimizer import (
    check_safety_violations,
    compute_cbf_margins,
    compute_slew_schedule,
)
from backend.config import settings
from backend.models.schemas import (
    AgentDispatchAction,
    AssetSpec,
    CausalEdge,
    CorrelationFoilReport,
    CounterfactualResult,
    DispatchActionKind,
    DomainActionType,
    FactoryAnalysisReport,
    FactoryManifest,
    RagCitation,
    RootCauseItem,
)
from backend.rag import HybridRagEngine, get_rag_engine


def _merge_latencies(left: dict[str, float], right: dict[str, float]) -> dict[str, float]:
    merged = dict(left or {})
    for k, v in (right or {}).items():
        merged[k] = round(max(merged.get(k, 0.0), v), 2)
    return merged


class WorkflowState(TypedDict):
    """Shared state passed through the LangGraph diagnosis and parallel fan-out graph."""

    session_id: str
    factory_id: str
    data_fingerprint: str
    window_size: int
    manifest: FactoryManifest
    window_df: Any
    factual_row: Any
    tick_index: int
    rag_engine: Any
    t_start: float
    dag: Any
    edges: list[CausalEdge]
    scm: Any
    root_causes: list[RootCauseItem]
    correlation_foil: CorrelationFoilReport | None
    dispatch_actions: Annotated[list[AgentDispatchAction], operator.add]
    node_latencies_ms: Annotated[dict[str, float], _merge_latencies]
    sigma_est: dict[str, float] | None
    exogenous_offsets: dict[str, float] | None
    report: FactoryAnalysisReport | None


def _diagnose_cache_key(state: WorkflowState) -> str:
    return (
        f"{state.get('session_id', 'default')}|{state['factory_id']}|"
        f"{state.get('data_fingerprint', '')}|{state['tick_index']}|{state.get('window_size', 260)}"
    )


def _extract_safety_warnings(citations: list[RagCitation], asset: AssetSpec) -> list[str]:
    warnings: list[str] = []
    if asset.bounds.danger_above is not None:
        warnings.append(f"Hard ceiling: keep {asset.label} <= {asset.bounds.danger_above} {asset.unit}".strip())
    if asset.bounds.danger_below is not None:
        warnings.append(f"Minimum floor: keep {asset.label} >= {asset.bounds.danger_below} {asset.unit}".strip())
    for cit in citations:
        for line in cit.excerpt.splitlines():
            low = line.lower()
            if any(kw in low for kw in ("loto", "lockout", "never exceed", "warning", "de-energize")):
                clean = re.sub(r"^\s*(?:[-\*]|\d+\.)\s*", "", line)
                clean = clean.replace("**", "").strip()
                if clean and clean not in warnings:
                    warnings.append(clean)
    return warnings[:6]


def _safe_pct_change(delta: float, cur_val: float, nominal_val: float, asset: AssetSpec) -> float:
    if asset.unit == "%":
        return round(delta, 2)
    denom = abs(cur_val) if abs(cur_val) >= 1e-2 else max(abs(nominal_val), abs(asset.bounds.max - asset.bounds.min), 1.0)
    return round((delta / denom) * 100.0, 2)


def _diagnose_factory_node(state: WorkflowState) -> dict[str, Any]:
    t0 = time.perf_counter()
    manifest: FactoryManifest = state["manifest"]
    window_df: pd.DataFrame = state["window_df"]
    factual_row: pd.Series = state["factual_row"]

    dag, edges, eff_lags = discover_causal_dag(window_df, manifest, max_lag=2)
    scm = LagAlignedInvertibleSCM(manifest.target_metric, manifest.yield_metric)
    scm.fit(dag, window_df, effective_lags=eff_lags)

    root_causes = scm.decompose_root_causes(factual_row, manifest)
    foil = evaluate_correlation_foil(window_df, factual_row, scm, manifest)

    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    return {
        "dag": dag,
        "edges": edges,
        "scm": scm,
        "root_causes": root_causes,
        "correlation_foil": foil,
        "node_latencies_ms": {"diagnose_factory": round(elapsed_ms, 2)},
    }


def _fan_out_workers(state: WorkflowState) -> list[Any] | str:
    from langgraph.types import Send

    manifest: FactoryManifest = state["manifest"]
    scm: LagAlignedInvertibleSCM = state["scm"]
    factual_row: pd.Series = state["factual_row"]
    rag_engine: HybridRagEngine = state["rag_engine"]
    root_causes: list[RootCauseItem] = state["root_causes"]
    foil: CorrelationFoilReport | None = state["correlation_foil"]
    asset_map = {a.id: a for a in manifest.assets}

    sends: list[Send] = []
    dispatched_ids: set[str] = set()
    factual_risk = float(np.clip(factual_row[manifest.target_metric], 0.0, 1.0))

    if factual_risk >= 0.15:
        for rc in root_causes:
            if rc.asset_id in dispatched_ids:
                continue
            asset = asset_map.get(rc.asset_id)
            if asset is None:
                continue
            payload = {
                "factory_id": state["factory_id"],
                "manifest": manifest,
                "scm": scm,
                "factual_row": factual_row,
                "rag_engine": rag_engine,
                "root_cause": rc,
                "asset": asset,
            }
            if rc.domain_type in (DomainActionType.SOFTWARE_PLC_CONTROL, DomainActionType.PROCESS_OPTIMIZATION):
                dispatched_ids.add(rc.asset_id)
                sends.append(Send("software_plc_agent", payload))
            elif rc.domain_type == DomainActionType.HARDWARE_MAINTENANCE:
                dispatched_ids.add(rc.asset_id)
                sends.append(Send("hardware_dispatch_agent", payload))

    trap_candidates: list[AssetSpec] = []
    if foil is not None and foil.top_correlated_asset not in dispatched_ids:
        foil_asset = asset_map.get(foil.top_correlated_asset)
        if foil_asset is not None and foil_asset.domain_type in (
            DomainActionType.OBSERVABLE_ONLY,
            DomainActionType.SYMPTOM_TRAP,
        ):
            trap_candidates.append(foil_asset)

    for asset in manifest.assets:
        if asset.id in dispatched_ids or asset.id in (manifest.target_metric, manifest.yield_metric):
            continue
        if asset.domain_type == DomainActionType.SYMPTOM_TRAP or asset.asset_type == "gauge":
            if asset.id not in {t.id for t in trap_candidates}:
                trap_candidates.append(asset)

    for trap_asset in trap_candidates[:3]:
        sends.append(
            Send(
                "symptom_guard_agent",
                {
                    "factory_id": state["factory_id"],
                    "manifest": manifest,
                    "scm": scm,
                    "factual_row": factual_row,
                    "rag_engine": rag_engine,
                    "asset": trap_asset,
                },
            )
        )

    return sends if sends else "aggregate_joint_plan"


def _software_plc_agent_node(payload: dict[str, Any]) -> dict[str, Any]:
    t0 = time.perf_counter()
    rc: RootCauseItem = payload["root_cause"]
    asset: AssetSpec = payload["asset"]
    factual_row: pd.Series = payload["factual_row"]
    rag_engine: HybridRagEngine = payload["rag_engine"]

    cur_val = float(factual_row[asset.id])
    target_val = rc.nominal_value
    delta = target_val - cur_val
    pct = _safe_pct_change(delta, cur_val, rc.nominal_value, asset)

    citations = rag_engine.query(
        payload["factory_id"],
        f"{asset.id} {asset.label} setpoint bounds SOP remediation",
        top_k=2,
    )
    warnings = _extract_safety_warnings(citations, asset)
    is_plc = asset.domain_type == DomainActionType.SOFTWARE_PLC_CONTROL

    action = AgentDispatchAction(
        worker_name="software_plc_agent" if is_plc else "process_optimizer_agent",
        action_kind=DispatchActionKind.SOFTWARE_PATCH if is_plc else DispatchActionKind.PROCESS_ADJUSTMENT,
        asset_id=asset.id,
        label=asset.label,
        stage=asset.stage,
        priority="CRITICAL" if rc.attribution_share >= 0.25 else "HIGH",
        recommended_value=round(target_val, 4),
        delta_value=round(delta, 4),
        pct_change=pct,
        summary=(
            f"Auto-remediate {asset.label} ({asset.stage} stage): adjust from {cur_val:.2f} "
            f"to {target_val:.2f} {asset.unit} ({delta:+.2f})."
        ),
        plc_payload={
            "register_tag": asset.id,
            "target_setpoint": round(target_val, 4),
            "ramp_bounded": True,
            "bounds": [asset.bounds.min, asset.bounds.max],
        },
        assignee_role="Automated PLC / Process Controller",
        safety_warnings=warnings,
        citations=citations,
    )
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    return {
        "dispatch_actions": [action],
        "node_latencies_ms": {f"worker_{asset.id}": round(elapsed_ms, 2)},
    }


def _hardware_dispatch_agent_node(payload: dict[str, Any]) -> dict[str, Any]:
    t0 = time.perf_counter()
    rc: RootCauseItem = payload["root_cause"]
    asset: AssetSpec = payload["asset"]
    factual_row: pd.Series = payload["factual_row"]
    rag_engine: HybridRagEngine = payload["rag_engine"]

    cur_val = float(factual_row[asset.id])
    target_val = rc.nominal_value
    delta = target_val - cur_val
    pct = _safe_pct_change(delta, cur_val, rc.nominal_value, asset)

    citations = rag_engine.query(
        payload["factory_id"],
        f"{asset.id} {asset.label} lockout tagout LOTO hardware maintenance work order",
        top_k=3,
    )
    warnings = _extract_safety_warnings(citations, asset)
    if not citations:
        warnings.append("No factory SOP uploaded for this asset — verify physical LOTO procedure before maintenance.")

    action = AgentDispatchAction(
        worker_name="hardware_dispatch_agent",
        action_kind=DispatchActionKind.HARDWARE_WORK_ORDER,
        asset_id=asset.id,
        label=asset.label,
        stage=asset.stage,
        priority="CRITICAL",
        recommended_value=round(target_val, 4),
        delta_value=round(delta, 4),
        pct_change=pct,
        summary=(
            f"Dispatch Maintenance Technician to {asset.label} ({asset.stage} stage): "
            f"physical anomaly at {cur_val:.2f} {asset.unit} (target {target_val:.2f})."
        ),
        assignee_role="Mechanical Maintenance Technician (LOTO Required)",
        safety_warnings=warnings,
        citations=citations,
    )
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    return {
        "dispatch_actions": [action],
        "node_latencies_ms": {f"worker_{asset.id}": round(elapsed_ms, 2)},
    }


def _symptom_guard_agent_node(payload: dict[str, Any]) -> dict[str, Any]:
    t0 = time.perf_counter()
    asset: AssetSpec = payload["asset"]
    manifest: FactoryManifest = payload["manifest"]
    scm: LagAlignedInvertibleSCM = payload["scm"]
    factual_row: pd.Series = payload["factual_row"]
    rag_engine: HybridRagEngine = payload["rag_engine"]

    nominal = float(scm.baseline_medians.get(asset.id, asset.nominal_value))
    cf_state = scm.evaluate_counterfactual({asset.id: nominal}, factual_row)
    base_risk = float(np.clip(factual_row[manifest.target_metric], 0.0, 1.0))
    after_risk = float(np.clip(cf_state[manifest.target_metric], 0.0, 1.0))
    relief = base_risk - after_risk

    citations = rag_engine.query(
        payload["factory_id"],
        f"{asset.id} {asset.label} symptom trap warning",
        top_k=1,
    )
    action = AgentDispatchAction(
        worker_name="symptom_guard_agent",
        action_kind=DispatchActionKind.SUPPRESSED_SYMPTOM,
        asset_id=asset.id,
        label=asset.label,
        stage=asset.stage,
        priority="SUPPRESSED",
        recommended_value=None,
        delta_value=0.0,
        pct_change=0.0,
        summary=(
            f"Do NOT intervene on {asset.label}: downstream readout yields only "
            f"{relief * 100:.1f}% causal risk reduction."
        ),
        assignee_role="Alarm Suppression Guard",
        safety_warnings=[],
        citations=citations,
    )
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    return {
        "dispatch_actions": [action],
        "node_latencies_ms": {f"guard_{asset.id}": round(elapsed_ms, 2)},
    }


def _aggregate_joint_plan_node(state: WorkflowState) -> dict[str, Any]:
    t0 = time.perf_counter()
    manifest: FactoryManifest = state["manifest"]
    scm: LagAlignedInvertibleSCM = state["scm"]
    factual_row: pd.Series = state["factual_row"]
    actions: list[AgentDispatchAction] = list(state.get("dispatch_actions", []))
    asset_map = {a.id: a for a in manifest.assets}

    lever_ids = [
        a.asset_id
        for a in actions
        if a.action_kind
        in (
            DispatchActionKind.SOFTWARE_PATCH,
            DispatchActionKind.PROCESS_ADJUSTMENT,
            DispatchActionKind.HARDWARE_WORK_ORDER,
        )
    ]

    factual_risk = float(np.clip(factual_row[manifest.target_metric], 0.0, 1.0))
    ym = manifest.yield_metric
    factual_yield = round(float(factual_row[ym]), 2) if ym and ym in factual_row else None

    sigma_est = state.get("sigma_est")
    exogenous_offsets = state.get("exogenous_offsets")

    if not lever_ids:
        factual_dict = {k: float(factual_row[k]) for k in scm.topo_order}
        post_margins, min_m, cbf_warns = compute_cbf_margins(factual_dict, manifest, sigma_est=sigma_est)
        joint = CounterfactualResult(
            interventions={},
            baseline_risk=round(factual_risk, 4),
            predicted_risk=round(factual_risk, 4),
            risk_reduction=0.0,
            baseline_yield=factual_yield,
            predicted_yield=factual_yield,
            predicted_state={k: round(v, 4) for k, v in factual_dict.items()},
            safety_violations=check_safety_violations(factual_dict, manifest),
            cbf_certified=all(m.certified for m in post_margins.values()),
            min_cbf_margin=min_m,
            cbf_warnings=cbf_warns,
            cbf_margins=post_margins,
        )
    else:
        joint = optimize_joint_multi_lever(
            scm,
            factual_row,
            manifest,
            lever_ids=lever_ids,
            safe_threshold=0.05,
            sigma_est=sigma_est,
            exogenous_offsets=exogenous_offsets,
        )

    for action in actions:
        action.cbf_certified = joint.cbf_certified
        action.min_cbf_margin = joint.min_cbf_margin
        if action.asset_id in joint.interventions:
            asset = asset_map[action.asset_id]
            opt_v = joint.interventions[action.asset_id]
            cur_v = float(factual_row[action.asset_id])
            delta = opt_v - cur_v
            slew_max, steps_to_target = compute_slew_schedule(asset, cur_v, opt_v)
            action.recommended_value = round(opt_v, 4)
            action.delta_value = round(delta, 4)
            action.pct_change = _safe_pct_change(delta, cur_v, asset.nominal_value, asset)
            if action.action_kind == DispatchActionKind.HARDWARE_WORK_ORDER:
                action.summary = (
                    f"Dispatch Maintenance Technician to {asset.label} ({asset.stage} stage): "
                    f"physical anomaly at {cur_v:.2f} {asset.unit}; restore to {opt_v:.2f} {asset.unit} ({delta:+.2f})."
                )
            else:
                action.summary = (
                    f"Auto-remediate {asset.label} ({asset.stage} stage): adjust from {cur_v:.2f} "
                    f"to {opt_v:.2f} {asset.unit} ({delta:+.2f}, {steps_to_target}-tick ramp)."
                )
            if action.plc_payload is not None:
                action.plc_payload["target_setpoint"] = round(opt_v, 4)
                action.plc_payload["slew_rate_per_tick"] = slew_max
                action.plc_payload["steps_to_target"] = steps_to_target
                action.plc_payload["cbf_certified"] = joint.cbf_certified

    kind_rank = {
        DispatchActionKind.HARDWARE_WORK_ORDER: 0,
        DispatchActionKind.SOFTWARE_PATCH: 1,
        DispatchActionKind.PROCESS_ADJUSTMENT: 2,
        DispatchActionKind.SUPPRESSED_SYMPTOM: 3,
    }
    actions.sort(key=lambda a: (kind_rank.get(a.action_kind, 9), a.stage, a.asset_id))

    snapshot = scm.export_scm_snapshot(factual_row)
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    latencies = dict(state.get("node_latencies_ms", {}))
    latencies["aggregate_joint_plan"] = round(elapsed_ms, 2)
    total_ms = round((time.perf_counter() - state["t_start"]) * 1000.0, 2)

    n_actionable = sum(1 for a in actions if a.action_kind != DispatchActionKind.SUPPRESSED_SYMPTOM)
    n_suppressed = sum(1 for a in actions if a.action_kind == DispatchActionKind.SUPPRESSED_SYMPTOM)
    if n_actionable == 0:
        exec_summary = (
            f"{manifest.factory_name} is operating normally (failure risk {factual_risk * 100:.1f}%). "
            f"No corrective interventions required."
        )
    else:
        cbf_tag = "DT-CBF certified" if joint.cbf_certified else "DT-CBF soft-slack warning"
        exec_summary = (
            f"Identified {n_actionable} concurrent causal drivers across {manifest.factory_name}. "
            f"Dispatched {n_actionable} targeted fixes ({cbf_tag}) and suppressed {n_suppressed} false-alarm traps, "
            f"cutting failure risk from {factual_risk * 100:.1f}% to {joint.predicted_risk * 100:.1f}%."
        )

    report = FactoryAnalysisReport(
        factory_id=state["factory_id"],
        tick_index=state["tick_index"],
        factual_failure_risk=round(factual_risk, 4),
        factual_yield=factual_yield,
        causal_graph=state["edges"],
        root_causes=state["root_causes"],
        correlation_foil=state["correlation_foil"],
        dispatch_actions=actions,
        joint_predicted_risk=joint.predicted_risk,
        joint_predicted_yield=joint.predicted_yield,
        joint_risk_reduction=joint.risk_reduction,
        scm_snapshot=snapshot,
        node_latencies_ms=latencies,
        total_latency_ms=total_ms,
        executive_summary=exec_summary,
        cbf_certified=joint.cbf_certified,
        min_cbf_margin=joint.min_cbf_margin,
        cbf_warnings=joint.cbf_warnings,
        cbf_margins=joint.cbf_margins,
    )
    return {"report": report, "node_latencies_ms": {"aggregate_joint_plan": round(elapsed_ms, 2)}}


class _InProcessCacheSerde:
    """Zero-copy in-memory serializer for LangGraph InMemoryCache (avoids msgpack/pickle limits on DiGraph/SCM)."""

    def dumps_typed(self, obj: Any) -> tuple[str, Any]:
        return "inproc", obj

    def loads_typed(self, data: tuple[str, Any]) -> Any:
        return data[1]


def _build_workflow_graph(use_cache: bool = True):
    from langgraph.cache.memory import InMemoryCache
    from langgraph.graph import END, START, StateGraph
    from langgraph.types import CachePolicy

    builder = StateGraph(WorkflowState)
    if use_cache:
        builder.add_node(
            "diagnose_factory",
            _diagnose_factory_node,
            cache_policy=CachePolicy(key_func=_diagnose_cache_key, ttl=settings.session_cache_ttl_sec),
        )
    else:
        builder.add_node("diagnose_factory", _diagnose_factory_node)
    builder.add_node("software_plc_agent", _software_plc_agent_node)
    builder.add_node("hardware_dispatch_agent", _hardware_dispatch_agent_node)
    builder.add_node("symptom_guard_agent", _symptom_guard_agent_node)
    builder.add_node("aggregate_joint_plan", _aggregate_joint_plan_node)

    builder.add_edge(START, "diagnose_factory")
    builder.add_conditional_edges(
        "diagnose_factory",
        _fan_out_workers,
        ["software_plc_agent", "hardware_dispatch_agent", "symptom_guard_agent", "aggregate_joint_plan"],
    )
    builder.add_edge("software_plc_agent", "aggregate_joint_plan")
    builder.add_edge("hardware_dispatch_agent", "aggregate_joint_plan")
    builder.add_edge("symptom_guard_agent", "aggregate_joint_plan")
    builder.add_edge("aggregate_joint_plan", END)
    return builder.compile(cache=InMemoryCache(serde=_InProcessCacheSerde()) if use_cache else None)


_WORKFLOW_LOCK = threading.Lock()
_COMPILED_WORKFLOW: Any = None
_UNCACHED_WORKFLOW: Any = None


def _get_workflow(bypass_cache: bool = False) -> Any:
    global _COMPILED_WORKFLOW, _UNCACHED_WORKFLOW
    if bypass_cache:
        if _UNCACHED_WORKFLOW is None:
            with _WORKFLOW_LOCK:
                if _UNCACHED_WORKFLOW is None:
                    _UNCACHED_WORKFLOW = _build_workflow_graph(use_cache=False)
        return _UNCACHED_WORKFLOW
    if _COMPILED_WORKFLOW is None:
        with _WORKFLOW_LOCK:
            if _COMPILED_WORKFLOW is None:
                _COMPILED_WORKFLOW = _build_workflow_graph(use_cache=True)
    return _COMPILED_WORKFLOW


def _compute_row_fingerprint(
    window_df: pd.DataFrame,
    row: pd.Series,
    manifest: FactoryManifest,
    exogenous_offsets: dict[str, float] | None = None,
) -> str:
    """Hash full factual asset vector + exogenous offsets to prevent stale LangGraph cache collisions."""
    parts = [str(len(window_df))]
    for asset in manifest.assets:
        val = float(row[asset.id]) if asset.id in row else 0.0
        parts.append(f"{asset.id}:{val:.5f}")
    if exogenous_offsets:
        for k in sorted(exogenous_offsets):
            parts.append(f"exo_{k}:{float(exogenous_offsets[k]):.5f}")
    return hashlib.sha1("|".join(parts).encode("utf-8")).hexdigest()[:16]


def run_factory_analysis(
    manifest: FactoryManifest,
    window_df: pd.DataFrame,
    tick_index: int,
    rag_engine: HybridRagEngine | None = None,
    factual_row: pd.Series | None = None,
    session_id: str = "default",
    data_fingerprint: str = "",
    window_size: int | None = None,
    sigma_est: dict[str, float] | None = None,
    exogenous_offsets: dict[str, float] | None = None,
    bypass_cache: bool = False,
) -> tuple[FactoryAnalysisReport, LagAlignedInvertibleSCM]:
    """Execute the full LangGraph Send() parallel fan-out analysis on a factory window."""
    if len(window_df) == 0:
        raise ValueError("Cannot analyze an empty telemetry window.")
    engine = rag_engine or get_rag_engine()
    row = window_df.iloc[-1] if factual_row is None else factual_row
    eff_win = window_size if window_size is not None else len(window_df)
    row_fp = _compute_row_fingerprint(window_df, row, manifest, exogenous_offsets=exogenous_offsets)
    fp = f"{data_fingerprint}:{row_fp}" if data_fingerprint else row_fp
    graph = _get_workflow(bypass_cache=bypass_cache)
    result = graph.invoke(
        {
            "session_id": session_id,
            "factory_id": manifest.factory_id,
            "data_fingerprint": fp,
            "window_size": eff_win,
            "manifest": manifest,
            "window_df": window_df,
            "factual_row": row,
            "tick_index": tick_index,
            "rag_engine": engine,
            "t_start": time.perf_counter(),
            "dag": None,
            "edges": [],
            "scm": None,
            "root_causes": [],
            "correlation_foil": None,
            "dispatch_actions": [],
            "node_latencies_ms": {},
            "sigma_est": sigma_est,
            "exogenous_offsets": exogenous_offsets,
            "report": None,
        }
    )
    return result["report"], result["scm"]
