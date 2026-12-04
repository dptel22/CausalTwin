import { useState } from "react";
import type {
  AutonomousIncidentReport,
  DepartmentWorkOrderTicket,
  EnterpriseManifest,
  FactoryManifest,
  FirmwarePatchSpec,
  LiveEnterpriseTick,
  LiveFixStrategy,
  NonlinearRemediationPlan,
} from "../api/types";
import { humanizeAssetName, humanizeFactoryName } from "../lib/humanLabels";

interface FloatingIncidentDrawerProps {
  liveTick: LiveEnterpriseTick | null;
  liveIncident: AutonomousIncidentReport | null;
  enterprise: EnterpriseManifest | null;
  factoryManifests: Record<string, FactoryManifest>;
  liveActionBusy: boolean;
  liveActionFeedback: string | null;
  onApplyFix: (
    strategy: LiveFixStrategy,
    opts?: { factoryId?: string | null; assetId?: string | null; ticketId?: string | null }
  ) => void;
  onJumpToNode: (factoryId: string, assetId?: string | null) => void;
  onOpenWorkOrders: () => void;
  onOpenAssistant: () => void;
  onDismissFeedback?: () => void;
}

const SCENARIO_LABELS: Record<string, string> = {
  compound_hw_fw: "Hardware + Firmware Fault",
  dual_root_cascade: "Two-Unit Plant Cascade",
  hardware_loto: "Mechanical Maintenance Fault",
  plc_drift: "Control Setpoint Drift",
  random: "Equipment Disturbance",
};

const TICKET_STATUS_LABEL: Record<string, string> = {
  DRAFT: "Ready to Dispatch",
  ROUTED_TO_DEPT: "Assigned to Team",
  LOTO_SIGNED: "Safety Permit Signed",
  ENGINEER_DISPATCHED: "Engineer Dispatched",
  PART_REPLACED_VERIFIED: "Completed",
};

