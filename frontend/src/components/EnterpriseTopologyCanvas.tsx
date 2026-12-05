import dagre from "dagre";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  EnterpriseAnalysisReport,
  EnterpriseFactorySummary,
  EnterpriseManifest,
  EnterpriseTick,
  FactoryManifest,
} from "../api/types";

export interface EnterpriseTopologyCanvasProps {
  enterprise: EnterpriseManifest;
  manifests: Record<string, FactoryManifest>;
  factorySummaries: Record<string, EnterpriseFactorySummary>;
  enterpriseTick: EnterpriseTick | null;
  enterpriseReport: EnterpriseAnalysisReport | null;
  predictedStates: Record<string, Record<string, number>>;
  predictedRisks: Record<string, number>;
  linkDeltas: Record<string, number>;
  hasInterventions: boolean;
  tcnScores?: Record<string, number>;
  onDrillDownFactory: (factoryId: string) => void;
}

const CARD_W = 244;
const CARD_H = 172;

function clampZoom(z: number): number {
  return Math.min(2.5, Math.max(0.15, z));
}

function buildPath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return "";
  return points
    .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(" ");
}

function rectOverlapArea(
  ax1: number,
  ay1: number,
  ax2: number,
  ay2: number,
  bx1: number,
  by1: number,
  bx2: number,
  by2: number
): number {
  const ox = Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1));
  const oy = Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1));
  return ox * oy;
}

function getClearLabelPoint(
  points: Array<{ x: number; y: number }>,
  nodes: Array<{ x: number; y: number; width: number; height: number }>,
  pillW: number,
  placed: Array<{ x: number; y: number; w: number; h: number }>,
  idx: number
): { x: number; y: number } {
  if (!points || points.length === 0) return { x: 0, y: 0 };
  if (points.length === 1) return points[0];

  const halfW = pillW / 2 + 8;
  const halfH = 13;
  const preferredShift = idx % 2 === 0 ? -18 : 18;
  const yOffsets = [preferredShift, -preferredShift, 0, -38, 38, -64, 64, -92, 92];

  let bestPt = {
    x: (points[0].x + points[points.length - 1].x) / 2,
    y: (points[0].y + points[points.length - 1].y) / 2,
  };
  let bestScore = -Infinity;

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);
    if (segLen < 12) continue;

    for (const t of [0.22, 0.36, 0.5, 0.64, 0.78]) {
      const bx = a.x + (b.x - a.x) * t;
      const by = a.y + (b.y - a.y) * t;

      for (const dyOff of yOffsets) {
        const px = bx;
        const py = by + dyOff;
        const lx1 = px - halfW;
        const ly1 = py - halfH;
        const lx2 = px + halfW;
        const ly2 = py + halfH;

        let overlapPenalty = 0;
        let minBoxClearance = Infinity;

        for (const n of nodes) {
          const area = rectOverlapArea(
            lx1,
            ly1,
            lx2,
            ly2,
            n.x - 10,
            n.y - 10,
            n.x + n.width + 10,
            n.y + n.height + 10
          );
          if (area > 0) {
            overlapPenalty += 100000 + area * 25;
          }
          const dx = Math.max(n.x - lx2, 0, lx1 - (n.x + n.width));
          const dy = Math.max(n.y - ly2, 0, ly1 - (n.y + n.height));
          const dist = Math.hypot(dx, dy);
          if (dist < minBoxClearance) minBoxClearance = dist;
        }

        for (const p of placed) {
          const area = rectOverlapArea(
            lx1,
            ly1,
            lx2,
            ly2,
            p.x - p.w / 2 - 6,
            p.y - p.h / 2 - 6,
            p.x + p.w / 2 + 6,
            p.y + p.h / 2 + 6
          );
          if (area > 0) {
            overlapPenalty += 40000 + area * 12;
          }
        }

        const shiftCost = Math.abs(dyOff) * 0.35;
        const score = minBoxClearance * 5 + Math.min(segLen, 280) * 0.15 - overlapPenalty - shiftCost;
        if (score > bestScore) {
          bestScore = score;
          bestPt = { x: px, y: py };
        }
      }
    }
  }
  return bestPt;
}

