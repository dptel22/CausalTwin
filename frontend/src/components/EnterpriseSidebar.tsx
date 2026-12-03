import { useMemo, useState } from "react";
import type {
  EnterpriseFactorySummary,
  EnterpriseManifest,
} from "../api/types";

export interface EnterpriseSidebarProps {
  enterprise: EnterpriseManifest | null;
  factorySummaries: Record<string, EnterpriseFactorySummary>;
  activeView: "overview" | "factory";
  activeFactoryId: string;
  overallRisk: number;
  factoryRisks: Record<string, number>;
  baselineFactoryRisks: Record<string, number>;
  hasInterventions: boolean;
  primaryRootFactoryId: string | null;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onSelectOverview: () => void;
  onSelectFactory: (factoryId: string) => void;
  onOpenImport: () => void;
  onDeleteCustomFactory?: (factoryId: string) => void;
  // Collapsible Simulation Tools props (optional for standalone renders)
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
  onChangeAutonomyMode?: (mode: "supervised" | "autopilot") => void;
  onToggleStochastic?: () => void;
  onToggleFaultSandbox?: () => void;
  onInjectRandomChaos?: () => void;
  onApplyCausalFix?: () => void;
  onResetHealthy?: () => void;
}

export function EnterpriseSidebar({
  enterprise,
  factorySummaries,
  activeView,
  activeFactoryId,
  overallRisk,
  factoryRisks,
  baselineFactoryRisks,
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
  onChangeAutonomyMode,
  onToggleStochastic,
  onToggleFaultSandbox,
  onInjectRandomChaos,
  onApplyCausalFix,
  onResetHealthy,
}: EnterpriseSidebarProps) {
  const [filter, setFilter] = useState("");
  const [enterpriseExpanded, setEnterpriseExpanded] = useState(true);
  const [overviewExpanded, setOverviewExpanded] = useState(true);
  const [simExpanded, setSimExpanded] = useState(true);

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
          className="btn btn--sm"
          onClick={onToggleCollapse}
          aria-label="Expand plant sidebar"
          title="Expand plant sidebar"
        >
          &raquo;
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
            title="Connect plant CSV or P&ID diagram"
          >
            + Import
          </button>
          <button
            type="button"
            className="btn btn--sm"
            onClick={onToggleCollapse}
            aria-label="Collapse plant sidebar"
            title="Collapse sidebar"
          >
            &laquo;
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
          placeholder="Filter units..."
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
              <span>{enterpriseExpanded ? "▾" : "▸"}</span>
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
                      {overviewExpanded ? "▾" : "▸"}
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
                        const isActive = activeView === "factory" && activeFactoryId === fid;
                        const isRoot = primaryRootFactoryId === fid;

                        return (
                          <li key={fid} className="sidebar-item-row">
                            <button
                              type="button"
                              className={`sidebar-item sidebar-item--child ${isActive ? "sidebar-item--active" : ""}`}
                              onClick={() => onSelectFactory(fid)}
                            >
                              <span className="sidebar-item__main">
                                <span className="sidebar-item__name">
                                  {sum?.role || sum?.factory_name || fid}
                                </span>
                                <span className="sidebar-item__role">
                                  {sum?.factory_name ?? fid}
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
            <p className="label-muted">Loading plant topology...</p>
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
          >
            <span className="sidebar-sim__title">
              <span>{simExpanded ? "▾" : "▸"}</span>
              <span>Simulation Tools</span>
            </span>
            {demoMode === "live" && liveTickNumber !== null && (
              <span className="label-muted measure">Tick {liveTickNumber}</span>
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
                        className="btn btn--sm"
                        disabled={busyAction !== null}
                        onClick={onInjectRandomChaos}
                      >
                        {busyAction === "chaos" ? "Simulating..." : "Simulate Fault"}
                      </button>
                    )}
                  </div>

                  {onApplyCausalFix && (
                    <button
                      type="button"
                      className="btn btn--sm btn--primary sidebar-sim__full"
                      disabled={!hasActiveIncident || busyAction !== null}
                      onClick={onApplyCausalFix}
                    >
                      {busyAction === "causal" ? "Applying Fix..." : "Apply Safe Fix"}
                    </button>
                  )}

                  {onChangeAutonomyMode && (
                    <div className="sidebar-sim__row">
                      <span className="label-muted">Dispatch mode</span>
                      <div className="segmented" role="group" aria-label="Dispatch mode">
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
                          Auto-Pilot
                        </button>
                      </div>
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
                        title="Inject occasional unplanned equipment disturbances during live monitoring"
                      >
                        {spontaneousShocks ? "Disturbances: On" : "Disturbances"}
                      </button>
                    )}
                    {onToggleFaultSandbox && (
                      <button
                        type="button"
                        className={`btn btn--sm ${faultSandboxMode ? "btn--danger" : ""}`}
                        aria-pressed={faultSandboxMode}
                        onClick={onToggleFaultSandbox}
                        title="Unlock sensor sliders to simulate custom equipment faults"
                      >
                        {faultSandboxMode ? "Sandbox: On" : "Fault Sandbox"}
                      </button>
                    )}
                  </div>

                  {onResetHealthy && (
                    <button
                      type="button"
                      className="btn btn--sm sidebar-sim__full"
                      disabled={busyAction !== null}
                      onClick={onResetHealthy}
                    >
                      {busyAction === "reset" ? "Resetting..." : "Reset to Nominal"}
                    </button>
                  )}
                </>
              ) : (
                <div className="sidebar-sim__replay-note">
                  <p className="label-muted">
                    Use the timeline scrubber in the top bar to replay recorded plant telemetry.
                  </p>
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
