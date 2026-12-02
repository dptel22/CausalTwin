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

const CARD_W = 304;
const CARD_H = 152;

function clampZoom(z: number): number {
  return Math.min(2.5, Math.max(0.15, z));
}

function buildPath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return "";
  return points
    .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(" ");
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
  tcnScores,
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

  const layout = useMemo(() => {
    const g = new dagre.graphlib.Graph();
    g.setGraph({ rankdir: "LR", nodesep: 48, ranksep: 120, marginx: 36, marginy: 36 });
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

    const edges = enterprise.inter_system_links.map((lnk) => {
      const ed = g.edge(lnk.source_factory_id, lnk.target_factory_id) as
        | { points?: Array<{ x: number; y: number }> }
        | undefined;
      return {
        link: lnk,
        points: ed?.points ?? [],
      };
    });

    const graphDim = g.graph() as { width?: number; height?: number } | undefined;
    return {
      width: Math.max(720, Math.round(graphDim?.width ?? 900)),
      height: Math.max(420, Math.round(graphDim?.height ?? 520)),
      nodes,
      edges,
    };
  }, [enterprise]);

  const fitToViewport = useCallback(() => {
    const rect = wrapRef.current?.getBoundingClientRect();
    const w = rect && rect.width > 0 ? rect.width : 960;
    const h = rect && rect.height > 0 ? rect.height : 540;
    const pad = 48;
    const fitZoom = clampZoom(
      Math.min(1, (w - pad * 2) / Math.max(1, layout.width), (h - pad * 2) / Math.max(1, layout.height))
    );
    setZoom(fitZoom);
    setPan({
      x: Math.round((w - layout.width * fitZoom) / 2),
      y: Math.round((h - layout.height * fitZoom) / 2),
    });
  }, [layout.height, layout.width]);

  const reset100 = useCallback(() => {
    const rect = wrapRef.current?.getBoundingClientRect();
    const w = rect && rect.width > 0 ? rect.width : 960;
    const h = rect && rect.height > 0 ? rect.height : 540;
    setZoom(1);
    setPan({
      x: Math.round((w - layout.width) / 2),
      y: Math.round((h - layout.height) / 2),
    });
  }, [layout.height, layout.width]);

  useEffect(() => {
    fitToViewport();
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
    <section className="schematic-stage-shell" aria-label="Enterprise topology overview">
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
            </defs>

            {layout.edges.map(({ link, points }, idx) => {
              const d = buildPath(points);
              const mid = points[Math.floor(points.length / 2)] ?? { x: 0, y: 0 };
              const delta = linkDeltas[link.link_id] ?? 0;
              const isRippling = hasInterventions && Math.abs(delta) >= 0.05;
              const isCascade = Boolean(
                enterpriseReport?.active_cascades.some((c) => c.link_id === link.link_id)
              );
              const cls = [
                "pid-edge",
                isCascade ? "pid-edge--causal" : "",
                isRippling ? "pid-edge--ripple" : "",
              ]
                .filter(Boolean)
                .join(" ");

              const yShift = (idx % 2 === 0 ? -1 : 1) * 12;

              return (
                <g key={link.link_id}>
                  <path
                    d={d}
                    className={cls}
                    markerEnd={isCascade || isRippling ? "url(#ent-arrow-causal)" : "url(#ent-arrow-muted)"}
                  />
                  <g transform={`translate(${mid.x}, ${mid.y + yShift})`}>
                    <rect x="-72" y="-10" width="144" height="18" className="pid-lag-bg" />
                    <text x="0" y="3" textAnchor="middle" className="pid-lag-text">
                      {link.label}
                      {isRippling ? ` (${delta >= 0 ? "+" : ""}${delta.toFixed(1)})` : ""}
                    </text>
                  </g>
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
              const tcnScore = tcnScores?.[fid];

              const topAssets = (man?.assets ?? [])
                .filter((a) => a.id !== man?.target_metric)
                .slice(0, 3);

              return (
                <div
                  key={fid}
                  className={`topology-card ${isFaulted ? "topology-card--fault" : ""} ${isRootFactory ? "topology-card--root" : ""}`}
                  style={{
                    left: `${node.x}px`,
                    top: `${node.y}px`,
                    width: `${node.width}px`,
                    height: `${node.height}px`,
                  }}
                  onDoubleClick={() => onDrillDownFactory(fid)}
                >
                  <div className="topology-card__head">
                    <div>
                      <div className="topology-card__role">{sum?.role || fid}</div>
                      <div className="topology-card__name">{man?.factory_name ?? fid}</div>
                    </div>
                    <div className="topology-card__chips">
                      {tcnScore !== undefined && (
                        <span className={`chip ${tcnScore >= 0.55 ? "chip--warn" : "chip--cool"} measure`}>
                          TCN: {(tcnScore * 100).toFixed(0)}%
                        </span>
                      )}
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
                          ? `${rep.root_causes.length} upstream driver(s)`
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
        </div>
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
    </section>
  );
}
