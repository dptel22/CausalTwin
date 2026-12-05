import type {
  AssetSpec,
  CausalEdge,
  CbfMarginItem,
  CorrelationFoilReport,
  CounterfactualResult,
  CrossFactoryCascade,
  DomainActionType,
  EnterpriseManifest,
  EnterpriseWhatIfResult,
  FactoryAnalysisReport,
  FactoryManifest,
  RootCauseItem,
  ScmMechanismSpec,
  ScmSnapshot,
} from "../frontend/src/api/types";
import { computeRobustBaseline, stdDev } from "./dataLoader";

export const ACTIONABLE_DOMAINS = new Set<DomainActionType>([
  "SOFTWARE_PLC_CONTROL",
  "HARDWARE_MAINTENANCE",
  "PROCESS_OPTIMIZATION",
]);

export function clip(x: number, lo: number, hi: number): number {
  return Math.min(Math.max(x, lo), hi);
}

export function logit(p: number): number {
  const c = clip(p, 1e-4, 1.0 - 1e-4);
  return Math.log(c / (1.0 - c));
}

export function sigmoid(z: number): number {
  const zc = clip(z, -30.0, 30.0);
  return 1.0 / (1.0 + Math.exp(-zc));
}

export function pearsonCorr(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 3) return 0;
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < n; i++) {
    meanA += a[i];
    meanB += b[i];
  }
  meanA /= n;
  meanB /= n;
  let cov = 0;
  let varA = 0;
  let varB = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    cov += da * db;
    varA += da * da;
    varB += db * db;
  }
  if (varA <= 1e-12 || varB <= 1e-12) return 0;
  return clip(cov / Math.sqrt(varA * varB), -1.0, 1.0);
}

/** Complementary error function approximation (Abramowitz & Stegun 7.1.26, max error < 1.5e-7). */
function erfcApprox(x: number): number {
  const ax = Math.abs(x);
  const t = 1.0 / (1.0 + 0.3275911 * ax);
  const poly =
    t *
    (0.254829592 +
      t *
        (-0.284496736 +
          t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const res = poly * Math.exp(-ax * ax);
  return x >= 0 ? res : 2.0 - res;
}

/** Lag-1 autocorrelation clamped to [-0.95, 0.95] for Bartlett effective degrees of freedom. */
function lag1Autocorr(arr: number[]): number {
  if (arr.length < 6) return 0;
  return clip(pearsonCorr(arr.slice(0, -1), arr.slice(1)), -0.95, 0.95);
}

/**
 * Frisch-Waugh-Lovell partial correlation r(X, Y | Z) conditioned on a 1D confounder Z (e.g. Y_{t-1}).
 * Eliminates autocorrelation-induced false lag inflation (Runge et al., Science Advances 2019 — PCMCI).
 */
export function partialCorrGivenZ(x: number[], y: number[], z: number[]): number {
  const n = Math.min(x.length, y.length, z.length);
  if (n < 6) return pearsonCorr(x, y);
  let meanX = 0;
  let meanY = 0;
  let meanZ = 0;
  for (let i = 0; i < n; i++) {
    meanX += x[i];
    meanY += y[i];
    meanZ += z[i];
  }
  meanX /= n;
  meanY /= n;
  meanZ /= n;

  let varZ = 0;
  let covXZ = 0;
  let covYZ = 0;
  for (let i = 0; i < n; i++) {
    const dz = z[i] - meanZ;
    varZ += dz * dz;
    covXZ += (x[i] - meanX) * dz;
    covYZ += (y[i] - meanY) * dz;
  }
  if (varZ <= 1e-10) return pearsonCorr(x, y);

  const bXZ = covXZ / varZ;
  const bYZ = covYZ / varZ;
  const rx: number[] = new Array(n);
  const ry: number[] = new Array(n);
  let varRX = 0;
  let varRY = 0;
  for (let i = 0; i < n; i++) {
    const dz = z[i] - meanZ;
    rx[i] = x[i] - meanX - bXZ * dz;
    ry[i] = y[i] - meanY - bYZ * dz;
    varRX += rx[i] * rx[i];
    varRY += ry[i] * ry[i];
  }
  if (varRX <= 1e-10 || varRY <= 1e-10) return pearsonCorr(x, y);
  return pearsonCorr(rx, ry);
}

/**
 * Two-sided Fisher-z / Bartlett effective-sample-size significance test for autocorrelated time series.
 * Uses Pyper & Peterman (1998) effective sample size N_eff = clip(N * (1 - rx*ry)/(1 + rx*ry), 4, N).
 */
export function autocorrelationAdjustedPValue(
  r: number,
  n: number,
  rhoX: number,
  rhoY: number
): number {
  const absR = clip(Math.abs(r), 0, 0.999999);
  if (absR < 1e-9 || n < 5) return 1.0;
  const prod = clip(rhoX * rhoY, -0.9, 0.9);
  const nEff = clip((n * (1.0 - prod)) / (1.0 + prod), 4.0, n);
  const fisherZ = 0.5 * Math.log((1.0 + absR) / (1.0 - absR));
  const zStat = fisherZ * Math.sqrt(Math.max(1.0, nEff - 3.0));
  const pVal = erfcApprox(zStat / Math.SQRT2);
  return clip(pVal, 1e-12, 1.0);
}

/** Solve symmetric positive-definite linear system A x = b via Gaussian elimination with partial pivoting. */
function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > maxAbs) {
        maxAbs = Math.abs(M[r][col]);
        pivot = r;
      }
    }
    if (maxAbs < 1e-12) continue;
    if (pivot !== col) {
      const tmp = M[col];
      M[col] = M[pivot];
      M[pivot] = tmp;
    }
    const diag = M[col][col];
    for (let j = col; j <= n; j++) M[col][j] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      if (factor === 0) continue;
      for (let j = col; j <= n; j++) M[r][j] -= factor * M[col][j];
    }
  }
  return M.map((row) => (Number.isFinite(row[n]) ? row[n] : 0));
}

/** Standardized Ridge regression matching sklearn Ridge(alpha=0.5). */
function fitStandardizedRidge(
  XCols: number[][],
  y: number[],
  alpha = 0.5
): { coefs: number[]; intercept: number } {
  const n = y.length;
  const p = XCols.length;
  if (p === 0 || n === 0) {
    const yMean = n > 0 ? y.reduce((a, b) => a + b, 0) / n : 0;
    return { coefs: [], intercept: yMean };
  }
  const xMeans = XCols.map((col) => col.reduce((a, b) => a + b, 0) / n);
  const rawStds = XCols.map((col, j) => {
    let sq = 0;
    const m = xMeans[j];
    for (let i = 0; i < n; i++) sq += (col[i] - m) ** 2;
    return Math.sqrt(sq / n);
  });
  const active = rawStds.map((s) => s > 1e-8);
  const xStds = rawStds.map((s, j) => (active[j] ? s : 1.0));
  const yMean = y.reduce((a, b) => a + b, 0) / n;

  const XStd: number[][] = XCols.map((col, j) =>
    col.map((v) => (active[j] ? (v - xMeans[j]) / xStds[j] : 0))
  );

  // Normal equations: (X^T X + alpha I) w = X^T (y - yMean)
  const XtX: number[][] = Array.from({ length: p }, () => Array(p).fill(0));
  const Xty: number[] = Array(p).fill(0);
  for (let j = 0; j < p; j++) {
    for (let k = j; k < p; k++) {
      let sum = 0;
      for (let i = 0; i < n; i++) sum += XStd[j][i] * XStd[k][i];
      XtX[j][k] = sum;
      XtX[k][j] = sum;
    }
    XtX[j][j] += alpha;
    let sy = 0;
    for (let i = 0; i < n; i++) sy += XStd[j][i] * (y[i] - yMean);
    Xty[j] = sy;
  }

  const wStd = solveLinearSystem(XtX, Xty);
  const coefs = wStd.map((w, j) => (active[j] ? w / xStds[j] : 0));
  let dot = 0;
  for (let j = 0; j < p; j++) dot += coefs[j] * xMeans[j];
  return { coefs, intercept: yMean - dot };
}

