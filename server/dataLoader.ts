import fs from "node:fs";
import path from "node:path";
import type {
  AssetSpec,
  EnterpriseManifest,
  FactoryManifest,
  ImportAssumptionsReport,
  TelemetryTick,
} from "../frontend/src/api/types";
import { inferDataDrivenPipes } from "./causalEngine";

export const BASE_DIR = process.cwd();
export const DATASETS_DIR = path.join(BASE_DIR, "backend", "datasets");
export const SOPS_DIR = path.join(DATASETS_DIR, "sops");
export const ENTERPRISES_DIR = path.join(DATASETS_DIR, "enterprises");
export const ARTIFACTS_DIR = path.join(BASE_DIR, "artifacts");

export const MAX_CSV_ROWS = 50_000;
export const MAX_CSV_COLS = 64;

export interface LoadedFactory {
  manifest: FactoryManifest;
  rows: Record<string, number>[];
  timestamps: string[];
  assumptions?: ImportAssumptionsReport;
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? 0.5 * (sorted[mid - 1] + sorted[mid]) : sorted[mid];
}

export function stdDev(values: number[]): number {
  if (values.length <= 1) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  let sq = 0;
  for (const v of values) sq += (v - mean) ** 2;
  return Math.sqrt(sq / values.length);
}

export function computeRobustBaseline(values: number[]): [number, number] {
  if (values.length === 0) return [0, 1];
  const med = median(values);
  const absDev = values.map((v) => Math.abs(v - med));
  const mad = median(absDev);
  const sd = stdDev(values);
  const scale = Math.max(1.4826 * mad, 0.25 * sd, 1e-4);
  return [med, scale];
}

export function splitCsvLine(line: string, sep: string): string[] {
  const fields: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === sep && !inQuotes) {
      fields.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  fields.push(cur.trim());
  return fields;
}

function resolveConfinedPath(baseDir: string, ...segments: string[]): string {
  const baseResolved = path.resolve(baseDir);
  const resolved = path.resolve(baseResolved, ...segments);
  if (resolved !== baseResolved && !resolved.startsWith(baseResolved + path.sep)) {
    throw Object.assign(new Error("Invalid path outside dataset directory."), { status: 400 });
  }
  return resolved;
}

export function parseCsvText(rawText: string): { headers: string[]; dataRows: Record<string, string>[] } {
  const clean = rawText.replace(/^\uFEFF/, "").trim();
  if (!clean) {
    throw new Error("CSV file is empty.");
  }
  const lines = clean.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) {
    throw new Error("CSV must contain header and telemetry rows.");
  }
  const headerLine = lines[0];
  const sep = headerLine.split(";").length > headerLine.split(",").length ? ";" : ",";
  const headers = splitCsvLine(headerLine, sep);
  if (headers.length > MAX_CSV_COLS) {
    throw new Error(`CSV exceeds maximum column limit (${MAX_CSV_COLS}).`);
  }
  if (lines.length - 1 > MAX_CSV_ROWS) {
    throw new Error(`CSV exceeds maximum row limit (${MAX_CSV_ROWS}).`);
  }
  const dataRows: Record<string, string>[] = [];
  for (let i = 1; i < lines.length; i++) {
    const parts = splitCsvLine(lines[i], sep);
    if (parts.length < headers.length) continue;
    const row: Record<string, string> = {};
    for (let j = 0; j < headers.length; j++) {
      row[headers[j]] = parts[j] ?? "";
    }
    dataRows.push(row);
  }
  return { headers, dataRows };
}

function normalizeManifest(raw: Partial<FactoryManifest>, factoryId: string): FactoryManifest {
  const assets: AssetSpec[] = (raw.assets ?? []).map((a) => ({
    ...a,
    bounds: {
      min: a.bounds.min,
      max: a.bounds.max,
      danger_above: a.bounds.danger_above ?? null,
      danger_below: a.bounds.danger_below ?? null,
    },
  }));
  const defaultSop = `${factoryId}_sop.md`;
  const sopExists = fs.existsSync(path.join(SOPS_DIR, defaultSop));
  const sopDocs = raw.sop_docs && raw.sop_docs.length > 0 ? raw.sop_docs : sopExists ? [defaultSop] : [];
  return {
    factory_id: raw.factory_id ?? factoryId,
    factory_name: raw.factory_name ?? factoryId,
    description: raw.description ?? "",
    target_metric: raw.target_metric ?? "failure_risk",
    yield_metric: raw.yield_metric ?? null,
    sampling_interval_sec: raw.sampling_interval_sec ?? 1.0,
    assets,
    pipes: raw.pipes ?? [],
    sop_docs: sopDocs,
    is_auto_inferred: Boolean(raw.is_auto_inferred),
  };
}

