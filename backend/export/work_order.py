"""1-Click CMMS Work-Order JSON (SAP PM / Maximo) & Printable LOTO Markdown generator."""

from __future__ import annotations

from datetime import datetime, timezone

from backend.models.schemas import (
    CmmsPayload,
    CmmsWorkOrderItem,
    DispatchActionKind,
    FactoryAnalysisReport,
    FactoryManifest,
    PlcChangeRequestItem,
    WorkOrderExportResponse,
)


def _is_within_safe_bounds(asset_id: str, value: float, asset_map: dict) -> bool:
    asset = asset_map.get(asset_id)
    if asset is None:
        return False
    b = asset.bounds
    if value < b.min or value > b.max:
        return False
    if b.danger_above is not None and value > b.danger_above:
        return False
    if b.danger_below is not None and value < b.danger_below:
        return False
    return True


def build_work_order(report: FactoryAnalysisReport, manifest: FactoryManifest) -> WorkOrderExportResponse:
    """Convert an analyzed FactoryAnalysisReport into structured CMMS + LOTO Markdown dispatch."""
    wo_id = f"WO-{manifest.factory_id.upper()}-T{report.tick_index}"
    generated_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    asset_map = {a.id: a for a in manifest.assets}

    work_orders: list[CmmsWorkOrderItem] = []
    plc_changes: list[PlcChangeRequestItem] = []
    loto_checklist: list[str] = []

    hw_idx = 1
    for act in report.dispatch_actions:
        for warn in act.safety_warnings:
            if warn not in loto_checklist:
                loto_checklist.append(warn)
        if act.action_kind == DispatchActionKind.HARDWARE_WORK_ORDER:
            work_orders.append(
                CmmsWorkOrderItem(
                    work_order_item_id=f"{wo_id}-HW{hw_idx}",
                    asset_id=act.asset_id,
                    label=act.label,
                    stage=act.stage,
                    priority=act.priority,
                    assignee_role=act.assignee_role or "Mechanical Maintenance Technician",
                    summary=act.summary,
                    safety_warnings=act.safety_warnings,
                    citations=act.citations,
                )
            )
            hw_idx += 1
        elif act.action_kind in (DispatchActionKind.SOFTWARE_PATCH, DispatchActionKind.PROCESS_ADJUSTMENT):
            if act.recommended_value is None:
                continue
            cur_val = float(report.scm_snapshot.factual_values.get(act.asset_id, act.recommended_value))
            asset = asset_map.get(act.asset_id)
            unit = asset.unit if asset else ""
            payload = (
                dict(act.plc_payload)
                if act.plc_payload is not None
                else {"register_tag": act.asset_id, "target_setpoint": act.recommended_value}
            )
            payload.setdefault("cbf_certified", act.cbf_certified)
            payload.setdefault("steps_to_target", 1)
            plc_changes.append(
                PlcChangeRequestItem(
                    asset_id=act.asset_id,
                    label=act.label,
                    current_value=round(cur_val, 4),
                    recommended_value=round(act.recommended_value, 4),
                    delta_value=round(
                        act.delta_value if act.delta_value is not None else (act.recommended_value - cur_val),
                        4,
                    ),
                    pct_change=float(act.pct_change if act.pct_change is not None else 0.0),
                    unit=unit,
                    plc_payload=payload,
                    safety_bounds_verified=_is_within_safe_bounds(act.asset_id, act.recommended_value, asset_map),
                )
            )

    overall_priority = "P1_IMMEDIATE" if report.factual_failure_risk >= 0.5 else ("P2_HIGH" if (work_orders or plc_changes) else "P3_ROUTINE")

    lines = [
        f"# Maintenance & PLC Dispatch Ticket — {wo_id}",
        "",
        f"- **Factory:** {manifest.factory_name} (`{manifest.factory_id}`)",
        f"- **Tick:** `{report.tick_index}` | **Generated:** `{generated_at}` | **Priority:** `{overall_priority}` | **DT-CBF Certified:** `{report.cbf_certified}`",
        f"- **Risk Recovery (SLSQP + DT-CBF):** `{report.factual_failure_risk * 100:.2f}%` -> **`{report.joint_predicted_risk * 100:.2f}%`**",
        "",
        "## Hardware Maintenance Work Orders",
    ]
    if work_orders:
        for wo in work_orders:
            lines.append(f"- **[{wo.work_order_item_id}] {wo.label}** ({wo.stage}): {wo.summary}")
    else:
        lines.append("- None required.")

    lines.extend(["", "## PLC & Process Setpoint Change Requests"])
    if plc_changes:
        for plc in plc_changes:
            steps = plc.plc_payload.get("steps_to_target", 1)
            cbf_ok = plc.plc_payload.get("cbf_certified", report.cbf_certified)
            lines.append(
                f"- **{plc.label}** (`{plc.asset_id}`): `{plc.current_value}` -> **`{plc.recommended_value} {plc.unit}`** (bounds: `{plc.safety_bounds_verified}`, ramp: `{steps}` ticks, DT-CBF: `{cbf_ok}`)"
            )
    else:
        lines.append("- None required.")

    lines.extend(["", "## LOTO & Safety Checklist"])
    if loto_checklist:
        for item in loto_checklist:
            lines.append(f"- [ ] {item}")
    else:
        lines.append("- [ ] Standard operating envelope check.")

    return WorkOrderExportResponse(
        work_order_id=wo_id,
        generated_at_iso=generated_at,
        factory_name=manifest.factory_name,
        predicted_risk_before=report.factual_failure_risk,
        predicted_risk_after=report.joint_predicted_risk,
        cmms_payload=CmmsPayload(
            priority=overall_priority,
            work_orders=work_orders,
            plc_change_requests=plc_changes,
        ),
        loto_checklist=loto_checklist,
        markdown_ticket="\n".join(lines),
    )
