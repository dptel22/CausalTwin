import { type ReactNode, useMemo, useState } from "react";
import type {
  EnterpriseFactorySummary,
  EnterpriseManifest,
  FaultScenarioPreset,
} from "../api/types";

export interface EnterpriseSidebarProps {
  enterprise: EnterpriseManifest | null;
  factorySummaries: Record<string, EnterpriseFactorySummary>;
  activeView: "overview" | "factory";
  activeFactoryId: string;
  overallRisk: number;
  factoryRisks: Record<string, number>;
  baselineFactoryRisks: Record<string, number>;
  tcnScores?: Record<string, number>;
  hasInterventions: boolean;
  primaryRootFactoryId: string | null;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onSelectOverview: () => void;
  onSelectFactory: (factoryId: string) => void;
  onOpenImport: () => void;
  onDeleteCustomFactory?: (factoryId: string) => void;
  // Collapsible Simulation Tools props (collapsed by default so all 5 plant units stay visible)
  demoMode?: "live" | "historical";
  onChangeDemoMode?: (mode: "live" | "historical") => void;
  liveMonitorRunning?: boolean;
  liveTickNumber?: number | null;
  onToggleLiveMonitor?: () => void;
  busyAction?: string | null;
  hasActiveIncident?: boolean;
  autonomyMode?: "supervised" | "autopilot";
  spontaneousShocks?: boolean;
  faultSandboxMode?: boolean;
  scenarioPreset?: FaultScenarioPreset;
  onChangeScenarioPreset?: (preset: FaultScenarioPreset) => void;
  onChangeAutonomyMode?: (mode: "supervised" | "autopilot") => void;
  onToggleStochastic?: () => void;
  onToggleFaultSandbox?: () => void;
  onInjectRandomChaos?: () => void;
  onApplyCausalFix?: () => void;
  onResetHealthy?: () => void;
  telemetrySource?: "simulated_live" | "external_live";
  activeFactoryAssets?: Array<{ id: string; label: string; unit: string; nominal: number; min: number; max: number }>;
  onPushLiveReading?: (assetId: string, value: number) => void;
  replayControls?: ReactNode;
}