function rerouteAroundIntermediateCards(
  rawPoints: Array<{ x: number; y: number }>,
  sourceId: string,
  targetId: string,
  nodes: Array<{ id: string; x: number; y: number; width: number; height: number }>,
  edgeIdx: number
): Array<{ x: number; y: number }> {
  if (rawPoints.length < 2) return rawPoints;
  const start = rawPoints[0];
  const end = rawPoints[rawPoints.length - 1];
  const minX = Math.min(start.x, end.x) + 12;
  const maxX = Math.max(start.x, end.x) - 12;

  const blockers = nodes.filter((n) => {
    if (n.id === sourceId || n.id === targetId) return false;
    const cx = n.x + n.width / 2;
    if (cx < minX || cx > maxX) return false;
    // Check if straight line or raw points pass within [n.y - 18, n.y + n.height + 18]
    const t = (cx - start.x) / Math.max(1, end.x - start.x);
    const lineY = start.y + t * (end.y - start.y);
    const hitsLine = lineY >= n.y - 22 && lineY <= n.y + n.height + 22;
    const hitsWaypoint = rawPoints.some(
      (pt) =>
        pt.x >= n.x - 14 &&
        pt.x <= n.x + n.width + 14 &&
        pt.y >= n.y - 22 &&
        pt.y <= n.y + n.height + 22
    );
    return hitsLine || hitsWaypoint;
  });

  if (blockers.length === 0) return rawPoints;

  const topY = Math.min(...blockers.map((b) => b.y)) - 38 - (edgeIdx % 2) * 14;
  const botY = Math.max(...blockers.map((b) => b.y + b.height)) + 38 + (edgeIdx % 2) * 14;
  const avgY = (start.y + end.y) / 2;
  const channelY = Math.abs(avgY - topY) <= Math.abs(botY - avgY) ? Math.max(18, topY) : botY;
  const leftX = Math.min(...blockers.map((b) => b.x)) - 28;
  const rightX = Math.max(...blockers.map((b) => b.x + b.width)) + 28;

  return [
    start,
    { x: Math.max(start.x + 24, leftX), y: channelY },
    { x: Math.min(end.x - 24, rightX), y: channelY },
    end,
  ];
}

