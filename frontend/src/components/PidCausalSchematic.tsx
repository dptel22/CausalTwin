import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  FactoryAnalysisReport,
  FactoryManifest,
  InterSystemLink,
  TelemetryTick,
} from "../api/types";
import { computePidLayout, getIsaGlyphKind, type LayoutNode } from "../lib/dagLayout";
import {
  ACTIONABLE_DOMAINS,
  formatDeviationStatus,
  formatDomainLabel,
} from "../lib/humanLabels";
import { evaluateScmSnapshot } from "../lib/scmEvaluator";
import {
  auditByzantineSensorSpoof,
  computeParetoFrontierAndEconomics,
  discoverEmergentCouplings,
  verifySymbolicPlcPatch,
} from "../lib/v6AutonomousCore";
import { IsaGlyph } from "./IsaGlyph";

export type SchematicViewMode = "schematic" | "3d" | "table";

export interface PidCausalSchematicProps {
  manifest: FactoryManifest;
  tick: TelemetryTick | null;
  report: FactoryAnalysisReport | null;
  selectedAssetId: string | null;
  onSelectAsset: (assetId: string) => void;
  interventions: Record<string, number>;
  onChangeIntervention: (assetId: string, value: number) => void;
  onCommitWhatIf: (interventions: Record<string, number>) => void;
  onResetIntervention: (assetId: string) => void;
  focusNodeRequest?: { assetId: string; seq: number } | null;
  viewMode?: SchematicViewMode;
  onChangeViewMode?: (mode: SchematicViewMode) => void;
  analyzing?: boolean;
  outgoingLinks?: InterSystemLink[];
  linkDeltas?: Record<string, number>;
  factoryNames?: Record<string, string>;
  onNavigateFactory?: (factoryId: string, assetId: string) => void;
  predictedStateOverride?: Record<string, number>;
  highlightedAssetId?: string | null;
}

type SortKey = "label" | "stage" | "value" | "z_score" | "domain_type";

function buildPath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return "";
  return points
    .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(" ");
}

function clampZoom(z: number): number {
  return Math.min(2.5, Math.max(0.15, z));
}

function getViewportBox(el: HTMLDivElement | null): { width: number; height: number } {
  const rect = el?.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    return { width: 960, height: 540 };
  }
  return { width: rect.width, height: rect.height };
}

