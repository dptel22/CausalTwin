"""Integration tests for Enterprise FastAPI routes, multiplexed SSE, and session isolation."""

from __future__ import annotations

import json

from fastapi.testclient import TestClient

from backend.main import app


def test_list_and_get_enterprise():
    client = TestClient(app)
    res = client.get("/api/enterprises")
    assert res.status_code == 200
    data = res.json()
    assert any(e["enterprise_id"] == "apex_industrial_corp" for e in data["enterprises"])
    assert "apex_utilities" in data["factory_summaries"]
    assert "skab_water_loop" in data["factory_summaries"]
    assert "apex_chemical" in data["factory_summaries"]
    assert "multistage_line" in data["factory_summaries"]
    assert "apex_robotics_cell" in data["factory_summaries"]

    detail = client.get("/api/enterprises/apex_industrial_corp")
    assert detail.status_code == 200
    body = detail.json()
    assert body["enterprise"]["topo_order"] == [
        "apex_utilities",
        "skab_water_loop",
        "apex_chemical",
        "multistage_line",
        "apex_robotics_cell",
    ]
    assert len(body["manifests"]) == 5
    assert len(body["enterprise"]["inter_system_links"]) == 7


def test_enterprise_tick_clamping_and_history():
    client = TestClient(app)
    res = client.get("/api/enterprises/apex_industrial_corp/tick?tick=999999&history=15")
    assert res.status_code == 200
    tick = res.json()
    assert tick["tick_index"] == tick["total_ticks"] - 1
    assert len(tick["systems"]) == 5
    assert "apex_robotics_cell" in tick["systems"]
    assert len(tick["systems"]["apex_utilities"]["recent_values"]["Feedwater_Valve_Pos"]) == 15


def test_enterprise_analyze_what_if_and_sse_stream():
    client = TestClient(app)
    res = client.post(
        "/api/enterprises/apex_industrial_corp/analyze",
        json={"tick_index": 350, "window_size": 260},
    )
    assert res.status_code == 200
    rep = res.json()
    assert rep["overall_risk"] > 0.85
    assert rep["primary_root_factory_id"] == "apex_utilities"
    assert len(rep["system_reports"]) == 5
    assert len(rep["active_cascades"]) == 7

    single_wi = client.post(
        "/api/what-if",
        json={
            "factory_id": "apex_robotics_cell",
            "tick_index": 350,
            "window_size": 260,
            "interventions": {"Servo_Bus_Voltage": 400.0},
        },
    )
    assert single_wi.status_code == 200
    single_wi_body = single_wi.json()
    assert isinstance(single_wi_body["cbf_certified"], bool)
    assert isinstance(single_wi_body["cbf_margins"], dict)
    assert "min_cbf_margin" in single_wi_body

    wi = client.post(
        "/api/enterprises/apex_industrial_corp/what-if",
        json={
            "tick_index": 350,
            "window_size": 260,
            "interventions": {"apex_utilities": {"Feedwater_Valve_Pos": 60.0}},
        },
    )
    assert wi.status_code == 200
    wi_body = wi.json()
    assert wi_body["link_deltas"]["link_steam_to_chem"] != 0.0
    assert wi_body["predicted_risks"]["apex_utilities"] < rep["system_reports"]["apex_utilities"]["factual_failure_risk"]

    with client.stream(
        "GET",
        "/api/enterprises/apex_industrial_corp/stream?session_id=sse-ent-test&start_tick=348&max_ticks=2&interval_ms=10",
    ) as stream_res:
        assert stream_res.status_code == 200
        text = "".join(stream_res.iter_text())
        assert "event: done" in text
        data_lines = [ln for ln in text.splitlines() if ln.startswith("data: ") and "overall_risk" in ln]
        assert len(data_lines) == 2
        frame = json.loads(data_lines[0].removeprefix("data: "))
        assert frame["tick_index"] == 348


def test_attach_custom_system_session_isolation_and_delete_cleanup():
    client = TestClient(app)
    csv_bytes = (
        "timestamp,Inlet_Ctrl,Outlet_Temp,failure_risk\n"
        + "\n".join(
            f"2026-12-01T00:00:{i:02d}Z,{50.0 + (i % 3)},{120.0 + (i % 4)},{0.05 if i < 20 else 0.7}"
            for i in range(30)
        )
    ).encode("utf-8")

    imp = client.post(
        "/api/factories/import?preview=false",
        headers={"X-Session-ID": "sess-ent-a"},
        data={"factory_name": "Auxiliary Packaging"},
        files={"telemetry_csv": ("aux_pkg.csv", csv_bytes, "text/csv")},
    )
    assert imp.status_code == 200
    new_fid = imp.json()["factory_id"]

    # Attaching a cyclic link must fail with 422
    bad_attach = client.post(
        "/api/enterprises/apex_industrial_corp/systems",
        headers={"X-Session-ID": "sess-ent-a"},
        json={
            "factory_id": new_fid,
            "role": "Aux Packaging",
            "links": [
                {
                    "link_id": "bad_1",
                    "label": "To Util",
                    "source_factory_id": new_fid,
                    "source_asset_id": "Inlet_Ctrl",
                    "target_factory_id": "apex_utilities",
                    "target_asset_id": "Feedwater_Valve_Pos",
                    "gain": 0.2,
                },
                {
                    "link_id": "bad_2",
                    "label": "From Util",
                    "source_factory_id": "apex_utilities",
                    "source_asset_id": "Turbine_Power_MW",
                    "target_factory_id": new_fid,
                    "target_asset_id": "Outlet_Temp",
                    "gain": 0.2,
                },
            ],
        },
    )
    assert bad_attach.status_code == 422

    # Valid attach succeeds in sess-ent-a and stays isolated from sess-ent-b
    ok_attach = client.post(
        "/api/enterprises/apex_industrial_corp/systems",
        headers={"X-Session-ID": "sess-ent-a"},
        json={
            "factory_id": new_fid,
            "role": "Aux Packaging",
            "links": [
                {
                    "link_id": "good_1",
                    "label": "Line Feed",
                    "source_factory_id": "multistage_line",
                    "source_asset_id": "Oven_Core_Temp",
                    "target_factory_id": new_fid,
                    "target_asset_id": "Outlet_Temp",
                    "gain": 0.15,
                }
            ],
        },
    )
    assert ok_attach.status_code == 200
    assert new_fid in ok_attach.json()["factory_ids"]

    ent_b = client.get("/api/enterprises/apex_industrial_corp", headers={"X-Session-ID": "sess-ent-b"})
    assert new_fid not in ent_b.json()["enterprise"]["factory_ids"]

    # Deleting the custom factory detaches it cleanly from sess-ent-a's enterprise
    del_res = client.delete(f"/api/factories/{new_fid}", headers={"X-Session-ID": "sess-ent-a"})
    assert del_res.status_code == 200
    ent_a_after = client.get("/api/enterprises/apex_industrial_corp", headers={"X-Session-ID": "sess-ent-a"})
    assert new_fid not in ent_a_after.json()["enterprise"]["factory_ids"]
    assert not any(
        lnk["link_id"] == "good_1" for lnk in ent_a_after.json()["enterprise"]["inter_system_links"]
    )
