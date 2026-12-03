import { useState } from "react";
import type { SchematicUpgradePlan } from "../api/types";

interface SchematicDiffCardProps {
  plan: SchematicUpgradePlan;
  onSimulateUpgrade?: (plan: SchematicUpgradePlan) => void;
  onOpenWorkOrders?: () => void;
}

export function SchematicDiffCard({
  plan,
  onSimulateUpgrade,
  onOpenWorkOrders,
}: SchematicDiffCardProps) {
  const [viewMode, setViewMode] = useState<"after" | "before">("after");
  const [showFwDiff, setShowFwDiff] = useState(false);

  const nodes = viewMode === "after" ? plan.after_nodes : plan.before_nodes;
  const edges = viewMode === "after" ? plan.after_edges : plan.before_edges;

  // Deterministic clean 3-column SVG layout (start -> middle -> end)
  const stageX: Record<string, number> = { start: 22, middle: 174, end: 326 };
  const stageRows: Record<string, number> = { start: 0, middle: 0, end: 0 };
  const nodePos = new Map<string, { x: number; y: number }>();

  for (const n of nodes) {
    const stageKey = n.stage === "start" || n.stage === "middle" || n.stage === "end" ? n.stage : "middle";
    const row = stageRows[stageKey];
    stageRows[stageKey] = row + 1;
    nodePos.set(n.id, {
      x: stageX[stageKey],
      y: 18 + row * 52,
    });
  }

  const maxRows = Math.max(1, stageRows.start, stageRows.middle, stageRows.end);
  const svgHeight = Math.max(148, 24 + maxRows * 52);

  return (
    <div className="schematic-diff-card" data-testid="schematic-diff-card">
      <div className="schematic-diff-head">
        <div>
          <strong>{plan.schematic_name}</strong>
          <div className="label-muted">
            Projected risk reduction:{" "}
            <span className="measure">-{Math.round(plan.estimated_risk_reduction_pct)}%</span> ·{" "}
            {plan.model_used}
          </div>
        </div>
        <div className="seg-mini" role="group" aria-label="Before and after schematic toggle">
          <button
            type="button"
            className={`btn btn--sm ${viewMode === "before" ? "btn--secondary" : ""}`}
            onClick={() => setViewMode("before")}
            data-testid="schematic-diff-before"
          >
            Before ({plan.before_nodes.length})
          </button>
          <button
            type="button"
            className={`btn btn--sm ${viewMode === "after" ? "btn--primary" : ""}`}
            onClick={() => setViewMode("after")}
            data-testid="schematic-diff-after"
          >
            After ({plan.after_nodes.length})
          </button>
        </div>
      </div>

      <div className="schematic-svg-wrap">
        <svg
          viewBox={`0 0 472 ${svgHeight}`}
          className="schematic-diff-svg"
          role="img"
          aria-label={`Interactive ${viewMode} P&ID schematic topology`}
        >
          <defs>
            <marker
              id="ct-arrow-std"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="5"
              markerHeight="5"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="currentColor" opacity="0.6" />
            </marker>
            <marker
              id="ct-arrow-new"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#38bdf8" />
            </marker>
          </defs>

          {edges.map(([source, target], idx) => {
            const s = nodePos.get(source);
            const t = nodePos.get(target);
            if (!s || !t) return null;
            const isNew =
              viewMode === "after" &&
              plan.added_edges.some(([as, at]) => as === source && at === target);
            const x1 = s.x + 124;
            const y1 = s.y + 18;
            const x2 = t.x;
            const y2 = t.y + 18;
            const cx = (x1 + x2) / 2;
            return (
              <path
                key={`${source}-${target}-${idx}`}
                d={`M ${x1} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}`}
                fill="none"
                stroke={isNew ? "#38bdf8" : "currentColor"}
                strokeOpacity={isNew ? 0.95 : 0.35}
                strokeWidth={isNew ? 2 : 1.4}
                strokeDasharray={isNew ? "5 3" : undefined}
                markerEnd={isNew ? "url(#ct-arrow-new)" : "url(#ct-arrow-std)"}
              />
            );
          })}

          {nodes.map((node) => {
            const p = nodePos.get(node.id);
            if (!p) return null;
            const label = node.label.length > 18 ? `${node.label.slice(0, 17)}…` : node.label;
            return (
              <g key={node.id} transform={`translate(${p.x}, ${p.y})`}>
                <rect
                  width="124"
                  height="36"
                  rx="4"
                  fill={node.is_new ? "rgba(56, 189, 248, 0.14)" : "rgba(148, 163, 184, 0.08)"}
                  stroke={node.is_new ? "#38bdf8" : "rgba(148, 163, 184, 0.35)"}
                  strokeWidth={node.is_new ? 1.6 : 1}
                />
                <text
                  x="8"
                  y="15"
                  fontSize="9.5"
                  fontWeight={node.is_new ? "700" : "600"}
                  fill={node.is_new ? "#7dd3fc" : "currentColor"}
                >
                  {node.is_new ? `+ ${label}` : label}
                </text>
                <text x="8" y="28" fontSize="8" fill="currentColor" opacity="0.65">
                  {node.is_new ? "NEW UPGRADE" : node.stage.toUpperCase()}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <div className="upgrade-rec-list">
        {plan.recommendations.map((rec, idx) => (
          <div key={`${rec.title}-${idx}`} className="upgrade-rec-item">
            <div className="upgrade-rec-top">
              <span className={`chip ${rec.category === "FIRMWARE" ? "chip--cool" : "chip--accent"}`}>
                {rec.category}
              </span>
              <span className="label-muted">{rec.department}</span>
            </div>
            <strong>{rec.title}</strong>
            <p className="label-muted">{rec.detail}</p>
            <div className="label-muted">
              Expected gain: <span className="measure">{rec.impact_summary}</span>
            </div>
          </div>
        ))}
      </div>

      {plan.recommendations.some((r) => (r.code_diff?.length ?? 0) > 0) && (
        <div className="upgrade-fw-block">
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => setShowFwDiff((v) => !v)}
          >
            {showFwDiff ? "Hide IEC 61131-3 Firmware Diff" : "View IEC 61131-3 Firmware Diff"}
          </button>
          {showFwDiff &&
            plan.recommendations
              .filter((r) => (r.code_diff?.length ?? 0) > 0)
              .map((r, idx) => (
                <pre key={`${r.title}-diff-${idx}`} className="firmware-diff-box" style={{ marginTop: 6 }}>
                  {r.code_diff!.join("\n")}
                </pre>
              ))}
        </div>
      )}

      <div className="upgrade-card-actions">
        {onSimulateUpgrade && (
          <button
            type="button"
            className="btn btn--primary btn--sm"
            onClick={() => onSimulateUpgrade(plan)}
            data-testid="simulate-upgrade-btn"
          >
            Simulate Upgrade on Twin
          </button>
        )}
        {onOpenWorkOrders && (
          <button type="button" className="btn btn--secondary btn--sm" onClick={onOpenWorkOrders}>
            Open Work Orders
          </button>
        )}
      </div>
    </div>
  );
}