function topoSortEnterprise(ent: Omit<EnterpriseManifest, "topo_order">): string[] {
  const inDeg = new Map<string, number>();
  const adj = new Map<string, Set<string>>();
  for (const fid of ent.factory_ids) {
    inDeg.set(fid, 0);
    adj.set(fid, new Set());
  }
  for (const lnk of ent.inter_system_links) {
    if (!adj.has(lnk.source_factory_id) || !inDeg.has(lnk.target_factory_id)) continue;
    if (!adj.get(lnk.source_factory_id)!.has(lnk.target_factory_id)) {
      adj.get(lnk.source_factory_id)!.add(lnk.target_factory_id);
      inDeg.set(lnk.target_factory_id, (inDeg.get(lnk.target_factory_id) ?? 0) + 1);
    }
  }
  const queue = ent.factory_ids.filter((f) => (inDeg.get(f) ?? 0) === 0);
  const out: string[] = [];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    out.push(cur);
    for (const nxt of adj.get(cur) ?? []) {
      const nd = (inDeg.get(nxt) ?? 1) - 1;
      inDeg.set(nxt, nd);
      if (nd === 0) queue.push(nxt);
    }
  }
  for (const fid of ent.factory_ids) {
    if (!out.includes(fid)) out.push(fid);
  }
  return out;
}

const _factoryCache = new Map<string, LoadedFactory>();
const _enterpriseCache = new Map<string, EnterpriseManifest>();
type BundledFactorySummary = {
  factory_id: string;
  factory_name: string;
  description: string;
  asset_count: number;
  target_metric: string;
  is_custom: boolean;
};
let _bundledFactoriesListCache: BundledFactorySummary[] | null = null;
let _bundledEnterprisesListCache: EnterpriseManifest[] | null = null;

export function listBundledFactories(): BundledFactorySummary[] {
  if (_bundledFactoriesListCache) return _bundledFactoriesListCache;
  if (!fs.existsSync(DATASETS_DIR)) return [];
  const entries = fs.readdirSync(DATASETS_DIR, { withFileTypes: true });
  const results: BundledFactorySummary[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const manifestPath = path.join(DATASETS_DIR, entry.name, "factory.json");
    if (!fs.existsSync(manifestPath)) continue;
    const raw = JSON.parse(fs.readFileSync(manifestPath, "utf-8")) as Partial<FactoryManifest>;
    const man = normalizeManifest(raw, entry.name);
    results.push({
      factory_id: man.factory_id,
      factory_name: man.factory_name,
      description: man.description,
      asset_count: man.assets.length,
      target_metric: man.target_metric,
      is_custom: false,
    });
  }
  _bundledFactoriesListCache = results.sort((a, b) => a.factory_id.localeCompare(b.factory_id));
  return _bundledFactoriesListCache;
}

export function loadBundledFactory(factoryId: string): LoadedFactory {
  const cached = _factoryCache.get(factoryId);
  if (cached) return cached;

  const dir = resolveConfinedPath(DATASETS_DIR, factoryId);
  const manifestPath = path.join(dir, "factory.json");
  const csvPath = path.join(dir, "telemetry.csv");
  if (!fs.existsSync(manifestPath) || !fs.existsSync(csvPath)) {
    throw new Error(`Factory '${factoryId}' not found.`);
  }
  const rawManifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8")) as Partial<FactoryManifest>;
  const manifest = normalizeManifest(rawManifest, factoryId);
  const { headers, dataRows } = parseCsvText(fs.readFileSync(csvPath, "utf-8"));
  const tsCol = headers.find((h) => h.toLowerCase() === "timestamp" || h.toLowerCase() === "datetime");

  const rows: Record<string, number>[] = [];
  const timestamps: string[] = [];
  for (let i = 0; i < dataRows.length; i++) {
    const rawRow = dataRows[i];
    const numRow: Record<string, number> = {};
    for (const asset of manifest.assets) {
      const parsed = Number.parseFloat(rawRow[asset.csv_column] ?? rawRow[asset.id] ?? "");
      numRow[asset.id] = Number.isFinite(parsed) ? parsed : asset.nominal_value;
    }
    rows.push(numRow);
    timestamps.push(tsCol && rawRow[tsCol] ? rawRow[tsCol] : new Date(Date.UTC(2026, 11, 1, 8, 0, i)).toISOString());
  }

  const loaded: LoadedFactory = { manifest, rows, timestamps };
  _factoryCache.set(factoryId, loaded);
  return loaded;
}

