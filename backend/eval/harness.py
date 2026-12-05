"""Deterministic 6-layer evaluation & Pydantic v2 schema verification harness."""

from __future__ import annotations

import json
import math
import os
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Sequence

import psutil

from backend.agent import run_factory_analysis
from backend.causal.recourse_optimizer import check_safety_violations
from backend.config import settings
from backend.ingestion import LiveFactoryReplayer, load_bundled_factory
from backend.models.schemas import (
    CausalEdge,
    CausalTcnBenchmarkRow,
    CopilotAblationRow,
    DispatchActionKind,
    EvalMetricRecord,
    EvalScorecard,
    EvalSummaryResponse,
    FactoryAnalysisReport,
    ModelBenchmarksBundle,
    PidVisionBenchmark,
    RagBenchmarkRow,
    ScmSnapshot,
    SessionTokenTotals,
    TokenUsageRecord,
)
from backend.rag import HybridRagEngine, get_rag_engine

# 32 curated domain-grounded golden RAG queries across all 5 plants paired with cross-tenant isolation probes:
# (factory_id, wrong_factory_id, query_text, expected_doc, expected_page)
GOLDEN_RAG_QUERIES: tuple[tuple[str, str, str, str, int], ...] = (
    ("multistage_line", "skab_water_loop", "PLC-MIX-101 Inlet_PID_Setpoint normal setpoint and high alarm ceiling 72%", "multistage_line_sop.md", 1),
    ("multistage_line", "skab_water_loop", "Inlet_Flow_Rate below 16 L/min chemical starvation and HR_101 ramp limit", "multistage_line_sop.md", 1),
    ("multistage_line", "skab_water_loop", "Inlet Mixing PID Controller step 5% per second increments", "multistage_line_sop.md", 1),
    ("multistage_line", "skab_water_loop", "PUMP-TRF-204 electrical Lockout Tagout LOTO-480V-B2 procedure", "multistage_line_sop.md", 2),
    ("multistage_line", "skab_water_loop", "SKF-6308 drive-end bearing clearance and laser alignment radial offset", "multistage_line_sop.md", 2),
    ("multistage_line", "skab_water_loop", "Line_End_Vibration_Gauge passive structural symptom trap Transfer_Pressure", "multistage_line_sop.md", 2),
    ("multistage_line", "skab_water_loop", "Pump_Bearing_Wear exceeding 1.20 mm/s spalling flush lubricant sump", "multistage_line_sop.md", 2),
    ("multistage_line", "skab_water_loop", "Curing_Oven_Feed_Rate DRV-OVN-301 thermal overload ceiling 125 units/hr", "multistage_line_sop.md", 3),
    ("multistage_line", "skab_water_loop", "Exhaust_Temp_Gauge symptom trap shared exhaust duct Oven_Core_Temp", "multistage_line_sop.md", 3),
    ("multistage_line", "skab_water_loop", "PROC-OVN-301 Production_Yield recovery above 92% reduce conveyor feed rate", "multistage_line_sop.md", 3),
    ("skab_water_loop", "multistage_line", "SKAB-FLOW-01 valve1 and valve2 mechanical stops restore Volume Flow RateRMS", "skab_water_loop_sop.md", 1),
    ("skab_water_loop", "multistage_line", "Closed water-circulation electric centrifugal pump Voltage 215V 245V VFD trim", "skab_water_loop_sop.md", 1),
    ("skab_water_loop", "multistage_line", "Butterfly valve closure starving flow below 28 L/min Pressure perturbation", "skab_water_loop_sop.md", 1),
    ("skab_water_loop", "multistage_line", "SKAB-PUMP-02 LOTO-SKAB-M1 de-energize pump VFD and bleed air pockets", "skab_water_loop_sop.md", 2),
    ("skab_water_loop", "multistage_line", "Accelerometer1RMS Accelerometer2RMS housing vibration symptom notice", "skab_water_loop_sop.md", 2),
    ("skab_water_loop", "multistage_line", "Motor housing Temperature above 84 C cavitation Current draw impeller drag", "skab_water_loop_sop.md", 2),
    ("apex_utilities", "apex_chemical", "Feedwater_Valve_Pos FCV-101 normal setpoint 60% maintaining Boiler_Drum_Level 55%", "apex_utilities_sop.md", 1),
    ("apex_utilities", "apex_chemical", "Feedwater_Valve_Pos closes below 40% superheating Steam_Header_Temp 465 C", "apex_utilities_sop.md", 1),
    ("apex_utilities", "apex_chemical", "Turbine_Inlet_Valve GCV-201 65% admission delivering 48 MW Turbine_Power_MW", "apex_utilities_sop.md", 2),
    ("apex_utilities", "apex_chemical", "LOTO-UTL-B1 isolate steam admission block valve before physical actuator servicing", "apex_utilities_sop.md", 2),
    ("apex_utilities", "apex_chemical", "Turbine_Bearing_Vib VIB-204 downstream acoustic vibration probe symptom trap", "apex_utilities_sop.md", 3),
    ("apex_chemical", "apex_utilities", "Reactor_Cooling_Valve XMV-10 TCV-401 nominal 62% opening sustaining 120 L/min Coolant_Flow_Rate", "apex_chemical_sop.md", 1),
    ("apex_chemical", "apex_utilities", "IDV-4 step disturbance throttling Processed_Feed_Flow below 16 L/min cascade controller TCV-401", "apex_chemical_sop.md", 1),
    ("apex_chemical", "apex_utilities", "Reactor_Feed_Temp TIC-402 preheater loop 115 C and LOTO-CHM-R4 manual steam-jacket isolation", "apex_chemical_sop.md", 2),
    ("apex_chemical", "apex_utilities", "Condenser_Pressure drops below 2850 kPa and Reactor_Core_Temp ceiling 155 C", "apex_chemical_sop.md", 2),
    ("apex_chemical", "apex_utilities", "Separator_Level LIC-409 overhead vapor drum symptom trap purging wastes product", "apex_chemical_sop.md", 3),
    ("apex_robotics_cell", "multistage_line", "Servo_Bus_Voltage PS-501 400V DC bus and Gripper_Air_Pressure PCV-502 6.2 bar regulator", "apex_robotics_cell_sop.md", 1),
    ("apex_robotics_cell", "multistage_line", "Cycle_Speed_Override OVR-503 85% nominal ramp 6% increments Positional_Repeatability_Error", "apex_robotics_cell_sop.md", 1),
    ("apex_robotics_cell", "multistage_line", "Joint3_Motor_Torque J3-DRV 52 Nm nominal torque and Joint3_Temp 78 C hard ceiling", "apex_robotics_cell_sop.md", 2),
    ("apex_robotics_cell", "multistage_line", "LOTO-ROB-J3 ISO 10218-1 category 1 safe-stop mechanical holding brakes zero pneumatic energy", "apex_robotics_cell_sop.md", 2),
    ("apex_robotics_cell", "multistage_line", "Cycle_Vibration_Gauge VIB-509 base pedestal tri-axial accelerometer symptom trap", "apex_robotics_cell_sop.md", 3),
    ("apex_robotics_cell", "multistage_line", "Pedestal damper gain silencing Cycle_Vibration_Gauge does not reduce Joint3_Motor_Torque", "apex_robotics_cell_sop.md", 3),
)