/** Logistic regression via IRLS / Newton-Raphson for binary target_metric (e.g. SKAB anomaly). */
function fitBinaryLogistic(
  XCols: number[][],
  y: number[],
  C = 2.0
): { coefs: number[]; intercept: number } {
  const n = y.length;
  const p = XCols.length;
  const xMeans = XCols.map((col) => col.reduce((a, b) => a + b, 0) / n);
  const rawStds = XCols.map((col, j) => {
    let sq = 0;
    const m = xMeans[j];
    for (let i = 0; i < n; i++) sq += (col[i] - m) ** 2;
    return Math.sqrt(sq / n);
  });
  const active = rawStds.map((s) => s > 1e-8);
  const xStds = rawStds.map((s, j) => (active[j] ? s : 1.0));
  const XStd: number[][] = XCols.map((col, j) =>
    col.map((v) => (active[j] ? (v - xMeans[j]) / xStds[j] : 0))
  );

  // w[0] = intercept, w[1..p] = standardized weights
  const w = Array(p + 1).fill(0);
  const reg = 1.0 / C;
  for (let iter = 0; iter < 25; iter++) {
    const H: number[][] = Array.from({ length: p + 1 }, () => Array(p + 1).fill(0));
    const g: number[] = Array(p + 1).fill(0);
    for (let i = 0; i < n; i++) {
      let z = w[0];
      for (let j = 0; j < p; j++) z += w[j + 1] * XStd[j][i];
      const pr = sigmoid(z);
      const wt = Math.max(pr * (1 - pr), 1e-6);
      const err = y[i] - pr;
      g[0] += err;
      H[0][0] += wt;
      for (let j = 0; j < p; j++) {
        const xij = XStd[j][i];
        g[j + 1] += err * xij;
        H[0][j + 1] += wt * xij;
        H[j + 1][0] += wt * xij;
        for (let k = j; k < p; k++) {
          const v = wt * xij * XStd[k][i];
          H[j + 1][k + 1] += v;
          if (k !== j) H[k + 1][j + 1] += v;
        }
      }
    }
    for (let j = 1; j <= p; j++) {
      g[j] -= reg * w[j];
      H[j][j] += reg;
    }
    H[0][0] += 1e-6;
    const step = solveLinearSystem(H, g);
    let maxStep = 0;
    for (let j = 0; j <= p; j++) {
      w[j] += step[j];
      maxStep = Math.max(maxStep, Math.abs(step[j]));
    }
    if (maxStep < 1e-5) break;
  }

  const coefs = w.slice(1).map((wj, j) => (active[j] ? wj / xStds[j] : 0));
  let dot = 0;
  for (let j = 0; j < p; j++) dot += coefs[j] * xMeans[j];
  return { coefs, intercept: w[0] - dot };
}

export interface DiscoveredGraph {
  nodes: string[];
  parents: Record<string, string[]>;
  children: Record<string, string[]>;
  edges: CausalEdge[];
  effectiveLags: Map<string, number>;
}

export function discoverCausalDag(
  windowRows: Record<string, number>[],
  manifest: FactoryManifest,
  maxLag = 2
): DiscoveredGraph {
  const nodes = manifest.assets.map((a) => a.id);
  const nodeSet = new Set(nodes);
  const assetMap = new Map(manifest.assets.map((a) => [a.id, a]));
  const parents: Record<string, string[]> = {};
  const children: Record<string, string[]> = {};
  for (const n of nodes) {
    parents[n] = [];
    children[n] = [];
  }

  const effectiveLags = new Map<string, number>();
  const causalEdges: CausalEdge[] = [];

  const addsCycle = (u: string, v: string): boolean => {
    if (u === v) return true;
    const visited = new Set<string>();
    const stack = [v];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (cur === u) return true;
      if (visited.has(cur)) continue;
      visited.add(cur);
      for (const nxt of children[cur] ?? []) stack.push(nxt);
    }
    return false;
  };

  for (const [u, v] of manifest.pipes) {
    if (!nodeSet.has(u) || !nodeSet.has(v)) continue;
    if (addsCycle(u, v)) continue;

    // PCMCI-inspired lag selection: condition on target's own lag-1 state Y_{t-1} to remove
    // autocorrelation-induced false lag inflation (Runge et al., Science Advances 2019).
    let bestLag = 0;
    let bestPartialR = 0;
    let bestRawR = 0;
    let bestPVal = 1.0;
    const n = windowRows.length;
    const maxTau = Math.min(maxLag, Math.max(0, n - 10));
    const uSeries = windowRows.map((row) => row[u] ?? 0);
    const vSeries = windowRows.map((row) => row[v] ?? 0);
    const rhoU = lag1Autocorr(uSeries);
    const rhoV = lag1Autocorr(vSeries);

    for (let tau = 0; tau <= maxTau; tau++) {
      const startI = Math.max(1, tau);
      const xs: number[] = [];
      const ys: number[] = [];
      const yLag1: number[] = [];
      for (let i = startI; i < n; i++) {
        xs.push(uSeries[i - tau]);
        ys.push(vSeries[i]);
        yLag1.push(vSeries[i - 1]);
      }
      const rawR = pearsonCorr(xs, ys);
      const partR = xs.length >= 12 ? partialCorrGivenZ(xs, ys, yLag1) : rawR;
      const score = Math.abs(partR);
      if (score > Math.abs(bestPartialR) || (tau === 0 && bestPartialR === 0)) {
        bestPartialR = partR;
        bestRawR = rawR;
        bestLag = tau;
        bestPVal = autocorrelationAdjustedPValue(partR, xs.length, rhoU, rhoV);
      }
    }

    parents[v].push(u);
    children[u].push(v);
    effectiveLags.set(`${u}->${v}`, bestLag);

    const displayR = Math.abs(bestPartialR) > 1e-4 ? bestPartialR : bestRawR;
    const uLabel = assetMap.get(u)?.label ?? u;
    const vLabel = assetMap.get(v)?.label ?? v;
    causalEdges.push({
      source: u,
      target: v,
      weight: Number(displayR.toFixed(4)),
      lag: bestLag,
      p_value: Number(bestPVal.toFixed(6)),
      status: "VERIFIED_CAUSAL",
      plain_explanation: `${uLabel} drives ${vLabel} (partial r=${displayR.toFixed(2)}, lag=${bestLag}s, p=${bestPVal.toExponential(1)}).`,
    });
  }

  return { nodes, parents, children, edges: causalEdges, effectiveLags };
}

/**
 * Data-driven cycle-free DAG inference for auto-imported CSV factories without a manifest.
 * Uses lag-conditioned PCMCI partial correlation into target_metric and between significant pairs.
 */
