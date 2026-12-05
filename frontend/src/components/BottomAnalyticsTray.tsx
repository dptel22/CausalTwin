import { useEffect, useMemo, type KeyboardEvent } from "react";
import type {
  FactoryAnalysisReport,
  FactoryManifest,
  TelemetryTick,
} from "../api/types";
import type { DiagnosticTimelinePoint } from "../lib/analyticsHelpers";
import {
  auditByzantineSensorSpoof,
  buildThreeAgentWarRoomDebate,
  computeConformal12TickForecast,
  computeFftVibrationSpectrum,
  computeParetoFrontierAndEconomics,
  verifySymbolicPlcPatch,
} from "../lib/v6AutonomousCore";
import { DiagnosticTimelineChart } from "./DiagnosticTimelineChart";
import { SafeSetpointPanel } from "./SafeSetpointPanel";

export type AnalyticsTrayTab = "setpoints" | "timeline" | "warroom";

export interface BottomAnalyticsTrayProps {
  open: boolean;
  activeTab: AnalyticsTrayTab;
  instantToggle?: boolean;
  onToggleOpen: (fromKeyboard?: boolean) => void;
  onChangeTab: (tab: AnalyticsTrayTab) => void;
  manifest: FactoryManifest;
  plantName: string;
  tick: TelemetryTick | null;
  report: FactoryAnalysisReport | null;
  interventions: Record<string, number>;
  predictedState: Record<string, number>;
  baselineRisk: number;
  simulatedRisk: number;
  timelinePoints: DiagnosticTimelinePoint[];
  rootAssetLabel: string;
  rootAssetUnit: string;
  symptomAssetLabel: string;
  symptomAssetUnit: string;
  onChangeIntervention: (assetId: string, value: number) => void;
  onCommitWhatIf: (interventions: Record<string, number>) => void;
  onResetIntervention: (assetId: string) => void;
  onResetAll: () => void;
  onHighlightAsset: (assetId: string | null) => void;
}

const TAB_ORDER: AnalyticsTrayTab[] = ["setpoints", "timeline", "warroom"];

