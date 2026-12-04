import { useEffect, type KeyboardEvent } from "react";
import type {
  FactoryAnalysisReport,
  FactoryManifest,
  TelemetryTick,
} from "../api/types";
import type { DiagnosticTimelinePoint } from "../lib/analyticsHelpers";
import { DiagnosticTimelineChart } from "./DiagnosticTimelineChart";
import { SafeSetpointPanel } from "./SafeSetpointPanel";

export type AnalyticsTrayTab = "setpoints" | "timeline";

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
      onChangeTab(activeTab === "setpoints" ? "timeline" : "setpoints");
    }
  };

  const tweakedCount = Object.keys(interventions).length;
  const simulatedPct = Math.round(simulatedRisk * 100);

  return (
    <section
      className={`analytics-tray ${open ? "analytics-tray--open" : ""} ${
        instantToggle ? "analytics-tray--instant" : ""
      }`}
      aria-label="Safe setpoint simulation and root-cause diagnostic timeline"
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
          id={activeTab === "setpoints" ? "panel-safe-setpoints" : "panel-diagnostic-timeline"}
          aria-labelledby={activeTab === "setpoints" ? "tab-safe-setpoints" : "tab-diagnostic-timeline"}
        >
          {activeTab === "setpoints" ? (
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
          ) : (
            <DiagnosticTimelineChart
              points={timelinePoints}
              plantName={plantName}
              rootAssetLabel={rootAssetLabel}
              rootAssetUnit={rootAssetUnit}
              symptomAssetLabel={symptomAssetLabel}
              symptomAssetUnit={symptomAssetUnit}
            />
          )}
        </div>
      )}
    </section>
  );
}