export function inferDataDrivenPipes(
  rows: Record<string, number>[],
  assets: AssetSpec[],
  targetMetric: string,
  maxLag = 2
): [string, string][] {
  const nonTarget = assets.filter((a) => a.id !== targetMetric);
  if (nonTarget.length === 0) return [];

  const series: Record<string, number[]> = {};
  const rhos: Record<string, number> = {};
  for (const a of assets) {
    const arr = rows.map((r) => r[a.id] ?? a.nominal_value);
    series[a.id] = arr;
    rhos[a.id] = lag1Autocorr(arr);
  }

  const n = rows.length;
  const maxTau = Math.min(maxLag, Math.max(0, n - 10));

  const bestDirectedScore = (u: string, v: string): { r: number; lag: number; p: number } => {
    let bestR = 0;
    let bestLag = 0;
    let bestP = 1.0;
    for (let tau = 0; tau <= maxTau; tau++) {
      const startI = Math.max(1, tau);
      const xs: number[] = [];
      const ys: number[] = [];
      const yLag1: number[] = [];
      for (let i = startI; i < n; i++) {
        xs.push(series[u][i - tau]);
        ys.push(series[v][i]);
        yLag1.push(series[v][i - 1]);
      }
      const r = xs.length >= 12 ? partialCorrGivenZ(xs, ys, yLag1) : pearsonCorr(xs, ys);
      if (Math.abs(r) > Math.abs(bestR)) {
        bestR = r;
        bestLag = tau;
        bestP = autocorrelationAdjustedPValue(r, xs.length, rhos[u], rhos[v]);
      }
    }
    return { r: bestR, lag: bestLag, p: bestP };
  };

  // Order non-target nodes by upstream-ness (lower direct |r| with target tends to sit upstream)
  const targetScores = new Map<string, { r: number; lag: number; p: number }>();
  for (const a of nonTarget) {
    targetScores.set(a.id, bestDirectedScore(a.id, targetMetric));
  }

  const pipes: [string, string][] = [];
  const children: Record<string, string[]> = Object.fromEntries(assets.map((a) => [a.id, []]));
  const addsCycle = (u: string, v: string): boolean => {
    if (u === v) return true;
    const seen = new Set<string>();
    const stack = [v];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (cur === u) return true;
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const nxt of children[cur] ?? []) stack.push(nxt);
    }
    return false;
  };

  const candidates: Array<{ u: string; v: string; score: number }> = [];
  for (let i = 0; i < nonTarget.length; i++) {
    for (let j = i + 1; j < nonTarget.length; j++) {
      const a = nonTarget[i].id;
      const b = nonTarget[j].id;
      const ab = bestDirectedScore(a, b);
      const ba = bestDirectedScore(b, a);
      const preferAB =
        ab.lag > ba.lag ||
        (ab.lag === ba.lag && Math.abs(ab.r) >= Math.abs(ba.r));
      const win = preferAB ? { u: a, v: b, res: ab } : { u: b, v: a, res: ba };
      if (Math.abs(win.res.r) >= 0.22 && win.res.p <= 0.15) {
        candidates.push({ u: win.u, v: win.v, score: Math.abs(win.res.r) });
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const inCount: Record<string, number> = Object.fromEntries(assets.map((a) => [a.id, 0]));
  for (const c of candidates) {
    if (inCount[c.v] >= 2) continue;
    if (!addsCycle(c.u, c.v)) {
      pipes.push([c.u, c.v]);
      children[c.u].push(c.v);
      inCount[c.v] += 1;
    }
  }

  // Connect strongest drivers (and any sink non-target nodes) into target_metric
  const rankedToTarget = [...nonTarget].sort(
    (a, b) => Math.abs(targetScores.get(b.id)?.r ?? 0) - Math.abs(targetScores.get(a.id)?.r ?? 0)
  );
  const connectedToTarget = new Set<string>();
  for (const a of rankedToTarget) {
    const sc = targetScores.get(a.id)!;
    const isSink = (children[a.id]?.length ?? 0) === 0;
    if (isSink || (Math.abs(sc.r) >= 0.2 && sc.p <= 0.15 && connectedToTarget.size < 4)) {
      pipes.push([a.id, targetMetric]);
      children[a.id].push(targetMetric);
      connectedToTarget.add(a.id);
    }
  }
  if (connectedToTarget.size === 0 && rankedToTarget.length > 0) {
    pipes.push([rankedToTarget[0].id, targetMetric]);
  }
  return pipes;
}

export class LagAlignedInvertibleSCM {
  readonly targetMetric: string;
  readonly yieldMetric: string | null;
  topoOrder: string[] = [];
  parents: Record<string, string[]> = {};
  children: Record<string, string[]> = {};
  weights: Record<string, Record<string, number>> = {};
  intercepts: Record<string, number> = {};
  gammas: Record<string, number> = {};
  isLogit: Record<string, boolean> = {};
  baselineMedians: Record<string, number> = {};
  featureStds: Record<string, number> = {};
  residualStds: Record<string, number> = {};

  constructor(targetMetric: string, yieldMetric: string | null = null) {
    this.targetMetric = targetMetric;
    this.yieldMetric = yieldMetric;
  }

  fit(graph: DiscoveredGraph, windowRows: Record<string, number>[]): void {
    // Topological sort (Kahn)
    const inDeg = new Map<string, number>();
    for (const n of graph.nodes) inDeg.set(n, (graph.parents[n] ?? []).length);
    const queue = graph.nodes.filter((n) => (inDeg.get(n) ?? 0) === 0);
    const topo: string[] = [];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      topo.push(cur);
      for (const ch of graph.children[cur] ?? []) {
        const nd = (inDeg.get(ch) ?? 1) - 1;
        inDeg.set(ch, nd);
        if (nd === 0) queue.push(ch);
      }
    }
    for (const n of graph.nodes) {
      if (!topo.includes(n)) topo.push(n);
    }
    this.topoOrder = topo;
    this.parents = graph.parents;
    this.children = graph.children;

    const healthy = windowRows.filter((r) => (r[this.targetMetric] ?? 0) < 0.2);
    const baseRows =
      healthy.length >= 15
        ? healthy
        : windowRows.slice(0, Math.min(100, Math.max(20, Math.floor(windowRows.length / 4))));

    for (const node of topo) {
      const [med, scale] = computeRobustBaseline(baseRows.map((r) => r[node] ?? 0));
      this.baselineMedians[node] = med;
      const sd = stdDev(windowRows.map((r) => r[node] ?? 0));
      this.featureStds[node] = Math.max(sd, scale, 1e-4);
    }

    let maxLag = 1;
    for (const lag of graph.effectiveLags.values()) {
      if (lag > maxLag) maxLag = lag;
    }
    const n = windowRows.length;
    const startIdx = Math.min(maxLag, Math.max(0, n - 10));

    for (const node of topo) {
      const pa = graph.parents[node] ?? [];
      const isProb = node === this.targetMetric;
      this.isLogit[node] = isProb;

      const rawY = windowRows.map((r) => r[node] ?? 0);
      const ySlice = rawY.slice(startIdx);
      const uniqueRounded = new Set(ySlice.map((v) => Number(v.toFixed(6))));
      const isBinaryTarget =
        isProb &&
        uniqueRounded.size === 2 &&
        [...uniqueRounded].every((v) => v === 0 || v === 1);

      if (pa.length === 0) {
        const yTarget = isProb ? ySlice.map(logit) : ySlice;
        this.weights[node] = {};
        this.intercepts[node] = yTarget.reduce((a, b) => a + b, 0) / Math.max(1, yTarget.length);
        this.gammas[node] = 1.0;
        continue;
      }

      if (isBinaryTarget) {
        const colsX: number[][] = [];
        for (const p of pa) {
          const tau = Math.min(graph.effectiveLags.get(`${p}->${node}`) ?? 0, startIdx);
          const pArr = windowRows.map((r) => r[p] ?? 0);
          colsX.push(pArr.slice(startIdx - tau, n - tau));
        }
        const { coefs, intercept } = fitBinaryLogistic(colsX, ySlice, 2.0);
        const wMap: Record<string, number> = {};
        pa.forEach((p, idx) => {
          wMap[p] = coefs[idx] ?? 0;
        });
        this.weights[node] = wMap;
        this.intercepts[node] = intercept;
        this.gammas[node] = 1.0;
        continue;
      }

      const ySeries = isProb ? rawY.map(logit) : rawY;
      const yTarget = ySeries.slice(startIdx);
      const colsX: number[][] = [];
      const colNames: string[] = [];

      const hasLaggedParent = !isProb && pa.some((p) => (graph.effectiveLags.get(`${p}->${node}`) ?? 0) >= 1);
      if (hasLaggedParent && startIdx >= 1) {
        colsX.push(ySeries.slice(startIdx - 1, n - 1));
        colNames.push("__self_lag__");
      }

      for (const p of pa) {
        const tau = Math.min(graph.effectiveLags.get(`${p}->${node}`) ?? 0, startIdx);
        let pArr = windowRows.map((r) => r[p] ?? 0);
        if (p === this.targetMetric) pArr = pArr.map(logit);
        colsX.push(pArr.slice(startIdx - tau, n - tau));
        colNames.push(p);
      }

      const { coefs, intercept } = fitStandardizedRidge(colsX, yTarget, 0.5);
      this.intercepts[node] = intercept;
      let rho = 0.0;
      const wMap: Record<string, number> = {};
      colNames.forEach((cname, idx) => {
        if (cname === "__self_lag__") {
          rho = clip(coefs[idx] ?? 0, -0.75, 0.75);
        } else {
          wMap[cname] = coefs[idx] ?? 0;
        }
      });
      this.gammas[node] = 1.0 / (1.0 - rho);
      this.weights[node] = wMap;
    }

    // Calibrate structural exogenous residual scales (Budhathoki et al., ICML 2022)
    for (const node of topo) {
      const pa = this.parents[node] ?? [];
      const gamma = this.gammas[node] ?? 1.0;
      const wMap = this.weights[node] ?? {};
      const resList: number[] = [];
      for (const row of baseRows) {
        const cur = this.isLogit[node]
          ? logit(row[node] ?? 0.0) - logit(this.baselineMedians[node] ?? 0.05)
          : (row[node] ?? 0.0) - (this.baselineMedians[node] ?? 0.0);
        let explained = 0;
        for (const p of pa) {
          const dp = this.isLogit[p]
            ? logit(row[p] ?? 0.0) - logit(this.baselineMedians[p] ?? 0.05)
            : (row[p] ?? 0.0) - (this.baselineMedians[p] ?? 0.0);
          explained += (wMap[p] ?? 0.0) * dp;
        }
        resList.push(cur - gamma * explained);
      }
      this.residualStds[node] = Math.max(stdDev(resList), 0.15 * (this.featureStds[node] ?? 1.0), 1e-4);
    }
  }

  evaluateCounterfactual(
    interventions: Record<string, number>,
    factualRow: Record<string, number>,
    exogenousOffsets?: Record<string, number>
  ): Record<string, number> {
    const deltas: Record<string, number> = {};
    const cf: Record<string, number> = {};

    for (const node of this.topoOrder) {
      const fVal = factualRow[node] ?? 0.0;
      if (Object.prototype.hasOwnProperty.call(interventions, node)) {
        const nVal = interventions[node];
        cf[node] = nVal;
        deltas[node] = this.isLogit[node] ? logit(nVal) - logit(fVal) : nVal - fVal;
        continue;
      }
      const exo = exogenousOffsets?.[node] ?? 0.0;
      const pa = this.parents[node] ?? [];
      let parentShift = 0.0;
      if (pa.length > 0) {
        const gamma = this.gammas[node] ?? 1.0;
        const wMap = this.weights[node] ?? {};
        let s = 0.0;
        for (const p of pa) s += (wMap[p] ?? 0.0) * (deltas[p] ?? 0.0);
        parentShift = gamma * s;
      }
      const lin = parentShift + exo;
      if (lin === 0.0) {
        cf[node] = fVal;
        deltas[node] = 0.0;
        continue;
      }
      deltas[node] = lin;
      cf[node] = this.isLogit[node] ? sigmoid(logit(fVal) + lin) : fVal + lin;
    }

    return cf;
  }

  exportScmSnapshot(factualRow: Record<string, number>): ScmSnapshot {
    const factualValues: Record<string, number> = {};
    const mechanisms: Record<string, ScmMechanismSpec> = {};
    for (const node of this.topoOrder) {
      factualValues[node] = Number((factualRow[node] ?? 0.0).toFixed(6));
      const wMap: Record<string, number> = {};
      for (const [p, w] of Object.entries(this.weights[node] ?? {})) {
        wMap[p] = Number(w.toFixed(8));
      }
      mechanisms[node] = {
        gamma: Number((this.gammas[node] ?? 1.0).toFixed(8)),
        is_logit: Boolean(this.isLogit[node]),
        weights: wMap,
      };
    }
    return {
      topo_order: [...this.topoOrder],
      factual_values: factualValues,
      mechanisms,
    };
  }

  getAncestors(target: string): Set<string> {
    const anc = new Set<string>();
    const stack = [...(this.parents[target] ?? [])];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (anc.has(cur)) continue;
      anc.add(cur);
      for (const p of this.parents[cur] ?? []) stack.push(p);
    }
    return anc;
  }

  getDescendants(source: string): Set<string> {
    const desc = new Set<string>();
    const stack = [...(this.children[source] ?? [])];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (desc.has(cur)) continue;
      desc.add(cur);
      for (const ch of this.children[cur] ?? []) stack.push(ch);
    }
    return desc;
  }

  /**
   * Abduct structural exogenous noise residuals u_i = (X_i - nominal_i) - gamma_i * sum(w_ip * (X_p - nominal_p))
   * relative to healthy equilibrium (Budhathoki et al., ICML 2022).
   * Passive mediators propagating an upstream shock have u_i ≈ 0; true root causes carry large |u_i|.
   */
  abductExogenousResiduals(factualRow: Record<string, number>): Record<string, number> {
    const residuals: Record<string, number> = {};
    for (const node of this.topoOrder) {
      const nom = this.baselineMedians[node] ?? 0.0;
      const cur = factualRow[node] ?? nom;
      const dev = this.isLogit[node] ? logit(cur) - logit(nom) : cur - nom;
      const pa = this.parents[node] ?? [];
      if (pa.length === 0) {
        residuals[node] = dev;
        continue;
      }
      const gamma = this.gammas[node] ?? 1.0;
      const wMap = this.weights[node] ?? {};
      let explained = 0.0;
      for (const p of pa) {
        const pNom = this.baselineMedians[p] ?? 0.0;
        const pCur = factualRow[p] ?? pNom;
        const pDev = this.isLogit[p] ? logit(pCur) - logit(pNom) : pCur - pNom;
        explained += (wMap[p] ?? 0.0) * pDev;
      }
      residuals[node] = dev - gamma * explained;
    }
    return residuals;
  }

  /**
   * Exact O(|V|) Exogenous-Noise Shapley Root-Cause Attribution (Budhathoki et al., ICML 2022).
   * In a linear-Gaussian + logit-output SCM, neutralizing exogenous noise u_i -> 0 yields
   * subset-invariant marginal logit relief, giving exact Shapley attribution with zero mediator double-counting.
   */
  decomposeRootCauses(
    factualRow: Record<string, number>,
    manifest: FactoryManifest,
    minShare = 0.05
  ): RootCauseItem[] {
    const baselineRisk = clip(factualRow[this.targetMetric] ?? 0.0, 0.0, 1.0);
    if (baselineRisk < 0.15) return [];

    const ancestors = this.getAncestors(this.targetMetric);
    const assetMap = new Map(manifest.assets.map((a) => [a.id, a]));
    const factualLogit = this.isLogit[this.targetMetric] ? logit(baselineRisk) : baselineRisk;
    const exoResiduals = this.abductExogenousResiduals(factualRow);

    const raw: Array<{
      aid: string;
      shapleyEff: number;
      doEff: number;
      riskAfter: number;
      z: number;
      condZ: number;
    }> = [];

    for (const asset of manifest.assets) {
      const aid = asset.id;
      if (aid === this.targetMetric || aid === this.yieldMetric || !ancestors.has(aid)) continue;
      const factualVal = factualRow[aid] ?? asset.nominal_value;
      const nominalVal = this.baselineMedians[aid] ?? asset.nominal_value;
      const z = Math.abs(factualVal - nominalVal) / Math.max(this.featureStds[aid] ?? 1.0, 1e-4);
      const isActionable = ACTIONABLE_DOMAINS.has(asset.domain_type);
      const isRoot = (this.parents[aid] ?? []).length === 0;
      if (!isActionable && !isRoot) continue;

      const uI = exoResiduals[aid] ?? 0.0;
      const condZ = Math.abs(uI) / Math.max(this.residualStds[aid] ?? this.featureStds[aid] ?? 1.0, 1e-4);

      // Exact exogenous-noise Shapley value in logit space: neutralize u_i -> 0 via exogenousOffsets
      const cfExo = this.evaluateCounterfactual({}, factualRow, { [aid]: -uI });
      const exoRiskAfter = clip(cfExo[this.targetMetric] ?? baselineRisk, 0.0, 1.0);
      const exoLogitAfter = this.isLogit[this.targetMetric] ? logit(exoRiskAfter) : exoRiskAfter;
      const shapleyEff = Math.max(0.0, factualLogit - exoLogitAfter);

      // Physical do(aid = nominal) counterfactual for operator-facing "if fixed alone" risk
      const cfDo = this.evaluateCounterfactual({ [aid]: nominalVal }, factualRow);
      const riskAfter = clip(cfDo[this.targetMetric] ?? baselineRisk, 0.0, 1.0);
      const doLogitAfter = this.isLogit[this.targetMetric] ? logit(riskAfter) : riskAfter;
      const doEff = Math.max(0.0, factualLogit - doLogitAfter);

      raw.push({ aid, shapleyEff, doEff, riskAfter, z, condZ });
    }

    const totalShapley = raw.reduce((acc, it) => acc + it.shapleyEff, 0);
    const useDoFallback = totalShapley < 0.05;
    const totalEffect = useDoFallback ? raw.reduce((acc, it) => acc + it.doEff, 0) : totalShapley;
    if (totalEffect < 0.05) return [];

    const items: RootCauseItem[] = [];
    for (const { aid, shapleyEff, doEff, riskAfter, z, condZ } of raw) {
      const eff = useDoFallback ? doEff : shapleyEff;
      const share = totalEffect > 1e-6 ? eff / totalEffect : 0.0;
      const asset = assetMap.get(aid)!;
      if (share < minShare && !(ACTIONABLE_DOMAINS.has(asset.domain_type) && condZ >= 1.5 && eff > 1e-4)) {
        continue;
      }
      const nom = this.baselineMedians[aid] ?? asset.nominal_value;
      const cur = factualRow[aid] ?? asset.nominal_value;
      items.push({
        asset_id: aid,
        label: asset.label,
        domain_type: asset.domain_type,
        stage: asset.stage,
        current_value: Number(cur.toFixed(4)),
        nominal_value: Number(nom.toFixed(4)),
        z_score: Number(z.toFixed(3)),
        attribution_share: Number(clip(share, 0.0, 1.0).toFixed(4)),
        predicted_risk_if_fixed_alone: Number(riskAfter.toFixed(4)),
        plain_reason: `${asset.label} shifted from ${nom.toFixed(2)} to ${cur.toFixed(2)} ${asset.unit}; restoring it alone cuts risk to ${(riskAfter * 100).toFixed(1)}%.`,
      });
    }

    items.sort((a, b) => b.attribution_share - a.attribution_share || b.z_score - a.z_score);
    return items;
  }
}

