import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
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
import { SafeSetpointPanel } from "./SafeSetpointPanel";

const LazyDiagnosticTimelineChart = lazy(() =>
  import("./DiagnosticTimelineChart").then((m) => ({ default: m.DiagnosticTimelineChart }))
);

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
  // Optional bounded drag-resize handle wiring
  trayHeight?: number;
  trayMinHeight?: number;
  trayMaxHeight?: number;
  isResizing?: boolean;
  onResizePointerDown?: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onResizeKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  onResizeReset?: () => void;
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
  trayHeight = 264,
  trayMinHeight = 180,
  trayMaxHeight = 460,
  isResizing = false,
  onResizePointerDown,
  onResizeKeyDown,
  onResizeReset,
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

  const conformalForecast = useMemo(() => {
    if (!open || activeTab !== "timeline") return [];
    return report?.conformal_forecast_12tick && report.conformal_forecast_12tick.length > 0
      ? report.conformal_forecast_12tick
      : computeConformal12TickForecast(baselineRisk, simulatedRisk, -6, true);
  }, [open, activeTab, report?.conformal_forecast_12tick, baselineRisk, simulatedRisk]);

  const fftSpectrum = useMemo(() => {
    if (!open || activeTab !== "timeline") return [];
    if (report?.fft_harmonics && report.fft_harmonics.length > 0) {
      return report.fft_harmonics;
    }
    const rootZ = report?.root_causes[0]?.z_score ?? 2.2;
    return computeFftVibrationSpectrum(baselineRisk, rootZ);
  }, [open, activeTab, report?.fft_harmonics, report?.root_causes, baselineRisk]);

  const plcProof = useMemo(
    () =>
      report?.symbolic_plc_proof ??
      verifySymbolicPlcPatch(null, manifest.factory_id),
    [report?.symbolic_plc_proof, manifest.factory_id]
  );

  const spoofAudit = useMemo(() => {
    if (!open || activeTab !== "warroom") {
      return {
        spoof_detected: false,
        spoofed_asset_ids: [] as string[],
        dpcr_scores: {} as Record<string, number>,
        parent_residuals: {} as Record<string, number>,
        summary: "All sensor channels agree with connected equipment readings.",
      };
    }
    return (
      report?.spoof_audit ??
      auditByzantineSensorSpoof(
        manifest,
        tick?.z_scores ?? {},
        report?.causal_graph ?? [],
        []
      )
    );
  }, [open, activeTab, report?.spoof_audit, manifest, tick?.z_scores, report?.causal_graph]);

  const safetyChecks = useMemo(() => {
    if (!open || activeTab !== "warroom") return [];
    const currentVals: Record<string, number> = {};
    for (const a of manifest.assets) {
      currentVals[a.id] =
        tick?.values[a.id] ?? report?.scm_snapshot.factual_values[a.id] ?? a.nominal_value;
    }
    const pareto = computeParetoFrontierAndEconomics(manifest, report, currentVals, []);
    return buildThreeAgentWarRoomDebate(manifest, report, pareto, plcProof, spoofAudit);
  }, [open, activeTab, report, manifest, tick?.values, plcProof, spoofAudit]);

  const tweakedCount = Object.keys(interventions).length;
  const simulatedPct = Math.round(simulatedRisk * 100);
  const horizon12 = conformalForecast[conformalForecast.length - 1];
  const peakVibration = useMemo(
    () =>
      fftSpectrum.reduce(
        (best, cur) => (!best || cur.amplitude_mm_s > best.amplitude_mm_s ? cur : best),
        fftSpectrum[0] ?? null
      ),
    [fftSpectrum]
  );

  return (
    <section
      className={`analytics-tray ${open ? "analytics-tray--open" : "analytics-tray--collapsed"} ${
        instantToggle ? "analytics-tray--instant" : ""
      }`}
      aria-label="Safe setpoints, root-cause timeline, and PLC safety verification"
      data-testid="bottom-analytics-tray"
    >
      {open && onResizePointerDown && (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="horizontal"
          aria-label="Resize bottom analytics tray"
          aria-valuenow={trayHeight}
          aria-valuemin={trayMinHeight}
          aria-valuemax={trayMaxHeight}
          data-active={isResizing ? "true" : "false"}
          data-testid="resizer-tray"
          title="Drag to resize tray (double-click to reset)"
          className="workspace-resizer workspace-resizer--row"
          onPointerDown={onResizePointerDown}
          onKeyDown={onResizeKeyDown}
          onDoubleClick={onResizeReset}
        />
      )}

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
              Safe Setpoints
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
              Root-Cause Timeline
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
              Safety &amp; PLC Check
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
            <div className="timeline-tray-shell">
              <div className="timeline-meta-strip" data-testid="v6-conformal-fft-strip">
                <div className="timeline-meta-strip__group">
                  {horizon12 && (
                    <>
                      <span className="timeline-meta-chip">
                        12-Step Outlook (No Action)
                        <strong>{horizon12.unmitigated_risk_pct}%</strong>
                      </span>
                      <span className="timeline-meta-chip timeline-meta-chip--safe">
                        With Safe Setpoints
                        <strong>
                          {horizon12.stabilized_risk_pct}% ({horizon12.conformal_lower95_pct}% to{" "}
                          {horizon12.conformal_upper95_pct}%)
                        </strong>
                      </span>
                    </>
                  )}
                </div>
                <div className="timeline-meta-strip__group">
                  {peakVibration && (
                    <span
                      className={`timeline-meta-chip ${
                        baselineRisk >= 0.18 ? "timeline-meta-chip--warn" : "timeline-meta-chip--safe"
                      }`}
                      title={`Dominant harmonic ${peakVibration.freq_hz} Hz (${peakVibration.order_label}), normal ${peakVibration.nominal_mm_s} mm/s`}
                    >
                      Vibration
                      <strong>
                        {baselineRisk >= 0.18 ? "Elevated" : "Normal"} ({peakVibration.amplitude_mm_s} mm/s)
                      </strong>
                    </span>
                  )}
                </div>
              </div>

              <Suspense fallback={<div className="label-muted" style={{ padding: "12px" }}>Loading timeline chart…</div>}>
                <LazyDiagnosticTimelineChart
                  points={timelinePoints}
                  plantName={plantName}
                  rootAssetLabel={rootAssetLabel}
                  rootAssetUnit={rootAssetUnit}
                  symptomAssetLabel={symptomAssetLabel}
                  symptomAssetUnit={symptomAssetUnit}
                />
              </Suspense>
            </div>
          )}

          {activeTab === "warroom" && (
            <div className="timeline-tray-shell" data-testid="v6-warroom-panel">
              <div className="v6-warroom-grid">
                {safetyChecks.map((turn) => {
                  const toneClass =
                    turn.verdict === "REJECTED_TRAP"
                      ? "v6-warroom-card--trap"
                      : turn.verdict === "FORMALLY_VERIFIED"
                        ? "v6-warroom-card--verified"
                        : "v6-warroom-card--causal";
                  const actionToneClass =
                    turn.verdict === "REJECTED_TRAP"
                      ? "v6-warroom-card__action--warn"
                      : turn.verdict === "FORMALLY_VERIFIED"
                        ? "v6-warroom-card__action--safe"
                        : "";
                  return (
                    <article
                      key={turn.agent_id}
                      className={`v6-warroom-card ${toneClass}`}
                      data-testid={`warroom-card-${turn.agent_id}`}
                    >
                      <div className="v6-warroom-card__head">
                        <strong className="v6-warroom-card__title">{turn.agent_name}</strong>
                        <span className="chip">{turn.role_badge}</span>
                      </div>
                      <p className="v6-warroom-card__claim">{turn.claim}</p>
                      <p className="v6-warroom-card__proof">{turn.mathematical_proof}</p>
                      <div className={`v6-warroom-card__action ${actionToneClass}`}>
                        {turn.recommended_action}
                      </div>
                    </article>
                  );
                })}
              </div>

              <div className="v6-plc-cert-strip" data-testid="v6-plc-cert-strip">
                <span className="measure">
                  <strong>Controller Safety Verification ({plcProof.controller_id}):</strong>{" "}
                  {plcProof.traces_passed}/{plcProof.traces_tested} disturbance checks passed |
                  Margin +{plcProof.min_barrier_margin} | Oscillation:{" "}
                  {plcProof.zero_chattering_passed ? "None" : "Detected"} | Interlock:{" "}
                  {plcProof.interlock_liveness_cycles}-cycle response
                </span>
                <span className="chip measure">
                  {spoofAudit.spoof_detected
                    ? "Stuck Sensor Isolated"
                    : `Verified ${plcProof.certificate_hash}`}
                </span>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