export function EnterpriseSidebar({
  enterprise,
  factorySummaries,
  activeView,
  activeFactoryId,
  overallRisk,
  factoryRisks,
  baselineFactoryRisks,
  tcnScores = {},
  hasInterventions,
  primaryRootFactoryId,
  collapsed,
  onToggleCollapse,
  onSelectOverview,
  onSelectFactory,
  onOpenImport,
  onDeleteCustomFactory,
  demoMode = "live",
  onChangeDemoMode,
  liveMonitorRunning = false,
  liveTickNumber = null,
  onToggleLiveMonitor,
  busyAction = null,
  hasActiveIncident = false,
  autonomyMode = "supervised",
  spontaneousShocks = false,
  faultSandboxMode = false,
  scenarioPreset = "compound_hw_fw",
  onChangeScenarioPreset,
  onChangeAutonomyMode,
  onToggleStochastic,
  onToggleFaultSandbox,
  onInjectRandomChaos,
  onApplyCausalFix,
  onResetHealthy,
  telemetrySource = "simulated_live",
  activeFactoryAssets = [],
  onPushLiveReading,
  replayControls,
}: EnterpriseSidebarProps) {
  const [filter, setFilter] = useState("");
  const [enterpriseExpanded, setEnterpriseExpanded] = useState(true);
  const [overviewExpanded, setOverviewExpanded] = useState(true);
  // Collapsed by default so Plant Overview + all 5 units remain unobstructed on 720p/900p screens
  const [simExpanded, setSimExpanded] = useState(false);
  const [pushAssetId, setPushAssetId] = useState("");
  const [pushValue, setPushValue] = useState("");

  const effectivePushAsset = useMemo(() => {
    if (activeFactoryAssets.length === 0) return null;
    return activeFactoryAssets.find((a) => a.id === pushAssetId) ?? activeFactoryAssets[0];
  }, [activeFactoryAssets, pushAssetId]);

  const visibleFactoryIds = useMemo(() => {
    const ids = enterprise?.factory_ids ?? [];
    const q = filter.trim().toLowerCase();
    if (!q) return ids;
    return ids.filter((fid) => {
      const sum = factorySummaries[fid];
      const text = `${fid} ${sum?.factory_name ?? ""} ${sum?.role ?? ""}`.toLowerCase();
      return text.includes(q);
    });
  }, [enterprise?.factory_ids, factorySummaries, filter]);

  const showSimulationTools = Boolean(onChangeDemoMode);

  if (collapsed) {
    return (
      <aside className="enterprise-sidebar enterprise-sidebar--collapsed" aria-label="Plant navigation">
        <button
          type="button"
          className="btn btn--sm btn--icon"
          onClick={onToggleCollapse}
          aria-label="Expand plant sidebar"
          title="Expand plant sidebar"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M6 4L10 8L6 12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </aside>
    );
  }

  return (
    <aside className="enterprise-sidebar" aria-label="Plant systems navigation">
      <div className="sidebar-head">
        <span className="sidebar-title">Plant Systems</span>
        <div className="sidebar-head__actions">
          <button
            type="button"
            className="btn btn--sm"
            onClick={onOpenImport}
            title="Plug-and-play multimodal plant import (CSV/TSV/JSON, P&ID, SOP)"
            data-testid="sidebar-import-btn"
          >
            + Import
          </button>
          <button
            type="button"
            className="btn btn--sm btn--icon"
            onClick={onToggleCollapse}
            aria-label="Collapse plant sidebar"
            title="Collapse sidebar"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M10 4L6 8L10 12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>
      </div>

      <div className="sidebar-search">
        <label htmlFor="sidebar-factory-filter" className="visually-hidden">
          Filter plant units
        </label>
        <input
          id="sidebar-factory-filter"
          className="field field--compact"
          type="search"
          placeholder="Filter units…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>

      <nav className="sidebar-tree" aria-label="Plant hierarchy">
        {enterprise ? (
          <div className="sidebar-group">
            <button
              type="button"
              className="sidebar-group__toggle"
              aria-expanded={enterpriseExpanded}
              onClick={() => setEnterpriseExpanded((prev) => !prev)}
            >
              <svg
                className={`sidebar-chevron ${enterpriseExpanded ? "is-open" : ""}`}
                width="12"
                height="12"
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
              >
                <path d="M6 4L10 8L6 12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span className="sidebar-group__name">{enterprise.enterprise_name}</span>
              <span
                className={`sidebar-risk measure ${overallRisk >= 0.2 ? "sidebar-risk--fault" : ""}`}
              >
                {(overallRisk * 100).toFixed(0)}%
              </span>
            </button>

            {enterpriseExpanded && (
              <ul className="sidebar-items">
                <li>
                  <div className="sidebar-overview-row">
                    <button
                      type="button"
                      className="sidebar-expand-btn"
                      aria-expanded={overviewExpanded}
                      aria-label={overviewExpanded ? "Collapse plant units" : "Expand plant units"}
                      onClick={() => setOverviewExpanded((prev) => !prev)}
                    >
                      <svg
                        className={`sidebar-chevron ${overviewExpanded ? "is-open" : ""}`}
                        width="11"
                        height="11"
                        viewBox="0 0 16 16"
                        fill="none"
                        aria-hidden="true"
                      >
                        <path d="M6 4L10 8L6 12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className={`sidebar-item ${activeView === "overview" ? "sidebar-item--active" : ""}`}
                      onClick={onSelectOverview}
                    >
                      <span className="sidebar-item__main">
                        <span className="sidebar-item__name">Plant Overview</span>
                        <span className="sidebar-item__role">
                          {enterprise.factory_ids.length} units,{" "}
                          {enterprise.inter_system_links.length} tie-lines
                        </span>
                      </span>
                      <span
                        className={`sidebar-risk measure ${overallRisk >= 0.2 ? "sidebar-risk--fault" : ""}`}
                      >
                        {(overallRisk * 100).toFixed(0)}%
                      </span>
                    </button>
                  </div>

                  {(overviewExpanded || filter.trim().length > 0) && (
                    <ul className="sidebar-children" aria-label="Plant units">
                      {visibleFactoryIds.map((fid) => {
                        const sum = factorySummaries[fid];
                        const risk = factoryRisks[fid] ?? 0;
                        const baseRisk = baselineFactoryRisks[fid] ?? risk;
                        const riskDelta = risk - baseRisk;
                        const tcn = tcnScores[fid];
                        const isActive = activeView === "factory" && activeFactoryId === fid;
                        const isRoot = primaryRootFactoryId === fid;

                        return (
                          <li key={fid} className="sidebar-item-row">
                            <button
                              type="button"
                              className={`sidebar-item sidebar-item--child ${isActive ? "sidebar-item--active" : ""}`}
                              onClick={() => onSelectFactory(fid)}
                              data-testid={`sidebar-unit-${fid}`}
                            >
                              <span className="sidebar-item__main">
                                <span className="sidebar-item__name">
                                  {sum?.role || sum?.factory_name || fid}
                                </span>
                                <span className="sidebar-item__role">
                                  {sum?.factory_name ?? fid}
                                  {tcn !== undefined && tcn >= 0.45 && (
                                    <span className="sidebar-tcn-tag" title="Early warning indicator">
                                      {" "}— Early alert {(tcn * 100).toFixed(0)}%
                                    </span>
                                  )}
                                </span>
                              </span>
                              <span className="sidebar-item__metrics">
                                {isRoot && (
                                  <span className="sidebar-root-badge" title="Primary fault source">
                                    Root
                                  </span>
                                )}
                                <span
                                  className={`sidebar-risk measure ${risk >= 0.2 ? "sidebar-risk--fault" : ""}`}
                                >
                                  {(risk * 100).toFixed(0)}%
                                </span>
                                {hasInterventions && Math.abs(riskDelta) >= 0.01 && (
                                  <span className="sidebar-delta measure">
                                    {riskDelta >= 0 ? "+" : ""}
                                    {(riskDelta * 100).toFixed(0)}%
                                  </span>
                                )}
                              </span>
                            </button>
                            {sum?.is_custom && onDeleteCustomFactory && (
                              <button
                                type="button"
                                className="sidebar-item__del"
                                aria-label={`Remove ${sum.factory_name}`}
                                title="Remove custom plant unit"
                                onClick={() => onDeleteCustomFactory(fid)}
                              >
                                ×
                              </button>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </li>
              </ul>
            )}
          </div>
        ) : (
          <div className="empty-state">
            <p className="label-muted">Loading plant topology…</p>
          </div>
        )}
      </nav>

      {showSimulationTools && (
        <section className="sidebar-sim" aria-label="Simulation controls">
          <button
            type="button"
            className="sidebar-sim__head"
            aria-expanded={simExpanded}
            onClick={() => setSimExpanded((prev) => !prev)}
            data-testid="sidebar-sim-toggle"
          >
            <span className="sidebar-sim__title">
              <svg
                className={`sidebar-chevron ${simExpanded ? "is-open" : ""}`}
                width="12"
                height="12"
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
              >
                <path d="M6 4L10 8L6 12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span>Simulation Tools</span>
            </span>
            {demoMode === "live" && liveTickNumber !== null && (
              <span className="label-muted measure">Step {liveTickNumber}</span>
            )}
          </button>

          {simExpanded && (
            <div className="sidebar-sim__body">
              <div className="segmented segmented--full" role="group" aria-label="Telemetry source">
                <button
                  type="button"
                  className="segmented__btn"
                  aria-pressed={demoMode === "live"}
                  onClick={() => onChangeDemoMode?.("live")}
                >
                  Live Feed
                </button>
                <button
                  type="button"
                  className="segmented__btn"
                  aria-pressed={demoMode === "historical"}
                  onClick={() => onChangeDemoMode?.("historical")}
                >
                  Replay
                </button>
              </div>

              {demoMode === "live" ? (
                <>
                  <div className="sidebar-feed-meta" data-testid="telemetry-source-label">
                    <span className="label-muted">
                      {telemetrySource === "external_live" ? "External live feed" : "Simulated live feed"}
                    </span>
                    {liveTickNumber !== null && (
                      <span className="label-muted measure">Step {liveTickNumber}</span>
                    )}
                  </div>
                  {onChangeScenarioPreset && (
                    <div className="sidebar-sim__scenario">
                      <label htmlFor="sim-scenario-preset" className="visually-hidden">
                        Fault scenario preset
                      </label>
                      <select
                        id="sim-scenario-preset"
                        className="field field--compact"
                        value={scenarioPreset}
                        onChange={(e) => onChangeScenarioPreset(e.target.value as FaultScenarioPreset)}
                        data-testid="sim-scenario-select"
                      >
                        <option value="compound_hw_fw">Hardware + Controller Fault</option>
                        <option value="dual_root_cascade">Two-Unit Plant Cascade</option>
                        <option value="hardware_loto">Mechanical Maintenance Fault</option>
                        <option value="plc_drift">Control Setpoint Drift</option>
                        <option value="random">Random Equipment Fault</option>
                      </select>
                    </div>
                  )}

                  <div className="sidebar-sim__grid">
                    {onToggleLiveMonitor && (
                      <button
                        type="button"
                        className={`btn btn--sm ${liveMonitorRunning ? "btn--danger" : "btn--primary"}`}
                        aria-pressed={liveMonitorRunning}
                        disabled={busyAction !== null}
                        onClick={onToggleLiveMonitor}
                      >
                        {liveMonitorRunning ? "Pause Feed" : "Start Feed"}
                      </button>
                    )}
                    {onInjectRandomChaos && (
                      <button
                        type="button"
                        className="btn btn--sm btn--secondary"
                        disabled={busyAction !== null}
                        onClick={onInjectRandomChaos}
                        data-testid="sim-inject-fault-btn"
                      >
                        {busyAction === "chaos" ? "Running…" : "Inject Fault"}
                      </button>
                    )}
                  </div>

                  {onChangeAutonomyMode && (
                    <div className="segmented segmented--full" role="group" aria-label="Control response mode">
                      <button
                        type="button"
                        className="segmented__btn"
                        aria-pressed={autonomyMode === "supervised"}
                        disabled={busyAction !== null}
                        onClick={() => onChangeAutonomyMode("supervised")}
                      >
                        Supervised
                      </button>
                      <button
                        type="button"
                        className="segmented__btn"
                        aria-pressed={autonomyMode === "autopilot"}
                        disabled={busyAction !== null}
                        onClick={() => onChangeAutonomyMode("autopilot")}
                      >
                        Auto-Resolve
                      </button>
                    </div>
                  )}

                  <div className="sidebar-sim__grid">
                    {onToggleStochastic && (
                      <button
                        type="button"
                        className={`btn btn--sm ${spontaneousShocks ? "btn--secondary" : ""}`}
                        aria-pressed={spontaneousShocks}
                        disabled={busyAction !== null}
                        onClick={onToggleStochastic}
                        title="Add occasional unplanned disturbances during live monitoring"
                      >
                        {spontaneousShocks ? "Shocks: On" : "Shocks: Off"}
                      </button>
                    )}
                    {onToggleFaultSandbox && (
                      <button
                        type="button"
                        className={`btn btn--sm ${faultSandboxMode ? "btn--danger" : ""}`}
                        aria-pressed={faultSandboxMode}
                        onClick={onToggleFaultSandbox}
                        title="Unlock sensor sliders to test custom equipment faults"
                      >
                        {faultSandboxMode ? "Sandbox: On" : "Sandbox"}
                      </button>
                    )}
                  </div>

                  <div className="sidebar-sim__grid">
                    {onApplyCausalFix && (
                      <button
                        type="button"
                        className="btn btn--sm btn--primary"
                        disabled={!hasActiveIncident || busyAction !== null}
                        onClick={onApplyCausalFix}
                        data-testid="sim-apply-fix-btn"
                      >
                        {busyAction === "causal" ? "Fixing…" : "Stabilize"}
                      </button>
                    )}
                    {onResetHealthy && (
                      <button
                        type="button"
                        className="btn btn--sm"
                        disabled={busyAction !== null}
                        onClick={onResetHealthy}
                        data-testid="sim-reset-nominal-btn"
                      >
                        {busyAction === "reset" ? "Resetting…" : "Reset Normal"}
                      </button>
                    )}
                  </div>

                  {onPushLiveReading && effectivePushAsset && (
                    <details className="sidebar-push-box">
                      <summary>Push live sensor reading</summary>
                      <form
                        className="sidebar-push-form"
                        onSubmit={(e) => {
                          e.preventDefault();
                          const num = Number.parseFloat(pushValue);
                          if (!Number.isFinite(num)) return;
                          onPushLiveReading(effectivePushAsset.id, num);
                        }}
                      >
                        <select
                          aria-label="Sensor to push"
                          className="field field--compact"
                          value={effectivePushAsset.id}
                          onChange={(e) => {
                            const nextId = e.target.value;
                            setPushAssetId(nextId);
                            const found = activeFactoryAssets.find((a) => a.id === nextId);
                            if (found) setPushValue(String(found.nominal));
                          }}
                          data-testid="sidebar-push-asset"
                        >
                          {activeFactoryAssets.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.label} ({a.unit || "val"})
                            </option>
                          ))}
                        </select>
                        <div className="sidebar-push-row">
                          <input
                            type="number"
                            step="any"
                            className="field field--compact"
                            placeholder={`Normal ${effectivePushAsset.nominal}`}
                            value={pushValue}
                            onChange={(e) => setPushValue(e.target.value)}
                            aria-label="Live sensor value"
                            data-testid="sidebar-push-value"
                          />
                          <button
                            type="submit"
                            className="btn btn--sm btn--secondary"
                            disabled={busyAction !== null || !pushValue.trim()}
                            data-testid="sidebar-push-submit"
                          >
                            Push
                          </button>
                        </div>
                      </form>
                    </details>
                  )}
                </>
              ) : (
                <div className="sidebar-sim__replay-note">
                  {replayControls ?? (
                    <p className="label-muted">
                      Select a recorded sample below to inspect historical plant telemetry.
                    </p>
                  )}
                  {onToggleFaultSandbox && (
                    <button
                      type="button"
                      className={`btn btn--sm sidebar-sim__full ${faultSandboxMode ? "btn--danger" : ""}`}
                      aria-pressed={faultSandboxMode}
                      onClick={onToggleFaultSandbox}
                    >
                      {faultSandboxMode ? "Fault Sandbox: On" : "Enable Fault Sandbox"}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </aside>
  );
}