export function listBundledEnterprises(): EnterpriseManifest[] {
  if (_bundledEnterprisesListCache) return _bundledEnterprisesListCache;
  if (!fs.existsSync(ENTERPRISES_DIR)) return [];
  const files = fs.readdirSync(ENTERPRISES_DIR).filter((f) => f.endsWith(".json")).sort();
  _bundledEnterprisesListCache = files.map((f) => loadBundledEnterprise(f.replace(/\.json$/, "")));
  return _bundledEnterprisesListCache;
}

export function loadBundledEnterprise(enterpriseId: string): EnterpriseManifest {
  const cached = _enterpriseCache.get(enterpriseId);
  if (cached) return cached;
  const fpath = resolveConfinedPath(ENTERPRISES_DIR, `${enterpriseId}.json`);
  if (!fs.existsSync(fpath)) {
    throw new Error(`Enterprise '${enterpriseId}' not found.`);
  }
  const raw = JSON.parse(fs.readFileSync(fpath, "utf-8")) as Omit<EnterpriseManifest, "topo_order"> & {
    topo_order?: string[];
  };
  const topo = raw.topo_order && raw.topo_order.length > 0 ? raw.topo_order : topoSortEnterprise(raw);
  const ent: EnterpriseManifest = {
    enterprise_id: raw.enterprise_id,
    enterprise_name: raw.enterprise_name,
    industry: raw.industry,
    description: raw.description,
    factory_ids: raw.factory_ids,
    factory_roles: raw.factory_roles ?? {},
    tick_offsets: raw.tick_offsets ?? {},
    inter_system_links: raw.inter_system_links ?? [],
    topo_order: topo,
  };
  _enterpriseCache.set(enterpriseId, ent);
  return ent;
}

export function computeEnterpriseTopoOrder(ent: Omit<EnterpriseManifest, "topo_order">): string[] {
  return topoSortEnterprise(ent);
}

export class LiveFactoryReplayer {
  readonly loaded: LoadedFactory;
  tickIndex: number;
  readonly baselines: Record<string, [number, number]> = {};

  constructor(loaded: LoadedFactory, initialTick = 0) {
    this.loaded = loaded;
    this.tickIndex = Math.max(0, Math.min(initialTick, Math.max(0, loaded.rows.length - 1)));
    const target = loaded.manifest.target_metric;
    const healthy = loaded.rows.filter((r) => (r[target] ?? 0) < 0.2);
    const baseRows = healthy.length >= 15 ? healthy : loaded.rows.slice(0, Math.min(100, Math.max(20, Math.floor(loaded.rows.length / 4))));
    for (const asset of loaded.manifest.assets) {
      this.baselines[asset.id] = computeRobustBaseline(baseRows.map((r) => r[asset.id] ?? asset.nominal_value));
    }
  }

  get totalTicks(): number {
    return this.loaded.rows.length;
  }

  seek(tick: number): TelemetryTick {
    this.tickIndex = Math.max(0, Math.min(tick, this.totalTicks - 1));
    return this.currentTick();
  }

  step(delta = 1): TelemetryTick {
    return this.seek(this.tickIndex + delta);
  }