export function FloatingIncidentDrawer({
  liveTick,
  liveIncident,
  enterprise,
  factoryManifests,
  liveActionBusy,
  liveActionFeedback,
  onApplyFix,
  onJumpToNode,
  onOpenWorkOrders,
  onOpenAssistant,
  onDismissFeedback,
}: FloatingIncidentDrawerProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [expandedDiffId, setExpandedDiffId] = useState<string | null>(null);

  if (!liveTick) return null;

  const plan: NonlinearRemediationPlan | null = liveTick.remediation_plan ?? null;
  const tickets: DepartmentWorkOrderTicket[] = liveTick.department_tickets ?? [];
  const patches: FirmwarePatchSpec[] = liveTick.firmware_patches ?? [];
  const hasFault =
    liveTick.overall_risk >= 0.2 ||
    liveTick.chaos_state.active ||
    tickets.some((t) => t.status !== "PART_REPLACED_VERIFIED") ||
    patches.some((p) => p.status !== "ACTIVE") ||
    Boolean(plan && !plan.fully_resolved);

  const hasVisibleFeedback = Boolean(liveActionFeedback && !hasFault);

  if (!hasFault && !hasVisibleFeedback) return null;

  const overallPct = Math.round(liveTick.overall_risk * 100);
  const isCritical = liveTick.overall_risk >= 0.55;
  const isPartial = Boolean(plan?.partial_containment_active);

  const factoryNamesMap: Record<string, string> = {};
  for (const [fid, m] of Object.entries(factoryManifests)) {
    factoryNamesMap[fid] = enterprise?.factory_roles[fid] || m.factory_name;
  }

  const rootHop = plan?.cascade_hops[0] ?? null;
  const rootFid =
    rootHop?.factory_id ??
    liveIncident?.diagnosed_root_factory_id ??
    liveTick.chaos_state.injected_factory_id ??
    enterprise?.factory_ids[0] ??
    "";
  const rootAid =
    rootHop?.asset_id ??
    liveIncident?.diagnosed_root_asset_id ??
    liveTick.chaos_state.injected_asset_ids[0] ??
    "";
  const rootAssetLabel =
    rootHop?.asset_label ??
    factoryManifests[rootFid]?.assets.find((a) => a.id === rootAid)?.label ??
    (rootAid ? humanizeAssetName(rootAid) : humanizeFactoryName(rootFid, factoryNamesMap));

  const scenarioLabel =
    SCENARIO_LABELS[plan?.scenario_preset ?? liveTick.chaos_state.scenario_preset ?? "random"] ??
    plan?.scenario_title ??
    "Active Incident";

  const pendingTickets = tickets.filter((t) => t.status !== "PART_REPLACED_VERIFIED");
  const pendingPatches = patches.filter((p) => p.status !== "ACTIVE");

  const rampProgressPct = plan
    ? Math.min(100, Math.round((plan.plc_ramp_progress ?? 0) * 100))
    : 0;
  const plcDone =
    plan?.plc_ramp_status === "CONTAINED" || plan?.plc_ramp_status === "COMPLETED";

  if (!hasFault && hasVisibleFeedback) {
    return (
      <section
        className="floating-feedback-toast"
        role="status"
        aria-live="polite"
        aria-label="Simulation status confirmation"
        data-testid="floating-incident-drawer"
      >
        <span className="floating-status-tag ok">Nominal</span>
        <span className="floating-toast-text" data-testid="drawer-feedback">
          {liveActionFeedback}
        </span>
        <span className="floating-risk-readout" data-testid="drawer-risk-pct">
          {overallPct}% risk
        </span>
        {onDismissFeedback && (
          <button
            type="button"
            className="btn btn--sm"
            onClick={onDismissFeedback}
            title="Dismiss confirmation"
            data-testid="floating-incident-dismiss"
          >
            Dismiss
          </button>
        )}
      </section>
    );
  }

  if (collapsed) {
    return (
      <div className="floating-incident-pill" role="region" aria-label="Collapsed incident alert">
        <button
          type="button"
          className={`floating-pill-btn ${isCritical ? "critical" : "amber"}`}
          onClick={() => setCollapsed(false)}
          data-testid="floating-incident-expand"
        >
          <span className="floating-pill-dot" aria-hidden="true" />
          <span className="floating-pill-title">
            {`${overallPct}% Risk · ${rootAssetLabel}`}
          </span>
          {pendingTickets.length > 0 && (
            <span className="floating-pill-count">{pendingTickets.length} LOTO</span>
          )}
          {pendingPatches.length > 0 && (
            <span className="floating-pill-count">{pendingPatches.length} FW</span>
          )}
          <span className="floating-pill-chevron">Expand</span>
        </button>
      </div>
    );
  }

  return (
    <section
      className={`floating-incident-drawer ${isCritical ? "severity-critical" : hasFault ? "severity-amber" : "severity-ok"}`}
      aria-label="Live incident and nonlinear remediation drawer"
      data-testid="floating-incident-drawer"
    >
      <header className="floating-drawer-head">
        <div className="floating-drawer-title-group">
          <span className={`floating-status-tag ${isCritical ? "crit" : hasFault ? "warn" : "ok"}`}>
            {!hasFault ? "Nominal" : isPartial ? "Partial Containment" : "Active Cascade"}
          </span>
          <span className="floating-scenario-tag">{scenarioLabel}</span>
        </div>
        <div className="floating-drawer-head-right">
          <span className="floating-risk-readout" data-testid="drawer-risk-pct">
            {overallPct}% risk
          </span>
          {!hasFault && onDismissFeedback ? (
            <button
              type="button"
              className="btn btn--sm"
              onClick={onDismissFeedback}
              title="Dismiss confirmation"
              data-testid="floating-incident-dismiss"
            >
              Dismiss
            </button>
          ) : (
            <button
              type="button"
              className="btn btn--sm"
              onClick={() => setCollapsed(true)}
              title="Minimize to corner"
              data-testid="floating-incident-collapse"
            >
              Minimize
            </button>
          )}
        </div>
      </header>

      <div className="floating-drawer-body">
        {liveActionFeedback && (
          <div className="floating-feedback-line" data-testid="drawer-feedback">
            {liveActionFeedback}
          </div>
        )}

        {hasFault && (
          <>
            <div className="floating-root-summary">
              <div className="floating-root-text">
                <strong>{rootAssetLabel}</strong>{" "}
                <span className="muted">in {humanizeFactoryName(rootFid, factoryNamesMap)}</span>
              </div>
              <div className="floating-root-btns">
                <button
                  type="button"
                  className="btn btn--sm"
                  onClick={() => onJumpToNode(rootFid, rootAid || null)}
                >
                  Inspect Unit
                </button>
                <button
                  type="button"
                  className="btn btn--sm"
                  onClick={onOpenAssistant}
                >
                  Ask Assistant
                </button>
              </div>
            </div>

            {plan && plan.cascade_hops.length > 0 && (
              <div className="floating-cascade-strip" aria-label="How the issue spread across plant units">
                <div className="floating-section-label">How the Issue Spread</div>
                <div className="cascade-hop-row">
                  {plan.cascade_hops.map((hop, idx) => {
                    const roleClass =
                      hop.role === "ROOT_CAUSE"
                        ? "root"
                        : hop.role === "TIE_LINE_IMPACT"
                          ? "downstream"
                          : "symptom";
                    return (
                      <button
                        key={`${hop.factory_id}-${hop.asset_id}-${idx}`}
                        type="button"
                        className={`cascade-hop-chip role-${roleClass}`}
                        onClick={() => onJumpToNode(hop.factory_id, hop.asset_id)}
                        title={`${hop.factory_name}: ${hop.link_label ?? hop.role} (Click to inspect)`}
                      >
                        <span className="hop-step">{hop.step}.</span>
                        <span className="hop-name">{hop.asset_label}</span>
                        {hop.lag_ticks > 0 && <span className="hop-lag">+{hop.lag_ticks}m</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {plan && plan.residual_hazard_note && (
              <div className="floating-residual-banner" data-testid="drawer-residual-warning">
                {plan.residual_hazard_note}
              </div>
            )}

            {/* Step 1: Safe PLC Containment */}
            <div className="floating-track-card">
              <div className="floating-track-head">
                <span className="track-label">Step 1 · Stabilize Controls</span>
                <span className={`track-state state-${plan?.plc_ramp_status ?? "PENDING"}`}>
                  {plcDone
                    ? "Stabilized"
                    : plan?.plc_ramp_status === "RAMPING"
                      ? `Adjusting ${plan.plc_ramp_steps_done}/${plan.plc_ramp_steps_total}`
                      : "Ready"}
                </span>
              </div>
              {plan && (plan.plc_ramp_status === "RAMPING" || plcDone) && (
                <div className="ramp-progress-track" aria-label="Control stabilization progress">
                  <div
                    className="ramp-progress-fill"
                    style={{ transform: `scaleX(${Math.max(0.02, rampProgressPct / 100)})` }}
                  />
                </div>
              )}
              <div className="floating-track-actions">
                <button
                  type="button"
                  className={`btn btn--sm ${plcDone ? "" : "btn--primary"}`}
                  disabled={liveActionBusy || plcDone}
                  onClick={() => onApplyFix("plc_ramp", { factoryId: rootFid })}
                  data-testid="drawer-plc-ramp-btn"
                >
                  {plcDone
                    ? "Controls Stabilized"
                    : plan?.plc_ramp_status === "RAMPING"
                      ? "Stabilizing…"
                      : "Stabilize Controls"}
                </button>
                <button
                  type="button"
                  className="btn btn--sm"
                  disabled={liveActionBusy}
                  onClick={() => onApplyFix("foil", { factoryId: rootFid })}
                  title="See why adjusting the downstream symptom alarm does not clear the fault"
                  data-testid="drawer-foil-test-btn"
                >
                  Test Symptom Alarm
                </button>
              </div>
            </div>

            {/* Step 2: Controller Firmware Update */}
            {patches.length > 0 && (
              <div className="floating-track-card">
                <div className="floating-track-head">
                  <span className="track-label">Step 2 · Controller Firmware Update</span>
                  <span className="track-state">
                    {pendingPatches.length === 0 ? "Installed" : `${pendingPatches.length} Needed`}
                  </span>
                </div>
                {patches.map((patch) => {
                  const isOpen = expandedDiffId === patch.patch_id;
                  const isDone = patch.status === "ACTIVE";
                  return (
                    <div key={patch.patch_id} className="floating-sub-item">
                      <div className="floating-sub-row">
                        <div className="floating-sub-meta">
                          <strong>{patch.controller_id}</strong>{" "}
                          <span className="mono-inline">
                            {patch.current_version} -&gt; {patch.target_version}
                          </span>
                        </div>
                        <div className="floating-sub-btns">
                          <button
                            type="button"
                            className="btn btn--sm"
                            onClick={() => setExpandedDiffId(isOpen ? null : patch.patch_id)}
                          >
                            {isOpen ? "Hide Changes" : "Review Code"}
                          </button>
                          <button
                            type="button"
                            className={`btn btn--sm ${isDone ? "" : plcDone ? "btn--primary" : "btn--secondary"}`}
                            disabled={liveActionBusy || isDone}
                            onClick={() =>
                              onApplyFix("stage_firmware", {
                                factoryId: patch.factory_id,
                                assetId: patch.asset_id,
                              })
                            }
                            data-testid="drawer-flash-firmware-btn"
                          >
                            {isDone ? "Updated" : `Deploy ${patch.target_version}`}
                          </button>
                        </div>
                      </div>
                      {isOpen && (
                        <pre className="firmware-diff-box">
                          {patch.diff_lines.join("\n")}
                        </pre>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Step 3: Department Maintenance & Safety Sign-Off */}
            {tickets.length > 0 && (
              <div className="floating-track-card">
                <div className="floating-track-head">
                  <span className="track-label">Step 3 · Department Maintenance &amp; LOTO</span>
                  <span className="track-state">
                    {pendingTickets.length === 0 ? "Completed" : `${pendingTickets.length} Open`}
                  </span>
                </div>
                {tickets.map((ticket) => (
                  <div key={ticket.ticket_id} className="floating-sub-item">
                    <div className="floating-sub-row">
                      <div className="floating-sub-meta">
                        <strong>{ticket.department}</strong>
                        <span className="muted">
                          {" "}· {ticket.assignee_name} ({ticket.asset_label})
                        </span>
                      </div>
                      <span className={`ticket-state-badge status-${ticket.status.toLowerCase()}`}>
                        {TICKET_STATUS_LABEL[ticket.status] ?? ticket.status}
                      </span>
                    </div>
                    <div className="floating-sub-actions">
                      {(ticket.status === "DRAFT" || ticket.status === "ROUTED_TO_DEPT") && (
                        <button
                          type="button"
                          className={`btn btn--sm ${plcDone && pendingPatches.length === 0 ? "btn--primary" : "btn--secondary"}`}
                          disabled={liveActionBusy}
                          onClick={() =>
                            onApplyFix("sign_dept_loto", {
                              factoryId: ticket.factory_id,
                              assetId: ticket.asset_id,
                              ticketId: ticket.ticket_id,
                            })
                          }
                          data-testid={`drawer-sign-loto-${ticket.ticket_id}`}
                        >
                          Sign LOTO ({ticket.ticket_id})
                        </button>
                      )}
                      {(ticket.status === "LOTO_SIGNED" || ticket.status === "ENGINEER_DISPATCHED") && (
                        <button
                          type="button"
                          className={`btn btn--sm ${plcDone && pendingPatches.length === 0 ? "btn--primary" : "btn--secondary"}`}
                          disabled={liveActionBusy}
                          onClick={() =>
                            onApplyFix("complete_hw_repair", {
                              factoryId: ticket.factory_id,
                              assetId: ticket.asset_id,
                              ticketId: ticket.ticket_id,
                            })
                          }
                          data-testid={`drawer-complete-hw-${ticket.ticket_id}`}
                        >
                          Confirm Hardware Repair
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn--sm"
                        onClick={onOpenWorkOrders}
                      >
                        Work Order
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

