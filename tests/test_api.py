"""FastAPI endpoint tests: session/RAG isolation, validation, SSE, and what-if simulation."""

import io
import os

os.environ.setdefault("CAUSALTWIN_RAG_MODE", "bm25_tfidf")

import numpy as np
import pandas as pd
from fastapi.testclient import TestClient

from backend.main import app


def test_api_health_session_isolation_fresh_tick_and_validation() -> None:
    client = TestClient(app)

    health = client.get("/api/health")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"

    tpl = client.get("/api/factories/template")
    assert tpl.status_code == 200
    assert "manifest_template" in tpl.json()

    h_alpha = {"X-Session-ID": "judge-alpha"}
    h_beta = {"X-Session-ID": "judge-beta"}

    fresh_an = client.post("/api/analyze", headers=h_beta, json={"factory_id": "multistage_line"})
    assert fresh_an.status_code == 200
    assert fresh_an.headers.get("X-Session-ID") == "judge-beta"
    assert fresh_an.json()["tick_index"] == 0

    fresh_wi = client.post(
        "/api/what-if",
        headers=h_beta,
        json={"factory_id": "multistage_line", "interventions": {"Inlet_PID_Setpoint": 50.0}},
    )
    assert fresh_wi.status_code == 200

    tick_a = client.get("/api/factories/multistage_line/tick?tick=350", headers=h_alpha)
    assert tick_a.status_code == 200 and tick_a.json()["is_fault_active"] is True

    tick_b = client.get("/api/factories/multistage_line/tick", headers=h_beta)
    assert tick_b.status_code == 200 and tick_b.json()["tick_index"] == 0

    res = client.post(
        "/api/analyze",
        headers=h_alpha,
        json={"factory_id": "multistage_line", "tick_index": 350, "window_size": 260},
    )
    assert res.status_code == 200
    report = res.json()
    assert report["joint_risk_reduction"] > 0.70
    assert len(report["dispatch_actions"]) >= 4

    h_gamma = {"X-Session-ID": "judge-gamma-fresh"}
    wi_fault = client.post(
        "/api/what-if",
        headers=h_gamma,
        json={
            "factory_id": "multistage_line",
            "tick_index": 350,
            "interventions": {
                "Inlet_PID_Setpoint": 50.0,
                "Pump_Bearing_Wear": 0.2,
                "Curing_Oven_Feed_Rate": 100.0,
            },
        },
    )
    assert wi_fault.status_code == 200
    assert wi_fault.json()["predicted_risk"] < 0.15

    bad_asset = client.post(
        "/api/what-if",
        headers=h_gamma,
        json={"factory_id": "multistage_line", "interventions": {"nonexistent_sensor": 1.0}},
    )
    assert bad_asset.status_code == 422

    bad_target = client.post(
        "/api/what-if",
        headers=h_gamma,
        json={"factory_id": "multistage_line", "interventions": {"failure_risk": 0.01}},
    )
    assert bad_target.status_code == 422

    bad_tick = client.get("/api/factories/multistage_line/tick?tick=99999", headers=h_gamma)
    assert bad_tick.status_code == 400

    missing_fac = client.get("/api/factories/no_such_factory/tick", headers=h_gamma)
    assert missing_fac.status_code == 404

    traversal_fac = client.get("/api/factories/..secret/tick", headers=h_gamma)
    assert traversal_fac.status_code == 400


def test_api_cross_session_rag_isolation_import_and_sse() -> None:
    client = TestClient(app)
    h_a = {"X-Session-ID": "tenant-a"}
    h_b = {"X-Session-ID": "tenant-b"}

    up_a = client.post(
        "/api/docs/upload",
        headers=h_a,
        data={"factory_id": "multistage_line"},
        files={
            "sop_file": (
                "tenant_a_secret.md",
                b"## Page 9: Tenant A Pump_Bearing_Wear\n- LOTO-TENANT-A-ONLY special torque 999 Nm.",
                "text/markdown",
            )
        },
    )
    assert up_a.status_code == 200 and up_a.json()["chunks_indexed"] >= 1

    an_b = client.post(
        "/api/analyze",
        headers=h_b,
        json={"factory_id": "multistage_line", "tick_index": 350, "window_size": 260},
    )
    assert an_b.status_code == 200
    all_docs_b = {
        c["doc_name"] for act in an_b.json()["dispatch_actions"] for c in act["citations"]
    }
    assert "tenant_a_secret.md" not in all_docs_b

    bad_pdf = client.post(
        "/api/docs/upload",
        headers=h_a,
        data={"factory_id": "multistage_line"},
        files={"sop_file": ("broken.pdf", b"not-a-valid-pdf", "application/pdf")},
    )
    assert bad_pdf.status_code == 400

    rng = np.random.default_rng(17)
    n = 120
    valve = np.concatenate([np.full(60, 40.0), np.linspace(40.0, 75.0, 60)]) + rng.normal(0, 0.3, n)
    temp = 60.0 + 1.2 * valve + rng.normal(0, 0.2, n)
    df = pd.DataFrame({"valve_ctrl": valve, "reactor_temp": temp})
    buf = io.StringIO()
    df.to_csv(buf, index=False)

    imp = client.post(
        "/api/factories/import",
        headers=h_a,
        data={"factory_name": "Imported Plant Z"},
        files={
            "telemetry_csv": ("plant_z.csv", buf.getvalue().encode("utf-8"), "text/csv"),
            "sop_file": (
                "plant_z_sop.md",
                b"## Page 1: Valve Ctrl\n- Reduce valve_ctrl below 50 to prevent overheat.\n",
                "text/markdown",
            ),
        },
    )
    assert imp.status_code == 200
    fid = imp.json()["factory_id"]
    assert fid == "imported_plant_z" and imp.json()["sop_chunks_indexed"] >= 1

    an_custom = client.post(
        "/api/analyze",
        headers=h_a,
        json={"factory_id": fid, "tick_index": 115, "window_size": 100},
    )
    assert an_custom.status_code == 200

    sse = client.get("/api/stream/skab_water_loop?start_tick=570&max_ticks=3&interval_ms=20", headers=h_a)
    assert sse.status_code == 200
    assert "data:" in sse.text and "skab_water_loop" in sse.text
    assert sse.headers.get("cache-control") == "no-cache"
