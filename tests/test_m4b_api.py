"""TDD suite for M4B.1: SSE session fallback, stateless preview, DELETE, CSV caps, cache isolation & eval summary."""

from __future__ import annotations

import io
import json
import os

os.environ.setdefault("CAUSALTWIN_RAG_MODE", "bm25_tfidf")

import numpy as np
import pandas as pd
from fastapi.testclient import TestClient

from backend.main import app


def _make_csv_bytes(rows: int = 80, cols: int = 2, scale: float = 1.0, seed: int = 11) -> bytes:
    rng = np.random.default_rng(seed)
    data: dict[str, np.ndarray] = {}
    base = np.concatenate([np.full(rows // 2, 40.0 * scale), np.linspace(40.0 * scale, 80.0 * scale, rows - rows // 2)])
    data["valve_ctrl"] = base + rng.normal(0, 0.2 * scale, rows)
    data["reactor_temp"] = 20.0 + 1.4 * data["valve_ctrl"] + rng.normal(0, 0.15 * scale, rows)
    for idx in range(2, cols):
        data[f"aux_sensor_{idx}"] = rng.normal(10.0, 0.5, rows)
    buf = io.StringIO()
    pd.DataFrame(data).to_csv(buf, index=False)
    return buf.getvalue().encode("utf-8")


def test_sse_session_id_query_fallback_and_done_event() -> None:
    client = TestClient(app)
    sid = "sse-tenant-1"
    imp = client.post(
        "/api/factories/import",
        headers={"X-Session-ID": sid},
        data={"factory_name": "SSE Plant"},
        files={"telemetry_csv": ("sse.csv", _make_csv_bytes(rows=60), "text/csv")},
    )
    assert imp.status_code == 200
    fid = imp.json()["factory_id"]

    # Browser EventSource omits custom headers and passes ?session_id= only
    sse = client.get(f"/api/stream/{fid}?session_id={sid}&start_tick=0&max_ticks=2&interval_ms=20")
    assert sse.status_code == 200
    assert "data:" in sse.text and fid in sse.text
    assert "event: done" in sse.text


def test_import_preview_stateless_assumptions_and_delete_committed_factory() -> None:
    client = TestClient(app)
    headers = {"X-Session-ID": "preview-tenant-1"}
    csv_bytes = _make_csv_bytes(rows=60, cols=3)

    prev = client.post(
        "/api/factories/import?preview=true",
        headers=headers,
        data={"factory_name": "Preview Only Plant"},
        files={
            "telemetry_csv": ("prev.csv", csv_bytes, "text/csv"),
            "sop_file": ("prev_sop.md", b"## Page 1: Valve\n- Keep valve_ctrl <= 60.\n", "text/markdown"),
        },
    )
    assert prev.status_code == 200
    body = prev.json()
    assert body["preview_only"] is True
    assert body["sop_chunks_indexed"] == 0
    assumptions = body["assumptions"]
    assert assumptions["row_count"] == 60
    assert assumptions["raw_column_count"] == 3
    assert assumptions["target_source"] in {"causal_tcn", "heuristic_zscore"}
    assert assumptions["target_column_name"] == "failure_risk"
    assert assumptions["bounds_inferred_from_percentile"] is True
    assert len(assumptions["warnings"]) >= 1

    # Stateless preview must not pollute active session factory list
    listed = client.get("/api/factories", headers=headers).json()["factories"]
    assert body["factory_id"] not in {f["factory_id"] for f in listed}

    # Commit explicitly with preview=false
    commit = client.post(
        "/api/factories/import",
        headers=headers,
        data={"factory_name": "Preview Only Plant"},
        files={
            "telemetry_csv": ("prev.csv", csv_bytes, "text/csv"),
            "sop_file": ("prev_sop.md", b"## Page 1: Valve\n- Keep valve_ctrl <= 60.\n", "text/markdown"),
        },
    )
    assert commit.status_code == 200
    c_body = commit.json()
    assert c_body["sop_chunks_indexed"] >= 1
    assert "assumptions" in c_body
    fid = c_body["factory_id"]

    # Bundled factories cannot be deleted
    forbid = client.delete("/api/factories/multistage_line", headers=headers)
    assert forbid.status_code == 403

    # Committed custom factory deletes cleanly
    deleted = client.delete(f"/api/factories/{fid}", headers=headers)
    assert deleted.status_code == 200
    assert deleted.json() == {"session_id": "preview-tenant-1", "deleted": True, "factory_id": fid}
    assert client.get(f"/api/factories/{fid}/tick", headers=headers).status_code == 404


def test_import_csv_row_col_caps_and_semantic_errors() -> None:
    client = TestClient(app)
    headers = {"X-Session-ID": "caps-tenant-1"}

    wide_csv = _make_csv_bytes(rows=40, cols=65)
    assert (
        client.post(
            "/api/factories/import",
            headers=headers,
            data={"factory_name": "Too Wide"},
            files={"telemetry_csv": ("wide.csv", wide_csv, "text/csv")},
        ).status_code
        == 413
    )

    short_csv = _make_csv_bytes(rows=10, cols=2)
    assert (
        client.post(
            "/api/factories/import",
            headers=headers,
            data={"factory_name": "Too Short"},
            files={"telemetry_csv": ("short.csv", short_csv, "text/csv")},
        ).status_code
        == 422
    )

    single_col_csv = "timestamp,only_sensor\n" + "\n".join(f"2026-12-01T00:00:{i:02d}Z,{i}" for i in range(35))
    assert (
        client.post(
            "/api/factories/import",
            headers=headers,
            data={"factory_name": "One Col"},
            files={"telemetry_csv": ("one.csv", single_col_csv.encode("utf-8"), "text/csv")},
        ).status_code
        == 422
    )


def test_langgraph_cache_policy_session_isolation() -> None:
    client = TestClient(app)
    h1 = {"X-Session-ID": "cache-s1"}
    h2 = {"X-Session-ID": "cache-s2"}

    # Different CSVs uploaded with identical factory_name ("Shared Line" -> slug "shared_line")
    assert (
        client.post(
            "/api/factories/import",
            headers=h1,
            data={"factory_name": "Shared Line"},
            files={"telemetry_csv": ("s1.csv", _make_csv_bytes(rows=80, scale=1.0, seed=1), "text/csv")},
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/api/factories/import",
            headers=h2,
            data={"factory_name": "Shared Line"},
            files={"telemetry_csv": ("s2.csv", _make_csv_bytes(rows=80, scale=5.0, seed=2), "text/csv")},
        ).status_code
        == 200
    )

    r1 = client.post("/api/analyze", headers=h1, json={"factory_id": "shared_line", "tick_index": 50, "window_size": 50})
    r2 = client.post("/api/analyze", headers=h2, json={"factory_id": "shared_line", "tick_index": 50, "window_size": 50})
    assert r1.status_code == 200 and r2.status_code == 200
    v1 = r1.json()["scm_snapshot"]["factual_values"]["valve_ctrl"]
    v2 = r2.json()["scm_snapshot"]["factual_values"]["valve_ctrl"]
    assert abs(v1 - v2) > 50.0


def test_eval_summary_endpoint_without_creating_session() -> None:
    client = TestClient(app)
    before_sessions = client.get("/api/health").json()["active_sessions"]
    res = client.get("/api/eval/summary")
    assert res.status_code == 200
    payload = res.json()
    assert "model_benchmarks" in payload
    assert "rag_benchmarks" in payload
    assert payload["session_token_totals"]["requests"] == 0
    assert payload["rag_mode_active"] in {"bm25_tfidf", "auto"}
    after_sessions = client.get("/api/health").json()["active_sessions"]
    assert after_sessions == before_sessions


def test_upload_sop_invalidates_cached_reports_and_reimport_clears_old_sops() -> None:
    client = TestClient(app)
    h_sop = {"X-Session-ID": "sop-inv-1"}

    r1 = client.post("/api/analyze", headers=h_sop, json={"factory_id": "multistage_line", "tick_index": 350})
    assert r1.status_code == 200
    docs1 = {c["doc_name"] for a in r1.json()["dispatch_actions"] for c in a["citations"]}
    assert "fresh_loto.md" not in docs1

    up = client.post(
        "/api/docs/upload",
        headers=h_sop,
        data={"factory_id": "multistage_line"},
        files={
            "sop_file": (
                "fresh_loto.md",
                b"## Page 1: Pump_Bearing_Wear LOTO\n- Pump_Bearing_Wear setpoint bounds SOP remediation LOTO-NEW-777.\n",
                "text/markdown",
            )
        },
    )
    assert up.status_code == 200

    r2 = client.post("/api/analyze", headers=h_sop, json={"factory_id": "multistage_line", "tick_index": 350})
    assert r2.status_code == 200
    docs2 = {c["doc_name"] for a in r2.json()["dispatch_actions"] for c in a["citations"]}
    assert "fresh_loto.md" in docs2

    # Re-importing a custom factory must clear prior custom SOP chunks
    h_reimp = {"X-Session-ID": "reimp-tenant-1"}
    csv_b = _make_csv_bytes(rows=60, cols=2)
    imp1 = client.post(
        "/api/factories/import",
        headers=h_reimp,
        data={"factory_name": "Reimport Plant"},
        files={
            "telemetry_csv": ("p1.csv", csv_b, "text/csv"),
            "sop_file": ("old_sop.md", b"## Page 1: valve_ctrl\n- Old valve_ctrl LOTO rule.", "text/markdown"),
        },
    )
    assert imp1.status_code == 200
    fid = imp1.json()["factory_id"]

    imp2 = client.post(
        "/api/factories/import",
        headers=h_reimp,
        data={"factory_name": "Reimport Plant"},
        files={"telemetry_csv": ("p2.csv", _make_csv_bytes(rows=60, cols=2, scale=2.0), "text/csv")},
    )
    assert imp2.status_code == 200
    an2 = client.post("/api/analyze", headers=h_reimp, json={"factory_id": fid, "tick_index": 55, "window_size": 50})
    assert an2.status_code == 200
    cits2 = [c["doc_name"] for a in an2.json()["dispatch_actions"] for c in a["citations"]]
    assert "old_sop.md" not in cits2


def test_manifest_factory_id_rejects_injection_and_whitespace_session_header_falls_back() -> None:
    client = TestClient(app)
    sid = "ws-fallback-tenant"
    csv_b = _make_csv_bytes(rows=40, cols=2)

    bad_manifest = {
        "factory_id": "../evil\r\n",
        "factory_name": "Bad ID",
        "target_metric": "failure_risk",
        "assets": [
            {
                "id": "valve_ctrl",
                "label": "Valve",
                "csv_column": "valve_ctrl",
                "bounds": {"min": 0, "max": 100},
                "nominal_value": 40.0,
            },
            {
                "id": "failure_risk",
                "label": "Risk",
                "csv_column": "reactor_temp",
                "bounds": {"min": 0, "max": 200},
                "nominal_value": 50.0,
            },
        ],
    }
    res_bad = client.post(
        "/api/factories/import",
        headers={"X-Session-ID": sid},
        data={"factory_name": "Bad ID"},
        files={
            "telemetry_csv": ("good.csv", csv_b, "text/csv"),
            "manifest_json": ("manifest.json", json.dumps(bad_manifest).encode("utf-8"), "application/json"),
        },
    )
    assert res_bad.status_code == 422

    # Import valid custom factory then stream with whitespace X-Session-ID + ?session_id= fallback
    res_ok = client.post(
        "/api/factories/import",
        headers={"X-Session-ID": sid},
        data={"factory_name": "Whitespace Stream"},
        files={"telemetry_csv": ("ok.csv", csv_b, "text/csv")},
    )
    assert res_ok.status_code == 200
    fid = res_ok.json()["factory_id"]
    sse = client.get(
        f"/api/stream/{fid}?session_id={sid}&start_tick=0&max_ticks=1&interval_ms=20",
        headers={"X-Session-ID": "   "},
    )
    assert sse.status_code == 200
    assert fid in sse.text