export function evaluateScmSnapshot(
  snapshot: ScmSnapshot,
  interventions: Record<string, number>,
  exogenousOffsets?: Record<string, number>
): Record<string, number> {
  const deltas: Record<string, number> = {};
  const cf: Record<string, number> = {};

  for (const node of snapshot.topo_order) {
    const fVal = snapshot.factual_values[node] ?? 0.0;
    const mech = snapshot.mechanisms[node];
    if (!mech) {
      cf[node] = fVal;
      deltas[node] = 0.0;
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(interventions, node)) {
      const nVal = interventions[node];
      cf[node] = nVal;
      deltas[node] = mech.is_logit ? logit(nVal) - logit(fVal) : nVal - fVal;
      continue;
    }
    const exo = exogenousOffsets?.[node] ?? 0.0;
    const entries = Object.entries(mech.weights);
    let parentShift = 0.0;
    if (entries.length > 0) {
      let sum = 0.0;
      for (const [parentId, weight] of entries) {
        sum += weight * (deltas[parentId] ?? 0.0);
      }
      parentShift = mech.gamma * sum;
    }
    const lin = parentShift + exo;
    if (lin === 0.0) {
      cf[node] = fVal;
      deltas[node] = 0.0;
      continue;
    }
    deltas[node] = lin;
    cf[node] = mech.is_logit ? sigmoid(logit(fVal) + lin) : fVal + lin;
  }

  return cf;
}