export function BottomAnalyticsTray({
  open,
  activeTab,
  instantToggle = false,
  onToggleOpen,
  onChangeTab,
  manifest,
  plantName,
  tick,
  report,
  interventions,
  predictedState,
  baselineRisk,
  simulatedRisk,
  timelinePoints,
  rootAssetLabel,
  rootAssetUnit,
  symptomAssetLabel,
  symptomAssetUnit,
  onChangeIntervention,
  onCommitWhatIf,
  onResetIntervention,
  onResetAll,
  onHighlightAsset,
}: BottomAnalyticsTrayProps) {
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "a" || e.key === "A") {
        e.preventDefault();
        onToggleOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onToggleOpen]);

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const idx = TAB_ORDER.indexOf(activeTab);
      const nextIdx =
        e.key === "ArrowRight"
          ? (idx + 1) % TAB_ORDER.length
          : (idx - 1 + TAB_ORDER.length) % TAB_ORDER.length;
      onChangeTab(TAB_ORDER[nextIdx]);
    }
  };

  const conformalForecast = useMemo(
    () =>
      report?.conformal_forecast_12tick && report.conformal_forecast_12tick.length > 0
        ? report.conformal_forecast_12tick
        : computeConformal12TickForecast(baselineRisk, simulatedRisk, -6, true),
    [report?.conformal_forecast_12tick, baselineRisk, simulatedRisk]
  );

  const fftSpectrum = useMemo(() => {
    if (report?.fft_harmonics && report.fft_harmonics.length > 0) {
      return report.fft_harmonics;
    }
    const rootZ = report?.root_causes[0]?.z_score ?? 2.2;
    return computeFftVibrationSpectrum(baselineRisk, rootZ);
  }, [report?.fft_harmonics, report?.root_causes, baselineRisk]);

  const plcProof = useMemo(
    () =>
      report?.symbolic_plc_proof ??
      verifySymbolicPlcPatch(null, manifest.factory_id),
    [report?.symbolic_plc_proof, manifest.factory_id]
  );

  const spoofAudit = useMemo(
    () =>
      report?.spoof_audit ??
      auditByzantineSensorSpoof(
        manifest,
        tick?.z_scores ?? {},
        report?.causal_graph ?? [],
        []
      ),
    [report?.spoof_audit, manifest, tick?.z_scores, report?.causal_graph]
  );

  const warRoomDebate = useMemo(() => {
    if (report?.war_room_debate && report.war_room_debate.length > 0) {
      return report.war_room_debate;
    }
    const currentVals: Record<string, number> = {};
    for (const a of manifest.assets) {
      currentVals[a.id] =
        tick?.values[a.id] ?? report?.scm_snapshot.factual_values[a.id] ?? a.nominal_value;
    }
    const pareto = computeParetoFrontierAndEconomics(manifest, report, currentVals, []);
    return buildThreeAgentWarRoomDebate(manifest, report, pareto, plcProof, spoofAudit);
  }, [report, manifest, tick?.values, plcProof, spoofAudit]);

  const tweakedCount = Object.keys(interventions).length;
  const simulatedPct = Math.round(simulatedRisk * 100);
  const horizon12 = conformalForecast[conformalForecast.length - 1];

  return (
    <section
      className={`analytics-tray ${open ? "analytics-tray--open" : ""} ${
        instantToggle ? "analytics-tray--instant" : ""
      }`}
      aria-label="Safe setpoint simulation, conformal root-cause forecast, and 3-agent war room"
      data-testid="bottom-analytics-tray"
    >
      <div className="analytics-tray__bar">
        <div className="analytics-tray__left">
          <button
            type="button"
            className="analytics-tray__toggle"
            aria-expanded={open}
            onClick={() => onToggleOpen(false)}
            data-testid="analytics-tray-toggle"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
              className={open ? "tray-chevron tray-chevron--open" : "tray-chevron"}
            >
              <path
                d="M4 10L8 6L12 10"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span>Analytics</span>
          </button>

          <div className="analytics-tray__tabs" role="tablist" aria-label="Analytics views">
            <button
              type="button"
              role="tab"
              id="tab-safe-setpoints"
              aria-selected={open && activeTab === "setpoints"}
              aria-controls="panel-safe-setpoints"
              className={`tray-tab ${open && activeTab === "setpoints" ? "tray-tab--active" : ""}`}
              onClick={() => {
                onChangeTab("setpoints");
                if (!open) onToggleOpen(false);
              }}
              onKeyDown={handleTabKeyDown}
              data-testid="tray-tab-setpoints"
            >
              Safe Setpoints &amp; $/hr Pareto
              {tweakedCount > 0 && <span className="tray-tab__count measure">{tweakedCount}</span>}
            </button>
            <button
              type="button"
              role="tab"
              id="tab-diagnostic-timeline"
              aria-selected={open && activeTab === "timeline"}
              aria-controls="panel-diagnostic-timeline"
              className={`tray-tab ${open && activeTab === "timeline" ? "tray-tab--active" : ""}`}
              onClick={() => {
                onChangeTab("timeline");
                if (!open) onToggleOpen(false);
              }}
              onKeyDown={handleTabKeyDown}
              data-testid="tray-tab-timeline"
            >
              Root-Cause &amp; 12-Tick Forecast
            </button>
            <button
              type="button"
              role="tab"
              id="tab-warroom"
              aria-selected={open && activeTab === "warroom"}
              aria-controls="panel-warroom"
              className={`tray-tab ${open && activeTab === "warroom" ? "tray-tab--active" : ""}`}
              onClick={() => {
                onChangeTab("warroom");
                if (!open) onToggleOpen(false);
              }}
              onKeyDown={handleTabKeyDown}
              data-testid="tray-tab-warroom"
            >
              3-Agent War Room &amp; PLC Proof
            </button>
          </div>
        </div>

        <div className="analytics-tray__right">
          <span className="analytics-tray__summary label-muted measure">
            {plantName}: {simulatedPct}% risk
          </span>
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => onToggleOpen(false)}
          >
            {open ? "Collapse" : "Expand"}
          </button>
        </div>
      </div>

      {open && (
        <div
          className="analytics-tray__body"
          role="tabpanel"
          id={
            activeTab === "setpoints"
              ? "panel-safe-setpoints"
              : activeTab === "timeline"
                ? "panel-diagnostic-timeline"
                : "panel-warroom"
          }
          aria-labelledby={
            activeTab === "setpoints"
              ? "tab-safe-setpoints"
              : activeTab === "timeline"
                ? "tab-diagnostic-timeline"
                : "tab-warroom"
          }
        >
          {activeTab === "setpoints" && (
            <SafeSetpointPanel
              manifest={manifest}
              tick={tick}
              report={report}
              interventions={interventions}
              predictedState={predictedState}
              baselineRisk={baselineRisk}
              simulatedRisk={simulatedRisk}
              onChangeIntervention={onChangeIntervention}
              onCommitWhatIf={onCommitWhatIf}
              onResetIntervention={onResetIntervention}
              onResetAll={onResetAll}
              onHighlightAsset={onHighlightAsset}
            />
          )}

          {activeTab === "timeline" && (
            <div style={{ display: "grid", gap: "10px" }}>
              <DiagnosticTimelineChart
                points={timelinePoints}
                plantName={plantName}
                rootAssetLabel={rootAssetLabel}
                rootAssetUnit={rootAssetUnit}
                symptomAssetLabel={symptomAssetLabel}
                symptomAssetUnit={symptomAssetUnit}
              />

              {/* H=12 Split-Conformal 95% Prediction Cone + FFT Vibration Harmonics Strip */}
              <div
                className="v6-plc-cert-strip"
                data-testid="v6-conformal-fft-strip"
                style={{ alignItems: "flex-start" }}
              >
                <div style={{ display: "grid", gap: "2px" }}>
                  <strong style={{ fontSize: "0.78rem" }}>
                    12-Tick Split-Conformal Counterfactual Forecast (95% CI Fan: T+1 to T+12)
                  </strong>
                  {horizon12 && (
                    <span className="label-muted measure" style={{ fontSize: "0.74rem" }}>
                      At T+12: Unmitigated Drift {horizon12.unmitigated_risk_pct}% vs. Stabilized{" "}
                      {horizon12.stabilized_risk_pct}% (95% Conformal Band:{" "}
                      {horizon12.conformal_lower95_pct}% to {horizon12.conformal_upper95_pct}%) •
                      Early T-6 Fork Reality B: {horizon12.forked_reality_b_pct}%
                    </span>
                  )}
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                  {fftSpectrum.slice(0, 5).map((bin) => (
                    <span
                      key={bin.freq_hz}
                      className={`chip measure ${bin.is_cavitation_band ? "chip--warn" : ""}`}
                      title={`Nominal ${bin.nominal_mm_s} mm/s`}
                    >
                      {bin.freq_hz} Hz {bin.order_label}: {bin.amplitude_mm_s} mm/s
                    </span>
                  ))}
                </div>
              </div>
            </div>
          )}

          {activeTab === "warroom" && (
            <div style={{ display: "grid", gap: "10px" }} data-testid="v6-warroom-panel">
              <div className="v6-warroom-grid">
                {warRoomDebate.map((turn) => (
                  <article
                    key={turn.agent_id}
                    className={`v6-warroom-card v6-warroom-card--${turn.agent_id}`}
                    data-testid={`warroom-card-${turn.agent_id}`}
                  >
                    <div className="v6-warroom-card__head">
                      <strong>{turn.agent_name}</strong>
                      <span className="chip measure">{turn.verdict}</span>
                    </div>
                    <p style={{ margin: 0, fontSize: "0.76rem" }}>{turn.claim}</p>
                    <p
                      className="label-muted"
                      style={{ margin: 0, fontSize: "0.73rem" }}
                    >
                      {turn.mathematical_proof}
                    </p>
                    <div
                      className="measure"
                      style={{
                        fontSize: "0.73rem",
                        fontWeight: 600,
                        color: "var(--accent)",
                      }}
                    >
                      Action: {turn.recommended_action}
                    </div>
                  </article>
                ))}
              </div>

              <div className="v6-plc-cert-strip" data-testid="v6-plc-cert-strip">
                <div>
                  <strong>
                    100-Trace Symbolic IEC 61131-3 PLC Formal Verification ({plcProof.patch_id} on{" "}
                    {plcProof.controller_id})
                  </strong>
                  <div className="label-muted measure" style={{ fontSize: "0.73rem" }}>
                    DT-CBF Invariance: {plcProof.traces_passed}/{plcProof.traces_tested} traces •
                    Min Barrier Margin +{plcProof.min_barrier_margin} • Max Overshoot{" "}
                    {plcProof.max_overshoot_pct}% • Chattering:{" "}
                    {plcProof.zero_chattering_passed ? "0 sign flips" : "Detected"} • Interlock
                    Liveness: {plcProof.interlock_liveness_cycles} cycle
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <span className="chip measure">{plcProof.verdict}</span>
                  <span className="chip measure">{plcProof.certificate_hash}</span>
                  <span className="chip measure">
                    {spoofAudit.spoof_detected
                      ? `DPCR Spoof Isolated: ${spoofAudit.spoofed_asset_ids.join(", ")}`
                      : "DPCR Cyber Audit: 100% Authentic"}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