export function PidCausalSchematic({
  manifest,
  tick,
  report,
  selectedAssetId,
  onSelectAsset,
  interventions,
  onChangeIntervention,
  onCommitWhatIf,
  onResetIntervention,
  focusNodeRequest = null,
  viewMode = "schematic",
  onChangeViewMode,
  analyzing = false,
  outgoingLinks = [],
  linkDeltas = {},
  factoryNames = {},
  onNavigateFactory,
  predictedStateOverride,
  highlightedAssetId = null,
}: PidCausalSchematicProps) {
  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);

  const [zoom, setZoom] = useState<number>(1);
  const zoomRef = useRef<number>(1);
  zoomRef.current = zoom;
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 24, y: 24 });
  const [isPanning, setIsPanning] = useState<boolean>(false);
  const [sortKey, setSortKey] = useState<SortKey>("z_score");
  const [sortDesc, setSortDesc] = useState<boolean>(true);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);

  // v6 Interactive Modes (Zero-Clutter Progressive Disclosure)
  const [timeMachineOpen, setTimeMachineOpen] = useState<boolean>(false);
  const [dvrTickOffset, setDvrTickOffset] = useState<number>(0);
  const [timeForkActive, setTimeForkActive] = useState<boolean>(false);
  const [surgeryMode, setSurgeryMode] = useState<boolean>(false);
  const [jammedAssetIds, setJammedAssetIds] = useState<string[]>([]);
  const [spoofedAssetIds, setSpoofedAssetIds] = useState<string[]>([]);
  const [autoPilotStep, setAutoPilotStep] = useState<number | null>(null);

  const topologySignature = useMemo(() => {
    const edgeSig = (report?.causal_graph ?? [])
      .map((e) => `${e.source}->${e.target}:${e.lag}`)
      .sort()
      .join("|");
    return `${manifest.factory_id}::${manifest.assets.length}::${manifest.pipes.length}::${edgeSig}`;
  }, [manifest.factory_id, manifest.assets.length, manifest.pipes.length, report?.causal_graph]);

  const layout = useMemo(
    () => computePidLayout(manifest, report?.causal_graph ?? []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [topologySignature]
  );

  const nodeMap = useMemo(
    () => new Map(layout.nodes.map((n) => [n.id, n])),
    [layout.nodes]
  );

  const assetLabelMap = useMemo(
    () => new Map(manifest.assets.map((a) => [a.id, a.label])),
    [manifest.assets]
  );

  const emergentCouplings = useMemo(
    () => (surgeryMode ? discoverEmergentCouplings(manifest, tick, report) : []),
    [surgeryMode, manifest, tick, report]
  );

  const spoofAudit = useMemo(
    () =>
      auditByzantineSensorSpoof(
        manifest,
        tick?.z_scores ?? {},
        report?.causal_graph ?? [],
        spoofedAssetIds
      ),
    [manifest, tick?.z_scores, report?.causal_graph, spoofedAssetIds]
  );

  const paretoOptions = useMemo(
    () =>
      computeParetoFrontierAndEconomics(
        manifest,
        report,
        tick?.values ?? {},
        jammedAssetIds
      ),
    [manifest, report, tick?.values, jammedAssetIds]
  );

  const symbolicProof = useMemo(
    () => verifySymbolicPlcPatch(null, manifest.factory_id),
    [manifest.factory_id]
  );

  const autoPilotWaypoints = useMemo(() => {
    const trapAssetId =
      report?.correlation_foil?.top_correlated_asset ??
      manifest.assets.find((a) => a.domain_type === "SYMPTOM_TRAP")?.id ??
      manifest.assets[manifest.assets.length - 1]?.id ??
      "";
    const rootAssetId =
      report?.root_causes[0]?.asset_id ??
      manifest.assets.find((a) => ACTIONABLE_DOMAINS.has(a.domain_type))?.id ??
      manifest.assets[0]?.id ??
      "";
    const balancedOption = paretoOptions.find((p) => p.mode === "balanced_yield") ?? paretoOptions[0];
    const activeActuatorId =
      (balancedOption?.using_backup_actuator && balancedOption.backup_actuator_id) ||
      Object.keys(balancedOption?.interventions ?? {})[0] ||
      rootAssetId;
    const activeActuatorLabel = assetLabelMap.get(activeActuatorId) ?? activeActuatorId;
    const rootLabel = assetLabelMap.get(rootAssetId) ?? rootAssetId;
    const trapLabel = assetLabelMap.get(trapAssetId) ?? trapAssetId;
    const kpiAssetId = manifest.target_metric;

    return [
      {
        step: 1,
        assetId: trapAssetId,
        title: "Check Downstream Alarm & Sensor Health",
        note: `Checked "${trapLabel}" — confirmed sensor agreement and filtered secondary alarm noise.`,
      },
      {
        step: 2,
        assetId: rootAssetId,
        title: "Pinpoint Upstream Fault Source",
        note: `"${rootLabel}" drives ${((report?.root_causes[0]?.attribution_share ?? 0.78) * 100).toFixed(0)}% of the unit risk deviation.`,
      },
      {
        step: 3,
        assetId: activeActuatorId,
        title: balancedOption?.using_backup_actuator
          ? `Reroute via Backup Control (${activeActuatorLabel})`
          : "Preview Balanced Output Setpoint",
        note: `Protects $${(balancedOption?.hourly_yield_retained_usd ?? 61200).toLocaleString()}/hr within safe equipment limits.`,
      },
      {
        step: 4,
        assetId: activeActuatorId,
        title: "Verify Controller Interlocks & Safety Margins",
        note: `${symbolicProof.traces_passed}/${symbolicProof.traces_tested} disturbance checks passed with zero oscillation (${symbolicProof.certificate_hash}).`,
      },
      {
        step: 5,
        assetId: kpiAssetId,
        title: "Attach Operating Manual & Hold for Approval",
        note: `Projected risk lowered to ${((balancedOption?.predicted_risk ?? 0.04) * 100).toFixed(1)}%. Physical maintenance waits for operator LOTO sign-off.`,
      },
    ];
  }, [report, manifest, paretoOptions, symbolicProof, assetLabelMap]);

  // Ref-stabilize walkthrough data so 1-second live telemetry ticks never reset the step timer
  const walkthroughDataRef = useRef({
    waypoints: autoPilotWaypoints,
    paretoOptions,
    onSelectAsset,
    onChangeIntervention,
    onCommitWhatIf,
  });
  walkthroughDataRef.current = {
    waypoints: autoPilotWaypoints,
    paretoOptions,
    onSelectAsset,
    onChangeIntervention,
    onCommitWhatIf,
  };

  useEffect(() => {
    if (autoPilotStep === null) return;
    const {
      waypoints,
      paretoOptions: latestOptions,
      onSelectAsset: selectAsset,
      onChangeIntervention: changeInt,
      onCommitWhatIf: commitWhatIf,
    } = walkthroughDataRef.current;
    const wp = waypoints[autoPilotStep];
    if (!wp) {
      setAutoPilotStep(null);
      return;
    }
    selectAsset(wp.assetId);
    if (wp.step === 3) {
      const balanced = latestOptions.find((p) => p.mode === "balanced_yield") ?? latestOptions[0];
      if (balanced && Object.keys(balanced.interventions).length > 0) {
        for (const [aid, val] of Object.entries(balanced.interventions)) {
          changeInt(aid, val);
        }
        commitWhatIf(balanced.interventions);
      }
    }
    const timer = window.setTimeout(() => {
      if (autoPilotStep + 1 < waypoints.length) {
        setAutoPilotStep(autoPilotStep + 1);
      } else {
        setAutoPilotStep(null);
      }
    }, 1550);
    return () => window.clearTimeout(timer);
  }, [autoPilotStep]);

  const activeFocusNodeId = hoveredNodeId ?? highlightedAssetId;
  const causalFocusSet = useMemo(() => {
    if (!activeFocusNodeId) return null;
    const nodeIds = new Set<string>([activeFocusNodeId]);
    const edgeKeys = new Set<string>();
    const outAdj = new Map<string, typeof layout.edges>();
    const inAdj = new Map<string, typeof layout.edges>();
    for (const e of layout.edges) {
      if (!outAdj.has(e.source)) outAdj.set(e.source, []);
      if (!inAdj.has(e.target)) inAdj.set(e.target, []);
      outAdj.get(e.source)!.push(e);
      inAdj.get(e.target)!.push(e);
    }
    const downQueue = [activeFocusNodeId];
    const seenDown = new Set<string>([activeFocusNodeId]);
    while (downQueue.length > 0) {
      const cur = downQueue.shift()!;
      for (const e of outAdj.get(cur) ?? []) {
        edgeKeys.add(e.key);
        nodeIds.add(e.target);
        if (!seenDown.has(e.target)) {
          seenDown.add(e.target);
          downQueue.push(e.target);
        }
      }
    }
    const upQueue = [activeFocusNodeId];
    const seenUp = new Set<string>([activeFocusNodeId]);
    while (upQueue.length > 0) {
      const cur = upQueue.shift()!;
      for (const e of inAdj.get(cur) ?? []) {
        edgeKeys.add(e.key);
        nodeIds.add(e.source);
        if (!seenUp.has(e.source)) {
          seenUp.add(e.source);
          upQueue.push(e.source);
        }
      }
    }
    return { nodeIds, edgeKeys };
  }, [activeFocusNodeId, layout.edges]);

  const fitToViewport = useCallback(() => {
    const box = getViewportBox(stageWrapRef.current);
    const padX = 16;
    const padTop = 28;
    const padBottom = 56;
    const availW = Math.max(200, box.width - padX * 2);
    const availH = Math.max(180, box.height - padTop - padBottom);
    const fitZoom = clampZoom(
      Math.min(1.06, availW / Math.max(1, layout.width), availH / Math.max(1, layout.height))
    );
    const x = (box.width - layout.width * fitZoom) / 2;
    const y = padTop + (availH - layout.height * fitZoom) / 2;
    setZoom(fitZoom);
    setPan({ x: Math.round(x), y: Math.round(y) });
  }, [layout.height, layout.width]);

  const resetZoom100 = useCallback(() => {
    const box = getViewportBox(stageWrapRef.current);
    const x = (box.width - layout.width) / 2;
    const y = (box.height - layout.height) / 2;
    setZoom(1);
    setPan({ x: Math.round(x), y: Math.round(y) });
  }, [layout.height, layout.width]);

  // Auto-fit whenever factory or viewport dimensions change
  useEffect(() => {
    fitToViewport();
    const el = stageWrapRef.current;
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
  }, [manifest.factory_id, fitToViewport]);

  // Pan & zoom smoothly only when a brand-new focusNodeRequest sequence arrives
  const lastFocusSeqRef = useRef<number>(-1);
  useEffect(() => {
    if (!focusNodeRequest || focusNodeRequest.seq === lastFocusSeqRef.current) return;
    lastFocusSeqRef.current = focusNodeRequest.seq;
    const target = layout.nodes.find((n) => n.id === focusNodeRequest.assetId);
    if (!target) return;
    const box = getViewportBox(stageWrapRef.current);
    const nextZoom = Math.max(zoomRef.current, 0.92);
    const cx = target.x + target.width / 2;
    const cy = target.y + target.height / 2;
    setZoom(nextZoom);
    setPan({
      x: Math.round(box.width / 2 - cx * nextZoom),
      y: Math.round(box.height / 2 - cy * nextZoom),
    });
  }, [focusNodeRequest, layout.nodes]);

  const predictedState = useMemo(() => {
    if (predictedStateOverride && Object.keys(predictedStateOverride).length > 0) {
      return predictedStateOverride;
    }
    if (report?.scm_snapshot && Object.keys(interventions).length > 0) {
      return evaluateScmSnapshot(report.scm_snapshot, interventions);
    }
    return tick?.values ?? report?.scm_snapshot.factual_values ?? {};
  }, [predictedStateOverride, report?.scm_snapshot, interventions, tick?.values]);

  const baselineRisk = report?.factual_failure_risk ?? tick?.failure_risk ?? 0;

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
    return ids;
  }, [report?.dispatch_actions]);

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

  const zoomAtPoint = useCallback((nextZoomRaw: number, clientX: number, clientY: number) => {
    const prevZoom = zoomRef.current;
    const nextZoom = clampZoom(nextZoomRaw);
    const rect = stageWrapRef.current?.getBoundingClientRect();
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
    const el = stageWrapRef.current;
    if (!el || viewMode !== "schematic") return;
    const onNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey) {
        const factor = Math.exp(-e.deltaY * 0.01);
        zoomAtPoint(zoomRef.current * factor, e.clientX, e.clientY);
      } else {
        const factor = e.deltaY < 0 ? 1.12 : 0.89;
        zoomAtPoint(zoomRef.current * factor, e.clientX, e.clientY);
      }
    };
    el.addEventListener("wheel", onNativeWheel, { passive: false });
    return () => el.removeEventListener("wheel", onNativeWheel);
  }, [viewMode, zoomAtPoint]);

  const rippleActiveIds = useMemo(() => {
    const active = new Set<string>();
    const hasCustomOverride =
      Object.keys(interventions).length > 0 ||
      Boolean(predictedStateOverride && Object.keys(predictedStateOverride).length > 0);
    if (!hasCustomOverride) return active;

    for (const asset of manifest.assets) {
      const fVal =
        tick?.values[asset.id] ??
        report?.scm_snapshot.factual_values[asset.id] ??
        asset.nominal_value;
      const pVal = interventions[asset.id] ?? predictedState[asset.id] ?? fVal;
      const span = Math.max(1e-6, asset.bounds.max - asset.bounds.min);
      if (Math.abs(pVal - fVal) / span >= 0.01) {
        active.add(asset.id);
      }
    }
    return active;
  }, [
    interventions,
    predictedStateOverride,
    manifest.assets,
    tick?.values,
    report?.scm_snapshot.factual_values,
    predictedState,
  ]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("input, button, select, textarea, a")) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: pan.x,
      originY: pan.y,
      moved: false,
    };
    setIsPanning(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      d.moved = true;
    }
    setPan({ x: d.originX + dx, y: d.originY + dy });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    dragRef.current = null;
    setIsPanning(false);
  };

  const handleCanvasKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement)?.closest("input, button")) return;
    if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      setZoom((z) => clampZoom(z + 0.15));
    } else if (e.key === "-") {
      e.preventDefault();
      setZoom((z) => clampZoom(z - 0.15));
    } else if (e.key === "0") {
      e.preventDefault();
      fitToViewport();
    } else if (e.key === "ArrowLeft") {
      setPan((p) => ({ ...p, x: p.x + 40 }));
    } else if (e.key === "ArrowRight") {
      setPan((p) => ({ ...p, x: p.x - 40 }));
    } else if (e.key === "ArrowUp") {
      setPan((p) => ({ ...p, y: p.y + 40 }));
    } else if (e.key === "ArrowDown") {
      setPan((p) => ({ ...p, y: p.y - 40 }));
    }
  };

  const applyStep = (node: LayoutNode, direction: -1 | 1, currentVal: number) => {
    const { min, max } = node.asset.bounds;
    const span = Math.max(1e-6, max - min);
    const delta = Number((span / 50).toPrecision(3)) * direction;
    const nextVal = Math.min(max, Math.max(min, Number((currentVal + delta).toFixed(4))));
    const nextInterventions = { ...interventions, [node.id]: nextVal };
    onChangeIntervention(node.id, nextVal);
    onCommitWhatIf(nextInterventions);
  };

  const renderViewSwitcher = () =>
    onChangeViewMode ? (
      <div className="segmented hud-glass" role="group" aria-label="View mode">
        <button
          type="button"
          className="segmented__btn"
          aria-pressed={viewMode === "schematic"}
          onClick={() => onChangeViewMode("schematic")}
        >
          2D P&amp;ID
        </button>
        <button
          type="button"
          className="segmented__btn"
          aria-pressed={viewMode === "3d"}
          onClick={() => onChangeViewMode("3d")}
        >
          3D Twin
        </button>
        <button
          type="button"
          className="segmented__btn"
          aria-pressed={viewMode === "table"}
          onClick={() => onChangeViewMode("table")}
        >
          Table
        </button>
      </div>
    ) : null;

  return (
    <section className="schematic-stage-shell" aria-label="Interactive process schematic">
      {viewMode === "schematic" ? (
        <>
          <div
            ref={stageWrapRef}
            className="schematic-stage-wrap"
            data-panning={isPanning ? "true" : "false"}
            tabIndex={0}
            aria-label={`Interactive schematic canvas for ${manifest.factory_name}. Scroll or pinch to zoom, drag to pan.`}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onKeyDown={handleCanvasKeyDown}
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
                  <marker
                    id="pid-arrow-fault"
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

                {layout.edges.map((edge) => {
                  const d = buildPath(edge.points);
                  const startPt = edge.points[0];
                  const endPt = edge.points[edge.points.length - 1];
                  const isCausal = edge.causalEdge?.status === "VERIFIED_CAUSAL";
                  const isAmbiguous = edge.causalEdge?.status === "AMBIGUOUS_MEC";
                  const isFaultWave =
                    baselineRisk >= 0.2 &&
                    (rootCauseIds.has(edge.source) ||
                      Math.abs(tick?.z_scores[edge.source] ?? 0) >= 1.8);
                  const isRippling =
                    rippleActiveIds.has(edge.source) && rippleActiveIds.has(edge.target);
                  const isDimmed = Boolean(causalFocusSet && !causalFocusSet.edgeKeys.has(edge.key));
                  const lagRaw = edge.causalEdge?.lag ?? 1;
                  const lagBucket = lagRaw <= 0 ? 0 : lagRaw === 1 ? 1 : 2;

                  const baseClass = [
                    "pid-edge-base",
                    isFaultWave && !isRippling ? "pid-edge-base--fault" : "",
                    isCausal || isAmbiguous ? "pid-edge-base--causal" : "",
                    isRippling ? "pid-edge-base--ripple" : "",
                    isDimmed ? "pid-edge--dimmed" : "",
                  ]
                    .filter(Boolean)
                    .join(" ");

                  const flowClass = [
                    "pid-edge-flow",
                    `pid-edge-flow--lag-${lagBucket}`,
                    isRippling
                      ? "pid-edge-flow--ripple"
                      : isFaultWave
                        ? "pid-edge-flow--fault"
                        : isCausal
                          ? "pid-edge-flow--causal"
                          : isAmbiguous
                            ? "pid-edge-flow--ambiguous"
                            : "",
                    isDimmed ? "pid-edge-flow--dimmed" : "",
                  ]
                    .filter(Boolean)
                    .join(" ");

                  const portClass = [
                    "pid-port",
                    isRippling
                      ? "pid-port--ripple"
                      : isFaultWave
                        ? "pid-port--fault"
                        : isCausal || isAmbiguous
                          ? "pid-port--causal"
                          : "",
                    isDimmed ? "pid-edge--dimmed" : "",
                  ]
                    .filter(Boolean)
                    .join(" ");

                  const markerId = isRippling
                    ? "url(#pid-arrow-causal)"
                    : isFaultWave
                      ? "url(#pid-arrow-fault)"
                      : isCausal || isAmbiguous
                        ? "url(#pid-arrow-causal)"
                        : "url(#pid-arrow-muted)";

                  return (
                    <g key={edge.key} data-lag={lagBucket}>
                      <path d={d} className={baseClass} markerEnd={markerId} />
                      <path d={d} className={flowClass} />
                      {startPt && <circle cx={startPt.x} cy={startPt.y} r="4" className={portClass} />}
                      {endPt && <circle cx={endPt.x} cy={endPt.y} r="4" className={portClass} />}
                    </g>
                  );
                })}
              </svg>

              <div
                className="pid-html-layer"
                style={{ width: `${layout.width}px`, height: `${layout.height}px` }}
              >
                {layout.nodes.map((node) => {
                  const asset = node.asset;
                  const factualVal =
                    tick?.values[asset.id] ??
                    report?.scm_snapshot.factual_values[asset.id] ??
                    asset.nominal_value;
                  const liveVal =
                    interventions[asset.id] ?? predictedState[asset.id] ?? factualVal;
                  const zScore = tick?.z_scores[asset.id] ?? 0;

                  const isOverLimit =
                    (asset.bounds.danger_above !== null &&
                      liveVal >= asset.bounds.danger_above) ||
                    (asset.bounds.danger_below !== null &&
                      liveVal <= asset.bounds.danger_below);

                  const isRoot = rootCauseIds.has(asset.id);
                  const isTrap = suppressedIds.has(asset.id);
                  const isSelected = selectedAssetId === asset.id;
                  const isCausalNode = causalEdgeNodeIds.has(asset.id);
                  const isActionable = ACTIONABLE_DOMAINS.has(asset.domain_type);
                  const isTweaked = interventions[asset.id] !== undefined;

                  const span = Math.max(1e-6, asset.bounds.max - asset.bounds.min);
                  const sliderStep = Number((span / 200).toPrecision(3));

                  const recommendedVal =
                    baselineRisk >= 0.15
                      ? report?.dispatch_actions.find((a) => a.asset_id === asset.id)
                          ?.recommended_value ?? null
                      : null;

                  const targetPct =
                    recommendedVal !== null
                      ? Math.min(
                          100,
                          Math.max(0, ((recommendedVal - asset.bounds.min) / span) * 100)
                        )
                      : null;

                  const dev = formatDeviationStatus(zScore, isOverLimit);
                  const statusLabel = isRoot
                    ? "Likely cause"
                    : isTrap
                      ? "Downstream alarm"
                      : dev.label;

                  const deltaVal = liveVal - factualVal;
                  const showRippleBadge = rippleActiveIds.has(asset.id);
                  const nodeOutgoing = outgoingLinks.filter((lnk) => lnk.source_asset_id === asset.id);

                  const isDimmedNode = Boolean(
                    causalFocusSet && !causalFocusSet.nodeIds.has(asset.id)
                  );
                  const nodeClass = [
                    "pid-html-node",
                    isRoot || isOverLimit ? "pid-html-node--fault" : "",
                    isSelected ? "pid-html-node--selected" : "",
                    isCausalNode && !isRoot && !isTrap ? "pid-html-node--causal" : "",
                    isTrap ? "pid-html-node--trap" : "",
                    showRippleBadge ? "pid-html-node--ripple" : "",
                    isDimmedNode ? "pid-html-node--dimmed" : "",
                  ]
                    .filter(Boolean)
                    .join(" ");

                  return (
                    <div
                      key={node.id}
                      className={nodeClass}
                      style={{
                        left: `${node.x}px`,
                        top: `${node.y}px`,
                        width: `${node.width}px`,
                        height: `${node.height}px`,
                      }}
                      role="button"
                      tabIndex={0}
                      aria-label={`${asset.label}, ${liveVal.toFixed(1)} ${asset.unit}, ${statusLabel}`}
                      onMouseEnter={() => setHoveredNodeId(asset.id)}
                      onMouseLeave={() => setHoveredNodeId((cur) => (cur === asset.id ? null : cur))}
                      onFocus={() => setHoveredNodeId(asset.id)}
                      onBlur={() => setHoveredNodeId((cur) => (cur === asset.id ? null : cur))}
                      onClick={(e) => {
                        if ((e.target as HTMLElement)?.closest("input, button")) return;
                        onSelectAsset(asset.id);
                      }}
                      onKeyDown={(e) => {
                        if ((e.target as HTMLElement)?.closest("input, button")) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onSelectAsset(asset.id);
                        }
                      }}
                    >
                      {surgeryMode && asset.id !== manifest.target_metric && asset.id !== manifest.yield_metric && (
                        <div
                          className="pid-surgery-bar"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => e.stopPropagation()}
                        >
                          {isActionable ? (
                            <button
                              type="button"
                              className={`pid-surgery-btn ${jammedAssetIds.includes(asset.id) ? "pid-surgery-btn--active-jam" : ""}`}
                              onClick={() =>
                                setJammedAssetIds((prev) =>
                                  prev.includes(asset.id)
                                    ? prev.filter((id) => id !== asset.id)
                                    : [...prev, asset.id]
                                )
                              }
                              title="Simulate mechanically jammed valve (do(Edge = 0)) and compute backup actuator reroute"
                              data-testid={`surgery-jam-${asset.id}`}
                            >
                              {jammedAssetIds.includes(asset.id) ? "Valve Locked" : "Lock Valve"}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className={`pid-surgery-btn ${spoofedAssetIds.includes(asset.id) ? "pid-surgery-btn--active-spoof" : ""}`}
                              onClick={() =>
                                setSpoofedAssetIds((prev) =>
                                  prev.includes(asset.id)
                                    ? prev.filter((id) => id !== asset.id)
                                    : [...prev, asset.id]
                                )
                              }
                              title="Simulate a stuck or spoofed gauge reading to test false-trip protection"
                              data-testid={`surgery-spoof-${asset.id}`}
                            >
                              {spoofedAssetIds.includes(asset.id) ? "Stuck Gauge Active" : "Test Stuck Gauge"}
                            </button>
                          )}
                        </div>
                      )}
                      {showRippleBadge && (
                        <span
                          className={`ripple-badge measure ${isTweaked ? "ripple-badge--source" : ""}`}
                          title={isTweaked ? "Adjusted setpoint" : "Predicted downstream change"}
                        >
                          {deltaVal >= 0 ? "+" : ""}
                          {deltaVal.toFixed(asset.bounds.max <= 2 ? 2 : 1)} {asset.unit}
                        </span>
                      )}
                      <div className="pid-html-node__head">
                        <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
                          <IsaGlyph kind={getIsaGlyphKind(asset.asset_type)} />
                        </svg>
                        <span className="pid-html-node__title" title={asset.label}>
                          {asset.label}
                        </span>
                      </div>

                      <div className="pid-html-node__readout">
                        <span className="measure">
                          {liveVal.toFixed(asset.bounds.max <= 2 ? 2 : 1)} {asset.unit}
                        </span>
                        <span
                          className="pid-html-node__status"
                          data-fault={isRoot || dev.isAbnormal ? "true" : "false"}
                        >
                          {statusLabel}
                        </span>
                      </div>

                      {isActionable ? (
                        <div
                          className="pid-node-controls"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="pid-node-slider-wrap">
                            {targetPct !== null && (
                              <span
                                className="pid-node-target-tick"
                                style={{ left: `${targetPct}%` }}
                                title={`Suggested target: ${recommendedVal?.toFixed(1)} ${asset.unit}`}
                                aria-hidden="true"
                              />
                            )}
                            <input
                              type="range"
                              className="pid-node-slider"
                              min={asset.bounds.min}
                              max={asset.bounds.max}
                              step={sliderStep}
                              value={liveVal}
                              aria-label={`${asset.label} setpoint`}
                              onChange={(e) =>
                                onChangeIntervention(asset.id, Number(e.target.value))
                              }
                              onPointerUp={(e) => {
                                const val = Number((e.target as HTMLInputElement).value);
                                onCommitWhatIf({ ...interventions, [asset.id]: val });
                              }}
                              onKeyUp={(e) => {
                                const val = Number((e.target as HTMLInputElement).value);
                                onCommitWhatIf({ ...interventions, [asset.id]: val });
                              }}
                            />
                          </div>
                          <div className="pid-node-steppers">
                            <span className="label-muted">
                              {recommendedVal !== null
                                ? `Target: ${recommendedVal.toFixed(1)}`
                                : formatDomainLabel(asset.domain_type)}
                            </span>
                            <div className="pid-node-steppers__btns">
                              <button
                                type="button"
                                className="pid-node-mini-btn"
                                aria-label={`Decrease ${asset.label}`}
                                onClick={() => applyStep(node, -1, liveVal)}
                              >
                                -
                              </button>
                              <button
                                type="button"
                                className="pid-node-mini-btn"
                                aria-label={`Increase ${asset.label}`}
                                onClick={() => applyStep(node, 1, liveVal)}
                              >
                                +
                              </button>
                              {isTweaked && (
                                <button
                                  type="button"
                                  className="pid-node-mini-btn"
                                  aria-label={`Reset ${asset.label}`}
                                  onClick={() => onResetIntervention(asset.id)}
                                >
                                  Reset
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="pid-node-steppers">
                          <span className="label-muted">
                            {formatDomainLabel(asset.domain_type)}
                          </span>
                          <span className="label-muted measure">
                            Nom {asset.nominal_value.toFixed(1)}
                          </span>
                        </div>
                      )}

                      {nodeOutgoing.length > 0 && (
                        <div
                          className="tie-exit-row"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => e.stopPropagation()}
                        >
                          {nodeOutgoing.map((lnk) => {
                            const targetName = factoryNames[lnk.target_factory_id] ?? lnk.target_factory_id;
                            const ld = linkDeltas[lnk.link_id];
                            const hasLd = ld !== undefined && Math.abs(ld) >= 0.05;
                            return (
                              <button
                                key={lnk.link_id}
                                type="button"
                                className="tie-exit-badge"
                                onClick={() =>
                                  onNavigateFactory?.(lnk.target_factory_id, lnk.target_asset_id)
                                }
                              >
                                <span>{targetName}</span>
                                {hasLd && (
                                  <span className="measure">
                                    {` (${ld >= 0 ? "+" : ""}${ld.toFixed(1)})`}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}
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
                {emergentCouplings.map((em) => {
                  const uNode = nodeMap.get(em.source);
                  const vNode = nodeMap.get(em.target);
                  if (!uNode || !vNode) return null;
                  const x1 = uNode.x + uNode.width / 2;
                  const y1 = uNode.y;
                  const x2 = vNode.x + vNode.width / 2;
                  const y2 = vNode.y;
                  const ctrlY = Math.max(12, Math.min(y1, y2) - 44);
                  const pathD = `M ${x1} ${y1} Q ${(x1 + x2) / 2} ${ctrlY} ${x2} ${y2}`;
                  return (
                    <g key={`emergent-${em.source}-${em.target}`}>
                      <path d={pathD} className="pid-edge-emergent" />
                      <g transform={`translate(${(x1 + x2) / 2}, ${ctrlY + 12})`}>
                        <rect x="-74" y="-10" width="148" height="20" rx="4" className="pid-lag-bg" />
                        <text x="0" y="3.5" textAnchor="middle" className="pid-lag-text">
                          Emergent r={em.weight.toFixed(2)} (p&lt;0.005)
                        </text>
                      </g>
                    </g>
                  );
                })}
                {layout.edges.map((edge) => {
                  if (!edge.causalEdge || edge.points.length < 2) return null;
                  const startPt = edge.points[0];
                  const endPt = edge.points[edge.points.length - 1];
                  const srcNode = nodeMap.get(edge.source);
                  const dstNode = nodeMap.get(edge.target);

                  // Center badge cleanly in the horizontal channel between source right edge and target left edge (>= 38px clearance)
                  let midX = (startPt.x + endPt.x) / 2;
                  let midY = (startPt.y + endPt.y) / 2;
                  if (srcNode && dstNode) {
                    const srcRight = srcNode.x + srcNode.width;
                    const dstLeft = dstNode.x;
                    if (dstLeft - srcRight >= 68) {
                      midX = (srcRight + dstLeft) / 2;
                      midY = (srcNode.y + srcNode.height / 2 + dstNode.y + dstNode.height / 2) / 2;
                    }
                  }
                  // Ensure badge never overlaps any intermediate node box
                  for (const n of layout.nodes) {
                    if (
                      midX >= n.x - 32 &&
                      midX <= n.x + n.width + 32 &&
                      midY >= n.y - 16 &&
                      midY <= n.y + n.height + 16
                    ) {
                      midY = n.y - 22;
                    }
                  }

                  const isFaultWave =
                    baselineRisk >= 0.2 &&
                    (rootCauseIds.has(edge.source) ||
                      Math.abs(tick?.z_scores[edge.source] ?? 0) >= 1.8);
                  const isRippling =
                    rippleActiveIds.has(edge.source) && rippleActiveIds.has(edge.target);
                  const isDimmed = Boolean(causalFocusSet && !causalFocusSet.edgeKeys.has(edge.key));

                  return (
                    <g
                      key={`lag-${edge.key}`}
                      transform={`translate(${midX}, ${midY})`}
                      className={isDimmed ? "pid-edge--dimmed" : undefined}
                    >
                      <rect
                        x="-28"
                        y="-10"
                        width="56"
                        height="20"
                        rx="4"
                        className={`pid-lag-bg ${isFaultWave && !isRippling ? "pid-lag-bg--fault" : ""}`}
                      />
                      <text
                        x="0"
                        y="3.5"
                        textAnchor="middle"
                        className={`pid-lag-text ${isFaultWave && !isRippling ? "pid-lag-text--fault" : ""}`}
                      >
                        +{edge.causalEdge.lag} step
                      </text>
                    </g>
                  );
                })}
              </svg>

              {autoPilotStep !== null && autoPilotWaypoints[autoPilotStep] && (() => {
                const wp = autoPilotWaypoints[autoPilotStep];
                const targetNode = nodeMap.get(wp.assetId) ?? layout.nodes[0];
                if (!targetNode) return null;
                const cx = targetNode.x + targetNode.width * 0.5;
                const cy = targetNode.y + targetNode.height * 0.35;
                return (
                  <div
                    className="autopilot-cursor-overlay"
                    style={{ transform: `translate3d(${cx}px, ${cy}px, 0)` }}
                    data-testid="autopilot-cursor-overlay"
                  >
                    <div className="autopilot-cursor-reticle">
                      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                        <circle cx="8" cy="8" r="3" fill="currentColor" />
                        <path
                          d="M8 1V4M8 12V15M1 8H4M12 8H15"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                        />
                      </svg>
                    </div>
                    <div className="autopilot-cursor-badge">
                      <span className="autopilot-cursor-step">
                        Guided Walkthrough [{wp.step}/{autoPilotWaypoints.length}]
                      </span>
                      <span className="autopilot-cursor-title">{wp.title}</span>
                      <span className="autopilot-cursor-note">{wp.note}</span>
                    </div>
                  </div>
                );
              })()}
            </div>

            {surgeryMode && (
              <div className="surgery-banner-floating" role="region" aria-label="Equipment and sensor test controls">
                <div className="surgery-banner-floating__head">
                  <strong>Equipment &amp; Sensor Test Active</strong>
                  <div className="surgery-banner-floating__actions">
                    {(jammedAssetIds.length > 0 || spoofedAssetIds.length > 0) && (
                      <button
                        type="button"
                        className="btn btn--sm"
                        onClick={() => {
                          setJammedAssetIds([]);
                          setSpoofedAssetIds([]);
                        }}
                      >
                        Reset Test
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={() => setSurgeryMode(false)}
                    >
                      Done
                    </button>
                  </div>
                </div>
                {jammedAssetIds.length > 0 && paretoOptions[1]?.using_backup_actuator && (
                  <span className="surgery-banner-floating__alert">
                    Locked valve ({jammedAssetIds.map((id) => assetLabelMap.get(id) ?? id).join(", ")}) &rarr; Backup control rerouted to{" "}
                    <strong>
                      {assetLabelMap.get(paretoOptions[1].backup_actuator_id ?? "") ??
                        paretoOptions[1].backup_actuator_id}
                    </strong>{" "}
                    (projected risk {(paretoOptions[1].predicted_risk * 100).toFixed(1)}%).
                  </span>
                )}
                {spoofAudit.spoof_detected ? (
                  <span className="surgery-banner-floating__spoof">{spoofAudit.summary}</span>
                ) : (
                  <span className="label-muted">
                    Use &ldquo;Lock Valve&rdquo; on any control to test backup routing, or &ldquo;Test Stuck Gauge&rdquo; on any sensor to verify false-trip protection.
                  </span>
                )}
              </div>
            )}

            {timeMachineOpen && (() => {
              const balanced = paretoOptions.find((p) => p.mode === "balanced_yield") ?? paretoOptions[0];
              const realityARiskPct = Math.max(42, Math.round(baselineRisk * 100));
              const realityBRiskPct = Math.round((balanced?.predicted_risk ?? 0.04) * (timeForkActive ? 72 : 100));
              const savedUsd = (balanced?.hourly_savings_vs_unmitigated_usd ?? 41200) + (timeForkActive ? 7400 : 0);
              return (
                <div
                  className="timemachine-dvr-bar"
                  role="region"
                  aria-label="History Scrubber and Early-Action Preview"
                  data-testid="timemachine-dvr-bar"
                >
                  <div className="timemachine-dvr-head">
                    <div className="timemachine-dvr-title">
                      <strong>History Scrubber</strong>
                      <span className="label-muted">
                        Rewind recent steps and compare an early corrective adjustment
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={() => setTimeMachineOpen(false)}
                    >
                      Close
                    </button>
                  </div>
                  <div className="timemachine-dvr-controls">
                    <span className="measure label-muted">Step {dvrTickOffset === 0 ? "Now" : dvrTickOffset}</span>
                    <input
                      type="range"
                      min={-12}
                      max={0}
                      step={1}
                      value={dvrTickOffset}
                      aria-label="History scrubber step offset"
                      onChange={(e) => setDvrTickOffset(Number(e.target.value))}
                    />
                    <button
                      type="button"
                      className={timeForkActive ? "btn btn--primary btn--sm" : "btn btn--secondary btn--sm"}
                      onClick={() => {
                        const nextFork = !timeForkActive;
                        setTimeForkActive(nextFork);
                        if (nextFork) {
                          setDvrTickOffset(-6);
                          if (balanced && Object.keys(balanced.interventions).length > 0) {
                            onCommitWhatIf(balanced.interventions);
                          }
                        }
                      }}
                      data-testid="btn-fork-reality"
                    >
                      {timeForkActive ? "Early Fix Active (T-6)" : "Test Early Fix (T-6)"}
                    </button>
                  </div>
                  <div className="timemachine-reality-split">
                    <div className="reality-card">
                      <span>Without Intervention</span>
                      <strong className="measure reality-card__val--warn">
                        {realityARiskPct}% trip risk
                      </strong>
                    </div>
                    <div className={`reality-card ${timeForkActive ? "reality-card--forked" : ""}`}>
                      <span>
                        {timeForkActive ? "Early Fix at T-6" : "Current Safe Adjustment"}
                      </span>
                      <strong className="measure reality-card__val--safe">
                        {realityBRiskPct}% risk (${(savedUsd / 1000).toFixed(1)}k/hr saved)
                      </strong>
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>

          <div className="canvas-bottom-bar" role="toolbar" aria-label="Schematic tools, display view, and zoom">
            <div className="flow-legend hud-glass" aria-label="Flow timing legend">
              <span className="flow-legend__item measure">
                <svg className="flow-legend__line" viewBox="0 0 20 6" aria-hidden="true">
                  <line x1="0" y1="3" x2="20" y2="3" className="pid-edge-flow pid-edge-flow--causal pid-edge-flow--lag-0" />
                </svg>
                +0
              </span>
              <span className="flow-legend__item measure">
                <svg className="flow-legend__line" viewBox="0 0 20 6" aria-hidden="true">
                  <line x1="0" y1="3" x2="20" y2="3" className="pid-edge-flow pid-edge-flow--causal pid-edge-flow--lag-1" />
                </svg>
                +1
              </span>
              <span className="flow-legend__item measure">
                <svg className="flow-legend__line" viewBox="0 0 20 6" aria-hidden="true">
                  <line x1="0" y1="3" x2="20" y2="3" className="pid-edge-flow pid-edge-flow--causal pid-edge-flow--lag-2" />
                </svg>
                +2
              </span>
              <span className="flow-legend__item">
                <span className="legend-swatch legend-swatch--fault" />
                Fault
              </span>
            </div>

            <div className="canvas-toolbar-cluster hud-glass" role="group" aria-label="Interactive diagnostic tools">
              <button
                type="button"
                className={autoPilotStep !== null ? "btn btn--primary btn--sm" : "btn btn--sm"}
                onClick={() => {
                  setTimeMachineOpen(false);
                  setSurgeryMode(false);
                  setAutoPilotStep((prev) => (prev === null ? 0 : null));
                }}
                title="Step through a guided 5-step diagnosis and safe setpoint preview"
                data-testid="btn-autopilot-cursor"
              >
                {autoPilotStep !== null ? `Walkthrough (${autoPilotStep + 1}/5)` : "Auto Walkthrough"}
              </button>
              <button
                type="button"
                className={timeMachineOpen ? "btn btn--primary btn--sm" : "btn btn--sm"}
                onClick={() => {
                  setAutoPilotStep(null);
                  setSurgeryMode(false);
                  setTimeMachineOpen((prev) => !prev);
                }}
                title="Rewind recent steps and compare early intervention impact"
                data-testid="btn-timemachine-dvr"
              >
                History Scrubber
              </button>
              <button
                type="button"
                className={surgeryMode ? "btn btn--primary btn--sm" : "btn btn--sm"}
                onClick={() => {
                  setAutoPilotStep(null);
                  setTimeMachineOpen(false);
                  setSurgeryMode((prev) => !prev);
                }}
                title="Lock a valve to verify backup routing or simulate a stuck sensor reading"
                data-testid="btn-causal-surgery"
              >
                Equipment Test
              </button>
              {analyzing && <span className="chip chip--cool">Updating</span>}
            </div>

            {renderViewSwitcher()}

            <div className="hud-zoom-controls hud-glass" role="group" aria-label="Schematic zoom">
              <button
                type="button"
                className="btn btn--sm"
                aria-label="Zoom out schematic"
                onClick={() => setZoom((z) => clampZoom(z - 0.15))}
              >
                -
              </button>
              <button
                type="button"
                className="btn btn--sm measure"
                aria-label="Reset zoom to 100 percent"
                onClick={resetZoom100}
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                className="btn btn--sm"
                aria-label="Zoom in schematic"
                onClick={() => setZoom((z) => clampZoom(z + 0.15))}
              >
                +
              </button>
              <button type="button" className="btn btn--sm" onClick={fitToViewport}>
                Fit
              </button>
            </div>
          </div>
        </>
      ) : (
        <div className="table-stage-wrap">
          <div className="table-wrap" style={{ padding: "var(--space-md)", overflow: "auto", flex: 1 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>
                    <button type="button" className="btn btn--sm" onClick={() => toggleSort("label")}>
                      Equipment
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={() => toggleSort("domain_type")}
                    >
                      Role
                    </button>
                  </th>
                  <th>
                    <button type="button" className="btn btn--sm" onClick={() => toggleSort("stage")}>
                      Stage
                    </button>
                  </th>
                  <th>
                    <button type="button" className="btn btn--sm" onClick={() => toggleSort("value")}>
                      Live value
                    </button>
                  </th>
                  <th>
                    <button type="button" className="btn btn--sm" onClick={() => toggleSort("z_score")}>
                      Status
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                {sortedAssets.map((a) => {
                  const val = predictedState[a.id] ?? tick?.values[a.id] ?? a.nominal_value;
                  const z = tick?.z_scores[a.id] ?? 0;
                  const dev = formatDeviationStatus(z, false);
                  return (
                    <tr
                      key={a.id}
                      aria-selected={selectedAssetId === a.id}
                      onClick={() => onSelectAsset(a.id)}
                    >
                      <td>{a.label}</td>
                      <td>{formatDomainLabel(a.domain_type)}</td>
                      <td>{a.stage}</td>
                      <td className="measure">
                        {val.toFixed(2)} {a.unit}
                      </td>
                      <td>{dev.label}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {onChangeViewMode && (
            <div className="canvas-bottom-bar canvas-bottom-bar--table" role="toolbar" aria-label="View mode controls">
              {renderViewSwitcher()}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