def compute_dag_shd_and_f1(
    discovered_edges: Sequence[CausalEdge],
    true_edges: Sequence[tuple[str, str]],
) -> tuple[int, float]:
    """Compute Structural Hamming Distance (reversed edges cost 1) and directed F1."""
    pred_set = {(e.source, e.target) for e in discovered_edges}
    true_set = {(str(u), str(v)) for u, v in true_edges}
    if not pred_set and not true_set:
        return 0, 1.0

    reversed_edges = {
        (u, v)
        for (u, v) in true_set
        if (u, v) not in pred_set and (v, u) in pred_set and (v, u) not in true_set
    }
    missing = len(true_set - pred_set - reversed_edges)
    rev_pred = {(v, u) for (u, v) in reversed_edges}
    extra = len(pred_set - true_set - rev_pred)
    shd = len(reversed_edges) + missing + extra

    tp = len(pred_set & true_set)
    precision = tp / len(pred_set) if pred_set else 0.0
    recall = tp / len(true_set) if true_set else 0.0
    f1 = (2.0 * precision * recall / (precision + recall)) if (precision + recall) > 0.0 else 0.0
    return shd, round(f1, 4)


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
    """Evaluate fault & healthy-control factories against schema, recall, safety, SHD, and latency gates."""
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

        raw_true_edges = (
            loaded.ground_truth.get("true_edges")
            if loaded.ground_truth and loaded.ground_truth.get("true_edges")
            else loaded.manifest.pipes
        )
        shd: int | None = None
        edge_f1: float | None = None
        if raw_true_edges:
            true_pairs = [(edge[0], edge[1]) for edge in raw_true_edges if len(edge) >= 2]
            if true_pairs:
                shd, edge_f1 = compute_dag_shd_and_f1(report.causal_graph, true_pairs)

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
                shd=shd,
                edge_f1=edge_f1,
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