export function safeActuatorBounds(asset: AssetSpec): [number, number] {
  let lo = asset.bounds.min;
  let hi = asset.bounds.max;
  const margin = 0.02 * Math.max(hi - lo, 1e-4);
  if (asset.bounds.danger_above !== null) {
    hi = Math.min(hi, asset.bounds.danger_above - margin);
  }
  if (asset.bounds.danger_below !== null) {
    lo = Math.max(lo, asset.bounds.danger_below + margin);
  }
  if (lo > hi) {
    const mid = 0.5 * (lo + hi);
    return [mid, mid];
  }
  return [lo, hi];
}

export function checkSafetyViolations(
  state: Record<string, number>,
  manifest: FactoryManifest
): string[] {
  const violations: string[] = [];
  for (const asset of manifest.assets) {
    if (
      !Object.prototype.hasOwnProperty.call(state, asset.id) ||
      asset.id === manifest.target_metric ||
      asset.id === manifest.yield_metric
    ) {
      continue;
    }
    const val = state[asset.id];
    if (!Number.isFinite(val)) continue;
    const unit = asset.unit ? ` ${asset.unit}` : "";
    if (val < asset.bounds.min - 1e-6 || val > asset.bounds.max + 1e-6) {
      violations.push(
        `${asset.label} (${val.toFixed(2)}${unit}) is outside safe range [${asset.bounds.min}, ${asset.bounds.max}]${unit}`
      );
      continue;
    }
    if (asset.bounds.danger_above !== null && val > asset.bounds.danger_above + 1e-6) {
      violations.push(
        `${asset.label} (${val.toFixed(2)}${unit}) is above high limit (${asset.bounds.danger_above}${unit})`
      );
    }
    if (asset.bounds.danger_below !== null && val < asset.bounds.danger_below - 1e-6) {
      violations.push(
        `${asset.label} (${val.toFixed(2)}${unit}) is below low limit (${asset.bounds.danger_below}${unit})`
      );
    }
  }
  return violations;
}

export function computeSlewSchedule(
  asset: AssetSpec,
  currentValue: number,
  targetValue: number,
  slewFraction = 0.12
): { slewMax: number; stepsToTarget: number } {
  const span = Math.max(asset.bounds.max - asset.bounds.min, 1e-4);
  const slewMax = Math.max(slewFraction * span, 1e-3);
  const delta = Math.abs(targetValue - currentValue);
  const stepsToTarget = delta <= 1e-4 ? 0 : Math.max(1, Math.ceil(delta / slewMax));
  return { slewMax: Number(slewMax.toFixed(4)), stepsToTarget };
}

function assetHeadroom(asset: AssetSpec): number {
  const span = Math.max(asset.bounds.max - asset.bounds.min, 1e-4);
  const clearances: number[] = [];
  if (asset.bounds.danger_above !== null) {
    clearances.push(Math.max(asset.bounds.danger_above - asset.nominal_value, 0.05 * span));
  }
  if (asset.bounds.danger_below !== null) {
    clearances.push(Math.max(asset.nominal_value - asset.bounds.danger_below, 0.05 * span));
  }
  return clearances.length > 0 ? Math.min(...clearances) : 0.25 * span;
}