  currentTick(): TelemetryTick {
    const row = this.loaded.rows[this.tickIndex] ?? {};
    const man = this.loaded.manifest;
    const values: Record<string, number> = {};
    const zScores: Record<string, number> = {};
    const anomalous: string[] = [];

    for (const asset of man.assets) {
      const val = row[asset.id] ?? asset.nominal_value;
      values[asset.id] = Number(val.toFixed(4));
      const [med, scale] = this.baselines[asset.id] ?? [asset.nominal_value, 1];
      const z = (val - med) / scale;
      zScores[asset.id] = Number(z.toFixed(3));
      if (asset.id !== man.target_metric && asset.id !== man.yield_metric && Math.abs(z) >= 2.2) {
        anomalous.push(asset.id);
      }
    }

    const risk = Math.max(0, Math.min(1, row[man.target_metric] ?? 0));
    return {
      factory_id: man.factory_id,
      tick_index: this.tickIndex,
      total_ticks: this.totalTicks,
      timestamp: this.loaded.timestamps[this.tickIndex] ?? new Date().toISOString(),
      values,
      z_scores: zScores,
      anomalous_assets: anomalous,
      is_fault_active: risk >= 0.25 || anomalous.length >= 2,
      failure_risk: Number(risk.toFixed(4)),
    };
  }

  getRecentValues(endTick: number, count: number): Record<string, number[]> {
    const start = Math.max(0, endTick - count + 1);
    const out: Record<string, number[]> = {};
    for (const asset of this.loaded.manifest.assets) {
      out[asset.id] = [];
      for (let i = start; i <= endTick; i++) {
        out[asset.id].push(Number((this.loaded.rows[i]?.[asset.id] ?? asset.nominal_value).toFixed(4)));
      }
    }
    return out;
  }

  getWindow(endTick: number, windowSize: number): Record<string, number>[] {
    const end = Math.max(0, Math.min(endTick, this.totalTicks - 1));
    const start = Math.max(0, end - windowSize + 1);
    return this.loaded.rows.slice(start, end + 1);
  }
}

export function getFactoryTemplate() {
  const sample = loadBundledFactory("multistage_line");
  const cols = ["timestamp", ...sample.manifest.assets.map((a) => a.csv_column)];
  const csvLines = [cols.join(",")];
  for (let i = 0; i < Math.min(40, sample.rows.length); i++) {
    const row = sample.rows[i];
    csvLines.push([sample.timestamps[i], ...sample.manifest.assets.map((a) => (row[a.id] ?? a.nominal_value).toFixed(4))].join(","));
  }
  return {
    manifest_template: sample.manifest,
    sample_csv: csvLines.join("\n"),
    instructions: "Upload a CSV (>= 25 rows, >= 2 numeric columns) with an optional factory.json manifest and Markdown/PDF SOP.",
  };
}

