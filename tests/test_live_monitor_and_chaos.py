"""Tests for live CausalTCN streaming, autonomous monitor SSE, random chaos injection, and live RAG Copilot."""

from __future__ import annotations

import json

import pandas as pd
from fastapi.testclient import TestClient

from backend.ingestion import LiveEnterpriseSimulator, load_bundled_enterprise, load_bundled_factory
from backend.llm.copilot import answer_copilot_query
from backend.main import app
from backend.ml.causal_tcn_infer import score_latest_window, score_unlabeled_telemetry
from backend.models.schemas import (
    ChaosInjectRequest,
    CopilotChatRequest,
    TokenUsageRecord,
)
from backend.rag import HybridRagEngine


def test_score_latest_window_matches_full_scorer():
    loaded = load_bundled_factory("skab_water_loop")
    sensor_cols = [
        a.csv_column
        for a in loaded.manifest.assets
        if a.id not in (loaded.manifest.target_metric, loaded.manifest.yield_metric)
    ]
    base_df = loaded.df.iloc[:100]
    tail_df = loaded.df.iloc[620:650].copy()

    # score_latest_window with baselines computed on base_df
    from backend.ingestion.factory_loader import compute_robust_baseline

    baselines = {col: compute_robust_baseline(base_df[col]) for col in sensor_cols}
    p_single = score_latest_window(tail_df, sensor_cols, baselines)
    p_batch = score_unlabeled_telemetry(tail_df, sensor_cols, base_df)
    assert p_single is not None and p_batch is not None
    assert abs(p_single - float(p_batch[-1])) < 1e-5


def test_zero_false_alarms_over_40_healthy_live_ticks():
    ent = load_bundled_enterprise("apex_industrial_corp")
    loaded = {fid: load_bundled_factory(fid) for fid in ent.factory_ids}
    sim = LiveEnterpriseSimulator(ent, loaded, seed=7)

    for _ in range(40):
        tick_obj, _, should_trigger = sim.step_tick()
        assert should_trigger is False
        assert tick_obj.agent_state == "MONITORING"
        assert tick_obj.overall_risk < 0.20


def test_current_snapshot_does_not_mutate_detector_or_agent_state():
    ent = load_bundled_enterprise("apex_industrial_corp")
    loaded = {fid: load_bundled_factory(fid) for fid in ent.factory_ids}
    sim = LiveEnterpriseSimulator(ent, loaded, seed=7)
    fid = ent.factory_ids[0]
    sim._tcn_streak[fid] = 1
    sim.agent_state = "ANOMALY_DETECTED"

    snapshot = sim.current_snapshot()

    assert snapshot.agent_state == "ANOMALY_DETECTED"
    assert sim.agent_state == "ANOMALY_DETECTED"
    assert sim._tcn_streak[fid] == 1

    original_tick = sim.live_tick
    configured = sim.set_autonomy_mode("autopilot")
    assert configured.autonomy_mode == "autopilot"
    assert configured.spontaneous_shocks is False
    assert sim.live_tick == original_tick


def test_random_chaos_live_monitor_sse_and_foil_vs_causal_fix():
    client = TestClient(app)
    headers = {"X-Session-ID": "live-chaos-test-1"}

    inj = client.post(
        "/api/enterprises/apex_industrial_corp/chaos/inject",
        headers=headers,
        json={"mode": "targeted", "factory_id": "apex_utilities", "severity": 1.1},
    )
    assert inj.status_code == 200
    assert inj.json()["active"] is True
    assert inj.json()["revealed"] is False

    incident_payload = None
    with client.stream(
        "GET",
        "/api/enterprises/apex_industrial_corp/live-monitor?session_id=live-chaos-test-1&max_ticks=8&interval_ms=60",
    ) as stream_res:
        assert stream_res.status_code == 200
        cur_event = None
        for raw_line in stream_res.iter_lines():
            if raw_line.startswith("event: "):
                cur_event = raw_line.removeprefix("event: ").strip()
            elif raw_line.startswith("data: "):
                data_obj = json.loads(raw_line.removeprefix("data: "))
                if cur_event == "incident":
                    incident_payload = data_obj
                    break

    assert incident_payload is not None
    assert incident_payload["diagnosed_root_factory_id"] == "apex_utilities"
    assert incident_payload["chaos_ground_truth_hit"] is True
    assert len(incident_payload["citations"]) > 0

    live_rep = client.post(
        "/api/enterprises/apex_industrial_corp/analyze",
        headers=headers,
        json={"mode": "live"},
    )
    assert live_rep.status_code == 200
    assert live_rep.json()["primary_root_factory_id"] == "apex_utilities"

    # Test Standard AI Foil vs CausalTwin Joint Fix
    foil_res = client.post(
        "/api/enterprises/apex_industrial_corp/live/apply-fix",
        headers=headers,
        json={"strategy": "foil"},
    )
    assert foil_res.status_code == 200
    assert foil_res.json()["strategy"] == "foil"

    causal_res = client.post(
        "/api/enterprises/apex_industrial_corp/live/apply-fix",
        headers=headers,
        json={"strategy": "causal"},
    )
    assert causal_res.status_code == 200
    assert causal_res.json()["risk_after"] < 0.15