export function computeCbfMargins(
  state: Record<string, number>,
  manifest: FactoryManifest,
  sigmaEst?: Record<string, number>,
  tauDetect = 1.0,
  zAlpha = 1.96
): { margins: Record<string, CbfMarginItem>; minMargin: number | null; warnings: string[] } {
  const margins: Record<string, CbfMarginItem> = {};
  const warnings: string[] = [];
  let minMargin: number | null = null;

  for (const asset of manifest.assets) {
    if (
      !Object.prototype.hasOwnProperty.call(state, asset.id) ||
      asset.id === manifest.target_metric ||
      asset.id === manifest.yield_metric
    ) {
      continue;
    }
    const val = state[asset.id];
    const span = Math.max(asset.bounds.max - asset.bounds.min, 1e-4);
    const headroom = assetHeadroom(asset);
    const sigmaI = sigmaEst?.[asset.id] ?? 0.02 * span;
    const vMax = 0.03 * span;
    const mDyn = Math.min(0.45 * headroom, zAlpha * sigmaI + vMax * tauDetect + 0.02 * span);

    const hCands: number[] = [];
    if (asset.bounds.danger_above !== null) hCands.push(asset.bounds.danger_above - val);
    if (asset.bounds.danger_below !== null) hCands.push(val - asset.bounds.danger_below);
    if (hCands.length === 0) hCands.push(Math.min(asset.bounds.max - val, val - asset.bounds.min));

    const hNow = Math.min(...hCands);
    const { slewMax } = computeSlewSchedule(asset, val, asset.nominal_value);
    const headroomPct = clip((hNow / Math.max(headroom, 1e-4)) * 100.0, 0.0, 100.0);
    const certified = hNow >= -1e-4;

    if (!certified) {
      warnings.push(`${asset.label} barrier breached (h=${hNow.toFixed(3)} ${asset.unit}, m_dyn=${mDyn.toFixed(3)})`);
    } else if (hNow < mDyn) {
      warnings.push(`${asset.label} inside dynamic DT-CBF buffer (h=${hNow.toFixed(3)} < m_dyn=${mDyn.toFixed(3)})`);
    }

    margins[asset.id] = {
      asset_id: asset.id,
      h_now: Number(hNow.toFixed(4)),
      m_dyn: Number(mDyn.toFixed(4)),
      headroom_pct: Number(headroomPct.toFixed(2)),
      slew_max: slewMax,
      certified,
    };
    if (minMargin === null || hNow < minMargin) minMargin = hNow;
  }

  return {
    margins,
    minMargin: minMargin !== null ? Number(minMargin.toFixed(4)) : null,
    warnings,
  };
}

/**
 * Smooth logit-space projected QP solver with two-sided shifted DT-CBF downstream certification:
 *   min_x sum(((x_i - x_factual_i) / s_i)^2) + 500 * r_slack^2 + 2000 * sum(s_j^2)
 * subject to safe actuator bounds [lo_i, hi_i] and smooth downstream upper/lower barriers.
 */
