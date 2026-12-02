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
}: EnterpriseSidebarProps) {
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState(true);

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

  if (collapsed) {
    return (
      <aside className="enterprise-sidebar enterprise-sidebar--collapsed" aria-label="Enterprise navigation">
        <button
          type="button"
          className="btn btn--sm"
          onClick={onToggleCollapse}
          aria-label="Expand enterprise sidebar"
          title="Expand enterprise sidebar"
        >
          &raquo;
        </button>
      </aside>
    );
  }

  return (
    <aside className="enterprise-sidebar" aria-label="Enterprise factories navigation">
      <div className="sidebar-head">
        <span className="sidebar-title">Projects</span>
        <div className="sidebar-head__actions">
          <button
            type="button"
            className="btn btn--sm"
            onClick={onOpenImport}
            title="Import factory CSV or P&ID"
          >
            + Add
          </button>
          <button
            type="button"
            className="btn btn--sm"
            onClick={onToggleCollapse}
            aria-label="Collapse enterprise sidebar"
            title="Collapse sidebar"
          >
            &laquo;
          </button>
        </div>
      </div>

      <div className="sidebar-search">
        <label htmlFor="sidebar-factory-filter" className="visually-hidden">
          Filter factories
        </label>
        <input
          id="sidebar-factory-filter"
          className="field field--compact"
          type="search"
          placeholder="Filter systems..."
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>

      <nav className="sidebar-tree" aria-label="Enterprise hierarchy">
        {enterprise ? (
          <div className="sidebar-group">
            <button
              type="button"
              className="sidebar-group__toggle"
              aria-expanded={expanded}
              onClick={() => setExpanded((prev) => !prev)}
            >
              <span>{expanded ? "▾" : "▸"}</span>
              <span className="sidebar-group__name">{enterprise.enterprise_name}</span>
              <span
                className={`sidebar-risk measure ${overallRisk >= 0.2 ? "sidebar-risk--fault" : ""}`}
              >
                {(overallRisk * 100).toFixed(0)}%
              </span>
            </button>

            {expanded && (
              <ul className="sidebar-items">
                <li>
                  <button
                    type="button"
                    className={`sidebar-item ${activeView === "overview" ? "sidebar-item--active" : ""}`}
                    onClick={onSelectOverview}
                  >
                    <span className="sidebar-item__main">
                      <span className="sidebar-item__name">Plant Overview</span>
                      <span className="sidebar-item__role">
                        {enterprise.factory_ids.length} systems,{" "}
                        {enterprise.inter_system_links.length} tie-lines
                      </span>
                    </span>
                    <span
                      className={`sidebar-risk measure ${overallRisk >= 0.2 ? "sidebar-risk--fault" : ""}`}
                    >
                      {(overallRisk * 100).toFixed(0)}%
                    </span>
                  </button>
                </li>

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
                        className={`sidebar-item ${isActive ? "sidebar-item--active" : ""}`}
                        onClick={() => onSelectFactory(fid)}
                      >
                        <span className="sidebar-item__main">
                          <span className="sidebar-item__name">
                            {sum?.role || sum?.factory_name || fid}
                            {isRoot ? " (Root)" : ""}
                          </span>
                          <span className="sidebar-item__role">
                            {sum?.factory_name ?? fid}
                          </span>
                        </span>
                        <span className="sidebar-item__metrics">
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
                          title="Remove custom factory"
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
          </div>
        ) : (
          <div className="empty-state">
            <p className="label-muted">Loading enterprise...</p>
          </div>
        )}
      </nav>
    </aside>
  );
}