export function importCustomFactory(
  csvText: string,
  factoryName: string,
  manifestText?: string | null
): LoadedFactory {
  const { headers, dataRows } = parseCsvText(csvText);
  if (dataRows.length < 25) {
    throw new Error(`CSV must contain at least 25 rows (found ${dataRows.length}).`);
  }
  const slug =
    factoryName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "custom_factory";

  // Helper: linearly interpolate isolated NaN/missing values along a column without fabricating zeros
  const interpolateSeries = (rawSeries: (number | null)[], fallbackValue: number): { values: number[]; imputedCount: number } => {
    const out = new Array<number>(rawSeries.length);
    let imputedCount = 0;
    const finiteIdx: number[] = [];
    for (let i = 0; i < rawSeries.length; i++) {
      if (rawSeries[i] !== null) finiteIdx.push(i);
    }
    if (finiteIdx.length === 0) {
      out.fill(fallbackValue);
      return { values: out, imputedCount: rawSeries.length };
    }
    let ptr = 0;
    for (let i = 0; i < rawSeries.length; i++) {
      const v = rawSeries[i];
      if (v !== null) {
        out[i] = v;
        while (ptr < finiteIdx.length && finiteIdx[ptr] < i) ptr += 1;
        continue;
      }
      imputedCount += 1;
      while (ptr < finiteIdx.length && finiteIdx[ptr] < i) ptr += 1;
      const nextIdx = ptr < finiteIdx.length ? finiteIdx[ptr] : -1;
      const prevIdx = ptr > 0 ? finiteIdx[ptr - 1] : -1;
      if (prevIdx >= 0 && nextIdx >= 0 && nextIdx > prevIdx) {
        const w = (i - prevIdx) / (nextIdx - prevIdx);
        out[i] = (rawSeries[prevIdx] as number) * (1 - w) + (rawSeries[nextIdx] as number) * w;
      } else if (prevIdx >= 0) {
        out[i] = rawSeries[prevIdx] as number;
      } else if (nextIdx >= 0) {
        out[i] = rawSeries[nextIdx] as number;
      } else {
        out[i] = fallbackValue;
      }
    }
    return { values: out, imputedCount };
  };

  if (manifestText) {
    const parsedMan = normalizeManifest(JSON.parse(manifestText) as Partial<FactoryManifest>, slug);
    const tsCol = headers.find((h) => h.toLowerCase() === "timestamp" || h.toLowerCase() === "datetime");
    const colSeries: Record<string, number[]> = {};
    let totalImputed = 0;
    for (const a of parsedMan.assets) {
      const rawVals = dataRows.map((r) => {
        const v = Number.parseFloat(r[a.csv_column] ?? r[a.id] ?? "");
        return Number.isFinite(v) ? v : null;
      });
      const interp = interpolateSeries(rawVals, a.nominal_value);
      colSeries[a.id] = interp.values;
      totalImputed += interp.imputedCount;
    }
    const rows: Record<string, number>[] = [];
    const timestamps: string[] = [];
    for (let i = 0; i < dataRows.length; i++) {
      const numRow: Record<string, number> = {};
      for (const a of parsedMan.assets) {
        numRow[a.id] = colSeries[a.id][i];
      }
      rows.push(numRow);
      timestamps.push(tsCol && dataRows[i][tsCol] ? dataRows[i][tsCol] : new Date(Date.UTC(2026, 11, 1, 8, 0, i)).toISOString());
    }
    return {
      manifest: parsedMan,
      rows,
      timestamps,
      assumptions: {
        row_count: rows.length,
        raw_column_count: headers.length,
        selected_asset_ids: parsedMan.assets.map((a) => a.id),
        dropped_columns: headers.filter((h) => !parsedMan.assets.some((a) => a.csv_column === h)),
        target_source: "real_column",
        target_column_name: parsedMan.target_metric,
        bounds_inferred_from_percentile: false,
        warnings:
          totalImputed > 0
            ? [`Linearly interpolated ${totalImputed} missing sensor reading(s) across uploaded rows.`]
            : [],
      },
    };
  }

  // Auto-infer manifest from numeric CSV columns (filtering timestamp, sparse, and zero-variance constant columns)
  const numericCols: string[] = [];
  const droppedCols: string[] = [];
  const constantCols: string[] = [];
  for (const h of headers) {
    if (h.toLowerCase() === "timestamp" || h.toLowerCase() === "datetime" || h.toLowerCase() === "time") {
      droppedCols.push(h);
      continue;
    }
    const vals = dataRows.map((r) => Number.parseFloat(r[h])).filter((v) => Number.isFinite(v));
    if (vals.length < Math.floor(dataRows.length * 0.8)) {
      droppedCols.push(h);
      continue;
    }
    if (stdDev(vals) <= 1e-8) {
      droppedCols.push(h);
      constantCols.push(h);
      continue;
    }
    numericCols.push(h);
  }
  if (numericCols.length < 2) {
    throw new Error("CSV must have at least 2 non-constant numeric columns.");
  }

  const targetCandidate = numericCols.find((c) => /risk|anomaly|fault|fail/i.test(c));
  const targetMetric = targetCandidate ?? "failure_risk";
  const selectedCols = numericCols.slice(0, 12);

  // Linearly interpolate missing values per column and compute robust baselines strictly over finite readings
  const interpolatedCols: Record<string, number[]> = {};
  const baselines: Record<string, [number, number]> = {};
  let totalImputed = 0;

  for (const col of selectedCols) {
    const rawVals = dataRows.map((r) => {
      const v = Number.parseFloat(r[col]);
      return Number.isFinite(v) ? v : null;
    });
    const finiteVals = rawVals.filter((v): v is number => v !== null);
    const fallbackMed = median(finiteVals);
    const interp = interpolateSeries(rawVals, fallbackMed);
    interpolatedCols[col] = interp.values;
    totalImputed += interp.imputedCount;
    const earlyFinite = finiteVals.slice(0, Math.min(50, finiteVals.length));
    baselines[col] = computeRobustBaseline(earlyFinite.length >= 5 ? earlyFinite : finiteVals);
  }

  const assets: AssetSpec[] = selectedCols.map((col, idx) => {
    const vals = interpolatedCols[col];
    const sorted = [...vals].sort((a, b) => a - b);
    const minV = sorted[0] ?? 0;
    const maxV = sorted[sorted.length - 1] ?? 1;
    const span = Math.max(maxV - minV, 1e-3);
    const med = median(vals);
    const isTarget = col === targetMetric;
    const stage = isTarget ? "output" : idx < selectedCols.length / 3 ? "start" : idx < (2 * selectedCols.length) / 3 ? "middle" : "end";
    return {
      id: col,
      label: col.replace(/_/g, " "),
      csv_column: col,
      asset_type: isTarget ? "risk_monitor" : idx === 0 ? "plc_controller" : "pipe_flow",
      domain_type: isTarget ? "TARGET_METRIC" : idx < 2 ? "SOFTWARE_PLC_CONTROL" : "OBSERVABLE_ONLY",
      stage,
      unit: isTarget ? "prob" : "",
      bounds: {
        min: Number((isTarget ? 0 : minV - 0.1 * span).toFixed(4)),
        max: Number((isTarget ? 1 : maxV + 0.1 * span).toFixed(4)),
        danger_above: Number((isTarget ? 0.25 : sorted[Math.floor(sorted.length * 0.92)] ?? maxV).toFixed(4)),
        danger_below: null,
      },
      nominal_value: Number(med.toFixed(4)),
      position_3d: [idx * 2 - 4, 0, 0],
    };
  });

  if (!targetCandidate) {
    assets.push({
      id: "failure_risk",
      label: "Inferred Failure Risk",
      csv_column: "failure_risk",
      asset_type: "risk_monitor",
      domain_type: "TARGET_METRIC",
      stage: "output",
      unit: "prob",
      bounds: { min: 0, max: 1, danger_above: 0.25, danger_below: null },
      nominal_value: 0.03,
      position_3d: [selectedCols.length * 2 - 4, 0, 0],
    });
  }

  const tsCol = headers.find((h) => h.toLowerCase() === "timestamp" || h.toLowerCase() === "datetime");
  const rows: Record<string, number>[] = [];
  const timestamps: string[] = [];
  for (let i = 0; i < dataRows.length; i++) {
    const numRow: Record<string, number> = {};
    let maxZ = 0;
    for (const col of selectedCols) {
      const val = interpolatedCols[col][i];
      numRow[col] = val;
      if (col !== targetMetric) {
        const z = Math.abs((val - baselines[col][0]) / baselines[col][1]);
        maxZ = Math.max(maxZ, z);
      }
    }
    if (!targetCandidate) {
      numRow["failure_risk"] = Number((1 / (1 + Math.exp(-(maxZ - 2.6)))).toFixed(4));
    }
    rows.push(numRow);
    timestamps.push(tsCol && dataRows[i][tsCol] ? dataRows[i][tsCol] : new Date(Date.UTC(2026, 11, 1, 8, 0, i)).toISOString());
  }

  // Data-driven PCMCI lag-conditioned DAG discovery (replaces naive sequential CSV column chain)
  const pipes = inferDataDrivenPipes(rows, assets, targetMetric, 2);

  const warnings: string[] = [];
  if (!targetCandidate) {
    warnings.push("No explicit risk/anomaly column found; synthesized failure_risk from robust z-scores.");
  }
  if (constantCols.length > 0) {
    warnings.push(`Dropped ${constantCols.length} constant zero-variance column(s): ${constantCols.slice(0, 5).join(", ")}.`);
  }
  if (totalImputed > 0) {
    warnings.push(`Linearly interpolated ${totalImputed} missing sensor reading(s) without zero-filling.`);
  }

  const manifest: FactoryManifest = {
    factory_id: slug,
    factory_name: factoryName,
    description: "Auto-inferred custom industrial telemetry line.",
    target_metric: targetMetric,
    yield_metric: null,
    sampling_interval_sec: 1.0,
    assets,
    pipes,
    sop_docs: [],
    is_auto_inferred: true,
  };

  return {
    manifest,
    rows,
    timestamps,
    assumptions: {
      row_count: rows.length,
      raw_column_count: headers.length,
      selected_asset_ids: assets.map((a) => a.id),
      dropped_columns: droppedCols,
      target_source: targetCandidate ? "real_column" : "heuristic_zscore",
      target_column_name: targetMetric,
      bounds_inferred_from_percentile: true,
      warnings,
    },
  };
}