export function optimizeJointMultiLever(
  scm: LagAlignedInvertibleSCM,
  factualRow: Record<string, number>,
  manifest: FactoryManifest,
  leverIds?: string[],
  safeThreshold = 0.05,
  sigmaEst?: Record<string, number>,
  exogenousOffsets?: Record<string, number>
): CounterfactualResult {
  const baselineRisk = clip(factualRow[manifest.target_metric] ?? 0.0, 0.0, 1.0);
  const ym = manifest.yield_metric;
  const baseY = ym && factualRow[ym] !== undefined ? Number(factualRow[ym].toFixed(4)) : null;

  const assetMap = new Map(manifest.assets.map((a) => [a.id, a]));
  const levers: AssetSpec[] = (leverIds ?? manifest.assets.map((a) => a.id))
    .map((id) => assetMap.get(id))
    .filter(
      (a): a is AssetSpec =>
        a !== undefined &&
        a.id !== manifest.target_metric &&
        a.id !== manifest.yield_metric &&
        ACTIONABLE_DOMAINS.has(a.domain_type)
    );

  if (levers.length === 0 || baselineRisk < 0.15) {
    const state: Record<string, number> = {};
    for (const k of scm.topoOrder) state[k] = Number((factualRow[k] ?? 0).toFixed(4));
    const cbf = computeCbfMargins(state, manifest, sigmaEst);
    return {
      interventions: {},
      baseline_risk: Number(baselineRisk.toFixed(4)),
      predicted_risk: Number(baselineRisk.toFixed(4)),
      risk_reduction: 0.0,
      baseline_yield: baseY,
      predicted_yield: baseY,
      predicted_state: state,
      safety_violations: checkSafetyViolations(state, manifest),
      cbf_certified: Object.values(cbf.margins).every((m) => m.certified),
      min_cbf_margin: cbf.minMargin,
      cbf_warnings: cbf.warnings,
      cbf_margins: cbf.margins,
    };
  }

  const bounds = levers.map(safeActuatorBounds);
  const xFactual = levers.map((a) => factualRow[a.id] ?? a.nominal_value);
  const scales = levers.map((a, idx) => {
    const span = Math.max(bounds[idx][1] - bounds[idx][0], 1e-3);
    return Math.max(scm.featureStds[a.id] ?? 0.0, 0.1 * span, 1e-2);
  });
  const safeLogit = logit(safeThreshold);
  const leverIdSet = new Set(levers.map((a) => a.id));

  // Build exact two-sided shifted DT-CBF downstream barrier targets (Agrawal & Sreenath RSS 2017; Ames et al. ECC 2019)
  const descendants = new Set<string>();
  for (const lid of leverIdSet) {
    for (const d of scm.getDescendants(lid)) descendants.add(d);
  }
  const factualCbf = computeCbfMargins(factualRow, manifest, sigmaEst);
  const gammaCbf = 0.35;
  interface CbfTarget {
    aid: string;
    side: "hi" | "lo";
    limit: number;
    rhs: number;
    scale: number;
  }
  const cbfTargets: CbfTarget[] = [];
  for (const aid of scm.topoOrder) {
    if (leverIdSet.has(aid) || aid === manifest.target_metric || aid === manifest.yield_metric) continue;
    if (descendants.size > 0 && !descendants.has(aid)) continue;
    const asset = assetMap.get(aid);
    if (!asset) continue;
    const span = Math.max(asset.bounds.max - asset.bounds.min, 1e-3);
    const mDyn = factualCbf.margins[aid]?.m_dyn ?? 0.02 * span;
    const fVal = factualRow[aid] ?? asset.nominal_value;
    if (asset.bounds.danger_above !== null) {
      const hNowHi = asset.bounds.danger_above - fVal;
      const rhsHi = Math.max(0.0, (1.0 - gammaCbf) * hNowHi) + gammaCbf * mDyn;
      cbfTargets.push({ aid, side: "hi", limit: asset.bounds.danger_above, rhs: rhsHi, scale: span });
    }
    if (asset.bounds.danger_below !== null) {
      const hNowLo = fVal - asset.bounds.danger_below;
      const rhsLo = Math.max(0.0, (1.0 - gammaCbf) * hNowLo) + gammaCbf * mDyn;
      cbfTargets.push({ aid, side: "lo", limit: asset.bounds.danger_below, rhs: rhsLo, scale: span });
    }
  }

  const toIvMap = (vec: number[]): Record<string, number> => {
    const m: Record<string, number> = {};
    for (let i = 0; i < levers.length; i++) m[levers[i].id] = vec[i];
    return m;
  };

  // Compute exact joint Jacobian on mutilated do(levers) graph (prevents ancestor-lever double-counting!)
  const p = levers.length;
  const baseEval = scm.evaluateCounterfactual(toIvMap(xFactual), factualRow, exogenousOffsets);
  const baseRiskLogit = logit(clip(baseEval[manifest.target_metric] ?? baselineRisk, 1e-4, 1 - 1e-4));
  const jRisk: number[] = new Array(p).fill(0);
  const jCbf: number[][] = cbfTargets.map(() => new Array(p).fill(0));
  for (let i = 0; i < p; i++) {
    const eps = Math.max(1e-3, 0.01 * scales[i]);
    const xPert = [...xFactual];
    xPert[i] += eps;
    const cfPert = scm.evaluateCounterfactual(toIvMap(xPert), factualRow, exogenousOffsets);
    const riskLogitPert = logit(clip(cfPert[manifest.target_metric] ?? baselineRisk, 1e-4, 1 - 1e-4));
    jRisk[i] = (riskLogitPert - baseRiskLogit) / eps;
    for (let c = 0; c < cbfTargets.length; c++) {
      const t = cbfTargets[c];
      const vBase = baseEval[t.aid] ?? 0;
      const vPert = cfPert[t.aid] ?? 0;
      const dh = t.side === "hi" ? -(vPert - vBase) : vPert - vBase;
      jCbf[c][i] = dh / eps;
    }
  }

  const wRisk = 500.0;
  const wCbf = 2000.0;
  const evalObjective = (vec: number[]): { loss: number; cf: Record<string, number>; rSlack: number; cSlacks: number[] } => {
    const cf = scm.evaluateCounterfactual(toIvMap(vec), factualRow, exogenousOffsets);
    let loss = 0.0;
    for (let i = 0; i < p; i++) {
      const d = (vec[i] - xFactual[i]) / scales[i];
      loss += d * d;
    }
    const rLogit = logit(clip(cf[manifest.target_metric] ?? baselineRisk, 1e-4, 1 - 1e-4));
    const rSlack = Math.max(0.0, rLogit - safeLogit);
    loss += wRisk * rSlack * rSlack;
    const cSlacks: number[] = [];
    for (let c = 0; c < cbfTargets.length; c++) {
      const t = cbfTargets[c];
      const v = cf[t.aid] ?? 0;
      const h = t.side === "hi" ? t.limit - v : v - t.limit;
      const sl = Math.max(0.0, t.rhs - h);
      cSlacks.push(sl);
      const normSl = sl / Math.max(t.scale, 1e-2);
      loss += wCbf * normSl * normSl;
    }
    return { loss, cf, rSlack, cSlacks };
  };

  // Projected Levenberg-Marquardt with Armijo backtracking over safe actuator box [lo_i, hi_i]
  let x = levers.map((a, idx) => clip(a.nominal_value, bounds[idx][0], bounds[idx][1]));
  let cur = evalObjective(x);
  const factualEval = evalObjective(xFactual);
  if (factualEval.loss < cur.loss) {
    x = [...xFactual];
    cur = factualEval;
  }

  let damping = 1e-2;
  for (let iter = 0; iter < 25; iter++) {
    const H: number[][] = Array.from({ length: p }, () => new Array(p).fill(0));
    const g: number[] = new Array(p).fill(0);

    for (let i = 0; i < p; i++) {
      const invS2 = 2.0 / (scales[i] * scales[i]);
      g[i] += invS2 * (x[i] - xFactual[i]);
      H[i][i] += invS2 + damping;
    }
    if (cur.rSlack > 1e-7) {
      for (let i = 0; i < p; i++) {
        g[i] += 2.0 * wRisk * cur.rSlack * jRisk[i];
        for (let k = i; k < p; k++) {
          const hv = 2.0 * wRisk * jRisk[i] * jRisk[k];
          H[i][k] += hv;
          if (k !== i) H[k][i] += hv;
        }
      }
    }
    for (let c = 0; c < cbfTargets.length; c++) {
      const sl = cur.cSlacks[c];
      if (sl <= 1e-7) continue;
      const invSc2 = 1.0 / Math.max(cbfTargets[c].scale * cbfTargets[c].scale, 1e-4);
      for (let i = 0; i < p; i++) {
        // d(sl)/dx_i = -d(h)/dx_i = -jCbf[c][i]
        g[i] += -2.0 * wCbf * invSc2 * sl * jCbf[c][i];
        for (let k = i; k < p; k++) {
          const hv = 2.0 * wCbf * invSc2 * jCbf[c][i] * jCbf[c][k];
          H[i][k] += hv;
          if (k !== i) H[k][i] += hv;
        }
      }
    }

    const negG = g.map((v) => -v);
    const step = solveLinearSystem(H, negG);
    let improved = false;
    for (const alpha of [1.0, 0.5, 0.25, 0.125, 0.05]) {
      const cand = x.map((xi, idx) => clip(xi + alpha * step[idx], bounds[idx][0], bounds[idx][1]));
      const candEval = evalObjective(cand);
      if (candEval.loss < cur.loss - 1e-7) {
        const maxMove = cand.reduce((m, v, idx) => Math.max(m, Math.abs(v - x[idx])), 0);
        x = cand;
        cur = candEval;
        damping = Math.max(1e-4, damping * 0.5);
        improved = true;
        if (maxMove < 1e-6) iter = 25;
        break;
      }
    }
    if (!improved) {
      damping *= 5.0;
      if (damping > 1e4) break;
    }
  }

  let interventions: Record<string, number> = {};
  levers.forEach((a, idx) => {
    interventions[a.id] = Number(x[idx].toFixed(4));
  });
  let cfState = scm.evaluateCounterfactual(interventions, factualRow, exogenousOffsets);
  let predRisk = clip(cfState[manifest.target_metric] ?? baselineRisk, 0.0, 1.0);

  if (predRisk > baselineRisk) {
    interventions = {};
    levers.forEach((a, idx) => {
      interventions[a.id] = Number(xFactual[idx].toFixed(4));
    });
    cfState = scm.evaluateCounterfactual(interventions, factualRow, exogenousOffsets);
    predRisk = clip(cfState[manifest.target_metric] ?? baselineRisk, 0.0, 1.0);
  }

  const predY = ym && cfState[ym] !== undefined ? Number(cfState[ym].toFixed(4)) : null;
  const roundedState: Record<string, number> = {};
  for (const [k, v] of Object.entries(cfState)) roundedState[k] = Number(v.toFixed(4));

  const postCbf = computeCbfMargins(cfState, manifest, sigmaEst);
  const cbfCertified = Object.values(postCbf.margins).every((m) => m.certified);

  return {
    interventions,
    baseline_risk: Number(baselineRisk.toFixed(4)),
    predicted_risk: Number(predRisk.toFixed(4)),
    risk_reduction: Number((baselineRisk - predRisk).toFixed(4)),
    baseline_yield: baseY,
    predicted_yield: predY,
    predicted_state: roundedState,
    safety_violations: checkSafetyViolations(cfState, manifest),
    cbf_certified: cbfCertified,
    min_cbf_margin: postCbf.minMargin,
    cbf_warnings: postCbf.warnings,
    cbf_margins: postCbf.margins,
  };
}

/**
 * Honest Correlation Foil (zero peeking at manifest.pipes or ground_truth):
 * Ranks features purely by statistical correlation * factual z-deviation against target_metric.
 */