def _benchmark_rag_engine(mode_label: str, engine: HybridRagEngine) -> RagBenchmarkRow:
    n = max(len(GOLDEN_RAG_QUERIES), 1)
    hit1 = 0
    hit3 = 0
    mrr_sum = 0.0
    leaks = 0
    latencies_ms: list[float] = []

    for factory_id, wrong_factory_id, query_text, expected_doc, expected_page in GOLDEN_RAG_QUERIES:
        t0 = time.perf_counter()
        results = engine.query(factory_id, query_text, top_k=3)
        latencies_ms.append((time.perf_counter() - t0) * 1000.0)

        matched_rank: int | None = None
        for rank_idx, cit in enumerate(results, start=1):
            if cit.doc_name == expected_doc and cit.page_number == expected_page:
                matched_rank = rank_idx
                break

        if matched_rank == 1:
            hit1 += 1
        if matched_rank is not None:
            hit3 += 1
            mrr_sum += 1.0 / matched_rank

        leaked_hits = engine.query(wrong_factory_id, query_text, top_k=3)
        if any(cit.doc_name == expected_doc for cit in leaked_hits):
            leaks += 1

    return RagBenchmarkRow(
        mode=mode_label,  # type: ignore[arg-type]
        hit_at_1=round(hit1 / n, 4),
        hit_at_3=round(hit3 / n, 4),
        mrr_at_3=round(mrr_sum / n, 4),
        page_exact_match_pct=round(100.0 * hit1 / n, 2),
        cross_tenant_leak_rate=round(leaks / n, 4),
        mean_query_latency_ms=round(sum(latencies_ms) / n, 2),
    )


def evaluate_golden_rag(
    include_neural: bool = False,
    lexical_engine: HybridRagEngine | None = None,
    neural_engine: HybridRagEngine | None = None,
) -> list[RagBenchmarkRow]:
    """Benchmark offline BM25+TF-IDF and optional neural FastEmbed+CrossEncoder modes on 16 SOP queries."""
    lex = lexical_engine or HybridRagEngine(preload_sops=True, force_mode="bm25_tfidf")
    rows = [_benchmark_rag_engine("bm25_tfidf", lex)]

    if include_neural:
        neu = neural_engine or HybridRagEngine(preload_sops=True, force_mode="auto")
        if neu.neural_enabled:
            rows.append(_benchmark_rag_engine("auto_fastembed_onnx", neu))
    return rows


def _read_optional_rows(path: Path, key: str, model_cls: Any) -> list[Any]:
    if not path.exists():
        return []
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        return [model_cls.model_validate(item) for item in payload.get(key, [])]
    except Exception:
        return []


def build_eval_summary_artifact(
    include_neural: bool = False,
    tcn_benchmark_path: Path | None = None,
    copilot_ablation_path: Path | None = None,
    live_meta_path: Path | None = None,
) -> EvalSummaryResponse:
    """Build the unified EvalSummaryResponse artifact served by GET /api/eval/summary."""
    eval_engine = HybridRagEngine(
        preload_sops=True,
        force_mode="auto" if include_neural else "bm25_tfidf",
    )
    scorecard = run_evaluation_suite(rag_engine=eval_engine)
    rag_rows = evaluate_golden_rag(
        include_neural=include_neural,
        lexical_engine=eval_engine if not include_neural else None,
        neural_engine=eval_engine if include_neural else None,
    )

    tcn_path = tcn_benchmark_path or (settings.base_dir / "artifacts" / "causal_tcn_benchmark.json")
    copilot_path = copilot_ablation_path or (settings.base_dir / "artifacts" / "copilot_ablation.json")
    meta_path = live_meta_path or (settings.base_dir / "artifacts" / "live_meta_benchmarks.json")
    tcn_rows = _read_optional_rows(tcn_path, "causal_tcn_vs_baselines", CausalTcnBenchmarkRow)
    copilot_rows = _read_optional_rows(copilot_path, "copilot_ablation", CopilotAblationRow)

    pid_vision: PidVisionBenchmark | None = None
    session_totals = SessionTokenTotals()
    if meta_path.exists():
        try:
            meta_payload = json.loads(meta_path.read_text(encoding="utf-8"))
            if meta_payload.get("pid_vision"):
                pid_vision = PidVisionBenchmark.model_validate(meta_payload["pid_vision"])
            if meta_payload.get("session_token_totals"):
                session_totals = SessionTokenTotals.model_validate(meta_payload["session_token_totals"])
            sc_map = meta_payload.get("scenario_token_records") or {}
            for rec in scorecard.records:
                tok_raw = (sc_map.get(rec.factory_id) or {}).get("token_usage")
                if tok_raw:
                    rec.token_usage = TokenUsageRecord.model_validate(tok_raw)
        except Exception:
            pass

    return EvalSummaryResponse(
        eval_scorecard=scorecard,
        model_benchmarks=ModelBenchmarksBundle(
            causal_tcn_skab=tcn_rows,
            copilot_ablation=copilot_rows,
            pid_vision=pid_vision,
        ),
        rag_benchmarks=rag_rows,
        session_token_totals=session_totals,
        measured_at_iso=datetime.now(timezone.utc).isoformat(),
        rag_mode_active="auto_fastembed_onnx" if any(r.mode == "auto_fastembed_onnx" for r in rag_rows) else "bm25_tfidf",
    )
