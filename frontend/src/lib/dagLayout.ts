import dagre from "dagre";
import type { AssetSpec, CausalEdge, FactoryManifest } from "../api/types";

export type IsaGlyphKind = "controller" | "valve" | "pump" | "vessel" | "gauge" | "kpi";

export interface LayoutNode {
  id: string;
  asset: AssetSpec;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutEdge {
  key: string;
  source: string;
  target: string;
  points: Array<{ x: number; y: number }>;
  causalEdge: CausalEdge | null;
}

export interface PidLayoutResult {
  width: number;
  height: number;
  nodes: LayoutNode[];
  edges: LayoutEdge[];
}

export const NODE_WIDTH = 224;
export const NODE_HEIGHT = 112;

export function getIsaGlyphKind(assetType: string): IsaGlyphKind {
  switch (assetType) {
    case "plc_controller":
    case "feed_drive":
      return "controller";
    case "pipe_flow":
    case "valve":
      return "valve";
    case "pump":
      return "pump";
    case "manifold":
    case "reactor":
      return "vessel";
    case "risk_monitor":
    case "yield_meter":
      return "kpi";
    case "gauge":
    case "sensor":
    default:
      return "gauge";
  }
}

export function resolveDefaultFaultTick(factoryId: string, totalTicks: number): number {
  if (totalTicks <= 1) return 0;
  if (factoryId === "multistage_line" || factoryId === "apex_utilities" || factoryId === "apex_chemical") {
    return Math.min(totalTicks - 1, 350);
  }
  if (factoryId === "skab_water_loop") return Math.min(totalTicks - 1, 650);
  return Math.min(totalTicks - 1, Math.floor(totalTicks * 0.75));
}

export function computePidLayout(
  manifest: FactoryManifest,
  causalEdges: CausalEdge[]
): PidLayoutResult {
  const g = new dagre.graphlib.Graph();
  g.setGraph({
    rankdir: "LR",
    nodesep: 44,
    ranksep: 140,
    marginx: 24,
    marginy: 24,
  });
  g.setDefaultEdgeLabel(() => ({}));

  const assetMap = new Map<string, AssetSpec>();
  for (const asset of manifest.assets) {
    assetMap.set(asset.id, asset);
    g.setNode(asset.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
  }

  const edgeMeta = new Map<string, CausalEdge | null>();
  for (const [src, dst] of manifest.pipes) {
    if (assetMap.has(src) && assetMap.has(dst)) {
      edgeMeta.set(`${src}->${dst}`, null);
    }
  }
  for (const edge of causalEdges) {
    if (assetMap.has(edge.source) && assetMap.has(edge.target)) {
      edgeMeta.set(`${edge.source}->${edge.target}`, edge);
    }
  }

  for (const key of edgeMeta.keys()) {
    const [src, dst] = key.split("->");
    g.setEdge(src, dst);
  }

  dagre.layout(g);

  const nodes: LayoutNode[] = manifest.assets.map((asset) => {
    const pos = g.node(asset.id);
    return {
      id: asset.id,
      asset,
      x: pos ? pos.x - NODE_WIDTH / 2 : 28,
      y: pos ? pos.y - NODE_HEIGHT / 2 : 28,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
    };
  });

  const edges: LayoutEdge[] = [];
  for (const [key, causalEdge] of edgeMeta.entries()) {
    const [source, target] = key.split("->");
    const laid = g.edge(source, target);
    edges.push({
      key,
      source,
      target,
      points: laid?.points ?? [],
      causalEdge,
    });
  }

  const graphInfo = g.graph();
  const width = Math.max(640, (graphInfo?.width ?? 640) + 28);
  const height = Math.max(320, (graphInfo?.height ?? 320) + 28);

  return { width, height, nodes, edges };
}