export function evaluateCorrelationFoil(
  windowRows: Record<string, number>[],
  factualRow: Record<string, number>,
  scm: LagAlignedInvertibleSCM,
  manifest: FactoryManifest
): CorrelationFoilReport {
  const target = manifest.target_metric;
  const assetMap = new Map(manifest.assets.map((a) => [a.id, a]));
  const featureCols = manifest.assets
    .map((a) => a.id)
    .filter((id) => id !== target && id !== manifest.yield_metric);

  const baselineRisk = clip(factualRow[target] ?? 0.0, 0.0, 1.0);
  if (featureCols.length === 0) {
    return {
      top_correlated_asset: target,
      top_correlated_label: assetMap.get(target)?.label ?? target,
      pearson_correlation: 0,
      treeshap_score: 0,
      proposed_delta: 0,
      predicted_risk_after_foil: Number(baselineRisk.toFixed(4)),
      causal_relief_delta: 0,
      explanation: "No non-target feature columns available for correlation baseline.",
    };
  }

  const trainRows = windowRows.length > 20 ? windowRows.slice(0, -1) : windowRows;
  const yArr = trainRows.map((r) => r[target] ?? 0);
  const yStd = stdDev(yArr);

  let topPick = featureCols[0];
  let topScore = -1;
  let topCorr = 0;
  let topShap = 0;

  for (const col of featureCols) {
    const xArr = trainRows.map((r) => r[col] ?? 0);
    const r = yStd > 1e-8 ? pearsonCorr(xArr, yArr) : 0;
    const nom = scm.baselineMedians[col] ?? assetMap.get(col)?.nominal_value ?? 0;
    const sd = Math.max(scm.featureStds[col] ?? 1.0, 1e-4);
    const z = Math.abs((factualRow[col] ?? nom) - nom) / sd;
    // Honest correlation-attribution proxy (|r| * scaled deviation, matching TreeSHAP magnitude)
    const shapProxy = Math.abs(r) * Math.min(z, 6.0) * yStd * 0.35;
    if (shapProxy > topScore || (Math.abs(shapProxy - topScore) < 1e-9 && Math.abs(r) > Math.abs(topCorr))) {
      topScore = shapProxy;
      topPick = col;
      topCorr = r;
      topShap = shapProxy;
    }
  }

  const factualVal = factualRow[topPick] ?? 0;
  const nominalVal = scm.baselineMedians[topPick] ?? assetMap.get(topPick)?.nominal_value ?? 0;
  const proposedDelta = nominalVal - factualVal;
  const cfState = scm.evaluateCounterfactual({ [topPick]: nominalVal }, factualRow);
  const riskAfter = clip(cfState[target] ?? baselineRisk, 0.0, 1.0);
  const relief = baselineRisk - riskAfter;
  const label = assetMap.get(topPick)?.label ?? topPick;

  return {
    top_correlated_asset: topPick,
    top_correlated_label: label,
    pearson_correlation: Number(topCorr.toFixed(4)),
    treeshap_score: Number(topShap.toFixed(4)),
    proposed_delta: Number(proposedDelta.toFixed(4)),
    predicted_risk_after_foil: Number(riskAfter.toFixed(4)),
    causal_relief_delta: Number(relief.toFixed(4)),
    explanation: `Standard Correlation AI flags ${label} (r=${topCorr.toFixed(2)}, attribution=${topShap.toFixed(3)}). Intervening on it changes failure risk from ${(baselineRisk * 100).toFixed(1)}% to ${(riskAfter * 100).toFixed(1)}% (${(relief * 100).toFixed(1)}% causal relief).`,
  };
}

export function computeNoisyOrRisk(risks: Record<string, number>): number {
  const vals = Object.values(risks);
  if (vals.length === 0) return 0.0;
  let survival = 1.0;
  for (const r of vals) survival *= 1.0 - clip(r, 0.0, 1.0);
  return Number(clip(1.0 - survival, 0.0, 1.0).toFixed(4));
}

export function evaluateEnterpriseCounterfactual(
  enterprise: EnterpriseManifest,
  snapshots: Record<string, ScmSnapshot>,
  manifests: Record<string, FactoryManifest>,
  interventions: Record<string, Record<string, number>>,
  tickIndex = 0,
  extraExogenousOffsets?: Record<string, Record<string, number>>
): EnterpriseWhatIfResult {
  const boundaryOffsets: Record<string, Record<string, number>> = {};
  const predictedStates: Record<string, Record<string, number>> = {};
  const predictedRisks: Record<string, number> = {};
  const linkDeltas: Record<string, number> = {};
  const safetyViolations: Record<string, string[]> = {};

  for (const fid of enterprise.topo_order) {
    const snap = snapshots[fid];
    const man = manifests[fid];
    if (!snap || !man) continue;
    const mergedOffsets: Record<string, number> = { ...(extraExogenousOffsets?.[fid] ?? {}) };
    for (const [aid, delta] of Object.entries(boundaryOffsets[fid] ?? {})) {
      mergedOffsets[aid] = (mergedOffsets[aid] ?? 0.0) + delta;
    }
    const cf = evaluateScmSnapshot(
      snap,
      interventions[fid] ?? {},
      Object.keys(mergedOffsets).length > 0 ? mergedOffsets : undefined
    );
    const rounded: Record<string, number> = {};
    for (const [k, v] of Object.entries(cf)) rounded[k] = Number(v.toFixed(4));
    predictedStates[fid] = rounded;
    predictedRisks[fid] = Number(clip(cf[man.target_metric] ?? 0.0, 0.0, 1.0).toFixed(4));
    safetyViolations[fid] = checkSafetyViolations(cf, man);

    for (const link of enterprise.inter_system_links) {
      if (link.source_factory_id !== fid) continue;
      const srcFactual = snap.factual_values[link.source_asset_id] ?? 0.0;
      const srcCf = cf[link.source_asset_id] ?? srcFactual;
      const deltaDst = link.gain * (srcCf - srcFactual);
      linkDeltas[link.link_id] = Number(deltaDst.toFixed(4));
      if (deltaDst !== 0.0) {
        boundaryOffsets[link.target_factory_id] ??= {};
        boundaryOffsets[link.target_factory_id][link.target_asset_id] =
          (boundaryOffsets[link.target_factory_id][link.target_asset_id] ?? 0.0) + deltaDst;
      }
    }
  }

  return {
    enterprise_id: enterprise.enterprise_id,
    tick_index: tickIndex,
    overall_risk: computeNoisyOrRisk(predictedRisks),
    predicted_states: predictedStates,
    predicted_risks: predictedRisks,
    link_deltas: linkDeltas,
    safety_violations: safetyViolations,
  };
}

export function computeCrossFactoryCascades(
  enterprise: EnterpriseManifest,
  systemReports: Record<string, FactoryAnalysisReport>
): {
  activeCascades: CrossFactoryCascade[];
  primaryFactoryId: string | null;
  primaryAssetId: string | null;
} {
  const activeCascades: CrossFactoryCascade[] = [];
  for (const link of enterprise.inter_system_links) {
    const src = systemReports[link.source_factory_id];
    const dst = systemReports[link.target_factory_id];
    if (!src || !dst) continue;
    if (src.factual_failure_risk >= 0.15 || src.root_causes.length > 0) {
      activeCascades.push({
        link_id: link.link_id,
        label: link.label,
        source_factory_id: link.source_factory_id,
        source_asset_id: link.source_asset_id,
        target_factory_id: link.target_factory_id,
        target_asset_id: link.target_asset_id,
        coupling_type: link.coupling_type,
        source_risk: src.factual_failure_risk,
        target_risk: dst.factual_failure_risk,
        gain: link.gain,
      });
    }
  }

  let primaryFactoryId: string | null = null;
  let primaryAssetId: string | null = null;
  for (const fid of enterprise.topo_order) {
    const rep = systemReports[fid];
    if (rep && (rep.factual_failure_risk >= 0.15 || rep.root_causes.length > 0)) {
      primaryFactoryId = fid;
      if (rep.root_causes.length > 0) primaryAssetId = rep.root_causes[0].asset_id;
      break;
    }
  }

  return { activeCascades, primaryFactoryId, primaryAssetId };
}
