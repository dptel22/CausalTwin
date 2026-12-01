"""Deterministic evaluation & Pydantic v2 schema verification harness."""

from __future__ import annotations

import math
import time

import psutil

from backend.agent import run_factory_analysis
from backend.causal.recourse_optimizer import check_safety_violations
from backend.ingestion import LiveFactoryReplayer, load_bundled_factory
from backend.models.schemas import (
    DispatchActionKind,
    EvalMetricRecord,
    EvalScorecard,
    FactoryAnalysisReport,
    ScmSnapshot,
)
from backend.rag import HybridRagEngine, get_rag_engine


def _eval_snapshot_client(snapshot: ScmSnapshot, interventions: dict[str, float]) -> dict[str, float]:
    deltas: dict[str, float] = {}
    cf: dict[str, float] = {}

    def logit(p: float) -> float:
        c = min(max(p, 1e-4), 1.0 - 1e-4)
        return math.log(c / (1.0 - c))

    def sigmoid(z: float) -> float:
        zc = min(max(z, -30.0), 30.0)
        return 1.0 / (1.0 + math.exp(-zc))

    for node in snapshot.topo_order:
        f_val = snapshot.factual_values.get(node, 0.0)
        mech = snapshot.mechanisms.get(node)
        if mech is None:
            cf[node] = f_val
            deltas[node] = 0.0
            continue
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


def run_evaluation_suite(rag_engine: HybridRagEngine | None = None) -> EvalScorecard:
    """Evaluate fault & healthy-control factories against schema, recall, safety, and latency gates."""
    engine = rag_engine or get_rag_engine()
    benchmarks = [
        ("multistage_line", 350, 260, False),
        ("multistage_line", 80, 80, True),
        ("skab_water_loop", 650, 260, False),
    ]

    records: list[EvalMetricRecord] = []
    for fid, eval_tick, win_size, is_healthy_control in benchmarks:
        loaded = load_bundled_factory(fid)
        replayer = LiveFactoryReplayer(loaded)
        replayer.seek(eval_tick)
        window = replayer.get_window(window_size=win_size)
        factual_row = window.iloc[-1]

        t0 = time.perf_counter()
        report, scm = run_factory_analysis(loaded.manifest, window, tick_index=eval_tick, rag_engine=engine)
        latency_ms = (time.perf_counter() - t0) * 1000.0

        schema_valid = True
        try:
            FactoryAnalysisReport.model_validate_json(report.model_dump_json())
        except Exception:
            schema_valid = False

        if is_healthy_control:
            n_act = sum(1 for a in report.dispatch_actions if a.action_kind != DispatchActionKind.SUPPRESSED_SYMPTOM)
            recall = 1.0 if n_act == 0 else 0.0
            trap_suppressed = True
        elif loaded.ground_truth and "true_root_causes" in loaded.ground_truth:
            gt_roots = {r["asset_id"] for r in loaded.ground_truth["true_root_causes"]}
            found_roots = {r.asset_id for r in report.root_causes}
            recall = len(gt_roots & found_roots) / max(len(gt_roots), 1)
            gt_traps = set(loaded.ground_truth.get("spurious_traps", []))
            suppressed = {
                a.asset_id for a in report.dispatch_actions if a.action_kind == DispatchActionKind.SUPPRESSED_SYMPTOM
            }
            trap_suppressed = gt_traps.issubset(suppressed) if gt_traps else True
        else:
            recall = 1.0 if len(report.root_causes) >= 1 else 0.0
            trap_suppressed = True

        joint_ints = {
            a.asset_id: a.recommended_value
            for a in report.dispatch_actions
            if a.recommended_value is not None and a.action_kind != DispatchActionKind.SUPPRESSED_SYMPTOM
        }
        py_cf = scm.evaluate_counterfactual(joint_ints, factual_row)
        violations = check_safety_violations(py_cf, loaded.manifest)
        snap_cf = _eval_snapshot_client(report.scm_snapshot, joint_ints)
        max_err = max(abs(py_cf[k] - snap_cf[k]) for k in report.scm_snapshot.topo_order) if report.scm_snapshot.topo_order else 0.0
        cit_count = sum(len(a.citations) for a in report.dispatch_actions)

        records.append(
            EvalMetricRecord(
                factory_id=f"{fid}@t{eval_tick}",
                schema_valid=schema_valid,
                root_cause_recall=round(recall, 4),
                spurious_trap_suppressed=trap_suppressed,
                foil_causal_relief=round(report.correlation_foil.causal_relief_delta, 4),
                joint_risk_before=report.factual_failure_risk,
                joint_risk_after=report.joint_predicted_risk,
                safety_bounds_respected=len(violations) == 0,
                rag_citation_count=cit_count,
                scm_snapshot_max_abs_err=round(max_err, 8),
                latency_ms=round(latency_ms, 2),
            )
        )

    rss_mb = psutil.Process().memory_info().rss / (1024 * 1024)
    return EvalScorecard(
        records=records,
        schema_pass_rate=round(sum(1 for r in records if r.schema_valid) / max(len(records), 1), 4),
        mean_root_cause_recall=round(sum(r.root_cause_recall for r in records) / max(len(records), 1), 4),
        mean_latency_ms=round(sum(r.latency_ms for r in records) / max(len(records), 1), 2),
        process_rss_mb=round(rss_mb, 2),
    )
