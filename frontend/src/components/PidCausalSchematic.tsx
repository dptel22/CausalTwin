import { useMemo, useState } from "react";
import type {
  FactoryAnalysisReport,
  FactoryManifest,
  TelemetryTick,
} from "../api/types";
import { computePidLayout, getIsaGlyphKind } from "../lib/dagLayout";
import { evaluateScmSnapshot } from "../lib/scmEvaluator";
import { IsaGlyph } from "./IsaGlyph";

export interface PidCausalSchematicProps {
  manifest: FactoryManifest;
  tick: TelemetryTick | null;
  report: FactoryAnalysisReport | null;
  selectedAssetId: string | null;
  onSelectAsset: (assetId: string) => void;
  interventions: Record<string, number>;
  foilTestActive: boolean;
  onToggleFoilMode: (active: boolean) => void;
  analyzing?: boolean;
}

type SortKey = "label" | "stage" | "value" | "z_score" | "domain_type";

function buildPath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return "";
  return points
    .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(" ");
}

function clampRatio(val: number, min: number, max: number): number {
  if (max <= min) return 0.5;
  return Math.min(1, Math.max(0, (val - min) / (max - min)));
}

export function PidCausalSchematic({
  manifest,
  tick,
  report,
  selectedAssetId,
  onSelectAsset,
  interventions,
  foilTestActive,
  onToggleFoilMode,
  analyzing = false,
}: PidCausalSchematicProps) {
  const [viewMode, setViewMode] = useState<"schematic" | "table">("schematic");
  const [zoom, setZoom] = useState<number>(1);
  const [sortKey, setSortKey] = useState<SortKey>("z_score");
  const [sortDesc, setSortDesc] = useState<boolean>(true);

  const layout = useMemo(
    () => computePidLayout(manifest, report?.causal_graph ?? []),
    [manifest, report?.causal_graph]
  );

  const predictedState = useMemo(() => {
    if (report?.scm_snapshot && Object.keys(interventions).length > 0) {
      return evaluateScmSnapshot(report.scm_snapshot, interventions);
    }
    return tick?.values ?? report?.scm_snapshot.factual_values ?? {};
  }, [report?.scm_snapshot, interventions, tick?.values]);

  const baselineRisk = report?.factual_failure_risk ?? tick?.failure_risk ?? 0;
  const hasInterventions = Object.keys(interventions).length > 0;
  const activeRisk = hasInterventions
    ? Math.min(1, Math.max(0, predictedState[manifest.target_metric] ?? baselineRisk))
    : baselineRisk;

  const yieldId = manifest.yield_metric;
  const activeYield =
    yieldId !== null ? predictedState[yieldId] ?? tick?.values[yieldId] ?? null : null;

  const rootCauseIds = useMemo(
    () => new Set((report?.root_causes ?? []).map((r) => r.asset_id)),
    [report?.root_causes]
  );

  const causalEdgeNodeIds = useMemo(() => {
    const ids = new Set<string>();
    for (const e of report?.causal_graph ?? []) {
      ids.add(e.source);
      ids.add(e.target);
    }
    return ids;
  }, [report?.causal_graph]);

  const suppressedIds = useMemo(() => {
    const ids = new Set<string>();
    for (const act of report?.dispatch_actions ?? []) {
      if (act.action_kind === "SUPPRESSED_SYMPTOM") ids.add(act.asset_id);
    }
    if (foilTestActive && report?.correlation_foil.top_correlated_asset) {
      ids.add(report.correlation_foil.top_correlated_asset);
    }
    return ids;
  }, [report?.dispatch_actions, foilTestActive, report?.correlation_foil.top_correlated_asset]);

  const sortedAssets = useMemo(() => {
    const rows = [...manifest.assets];
    rows.sort((a, b) => {
      let cmp = 0;
      if (sortKey === "value") {
        cmp =
          (predictedState[a.id] ?? a.nominal_value) -
          (predictedState[b.id] ?? b.nominal_value);
      } else if (sortKey === "z_score") {
        cmp = Math.abs(tick?.z_scores[a.id] ?? 0) - Math.abs(tick?.z_scores[b.id] ?? 0);
      } else {
        cmp = String(a[sortKey]).localeCompare(String(b[sortKey]));
      }
      return sortDesc ? -cmp : cmp;
    });
    return rows;
  }, [manifest.assets, predictedState, sortKey, sortDesc, tick?.z_scores]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDesc((prev) => !prev);
    } else {
      setSortKey(key);
      setSortDesc(key === "z_score" || key === "value");
    }
  };

  return (
    <section className="schematic-canvas" aria-label="Causal P&ID schematic workspace">
      <header className="canvas-hud-top">
        <div className="hero-risk">
          <div>
            <span className="label-muted">Failure risk </span>
            {hasInterventions && (
              <span className="hero-risk__struck">{(baselineRisk * 100).toFixed(2)}% </span>
            )}
            <span
              className={`hero-risk__number ${
                activeRisk >= 0.2 ? "hero-risk__number--alert" : "hero-risk__number--safe"
              }`}
            >
              {(activeRisk * 100).toFixed(2)}%
            </span>
          </div>
          {activeYield !== null && (
            <div>
              <span className="label-muted">Yield </span>
              <span className="measure">{activeYield.toFixed(1)}%</span>
            </div>
          )}
          {tick && (
            <span className="label-muted measure">
              Tick {tick.tick_index}/{tick.total_ticks - 1} {tick.timestamp}
            </span>
          )}
          {analyzing && <span className="chip chip--cool">Analyzing</span>}
        </div>

        <div className="segmented" role="group" aria-label="Diagnosis view mode">
          <button
            type="button"
            className="segmented__btn"
            data-tone="causal"
            aria-pressed={!foilTestActive}
            onClick={() => onToggleFoilMode(false)}
          >
            CausalTwin
          </button>
          <button
            type="button"
            className="segmented__btn"
            data-tone="foil"
            aria-pressed={foilTestActive}
            disabled={!report}
            onClick={() => onToggleFoilMode(true)}
          >
            Compare correlation foil
          </button>
        </div>
      </header>

      {foilTestActive && report && (
        <div className="status-banner status-banner--warn" role="status">
          <span>
            XGBoost TreeSHAP foil targets {report.correlation_foil.top_correlated_label}: causal
            relief {(report.correlation_foil.causal_relief_delta * 100).toFixed(1)}%, risk remains{" "}
            <strong className="measure">
              {(report.correlation_foil.predicted_risk_after_foil * 100).toFixed(2)}%
            </strong>
          </span>
        </div>
      )}

      {viewMode === "schematic" ? (
        <div className="schematic-svg-wrap">
          <svg
            className="pid-svg"
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            style={{
              minWidth: `${Math.round(layout.width * zoom)}px`,
              minHeight: `${Math.round(layout.height * zoom)}px`,
            }}
            role="img"
            aria-label={`Interactive causal schematic for ${manifest.factory_name}`}
          >
            <defs>
              <marker
                id="pid-arrow-muted"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--color-rule)" />
              </marker>
              <marker
                id="pid-arrow-causal"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--color-accent-2)" />
              </marker>
            </defs>

            {layout.edges.map((edge) => {
              const d = buildPath(edge.points);
              const mid =
                edge.points[Math.floor(edge.points.length / 2)] ?? { x: 0, y: 0 };
              const isCausal = edge.causalEdge?.status === "VERIFIED_CAUSAL";
              const isAmbiguous = edge.causalEdge?.status === "AMBIGUOUS_MEC";
              const dimClass = foilTestActive ? "pid-edge--dim" : "";
              const edgeClass = isCausal
                ? `pid-edge pid-edge--causal ${dimClass}`
                : isAmbiguous
                  ? `pid-edge pid-edge--ambiguous ${dimClass}`
                  : `pid-edge ${dimClass}`;

              return (
                <g key={edge.key}>
                  <path
                    d={d}
                    className={edgeClass}
                    markerEnd={
                      isCausal || isAmbiguous
                        ? "url(#pid-arrow-causal)"
                        : "url(#pid-arrow-muted)"
                    }
                  />
                  {edge.causalEdge && !foilTestActive && (
                    <g transform={`translate(${mid.x - 24}, ${mid.y - 10})`}>
                      <rect width={48} height={18} className="pid-lag-bg" />
                      <text x={24} y={13} textAnchor="middle" className="pid-lag-text">
                        +{edge.causalEdge.lag} tick
                      </text>
                    </g>
                  )}
                </g>
              );
            })}

            {layout.nodes.map((node) => {
              const isSelected = selectedAssetId === node.id;
              const isFault =
                rootCauseIds.has(node.id) ||
                (tick?.anomalous_assets.includes(node.id) ?? false);
              const isTrap = suppressedIds.has(node.id);
              const isCausal = causalEdgeNodeIds.has(node.id);

              const stateClass = isSelected
                ? "pid-node--selected"
                : isTrap
                  ? "pid-node--trap"
                  : isFault
                    ? "pid-node--fault"
                    : isCausal
                      ? "pid-node--causal"
                      : "";

              const factualVal =
                tick?.values[node.id] ??
                report?.scm_snapshot.factual_values[node.id] ??
                node.asset.nominal_value;
              const val =
                interventions[node.id] ??
                predictedState[node.id] ??
                factualVal;
              const z = tick?.z_scores[node.id] ?? 0;
              const glyphKind = getIsaGlyphKind(node.asset.asset_type);

              // ISA-101 Moving Analog Indicator geometry inside node (x=42..194, width=152)
              const barX = 42;
              const barY = 54;
              const barW = 152;
              const barH = 7;
              const min = node.asset.bounds.min;
              const max = node.asset.bounds.max;
              const belowRatio =
                node.asset.bounds.danger_below !== null
                  ? clampRatio(node.asset.bounds.danger_below, min, max)
                  : 0;
              const aboveRatio =
                node.asset.bounds.danger_above !== null
                  ? clampRatio(node.asset.bounds.danger_above, min, max)
                  : 1;
              const needleX = barX + clampRatio(val, min, max) * barW;
              const factualX = barX + clampRatio(factualVal, min, max) * barW;

              return (
                <g
                  key={node.id}
                  transform={`translate(${node.x}, ${node.y})`}
                  className={`pid-node ${stateClass}`}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  aria-label={`${node.asset.label}, ${val.toFixed(2)} ${node.asset.unit}`}
                  onClick={() => onSelectAsset(node.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectAsset(node.id);
                    }
                  }}
                >
                  <rect width={node.width} height={node.height} className="pid-node__box" />
                  <IsaGlyph kind={glyphKind} x={10} y={14} />
                  <text x={42} y={22} className="pid-node__label">
                    {node.asset.label.slice(0, 22)}
                  </text>
                  <text x={42} y={40} className="pid-node__val">
                    {val.toFixed(2)} {node.asset.unit}
                  </text>

                  <g data-testid={`mai-bar-${node.id}`} aria-hidden="true">
                    <rect x={barX} y={barY} width={barW} height={barH} className="mai-rail" />
                    {belowRatio > 0 && (
                      <rect
                        x={barX}
                        y={barY}
                        width={belowRatio * barW}
                        height={barH}
                        className="mai-danger"
                      />
                    )}
                    {aboveRatio < 1 && (
                      <rect
                        x={barX + aboveRatio * barW}
                        y={barY}
                        width={(1 - aboveRatio) * barW}
                        height={barH}
                        className="mai-danger"
                      />
                    )}
                    {hasInterventions && Math.abs(needleX - factualX) > 1 && (
                      <rect
                        x={factualX - 1}
                        y={barY - 1}
                        width={2}
                        height={barH + 2}
                        className="mai-target"
                      />
                    )}
                    <rect
                      x={needleX - 1.5}
                      y={barY - 2}
                      width={3}
                      height={barH + 4}
                      className={`mai-needle ${isFault ? "mai-needle--alert" : ""}`}
                    />
                  </g>

                  <text
                    x={42}
                    y={76}
                    className={`pid-node__meta ${
                      isTrap
                        ? "pid-node__meta--trap"
                        : isFault
                          ? "pid-node__meta--fault"
                          : ""
                    }`}
                  >
                    {isTrap
                      ? "Suppressed 0% relief"
                      : rootCauseIds.has(node.id)
                        ? `Root cause | z ${z.toFixed(2)}`
                        : `z ${z.toFixed(2)}`}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>
                  <button type="button" onClick={() => toggleSort("label")}>
                    Asset {sortKey === "label" ? (sortDesc ? "v" : "^") : ""}
                  </button>
                </th>
                <th>
                  <button type="button" onClick={() => toggleSort("stage")}>
                    Stage {sortKey === "stage" ? (sortDesc ? "v" : "^") : ""}
                  </button>
                </th>
                <th>
                  <button type="button" onClick={() => toggleSort("value")}>
                    Value {sortKey === "value" ? (sortDesc ? "v" : "^") : ""}
                  </button>
                </th>
                <th>
                  <button type="button" onClick={() => toggleSort("z_score")}>
                    Z-score {sortKey === "z_score" ? (sortDesc ? "v" : "^") : ""}
                  </button>
                </th>
                <th>
                  <button type="button" onClick={() => toggleSort("domain_type")}>
                    Role {sortKey === "domain_type" ? (sortDesc ? "v" : "^") : ""}
                  </button>
                </th>
              </tr>
            </thead>
            <tbody>
              {sortedAssets.map((asset) => {
                const val =
                  interventions[asset.id] ??
                  predictedState[asset.id] ??
                  asset.nominal_value;
                const z = tick?.z_scores[asset.id] ?? 0;
                const isSelected = selectedAssetId === asset.id;
                return (
                  <tr
                    key={asset.id}
                    aria-selected={isSelected}
                    tabIndex={0}
                    onClick={() => onSelectAsset(asset.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSelectAsset(asset.id);
                      }
                    }}
                  >
                    <td>{asset.label}</td>
                    <td>{asset.stage}</td>
                    <td className="num measure">
                      {val.toFixed(2)} {asset.unit}
                    </td>
                    <td className="num measure">{z.toFixed(2)}</td>
                    <td>{suppressedIds.has(asset.id) ? "Suppressed trap" : asset.domain_type}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <footer className="canvas-hud-bottom">
        <div className="segmented" role="group" aria-label="Canvas display format">
          <button
            type="button"
            className="segmented__btn"
            aria-pressed={viewMode === "schematic"}
            onClick={() => setViewMode("schematic")}
          >
            P&amp;ID schematic
          </button>
          <button
            type="button"
            className="segmented__btn"
            aria-pressed={viewMode === "table"}
            onClick={() => setViewMode("table")}
          >
            Asset table
          </button>
        </div>

        <div className="schematic-legend">
          <span className="legend-item">
            <span className="legend-swatch legend-swatch--fault" />
            Fault or selected
          </span>
          <span className="legend-item">
            <span className="legend-swatch legend-swatch--causal" />
            Causal transfer
          </span>
          <span className="legend-item">
            <span className="legend-swatch legend-swatch--trap" />
            Suppressed trap
          </span>
        </div>

        {viewMode === "schematic" && (
          <div className="app-topbar__group">
            <button
              type="button"
              className="btn btn--sm"
              aria-label="Zoom out"
              onClick={() => setZoom((z) => Math.max(0.6, Number((z - 0.15).toFixed(2))))}
            >
              -
            </button>
            <span className="label-muted measure">{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              className="btn btn--sm"
              aria-label="Zoom in"
              onClick={() => setZoom((z) => Math.min(1.8, Number((z + 0.15).toFixed(2))))}
            >
              +
            </button>
            <button type="button" className="btn btn--sm" onClick={() => setZoom(1)}>
              Reset
            </button>
          </div>
        )}
      </footer>
    </section>
  );
}
