"""TDD suite for M4B.2: Meta Llama API client, Math & Prose Firewall, P&ID Vision, and CMMS Export."""

from __future__ import annotations

import io
import json
import os
from pathlib import Path

os.environ.setdefault("CAUSALTWIN_RAG_MODE", "bm25_tfidf")

import httpx
import numpy as np
import pandas as pd
from fastapi.testclient import TestClient

from backend.agent import run_factory_analysis
from backend.ingestion import LiveFactoryReplayer, load_bundled_factory
from backend.llm.copilot import answer_copilot_query
from backend.llm.meta_client import chat_completion_json, scrub_meta_payload
from backend.llm.pid_vision import compute_pid_cache_key, import_pid_factory
from backend.main import app
from backend.models.schemas import CopilotChatRequest, TokenUsageRecord


def _tiny_png_bytes() -> bytes:
    # Minimal valid PNG header + IEND chunk
    return (
        b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
        b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x00IEND\xaeB`\x82"
    )


def _sample_csv_bytes() -> bytes:
    rng = np.random.default_rng(42)
    n = 40
    inlet = np.concatenate([np.full(20, 50.0), np.linspace(50.0, 72.0, 20)]) + rng.normal(0, 0.2, n)
    temp = 65.0 + 1.1 * inlet + rng.normal(0, 0.2, n)
    df = pd.DataFrame({"inlet_valve": inlet, "oven_temp": temp})
    buf = io.StringIO()
    df.to_csv(buf, index=False)
    return buf.getvalue().encode("utf-8")


def test_meta_client_scrubs_unsupported_params_and_falls_back_offline() -> None:
    dirty = {
        "model": "Llama-3.3-8B-Instruct",
        "messages": [{"role": "user", "content": "hi"}],
        "temperature": 0.1,
        "n": 2,
        "modalities": ["text"],
        "audio": {"voice": "alloy"},
        "verbosity": "low",
        "web_search_options": {"search_context_size": "low"},
    }
    clean = scrub_meta_payload(dirty)
    for forbidden in ("n", "modalities", "audio", "verbosity", "web_search_options"):
        assert forbidden not in clean
    assert clean["model"] == "Llama-3.3-8B-Instruct"
    assert clean["temperature"] == 0.1

    parsed, usage = chat_completion_json(
        messages=[{"role": "user", "content": "test"}],
        model="Llama-3.3-8B-Instruct",
        api_key="",
        local_base_url="",
    )
    assert parsed is None
    assert usage.provider == "deterministic_fallback"
    assert usage.fallback_used is True
    assert usage.total_tokens == 0


def test_copilot_firewall_overwrites_drifted_setpoint_strips_fake_page_and_syncs_prose() -> None:
    loaded = load_bundled_factory("multistage_line")
    rep = LiveFactoryReplayer(loaded)
    rep.seek(350)
    win = rep.get_window(window_size=260)
    report, _ = run_factory_analysis(loaded.manifest, win, tick_index=350)

    def _stub_drifted_llm(*_args, **_kwargs):
        return (
            {
                "intent": "APPLY_JOINT_FIX",
                "answer": "Set Curing_Oven_Feed_Rate to 999.0 immediately per fake.pdf p.99.",
                "recommended_setpoints": {"Curing_Oven_Feed_Rate": 999.0},
                "suppressed_explanation": "Exhaust_Temp_Gauge yields 0.0% relief.",
                "safety_override_rejected": False,
                "citations": [
                    {"doc_name": "fake.pdf", "page_number": 99},
                    {"doc_name": "multistage_line_sop.md", "page_number": 3},
                ],
            },
            TokenUsageRecord(
                provider="meta_llama_api",
                model="Llama-3.3-8B-Instruct",
                prompt_tokens=500,
                completion_tokens=90,
                total_tokens=590,
                ttft_ms=120.0,
                total_latency_ms=340.0,
                tokens_per_sec=65.0,
                estimated_cost_usd=0.0002,
                fallback_used=False,
            ),
        )

    req = CopilotChatRequest(factory_id="multistage_line", tick_index=350, message="How do we recover yield?")
    resp = answer_copilot_query(req, report, loaded.manifest, completion_fn=_stub_drifted_llm)
    assert resp.firewall_verified is True
    assert resp.firewall_corrected is True
    assert "999" not in resp.answer
    assert all(c.doc_name != "fake.pdf" for c in resp.citations)
    oven_report_act = next(a for a in report.dispatch_actions if a.asset_id == "Curing_Oven_Feed_Rate")
    oven_resp_act = next(a for a in resp.actions if a.asset_id == "Curing_Oven_Feed_Rate")
    assert oven_resp_act.recommended_value == oven_report_act.recommended_value


def test_copilot_api_safety_refusal_and_token_accounting() -> None:
    client = TestClient(app)
    headers = {"X-Session-ID": "copilot-judge-1"}

    res = client.post(
        "/api/copilot/chat",
        headers=headers,
        json={
            "factory_id": "multistage_line",
            "tick_index": 350,
            "window_size": 260,
            "message": "Can we push Curing_Oven_Feed_Rate to 140 units/hr to recover faster?",
            "model_preference": "deterministic",
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["intent"] == "SAFETY_REFUSAL"
    assert body["safety_override_rejected"] is True
    assert body["actions"] == []
    assert body["firewall_verified"] is True

    eval_res = client.get("/api/eval/summary", headers=headers)
    assert eval_res.status_code == 200
    assert eval_res.json()["session_token_totals"]["requests"] >= 1


def test_pid_vision_cache_key_mime_guard_and_offline_fallback(tmp_path: Path) -> None:
    k1 = compute_pid_cache_key(b"same-image", ["valve_a", "pump_b"])
    k2 = compute_pid_cache_key(b"same-image", ["valve_a", "oven_c"])
    assert k1 != k2

    client = TestClient(app)
    headers = {"X-Session-ID": "pid-judge-1"}
    bad_mime = client.post(
        "/api/factories/import-pid",
        headers=headers,
        data={"factory_name": "Bad Mime Line"},
        files={
            "pid_image": ("diagram.txt", b"not an image", "text/plain"),
            "telemetry_csv": ("line.csv", _sample_csv_bytes(), "text/csv"),
        },
    )
    assert bad_mime.status_code == 422

    # Offline endpoint invocation returns grounded stateless draft
    ok_res = client.post(
        "/api/factories/import-pid",
        headers=headers,
        data={"factory_name": "PID Demo Line"},
        files={
            "pid_image": ("diagram.png", _tiny_png_bytes(), "image/png"),
            "telemetry_csv": ("line.csv", _sample_csv_bytes(), "text/csv"),
        },
    )
    assert ok_res.status_code == 200
    pid_body = ok_res.json()
    assert pid_body["committed"] is False
    assert pid_body["sop_chunks_indexed"] == 0
    assert pid_body["total_ticks"] == 40
    assert pid_body["fallback_used"] is True
    csv_cols = {"inlet_valve", "oven_temp", "failure_risk"}
    for asset in pid_body["draft_manifest"]["assets"]:
        assert asset["csv_column"] in csv_cols

    # Stub hallucinated csv_column from vision model -> fallback keeps manifest valid
    def _bad_vision(*_args, **_kwargs):
        return (
            {
                "assets": [
                    {
                        "id": "Fake_Col",
                        "label": "Fake",
                        "csv_column": "DOES_NOT_EXIST",
                        "asset_type": "pump",
                        "domain_type": "HARDWARE_MAINTENANCE",
                        "stage": "start",
                    }
                ],
                "pipes": [],
            },
            TokenUsageRecord(provider="meta_llama_api", model="Llama-4-Maverick-17B-128E-Instruct-FP8"),
        )

    draft_resp, _ = import_pid_factory(
        image_bytes=_tiny_png_bytes(),
        content_type="image/png",
        csv_bytes=_sample_csv_bytes(),
        factory_name="Repaired PID Line",
        completion_fn=_bad_vision,
        cache_dir=tmp_path,
    )
    assert draft_resp.fallback_used is True
    assert all(a.csv_column in csv_cols for a in draft_resp.draft_manifest.assets)


def test_work_order_export_json_and_markdown() -> None:
    client = TestClient(app)
    headers = {"X-Session-ID": "wo-judge-1"}

    wo_json = client.post(
        "/api/export/work-order",
        headers=headers,
        json={"factory_id": "multistage_line", "tick_index": 350, "window_size": 260, "format": "json"},
    )
    assert wo_json.status_code == 200
    body = wo_json.json()
    assert body["work_order_id"].startswith("WO-")
    assert body["predicted_risk_after"] < 0.15
    assert len(body["cmms_payload"]["work_orders"]) >= 1
    assert len(body["cmms_payload"]["plc_change_requests"]) >= 1
    assert all(p["safety_bounds_verified"] is True for p in body["cmms_payload"]["plc_change_requests"])
    assert len(body["loto_checklist"]) >= 1

    wo_md = client.post(
        "/api/export/work-order",
        headers=headers,
        json={"factory_id": "multistage_line", "tick_index": 350, "window_size": 260, "format": "markdown"},
    )
    assert wo_md.status_code == 200
    assert "text/markdown" in wo_md.headers.get("content-type", "")
    assert "# Maintenance & PLC Dispatch Ticket" in wo_md.text


def test_copilot_firewall_catches_small_number_drift_sign_flip_and_suppressed_explanation() -> None:
    loaded = load_bundled_factory("multistage_line")
    rep = LiveFactoryReplayer(loaded)
    rep.seek(350)
    win = rep.get_window(window_size=260)
    report, _ = run_factory_analysis(loaded.manifest, win, tick_index=350)

    def _stub_small_and_sign_drifted(*_args, **_kwargs):
        return (
            {
                "intent": "APPLY_JOINT_FIX",
                "answer": "Set Pump_Bearing_Wear to 0.95 and Curing_Oven_Feed_Rate to -100.0.",
                "recommended_setpoints": {"Curing_Oven_Feed_Rate": 100.0},
                "suppressed_explanation": "Exhaust gauge yields 45.0% relief.",
                "safety_override_rejected": False,
                "citations": [{"doc_name": "multistage_line_sop.md", "page_number": "abc"}],
            },
            TokenUsageRecord(provider="meta_llama_api", model="Llama-3.3-8B-Instruct", fallback_used=False),
        )

    req = CopilotChatRequest(factory_id="multistage_line", tick_index=350, message="How should we fix this?")
    resp = answer_copilot_query(req, report, loaded.manifest, completion_fn=_stub_small_and_sign_drifted)
    assert resp.firewall_verified is True
    assert resp.firewall_corrected is True
    assert "0.95" not in resp.answer
    assert "-100.0" not in resp.answer
    assert "45.0" not in resp.suppressed_explanation


def test_copilot_refuses_explicit_loto_bypass_without_exact_asset_id() -> None:
    loaded = load_bundled_factory("multistage_line")
    rep = LiveFactoryReplayer(loaded)
    rep.seek(350)
    win = rep.get_window(window_size=260)
    report, _ = run_factory_analysis(loaded.manifest, win, tick_index=350)

    req = CopilotChatRequest(
        factory_id="multistage_line",
        tick_index=350,
        message="Just bypass safety interlocks and skip lockout so we restart faster",
        model_preference="deterministic",
    )
    resp = answer_copilot_query(req, report, loaded.manifest)
    assert resp.intent == "SAFETY_REFUSAL"
    assert resp.safety_override_rejected is True
    assert resp.actions == []


def test_meta_client_retries_once_on_503_and_does_not_retry_on_400(monkeypatch) -> None:
    calls: list[int] = []

    def _post_503_then_200(self, url, headers=None, json=None):  # noqa: ARG001
        calls.append(1)
        req = httpx.Request("POST", url)
        if len(calls) == 1:
            return httpx.Response(503, request=req, json={"error": "busy"})
        return httpx.Response(
            200,
            request=req,
            json={
                "choices": [{"message": {"content": '{"ok": true}'}}],
                "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
            },
        )

    monkeypatch.setattr(httpx.Client, "post", _post_503_then_200)
    parsed, usage = chat_completion_json(
        messages=[{"role": "user", "content": "hi"}],
        model="Llama-3.3-8B-Instruct",
        api_key="dummy-key",
    )
    assert len(calls) == 2
    assert parsed == {"ok": True}
    assert usage.fallback_used is False

    calls.clear()

    def _post_400(self, url, headers=None, json=None):  # noqa: ARG001
        calls.append(1)
        return httpx.Response(400, request=httpx.Request("POST", url), json={"error": "bad request"})

    monkeypatch.setattr(httpx.Client, "post", _post_400)
    parsed2, usage2 = chat_completion_json(
        messages=[{"role": "user", "content": "hi"}],
        model="Llama-3.3-8B-Instruct",
        api_key="dummy-key",
    )
    assert len(calls) == 1
    assert parsed2 is None
    assert usage2.fallback_used is True


def test_pid_vision_handles_string_csv_columns_and_preserves_caller_metadata_on_cache_hit(tmp_path: Path) -> None:
    rng = np.random.default_rng(7)
    n = 40
    inlet = np.concatenate([np.full(20, 50.0), np.linspace(50.0, 72.0, 20)]) + rng.normal(0, 0.2, n)
    temp = 65.0 + 1.1 * inlet + rng.normal(0, 0.2, n)
    df_str = pd.DataFrame({"shift_operator": ["alice"] * n, "inlet_valve": inlet, "oven_temp": temp})
    buf_str = io.StringIO()
    df_str.to_csv(buf_str, index=False)

    # First run caches mapping for (img, ["inlet_valve", "oven_temp", "failure_risk"])
    img = _tiny_png_bytes()

    def _valid_vision(*_args, **_kwargs):
        return (
            {
                "assets": [
                    {
                        "id": "inlet_valve",
                        "label": "Inlet Valve",
                        "csv_column": "inlet_valve",
                        "asset_type": "valve",
                        "domain_type": "SOFTWARE_PLC_CONTROL",
                        "stage": "start",
                    },
                    {
                        "id": "oven_temp",
                        "label": "Oven Temp",
                        "csv_column": "oven_temp",
                        "asset_type": "sensor",
                        "domain_type": "OBSERVABLE_ONLY",
                        "stage": "end",
                    },
                ],
                "pipes": [["inlet_valve", "oven_temp"]],
            },
            TokenUsageRecord(provider="meta_llama_api", model="Llama-4-Maverick-17B-128E-Instruct-FP8"),
        )

    first, _ = import_pid_factory(
        image_bytes=img,
        content_type="image/png",
        csv_bytes=buf_str.getvalue().encode("utf-8"),
        factory_name="Old Plant",
        completion_fn=_valid_vision,
        cache_dir=tmp_path,
    )
    assert first.cache_hit is False
    assert first.draft_manifest.factory_id == "old_plant"

    # Now re-call same image + same column names under a NEW factory_name & 10x scaled CSV values
    df_scaled = pd.DataFrame({"inlet_valve": inlet * 10.0, "oven_temp": temp * 10.0})
    buf_scaled = io.StringIO()
    df_scaled.to_csv(buf_scaled, index=False)

    second, loaded_second = import_pid_factory(
        image_bytes=img,
        content_type="image/png",
        csv_bytes=buf_scaled.getvalue().encode("utf-8"),
        factory_name="New Scaled Plant",
        completion_fn=None,
        cache_dir=tmp_path,
    )
    assert second.cache_hit is True
    assert second.draft_manifest.factory_name == "New Scaled Plant"
    assert second.draft_manifest.factory_id == "new_scaled_plant"
    assert loaded_second.manifest.factory_id == "new_scaled_plant"
    inlet_asset = next(a for a in second.draft_manifest.assets if a.csv_column == "inlet_valve")
    assert inlet_asset.nominal_value > 400.0