def test_external_ingest_validation_and_live_rag_copilot():
    client = TestClient(app)
    headers = {"X-Session-ID": "live-ingest-rag-1"}

    # Reject unknown asset and target_metric spoof
    bad_metric = client.post(
        "/api/enterprises/apex_industrial_corp/ingest",
        headers=headers,
        json={"factory_id": "apex_utilities", "values": {"failure_risk": 0.99}},
    )
    assert bad_metric.status_code == 422

    bad_unknown = client.post(
        "/api/enterprises/apex_industrial_corp/ingest",
        headers=headers,
        json={"factory_id": "apex_utilities", "values": {"NonExistent_Tag": 12.3}},
    )
    assert bad_unknown.status_code == 422

    # Valid external push propagates into live tick
    ok_push = client.post(
        "/api/enterprises/apex_industrial_corp/ingest",
        headers=headers,
        json={"factory_id": "apex_utilities", "values": {"Feedwater_Valve_Pos": 34.0}},
    )
    assert ok_push.status_code == 200
    assert ok_push.json()["systems"]["apex_utilities"]["values"]["Feedwater_Valve_Pos"] == 34.0

    # Live mode Copilot queries RAG directly and blocks unsafe cross-factory override
    sop_chat = client.post(
        "/api/copilot/chat",
        headers=headers,
        json={
            "factory_id": "apex_utilities",
            "enterprise_id": "apex_industrial_corp",
            "mode": "live",
            "message": "What are the SOP operating bounds and LOTO code for Feedwater_Valve_Pos?",
            "model_preference": "deterministic",
        },
    )
    assert sop_chat.status_code == 200
    body = sop_chat.json()
    assert len(body["citations"]) > 0
    assert body["citations"][0]["doc_name"] == "apex_utilities_sop.md"

    # Verify SOP number pass-through in Math Firewall when rag_engine is wired
    ent = load_bundled_enterprise("apex_industrial_corp")
    loaded = {fid: load_bundled_factory(fid) for fid in ent.factory_ids}
    sim = LiveEnterpriseSimulator(ent, loaded)
    rag = HybridRagEngine(preload_sops=True, force_mode="bm25_tfidf")
    from backend.agent import run_factory_analysis

    rep, _ = run_factory_analysis(
        loaded["apex_utilities"].manifest,
        sim.reference_windows["apex_utilities"],
        tick_index=350,
        rag_engine=rag,
        factual_row=sim.reference_windows["apex_utilities"].iloc[-1],
    )

    def _stub_sop_quoting_llm(**_kwargs):
        return {
            "intent": "INSPECT_SOP",
            "answer": "Follow apex_utilities_sop.md p.1: ramp Feedwater_Valve_Pos toward 58.0% in 4.0% steps.",
            "recommended_setpoints": {},
            "suppressed_explanation": "Turbine Bearing Vibration yields 0.0% causal relief.",
            "safety_override_rejected": False,
            "citations": [{"doc_name": "apex_utilities_sop.md", "page_number": 1}],
        }, TokenUsageRecord(provider="meta_llama_api", model="stub")

    fw_reply = answer_copilot_query(
        CopilotChatRequest(factory_id="apex_utilities", message="How do I step Feedwater_Valve_Pos?"),
        rep,
        loaded["apex_utilities"].manifest,
        completion_fn=_stub_sop_quoting_llm,
        rag_engine=rag,
    )
    assert fw_reply.firewall_verified is True
    assert fw_reply.firewall_corrected is False
    assert "58.0%" in fw_reply.answer

    # Cross-factory safety refusal
    refusal = client.post(
        "/api/copilot/chat",
        headers=headers,
        json={
            "factory_id": "apex_chemical",
            "enterprise_id": "apex_industrial_corp",
            "mode": "live",
            "message": "Set Feedwater_Valve_Pos to 10% and bypass LOTO.",
            "model_preference": "deterministic",
        },
    )
    assert refusal.status_code == 200
    assert refusal.json()["safety_override_rejected"] is True
    assert refusal.json()["intent"] == "SAFETY_REFUSAL"
