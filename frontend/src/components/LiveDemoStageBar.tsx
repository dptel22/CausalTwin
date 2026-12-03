import type { AutonomousIncidentReport, LiveEnterpriseTick } from "../api/types";

export interface LiveDemoStageBarProps {
  demoMode: "live" | "historical";
  onChangeMode: (mode: "live" | "historical") => void;
  liveMonitorRunning: boolean;
  onToggleLiveMonitor: () => void;
  liveTick: LiveEnterpriseTick | null;
  activeIncident: AutonomousIncidentReport | null;
  busyAction: string | null;
  lastFixMessage: string | null;
  onInjectRandomChaos: () => void;
  onApplyFoilFix: () => void;
  onApplyCausalFix: () => void;
  onResetHealthy: () => void;
  onInspectIncident: (incident: AutonomousIncidentReport) => void;
}

const AGENT_STATE_CHIP_CLASS: Record<string, string> = {
  MONITORING: "chip chip--cool",
  ANOMALY_DETECTED: "chip chip--warn",
  DIAGNOSING: "chip chip--warn",
  ACTION_READY: "chip chip--accent",
  RESOLVED: "chip chip--cool",
};

export function LiveDemoStageBar({
  demoMode,
  onChangeMode,
  liveMonitorRunning,
  onToggleLiveMonitor,
  liveTick,
  activeIncident,
  busyAction,
  lastFixMessage,
  onInjectRandomChaos,
  onApplyFoilFix,
  onApplyCausalFix,
  onResetHealthy,
  onInspectIncident,
}: LiveDemoStageBarProps) {
  const agentState = liveTick?.agent_state ?? "MONITORING";
  const chaos = liveTick?.chaos_state;
  const incident = activeIncident ?? liveTick?.latest_incident ?? null;
  const hasDiagnosedIncident = incident !== null;

  return (
    <section className="live-stage-bar" aria-label="Autonomous demo stage">
      <div className="live-stage-bar__row">
        <div className="segmented" role="group" aria-label="Telemetry mode">
          <button
            type="button"
            className="segmented__btn"
            aria-pressed={demoMode === "live"}
            onClick={() => onChangeMode("live")}
          >
            Live Autonomous
          </button>
          <button
            type="button"
            className="segmented__btn"
            aria-pressed={demoMode === "historical"}
            onClick={() => onChangeMode("historical")}
          >
            Historical Replay
          </button>
        </div>

        {demoMode === "live" ? (
          <>
            <div className="live-stage-bar__status" role="status" aria-live="polite">
              <span className={AGENT_STATE_CHIP_CLASS[agentState] ?? "chip"}>{agentState}</span>
              {liveTick && (
                <span className="label-muted measure">
                  Live tick {liveTick.live_tick} | Risk {(liveTick.overall_risk * 100).toFixed(1)}%
                </span>
              )}
              {chaos?.active && !chaos.revealed && (
                <span className="chip chip--warn">
                  Chaos injected: Hidden ground truth ({chaos.scenario_name})
                </span>
              )}
            </div>

            <div className="live-stage-bar__actions">
              <button
                type="button"
                className={`btn btn--sm ${liveMonitorRunning ? "btn--danger" : "btn--primary"}`}
                aria-pressed={liveMonitorRunning}
                onClick={onToggleLiveMonitor}
                disabled={busyAction !== null}
              >
                {liveMonitorRunning ? "Pause Monitor" : "Start Monitor"}
              </button>
              <button
                type="button"
                className="btn btn--sm"
                onClick={onInjectRandomChaos}
                disabled={busyAction !== null}
              >
                {busyAction === "chaos" ? "Injecting..." : "Chaos: Random Fault"}
              </button>
              <button
                type="button"
                className="btn btn--sm"
                onClick={onApplyFoilFix}
                disabled={!hasDiagnosedIncident || busyAction !== null}
                title="Test what a standard correlation ML alert fixes (expected to miss root cause)"
              >
                {busyAction === "foil" ? "Applying..." : "Apply Standard AI (Foil)"}
              </button>
              <button
                type="button"
                className="btn btn--sm btn--primary"
                onClick={onApplyCausalFix}
                disabled={!hasDiagnosedIncident || busyAction !== null}
                title="Apply CausalTwin SLSQP joint counterfactual intervention"
              >
                {busyAction === "causal" ? "Applying..." : "Apply CausalTwin Fix"}
              </button>
              <button
                type="button"
                className="btn btn--sm"
                onClick={onResetHealthy}
                disabled={busyAction !== null}
              >
                {busyAction === "reset" ? "Resetting..." : "Reset Healthy"}
              </button>
            </div>
          </>
        ) : (
          <div className="live-stage-bar__status">
            <span className="chip">HISTORICAL DATASET REPLAY</span>
            <span className="label-muted">
              Scrub historical telemetry in the top bar or switch to Live Autonomous for CausalTCN monitoring and chaos injection.
            </span>
          </div>
        )}
      </div>

      {demoMode === "live" && (incident || lastFixMessage) && (
        <div className="incident-strip" role="region" aria-label="Autonomous incident scorecard">
          {incident && (
            <div className="incident-strip__summary">
              <span className="chip chip--accent measure">{incident.incident_id}</span>
              <span className="chip">
                {incident.triggered_by === "causal_tcn_onnx" ? "CausalTCN ONNX" : "Risk Threshold"}
              </span>
              {incident.detection_latency_ticks !== null && (
                <span className="label-muted measure">
                  Latency {incident.detection_latency_ticks} ticks
                </span>
              )}
              {incident.chaos_ground_truth_hit !== null && (
                <span
                  className={`chip ${
                    incident.chaos_ground_truth_hit ? "chip--cool" : "chip--accent"
                  }`}
                >
                  Chaos Ground Truth: {incident.chaos_ground_truth_hit ? "HIT" : "MISS"}
                </span>
              )}
              <span className="label-muted measure">
                Foil relief {incident.foil_relief_pct.toFixed(1)}% vs CausalTwin{" "}
                {incident.causal_relief_pct.toFixed(1)}%
              </span>
              <span className="incident-strip__headline">
                {incident.diagnosed_root_label ?? incident.diagnosed_root_asset_id ?? "Root cause identified"}
                {incident.diagnosed_root_factory_id ? ` (${incident.diagnosed_root_factory_id})` : ""}
              </span>
            </div>
          )}

          <div className="incident-strip__actions">
            {lastFixMessage && (
              <span className="label-muted" role="status">
                {lastFixMessage}
              </span>
            )}
            {incident && (
              <button
                type="button"
                className="btn btn--sm"
                onClick={() => onInspectIncident(incident)}
              >
                Inspect Root Cause
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
