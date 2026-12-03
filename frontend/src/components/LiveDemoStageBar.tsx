import type { AutonomousIncidentReport, LiveEnterpriseTick } from "../api/types";
import {
  humanizeFixSummary,
  humanizeIncidentSummary,
  humanizeLotoAssetList,
} from "../lib/humanLabels";

export interface LiveDemoStageBarProps {
  demoMode: "live" | "historical";
  liveTick: LiveEnterpriseTick | null;
  activeIncident: AutonomousIncidentReport | null;
  busyAction: string | null;
  lastFixMessage: string | null;
  factoryNames?: Record<string, string>;
  onApproveLoto?: () => void;
  onApplyCausalFix: () => void;
  onInspectIncident: (incident: AutonomousIncidentReport) => void;
  onDismissNotice?: () => void;
  // Legacy optional props kept for backwards compatibility with existing callers
  onChangeMode?: (mode: "live" | "historical") => void;
  liveMonitorRunning?: boolean;
  onToggleLiveMonitor?: () => void;
  autonomyMode?: "supervised" | "autopilot";
  spontaneousShocks?: boolean;
  onChangeAutonomyMode?: (mode: "supervised" | "autopilot") => void;
  onToggleStochastic?: () => void;
  onOpenStressTest?: () => void;
  onInjectRandomChaos?: () => void;
  onApplyFoilFix?: () => void;
  onResetHealthy?: () => void;
}

export function LiveDemoStageBar({
  demoMode,
  liveTick,
  activeIncident,
  busyAction,
  lastFixMessage,
  factoryNames,
  onApproveLoto,
  onApplyCausalFix,
  onInspectIncident,
  onDismissNotice,
}: LiveDemoStageBarProps) {
  if (demoMode !== "live") return null;

  const agentState = liveTick?.agent_state ?? "MONITORING";
  const incident = activeIncident ?? liveTick?.latest_incident ?? null;
  const awaitingLotoCount = Object.values(liveTick?.awaiting_loto_assets ?? {}).reduce(
    (acc, list) => acc + list.length,
    0
  );
  const isAwaitingLoto = agentState === "AWAITING_LOTO" || awaitingLotoCount > 0;

  // Stay completely hidden when the plant is nominal and there is no active alert or notice
  if (!isAwaitingLoto && !incident && !lastFixMessage) {
    return null;
  }

  const lotoItems = humanizeLotoAssetList(liveTick?.awaiting_loto_assets, factoryNames);
  const lotoLabel = lotoItems.length > 0 ? lotoItems.join(", ") : "plant equipment";
  const incidentSummary = incident ? humanizeIncidentSummary(incident, factoryNames) : null;
  const noticeText = lastFixMessage ? humanizeFixSummary(lastFixMessage, factoryNames) : null;

  return (
    <section className="alert-strip" aria-label="Plant alert banner">
      {isAwaitingLoto && onApproveLoto && (
        <div className="loto-banner" role="alert">
          <div className="loto-banner__copy">
            <span className="chip chip--accent">Maintenance Approval Required</span>
            <span>
              Lockout-tagout sign-off needed before dispatching maintenance to{" "}
              <strong>{lotoLabel}</strong>.
            </span>
          </div>
          <button
            type="button"
            className="btn btn--sm btn--primary"
            disabled={busyAction !== null}
            onClick={onApproveLoto}
          >
            {busyAction === "loto_approve" ? "Authorizing..." : "Approve LOTO Maintenance"}
          </button>
        </div>
      )}

      {(incidentSummary || noticeText) && (
        <div className="incident-strip" role="region" aria-label="Active plant alert">
          <div className="incident-strip__summary">
            {incident && incidentSummary ? (
              <>
                <span className="chip chip--accent">Active Alert</span>
                <span className="incident-strip__headline">{incidentSummary.headline}</span>
                {incident.cbf_certified !== undefined && (
                  <span className={`chip ${incident.cbf_certified ? "chip--ok" : "chip--warn"}`}>
                    {incident.cbf_certified ? "Within safe limits" : "Near safety margin"}
                  </span>
                )}
                {!noticeText && (
                  <span className="label-muted">{incidentSummary.actionNote}</span>
                )}
              </>
            ) : (
              <span className="chip chip--ok">Plant Update</span>
            )}
            {noticeText && (
              <span className="label-muted" role="status">
                {noticeText}
              </span>
            )}
          </div>

          <div className="incident-strip__actions">
            {incident && (
              <>
                <button
                  type="button"
                  className="btn btn--sm btn--primary"
                  disabled={busyAction !== null}
                  onClick={onApplyCausalFix}
                >
                  {busyAction === "causal" ? "Applying..." : "Apply Safe Fix"}
                </button>
                <button
                  type="button"
                  className="btn btn--sm"
                  onClick={() => onInspectIncident(incident)}
                >
                  Inspect Cause
                </button>
              </>
            )}
            {!incident && noticeText && onDismissNotice && (
              <button
                type="button"
                className="btn btn--sm"
                aria-label="Dismiss update"
                onClick={onDismissNotice}
              >
                Dismiss
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
