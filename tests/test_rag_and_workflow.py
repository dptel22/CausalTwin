"""Tests for Hybrid Document RAG (PDF/MD, dedup, stop-words) and LangGraph Send() fan-out."""

import os

os.environ.setdefault("CAUSALTWIN_RAG_MODE", "bm25_tfidf")

import pytest

from backend.agent import run_factory_analysis
from backend.agent.workflow import _safe_pct_change
from backend.ingestion import LiveFactoryReplayer, load_bundled_factory
from backend.models.schemas import AssetBounds, AssetSpec, DispatchActionKind, DomainActionType
from backend.rag import HybridRagEngine


def _build_minimal_pdf(text: str) -> bytes:
    """Create a valid single-page PDF 1.4 byte payload containing readable ASCII text."""
    stream = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode("latin-1")
    objs = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
        f"4 0 obj\n<< /Length {len(stream)} >>\nstream\n".encode("latin-1") + stream + b"\nendstream\nendobj\n",
        b"5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for obj in objs:
        offsets.append(len(out))
        out.extend(obj)
    xref_pos = len(out)
    out.extend(f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode("latin-1"))
    for off in offsets:
        out.extend(f"{off:010d} 00000 n \n".encode("latin-1"))
    out.extend(f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("latin-1"))
    return bytes(out)


def test_hybrid_rag_bundled_sops_pdf_dedup_and_edge_cases() -> None:
    rag = HybridRagEngine(preload_sops=True)

    pump_cits = rag.query("multistage_line", "Pump_Bearing_Wear lockout tagout LOTO SKF-6308", top_k=2)
    assert len(pump_cits) >= 1
    assert pump_cits[0].doc_name == "multistage_line_sop.md"
    assert pump_cits[0].page_number == 2
    assert "LOTO" in pump_cits[0].excerpt

    assert rag.query("unknown_factory_99", "LOTO pump bearing", top_k=3) == []
    assert rag.query("multistage_line", "pump", top_k=0) == []

    v1 = b"## Page 1: Valve BV-99\n- Old torque limit 10 Nm."
    v2 = b"## Page 1: Valve BV-99\n- Updated torque limit 45 Nm and LOTO-BV99."
    assert rag.ingest_bytes("boiler_x", "boiler_sop.md", v1) >= 1
    assert rag.ingest_bytes("boiler_x", "boiler_sop.md", v2) >= 1
    cits = rag.query("boiler_x", "LOTO-BV99 torque limit", top_k=3)
    assert len(cits) == 1
    assert "45 Nm" in cits[0].excerpt and "10 Nm" not in cits[0].excerpt

    pdf_bytes = _build_minimal_pdf("Lockout valve BV-77 LOTO-PDF-77 before maintenance")
    assert rag.ingest_bytes("pdf_plant", "manual.pdf", pdf_bytes) == 1
    pdf_cits = rag.query("pdf_plant", "BV-77 LOTO-PDF-77", top_k=2)
    assert len(pdf_cits) == 1 and pdf_cits[0].doc_name == "manual.pdf" and pdf_cits[0].page_number == 1

    with pytest.raises(ValueError, match="Failed to parse PDF|empty"):
        rag.ingest_bytes("pdf_plant", "corrupt.pdf", b"%PDF-1.4-CORRUPT-GARBAGE")

    assert rag.ingest_bytes("stop_plant", "stop.md", b"## Page 1: Note\nThe and or to of in") >= 1


def test_langgraph_send_parallel_fanout_healthy_control_and_zero_cur_guard() -> None:
    rag = HybridRagEngine(preload_sops=True)

    zero_asset = AssetSpec(
        id="flow",
        label="Flow",
        csv_column="flow",
        domain_type=DomainActionType.PROCESS_OPTIMIZATION,
        bounds=AssetBounds(min=0.0, max=40.0),
        nominal_value=20.0,
        unit="L/min",
    )
    pct = _safe_pct_change(delta=20.0, cur_val=0.0, nominal_val=20.0, asset=zero_asset)
    assert abs(pct) <= 200.0

    multi = load_bundled_factory("multistage_line")
    rep_m = LiveFactoryReplayer(multi)
    rep_m.seek(350)
    win_m = rep_m.get_window(window_size=260)

    report_m, scm_m = run_factory_analysis(multi.manifest, win_m, tick_index=350, rag_engine=rag)
    assert report_m.factual_failure_risk > 0.85
    assert report_m.joint_predicted_risk < 0.10
    assert report_m.joint_risk_reduction > 0.70

    kinds_by_asset = {a.asset_id: a.action_kind for a in report_m.dispatch_actions}
    assert kinds_by_asset.get("Inlet_PID_Setpoint") == DispatchActionKind.SOFTWARE_PATCH
    assert kinds_by_asset.get("Pump_Bearing_Wear") == DispatchActionKind.HARDWARE_WORK_ORDER
    assert kinds_by_asset.get("Curing_Oven_Feed_Rate") == DispatchActionKind.PROCESS_ADJUSTMENT
    assert kinds_by_asset.get("Exhaust_Temp_Gauge") == DispatchActionKind.SUPPRESSED_SYMPTOM
    assert kinds_by_asset.get("Line_End_Vibration_Gauge") == DispatchActionKind.SUPPRESSED_SYMPTOM

    hw_action = next(a for a in report_m.dispatch_actions if a.asset_id == "Pump_Bearing_Wear")
    assert len(hw_action.citations) >= 1 and hw_action.citations[0].page_number == 2
    assert any("LOTO" in w for w in hw_action.safety_warnings)

    sw_action = next(a for a in report_m.dispatch_actions if a.asset_id == "Inlet_PID_Setpoint")
    assert sw_action.plc_payload is not None and sw_action.plc_payload["ramp_bounded"] is True
    assert f"{sw_action.recommended_value:.2f}" in sw_action.summary

    rep_h = LiveFactoryReplayer(multi)
    rep_h.seek(80)
    win_h = rep_h.get_window(window_size=80)
    report_h, _ = run_factory_analysis(multi.manifest, win_h, tick_index=80, rag_engine=rag)
    actionable_h = [a for a in report_h.dispatch_actions if a.action_kind != DispatchActionKind.SUPPRESSED_SYMPTOM]
    assert len(actionable_h) == 0
    assert report_h.joint_risk_reduction == 0.0

    skab = load_bundled_factory("skab_water_loop")
    rep_s = LiveFactoryReplayer(skab)
    rep_s.seek(650)
    win_s = rep_s.get_window(window_size=260)

    report_s, _ = run_factory_analysis(skab.manifest, win_s, tick_index=650, rag_engine=rag)
    assert report_s.joint_risk_reduction > 0.05
    assert len(report_s.dispatch_actions) >= 1
    assert scm_m is not None