export function EnterpriseTopologyCanvas({
  enterprise,
  manifests,
  factorySummaries,
  enterpriseTick,
  enterpriseReport,
  predictedStates,
  predictedRisks,
  linkDeltas,
  hasInterventions,
  onDrillDownFactory,
}: EnterpriseTopologyCanvasProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(1);
  zoomRef.current = zoom;
  const [pan, setPan] = useState({ x: 32, y: 32 });
  const [isPanning, setIsPanning] = useState(false);
  const [hoveredFactoryId, setHoveredFactoryId] = useState<string | null>(null);

  const layout = useMemo(() => {
    const g = new dagre.graphlib.Graph();
    g.setGraph({ rankdir: "LR", nodesep: 86, ranksep: 264, marginx: 36, marginy: 44 });
    g.setDefaultEdgeLabel(() => ({}));

    for (const fid of enterprise.factory_ids) {
      g.setNode(fid, { width: CARD_W, height: CARD_H });
    }
    for (const lnk of enterprise.inter_system_links) {
      if (
        enterprise.factory_ids.includes(lnk.source_factory_id) &&
        enterprise.factory_ids.includes(lnk.target_factory_id)
      ) {
        g.setEdge(lnk.source_factory_id, lnk.target_factory_id);
      }
    }
    dagre.layout(g);

    const nodes = enterprise.factory_ids.map((fid) => {
      const pos = g.node(fid) as { x: number; y: number } | undefined;
      return {
        id: fid,
        x: (pos?.x ?? CARD_W / 2) - CARD_W / 2,
        y: (pos?.y ?? CARD_H / 2) - CARD_H / 2,
        width: CARD_W,
        height: CARD_H,
      };
    });

    const edges = enterprise.inter_system_links.map((lnk, idx) => {
      const ed = g.edge(lnk.source_factory_id, lnk.target_factory_id) as
        | { points?: Array<{ x: number; y: number }> }
        | undefined;
      const routedPoints = rerouteAroundIntermediateCards(
        ed?.points ?? [],
        lnk.source_factory_id,
        lnk.target_factory_id,
        nodes,
        idx
      );
      return {
        link: lnk,
        points: routedPoints,
      };
    });

    const graphDim = g.graph() as { width?: number; height?: number } | undefined;
    return {
      width: Math.max(820, Math.round((graphDim?.width ?? 1020) + 40)),
      height: Math.max(480, Math.round((graphDim?.height ?? 560) + 56)),
      nodes,
      edges,
    };
  }, [enterprise]);

  const topologyFocus = useMemo(() => {
    if (!hoveredFactoryId) return null;
    const nodeIds = new Set<string>([hoveredFactoryId]);
    const linkIds = new Set<string>();
    const links = enterprise.inter_system_links;
    const downQ = [hoveredFactoryId];
    const seenD = new Set([hoveredFactoryId]);
    while (downQ.length > 0) {
      const cur = downQ.shift()!;
      for (const l of links) {
        if (l.source_factory_id === cur) {
          linkIds.add(l.link_id);
          nodeIds.add(l.target_factory_id);
          if (!seenD.has(l.target_factory_id)) {
            seenD.add(l.target_factory_id);
            downQ.push(l.target_factory_id);
          }
        }
      }
    }
    const upQ = [hoveredFactoryId];
    const seenU = new Set([hoveredFactoryId]);
    while (upQ.length > 0) {
      const cur = upQ.shift()!;
      for (const l of links) {
        if (l.target_factory_id === cur) {
          linkIds.add(l.link_id);
          nodeIds.add(l.source_factory_id);
          if (!seenU.has(l.source_factory_id)) {
            seenU.add(l.source_factory_id);
            upQ.push(l.source_factory_id);
          }
        }
      }
    }
    return { nodeIds, linkIds };
  }, [hoveredFactoryId, enterprise.inter_system_links]);

  const fitToViewport = useCallback(() => {
    const rect = wrapRef.current?.getBoundingClientRect();
    const w = rect && rect.width > 0 ? rect.width : 1040;
    const h = rect && rect.height > 0 ? rect.height : 620;
    const padX = 20;
    const padTop = 16;
    const padBottom = 56;
    const availW = Math.max(200, w - padX * 2);
    const availH = Math.max(200, h - padTop - padBottom);
    const fitZoom = clampZoom(
      Math.min(1.06, availW / Math.max(1, layout.width), availH / Math.max(1, layout.height))
    );
    setZoom(fitZoom);
    setPan({
      x: Math.round((w - layout.width * fitZoom) / 2),
      y: Math.round(padTop + (availH - layout.height * fitZoom) / 2),
    });
  }, [layout.height, layout.width]);

  const reset100 = useCallback(() => {
    const rect = wrapRef.current?.getBoundingClientRect();
    const w = rect && rect.width > 0 ? rect.width : 1040;
    const h = rect && rect.height > 0 ? rect.height : 620;
    setZoom(1);
    setPan({
      x: Math.round((w - layout.width) / 2),
      y: Math.round((h - layout.height) / 2),
    });
  }, [layout.height, layout.width]);

  useEffect(() => {
    fitToViewport();
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let rafId = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => fitToViewport());
    });
    ro.observe(el);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [enterprise.enterprise_id, fitToViewport]);

  const zoomAtPoint = useCallback((nextZoomRaw: number, clientX: number, clientY: number) => {
    const prevZoom = zoomRef.current;
    const nextZoom = clampZoom(nextZoomRaw);
    const rect = wrapRef.current?.getBoundingClientRect();
    const ox = rect && rect.width > 0 ? clientX - rect.left : 480;
    const oy = rect && rect.height > 0 ? clientY - rect.top : 270;
    const ratio = nextZoom / prevZoom;
    setPan((prev) => ({
      x: Math.round(ox - (ox - prev.x) * ratio),
      y: Math.round(oy - (oy - prev.y) * ratio),
    }));
    setZoom(nextZoom);
  }, []);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.ctrlKey ? Math.exp(-e.deltaY * 0.01) : e.deltaY < 0 ? 1.12 : 0.89;
      zoomAtPoint(zoomRef.current * factor, e.clientX, e.clientY);
    };
    el.addEventListener("wheel", onNativeWheel, { passive: false });
    return () => el.removeEventListener("wheel", onNativeWheel);
  }, [zoomAtPoint]);

  return (
    <section className="schematic-stage-shell" aria-label="Plant topology overview">
      <div
        ref={wrapRef}
        className="schematic-stage-wrap"
        data-panning={isPanning ? "true" : "false"}
        tabIndex={0}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          if ((e.target as HTMLElement)?.closest("button")) return;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          dragRef.current = {
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            originX: pan.x,
            originY: pan.y,
          };
          setIsPanning(true);
        }}
        onPointerMove={(e) => {
          const d = dragRef.current;
          if (!d || d.pointerId !== e.pointerId) return;
          setPan({ x: d.originX + (e.clientX - d.startX), y: d.originY + (e.clientY - d.startY) });
        }}
        onPointerUp={(e) => {
          const d = dragRef.current;
          if (!d || d.pointerId !== e.pointerId) return;
          e.currentTarget.releasePointerCapture?.(e.pointerId);
          dragRef.current = null;
          setIsPanning(false);
        }}
      >
        <div
          className="pid-transform-stage"
          style={{
            width: `${layout.width}px`,
            height: `${layout.height}px`,
            transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
          }}
        >
          <svg
            className="pid-svg-edges"
            width={layout.width}
            height={layout.height}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            aria-hidden="true"
          >
            <defs>
              <marker
                id="ent-arrow-muted"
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
                id="ent-arrow-causal"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--color-accent-2)" />
              </marker>
              <marker
                id="ent-arrow-fault"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--color-accent)" />
              </marker>
            </defs>

            {layout.edges.map(({ link, points }) => {
              const d = buildPath(points);
              const startPt = points[0];
              const endPt = points[points.length - 1];
              const delta = linkDeltas[link.link_id] ?? 0;
              const isRippling = hasInterventions && Math.abs(delta) >= 0.05;
              const srcRisk = predictedRisks[link.source_factory_id] ?? 0;
              const isCascade =
                Boolean(enterpriseReport?.active_cascades.some((c) => c.link_id === link.link_id)) ||
                srcRisk >= 0.25;
              const isDimmed = Boolean(topologyFocus && !topologyFocus.linkIds.has(link.link_id));
              const lagRaw = link.lag_ticks ?? 1;
              const lagBucket = lagRaw <= 0 ? 0 : lagRaw === 1 ? 1 : 2;

              const baseCls = [
                "pid-edge-base",
                isRippling ? "pid-edge-base--ripple" : isCascade ? "pid-edge-base--fault" : "pid-edge-base--causal",
                isDimmed ? "pid-edge--dimmed" : "",
              ]
                .filter(Boolean)
                .join(" ");

              const flowCls = [
                "pid-edge-flow",
                `pid-edge-flow--lag-${lagBucket}`,
                isRippling
                  ? "pid-edge-flow--ripple"
                  : isCascade
                    ? "pid-edge-flow--fault"
                    : "pid-edge-flow--causal",
                isDimmed ? "pid-edge-flow--dimmed" : "",
              ]
                .filter(Boolean)
                .join(" ");

              const portCls = [
                "pid-port",
                isRippling
                  ? "pid-port--ripple"
                  : isCascade
                    ? "pid-port--fault"
                    : "pid-port--causal",
                isDimmed ? "pid-edge--dimmed" : "",
              ]
                .filter(Boolean)
                .join(" ");

              const marker = isRippling
                ? "url(#ent-arrow-causal)"
                : isCascade
                  ? "url(#ent-arrow-fault)"
                  : "url(#ent-arrow-causal)";

              return (
                <g key={link.link_id} data-lag={lagBucket}>
                  <path d={d} className={baseCls} markerEnd={marker} />
                  <path d={d} className={flowCls} />
                  {startPt && <circle cx={startPt.x} cy={startPt.y} r="4.5" className={portCls} />}
                  {endPt && <circle cx={endPt.x} cy={endPt.y} r="4.5" className={portCls} />}
                </g>
              );
            })}
          </svg>

          <div
            className="pid-html-layer"
            style={{ width: `${layout.width}px`, height: `${layout.height}px` }}
          >
            {layout.nodes.map((node) => {
              const fid = node.id;
              const man = manifests[fid];
              const sum = factorySummaries[fid];
              const rep = enterpriseReport?.system_reports[fid];
              const tick = enterpriseTick?.systems[fid];
              const baseRisk = rep?.factual_failure_risk ?? tick?.failure_risk ?? 0;
              const liveRisk = predictedRisks[fid] ?? baseRisk;
              const riskDelta = liveRisk - baseRisk;
              const isRootFactory = enterpriseReport?.primary_root_factory_id === fid;
              const isFaulted = liveRisk >= 0.2;

              const topAssets = (man?.assets ?? [])
                .filter((a) => a.id !== man?.target_metric)
                .slice(0, 3);

              const isDimmedCard = Boolean(topologyFocus && !topologyFocus.nodeIds.has(fid));
              return (
                <div
                  key={fid}
                  className={`topology-card ${isFaulted ? "topology-card--fault" : ""} ${isRootFactory ? "topology-card--root" : ""} ${isDimmedCard ? "topology-card--dimmed" : ""}`}
                  style={{
                    left: `${node.x}px`,
                    top: `${node.y}px`,
                    width: `${node.width}px`,
                    minHeight: `${node.height}px`,
                  }}
                  onMouseEnter={() => setHoveredFactoryId(fid)}
                  onMouseLeave={() => setHoveredFactoryId((cur) => (cur === fid ? null : cur))}
                  onDoubleClick={() => onDrillDownFactory(fid)}
                >
                  <div className="topology-card__head">
                    <div className="topology-card__titles">
                      <div className="topology-card__role">{sum?.role || fid}</div>
                      <div className="topology-card__name" title={man?.factory_name ?? fid}>
                        {man?.factory_name ?? fid}
                      </div>
                    </div>
                    <div className="topology-card__chips">
                      <span className={`chip ${isFaulted ? "chip--accent" : "chip--cool"} measure`}>
                        {(liveRisk * 100).toFixed(0)}% risk
                      </span>
                    </div>
                  </div>

                  {hasInterventions && Math.abs(riskDelta) >= 0.01 && (
                    <span className="ripple-badge measure">
                      {riskDelta >= 0 ? "+" : ""}
                      {(riskDelta * 100).toFixed(1)}% risk
                    </span>
                  )}

                  <div className="topology-card__metrics">
                    {topAssets.map((a) => {
                      const val =
                        predictedStates[fid]?.[a.id] ??
                        tick?.values[a.id] ??
                        a.nominal_value;
                      return (
                        <div key={a.id} className="topology-card__metric">
                          <span className="label-muted">{a.label}</span>
                          <span className="measure">
                            {val.toFixed(1)} {a.unit}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  <div className="topology-card__foot">
                    <span className="label-muted">
                      {isRootFactory
                        ? "Primary root driver"
                        : rep?.root_causes.length
                          ? `${rep.root_causes.length} active driver(s)`
                          : "Nominal"}
                    </span>
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={() => onDrillDownFactory(fid)}
                    >
                      Open P&amp;ID
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <svg
            className="pid-svg-labels"
            width={layout.width}
            height={layout.height}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            aria-hidden="true"
          >
            {(() => {
              const placedLabels: Array<{ x: number; y: number; w: number; h: number }> = [];
              return layout.edges.map(({ link, points }, idx) => {
                const delta = linkDeltas[link.link_id] ?? 0;
                const isRippling = hasInterventions && Math.abs(delta) >= 0.05;
                const srcRisk = predictedRisks[link.source_factory_id] ?? 0;
                const isCascade =
                  Boolean(enterpriseReport?.active_cascades.some((c) => c.link_id === link.link_id)) ||
                  srcRisk >= 0.25;
                const isDimmed = Boolean(topologyFocus && !topologyFocus.linkIds.has(link.link_id));
                const lagRaw = link.lag_ticks ?? 1;
                const labelText = `${link.label} (+${lagRaw})${
                  isRippling ? ` ${delta >= 0 ? "+" : ""}${delta.toFixed(1)}` : ""
                }`;
                const pillW = Math.max(114, Math.round(labelText.length * 6.3 + 16));
                const mid = getClearLabelPoint(points, layout.nodes, pillW, placedLabels, idx);
                placedLabels.push({ x: mid.x, y: mid.y, w: pillW, h: 20 });

                return (
                  <g
                    key={`lbl-${link.link_id}`}
                    transform={`translate(${mid.x}, ${mid.y})`}
                    className={isDimmed ? "pid-edge--dimmed" : undefined}
                  >
                    <rect
                      x={-pillW / 2}
                      y="-10"
                      width={pillW}
                      height="20"
                      rx="4"
                      className={`pid-lag-bg ${isCascade && !isRippling ? "pid-lag-bg--fault" : ""}`}
                    />
                    <text
                      x="0"
                      y="3.5"
                      textAnchor="middle"
                      className={`pid-lag-text ${isCascade && !isRippling ? "pid-lag-text--fault" : ""}`}
                    >
                      {labelText}
                    </text>
                  </g>
                );
              });
            })()}
          </svg>
        </div>
      </div>

      <div className="canvas-bottom-bar" role="toolbar" aria-label="Plant topology controls">
        <div className="flow-legend hud-glass" aria-label="Tie-line flow legend">
          <span className="flow-legend__item measure">
            <svg className="flow-legend__line" viewBox="0 0 24 6" aria-hidden="true">
              <line x1="0" y1="3" x2="24" y2="3" className="pid-edge-flow pid-edge-flow--causal pid-edge-flow--lag-0" />
            </svg>
            +0 step
          </span>
          <span className="flow-legend__item measure">
            <svg className="flow-legend__line" viewBox="0 0 24 6" aria-hidden="true">
              <line x1="0" y1="3" x2="24" y2="3" className="pid-edge-flow pid-edge-flow--causal pid-edge-flow--lag-1" />
            </svg>
            +1 step
          </span>
          <span className="flow-legend__item measure">
            <svg className="flow-legend__line" viewBox="0 0 24 6" aria-hidden="true">
              <line x1="0" y1="3" x2="24" y2="3" className="pid-edge-flow pid-edge-flow--causal pid-edge-flow--lag-2" />
            </svg>
            +2 step
          </span>
          <span className="flow-legend__item">
            <span className="legend-swatch legend-swatch--fault" />
            Active fault path
          </span>
        </div>

        <div className="hud-zoom-controls hud-glass" role="group" aria-label="Zoom controls">
          <button
            type="button"
            className="btn btn--sm"
            aria-label="Zoom out topology"
            onClick={() => setZoom((z) => clampZoom(z - 0.15))}
          >
            -
          </button>
          <span className="label-muted measure" style={{ paddingInline: "6px" }}>
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            className="btn btn--sm"
            aria-label="Zoom in topology"
            onClick={() => setZoom((z) => clampZoom(z + 0.15))}
          >
            +
          </button>
          <button type="button" className="btn btn--sm" onClick={fitToViewport}>
            Fit All
          </button>
          <button type="button" className="btn btn--sm" onClick={reset100}>
            100%
          </button>
        </div>
      </div>
    </section>
  );
}
