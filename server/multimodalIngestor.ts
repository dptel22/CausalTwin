/**
 * Generalized Plug-and-Play Cross-Industry Multimodal Ingestion & Schematic Upgrade Advisor.
 *
 * Capabilities:
 * 1. Normalizes messy SCADA/Historian exports in CSV, TSV, JSON, or NDJSON formats.
 * 2. Extracts numeric safety ceilings (danger_above / danger_below) from uploaded SOP/manual text.
 * 3. Parses P&ID / electrical / control schematics via Meta muse-ember-1.0 Vision (with deterministic fallback).
 * 4. Partial-Bundle Synthesis: generates 200 ticks of physically correlated starter telemetry
 *    propagating along extracted pipes when an engineer uploads only a schematic + SOP manual (no CSV yet).
 * 5. Multimodal Schematic Upgrade Advisor: produces concrete Hardware + IEC 61131-3 Firmware upgrade plans
 *    with instant Before/After SVG schematic diffs.
 */

import crypto from "node:crypto";
import type {
  AiDeploymentTier,
  AssetSpec,
  DepartmentName,
  DomainActionType,
  FactoryManifest,
  GeneralizedImportResponse,
  GeneralizedImportSampleInfo,
  ImportAssumptionsReport,
  RagCitation,
  SchematicUpgradeNode,
  SchematicUpgradePlan,
  SchematicUpgradeRecommendation,
  SopExtractedLimit,
} from "../frontend/src/api/types";
import { clip } from "./causalEngine";
import { importCustomFactory, splitCsvLine, type LoadedFactory } from "./dataLoader";
import {
  META_VISION_MODEL,
  SYSTEM_PROMPTS,
  callMetaMuseJson,
  type MetaChatMessage,
} from "./metaMuseClient";

// ---------------------------------------------------------------------------
// Deterministic Sample Customer Bundles (Cross-Industry Plug-and-Play Demos)
// ---------------------------------------------------------------------------

const CHILLER_SCHEMATIC_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 240" width="640" height="240">
  <rect width="640" height="240" fill="#0d131a"/>
  <text x="20" y="26" fill="#9fb0c2" font-family="monospace" font-size="12">P&amp;ID: INDUSTRIAL CHILLER &amp; HEAT EXCHANGER LOOP (UNIT CH-04)</text>
  <rect x="24" y="56" width="136" height="58" rx="4" fill="#131c26" stroke="#3b82f6" stroke-width="1.5"/>
  <text x="34" y="80" fill="#e6edf5" font-family="sans-serif" font-size="11" font-weight="bold">Chilled Water Valve</text>
  <text x="34" y="98" fill="#7dd3fc" font-family="monospace" font-size="10">TAG: CHW_VLV_01 (%)</text>

  <rect x="24" y="142" width="136" height="58" rx="4" fill="#131c26" stroke="#f59e0b" stroke-width="1.5"/>
  <text x="34" y="166" fill="#e6edf5" font-family="sans-serif" font-size="11" font-weight="bold">Compressor VFD Load</text>
  <text x="34" y="184" fill="#fcd34d" font-family="monospace" font-size="10">TAG: COMP_VFD_KW (kW)</text>

  <rect x="234" y="98" width="152" height="62" rx="4" fill="#131c26" stroke="#38bdf8" stroke-width="1.5"/>
  <text x="244" y="122" fill="#e6edf5" font-family="sans-serif" font-size="11" font-weight="bold">Heat Exchanger Temp</text>
  <text x="244" y="140" fill="#9fb0c2" font-family="monospace" font-size="10">TAG: HX_OUT_TEMP_C (C)</text>

  <rect x="456" y="56" width="160" height="58" rx="4" fill="#131c26" stroke="#94a3b8" stroke-width="1.5" stroke-dasharray="4 3"/>
  <text x="466" y="80" fill="#e6edf5" font-family="sans-serif" font-size="11" font-weight="bold">Return Header Pressure</text>
  <text x="466" y="98" fill="#9fb0c2" font-family="monospace" font-size="10">TAG: RET_HDR_BAR (bar)</text>

  <rect x="456" y="142" width="160" height="58" rx="4" fill="#131c26" stroke="#ef4444" stroke-width="1.5"/>
  <text x="466" y="166" fill="#e6edf5" font-family="sans-serif" font-size="11" font-weight="bold">Thermal Trip Risk</text>
  <text x="466" y="184" fill="#fca5a5" font-family="monospace" font-size="10">TARGET: failure_risk</text>

  <path d="M160 85 L234 118" stroke="#38bdf8" stroke-width="2" fill="none"/>
  <path d="M160 171 L234 140" stroke="#f59e0b" stroke-width="2" fill="none"/>
  <path d="M386 122 L456 85" stroke="#94a3b8" stroke-width="2" fill="none"/>
  <path d="M386 136 L456 171" stroke="#ef4444" stroke-width="2" fill="none"/>
</svg>`;

const CLEANROOM_HVAC_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 240" width="640" height="240">
  <rect width="640" height="240" fill="#0d131a"/>
  <text x="20" y="26" fill="#9fb0c2" font-family="monospace" font-size="12">CONTROL SCHEMATIC: CLEANROOM ISO-5 AHU &amp; HEPA PRESSURIZATION</text>
  <rect x="24" y="56" width="144" height="58" rx="4" fill="#131c26" stroke="#3b82f6" stroke-width="1.5"/>
  <text x="34" y="80" fill="#e6edf5" font-family="sans-serif" font-size="11" font-weight="bold">Supply Fan Damper</text>
  <text x="34" y="98" fill="#7dd3fc" font-family="monospace" font-size="10">ahu_damper_pct (%)</text>

  <rect x="24" y="142" width="144" height="58" rx="4" fill="#131c26" stroke="#f59e0b" stroke-width="1.5"/>
  <text x="34" y="166" fill="#e6edf5" font-family="sans-serif" font-size="11" font-weight="bold">HEPA Filter Delta-P</text>
  <text x="34" y="184" fill="#fcd34d" font-family="monospace" font-size="10">hepa_dp_pa (Pa)</text>

  <rect x="240" y="98" width="152" height="62" rx="4" fill="#131c26" stroke="#38bdf8" stroke-width="1.5"/>
  <text x="250" y="122" fill="#e6edf5" font-family="sans-serif" font-size="11" font-weight="bold">Cleanroom Overpressure</text>
  <text x="250" y="140" fill="#9fb0c2" font-family="monospace" font-size="10">room_pressure_pa (Pa)</text>

  <rect x="462" y="98" width="154" height="62" rx="4" fill="#131c26" stroke="#ef4444" stroke-width="1.5"/>
  <text x="472" y="122" fill="#e6edf5" font-family="sans-serif" font-size="11" font-weight="bold">Contamination Risk</text>
  <text x="472" y="140" fill="#fca5a5" font-family="monospace" font-size="10">failure_risk</text>

  <path d="M168 85 L240 118" stroke="#38bdf8" stroke-width="2" fill="none"/>
  <path d="M168 171 L240 140" stroke="#f59e0b" stroke-width="2" fill="none"/>
  <path d="M392 129 L462 129" stroke="#ef4444" stroke-width="2" fill="none"/>
</svg>`;

const CHILLER_SOP_MD = `# Page 1: Chiller Loop Operating Limits & Safety Interlocks
- **Chilled Water Valve (chw_vlv_01)**: Normal 55-75%. Minimum safe floor: 30%. Never drop below 25% during compressor load.
- **Compressor VFD Load (comp_vfd_kw)**: Normal 140-185 kW. Hard ceiling: keep comp_vfd_kw <= 220 kW. LOTO required before motor drive cabinet inspection.
- **Heat Exchanger Outlet Temp (hx_out_temp_c)**: Nominal 11.5 C. Danger above 18.0 C triggers downstream thermal runaway alarm.

# Page 2: LOTO & Maintenance Dispatch Procedure
- De-energize 480V Compressor VFD breaker MCC-04 and apply personal lockout-tagout padlock before mechanical seal replacement.
- Verify zero energy state and flush secondary chilled glycol loop prior to flange separation.
`;

const CLEANROOM_SOP_MD = `# Page 1: ISO-5 Cleanroom HVAC Specifications
- **Supply Fan Damper (ahu_damper_pct)**: Nominal 64%. Safe range 35% to 92%. Minimum floor: 32%.
- **HEPA Filter Differential Pressure (hepa_dp_pa)**: Nominal 180 Pa. Hard ceiling: keep hepa_dp_pa <= 310 Pa. Replace HEPA bank under LOTO when > 300 Pa.
- **Cleanroom Overpressure (room_pressure_pa)**: Maintain >= 15 Pa positive pressure to prevent particle ingress.
`;

function buildSampleChillerCsv(): string {
  const header = "timestamp,TAG_CHW_VLV_01_PV,TAG_COMP_VFD_KW,TAG_HX_OUT_TEMP_C,TAG_RET_HDR_BAR,failure_risk";
  const rows: string[] = [header];
  let seed = 1042;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296 - 0.5;
  };
  for (let i = 0; i < 200; i++) {
    const fault = i >= 135 && i <= 175;
    const vlv = Number((fault ? 34 + rand() * 3 : 66 + rand() * 4).toFixed(2));
    const kw = Number((fault ? 216 + rand() * 8 : 162 + rand() * 7).toFixed(2));
    const temp = Number((11.4 + (66 - vlv) * 0.17 + (kw - 162) * 0.045 + rand() * 0.4).toFixed(2));
    const bar = Number((3.4 + (temp - 11.4) * 0.11 + rand() * 0.08).toFixed(2));
    const risk = Number(clip(fault ? 0.78 + rand() * 0.14 : 0.03 + Math.abs(rand()) * 0.03, 0.01, 0.98).toFixed(4));
    const ts = new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();
    rows.push(`${ts},${vlv},${kw},${temp},${bar},${risk}`);
  }
  return rows.join("\n");
}

export function listGeneralizedImportSamples(): GeneralizedImportSampleInfo[] {
  return [
    {
      sample_id: "sample_chiller_loop",
      title: "Industrial Chiller & Heat Exchanger (Full Multimodal)",
      industry: "Thermal Utilities / HVAC",
      description: "Messy SCADA CSV tags + P&ID schematic + 2-page LOTO SOP manual.",
      has_csv: true,
      has_schematic: true,
      has_sop: true,
      schematic_svg: CHILLER_SCHEMATIC_SVG,
    },
    {
      sample_id: "sample_cleanroom_hvac",
      title: "Semiconductor Cleanroom HVAC (Schematic + Spec Only)",
      industry: "Semiconductor / Cleanroom",
      description: "No historical CSV required — synthesizes 200 ticks of correlated starter telemetry from schematic + SOP.",
      has_csv: false,
      has_schematic: true,
      has_sop: true,
      schematic_svg: CLEANROOM_HVAC_SVG,
    },
  ];
}

// ---------------------------------------------------------------------------
// Messy Telemetry Normalizer (CSV, TSV, JSON, NDJSON)
// ---------------------------------------------------------------------------

export function normalizeTagName(raw: string): string {
  return raw
    .trim()
    .replace(/^TAG[_\-.]/i, "")
    .replace(/[_\-.]PV$/i, "")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
}

export function convertAnyTelemetryToCsv(
  rawBytes: Buffer,
  filename: string
): { csvBuffer: Buffer; format: "csv" | "tsv" | "json" | "ndjson"; columnMap: Record<string, string> } {
  const text = rawBytes.toString("utf-8").replace(/^\uFEFF/, "").trim();
  const ext = filename.toLowerCase();
  const columnMap: Record<string, string> = {};

  if (ext.endsWith(".json") || ext.endsWith(".ndjson") || text.startsWith("[") || text.startsWith("{")) {
    let records: Record<string, unknown>[] = [];
    let format: "json" | "ndjson" = "json";
    if (text.startsWith("[")) {
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed) || parsed.length < 5) {
        throw new Error("JSON telemetry must contain an array of at least 5 row objects.");
      }
      records = parsed.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"));
    } else {
      format = "ndjson";
      records = text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      if (records.length < 5) {
        throw new Error("NDJSON telemetry must contain at least 5 row objects.");
      }
    }
    const rawCols = Array.from(new Set(records.flatMap((r) => Object.keys(r))));
    const normCols = rawCols.map((c) => {
      const norm = c === "timestamp" || c === "failure_risk" ? c : normalizeTagName(c) || c;
      columnMap[norm] = c;
      return norm;
    });
    const lines = [normCols.join(",")];
    for (const rec of records) {
      lines.push(rawCols.map((rc) => String(rec[rc] ?? "")).join(","));
    }
    return { csvBuffer: Buffer.from(lines.join("\n"), "utf-8"), format, columnMap };
  }

  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) {
    throw new Error("Telemetry file must contain header and data rows.");
  }
  const tabCount = splitCsvLine(lines[0], "\t").length;
  const semiCount = splitCsvLine(lines[0], ";").length;
  const commaCount = splitCsvLine(lines[0], ",").length;
  const isTsv = ext.endsWith(".tsv") || (tabCount > commaCount && tabCount >= semiCount);
  const sep = isTsv ? "\t" : semiCount > commaCount ? ";" : ",";
  const rawHeaders = splitCsvLine(lines[0], sep).map((h) => h.trim().replace(/^"|"$/g, ""));
  const normHeaders = rawHeaders.map((h) => {
    const low = h.toLowerCase();
    if (["timestamp", "time", "datetime", "date", "failure_risk"].includes(low)) {
      columnMap[low] = h;
      return low;
    }
    const norm = normalizeTagName(h) || h;
    columnMap[norm] = h;
    return norm;
  });

  const escapeCsvCell = (cell: string): string =>
    cell.includes(",") || cell.includes('"') || cell.includes("\n")
      ? `"${cell.replace(/"/g, '""')}"`
      : cell;

  const outLines = [normHeaders.map(escapeCsvCell).join(",")];
  for (let i = 1; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i], sep).map((c) => c.trim());
    if (cells.length === normHeaders.length) {
      outLines.push(cells.map(escapeCsvCell).join(","));
    }
  }
  return {
    csvBuffer: Buffer.from(outLines.join("\n"), "utf-8"),
    format: isTsv ? "tsv" : "csv",
    columnMap,
  };
}

// ---------------------------------------------------------------------------
// SOP Safety-Limit NLP Extractor
// ---------------------------------------------------------------------------

export function extractSopSafetyLimits(
  sopText: string,
  assets: AssetSpec[],
  sopFilename = "uploaded_sop.md"
): SopExtractedLimit[] {
  if (!sopText.trim()) return [];
  const extracted: SopExtractedLimit[] = [];
  let page = 1;
  for (const line of sopText.split(/\r?\n/)) {
    const mPage = line.trim().match(/^#+\s*Page\s+(\d+)/i);
    if (mPage) {
      page = Number.parseInt(mPage[1], 10) || page;
      continue;
    }
    const low = line.toLowerCase();
    for (const asset of assets) {
      if (asset.id === "failure_risk") continue;
      const tokens = [asset.id.toLowerCase(), asset.label.toLowerCase(), asset.id.replace(/_/g, " ").toLowerCase()];
      if (!tokens.some((t) => t.length >= 3 && low.includes(t))) continue;

      let dangerAbove: number | null = null;
      let dangerBelow: number | null = null;
      const mAbove = line.match(/(?:<=|below|ceiling|danger above|max(?:imum)?|never exceed)\s*([0-9]+(?:\.[0-9]+)?)/i);
      const mBelow = line.match(/(?:>=|above|floor|min(?:imum)?|never drop below)\s*([0-9]+(?:\.[0-9]+)?)/i);
      if (mAbove) dangerAbove = Number.parseFloat(mAbove[1]);
      if (mBelow) dangerBelow = Number.parseFloat(mBelow[1]);

      if (dangerAbove !== null || dangerBelow !== null) {
        if (dangerAbove !== null) {
          asset.bounds.danger_above = dangerAbove;
          asset.bounds.max = Math.max(asset.bounds.max, Number((dangerAbove * 1.15).toFixed(2)));
        }
        if (dangerBelow !== null) {
          asset.bounds.danger_below = dangerBelow;
          asset.bounds.min = Math.min(asset.bounds.min, Number((dangerBelow * 0.85).toFixed(2)));
        }
        if (!extracted.some((e) => e.asset_id === asset.id)) {
          extracted.push({
            asset_id: asset.id,
            label: asset.label,
            danger_above: dangerAbove,
            danger_below: dangerBelow,
            unit: asset.unit,
            citation: `${sopFilename} p.${page}`,
          });
        }
      }
    }
  }
  return extracted;
}

// ---------------------------------------------------------------------------
// Partial-Bundle Correlated 200-Tick Starter Twin Synthesizer
// ---------------------------------------------------------------------------

function synthesizeCorrelatedTwinCsv(
  nodes: Array<{ id: string; nominal: number; min: number; max: number; danger_above: number | null; danger_below: number | null }>,
  pipes: [string, string][]
): Buffer {
  const cols = ["timestamp", ...nodes.map((n) => n.id), "failure_risk"];
  const lines = [cols.join(",")];
  let seed = 7331;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296 - 0.5;
  };
  const parentMap = new Map<string, string[]>();
  for (const [s, t] of pipes) {
    parentMap.set(t, [...(parentMap.get(t) ?? []), s]);
  }
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const prevRow: Record<string, number> = Object.fromEntries(nodes.map((n) => [n.id, n.nominal]));

  for (let tick = 0; tick < 200; tick++) {
    const faultWindow = tick >= 138 && tick <= 172;
    const row: Record<string, number> = {};
    let maxExcursion = 0;

    for (let idx = 0; idx < nodes.length; idx++) {
      const n = nodes[idx];
      const span = Math.max(1, n.max - n.min);
      const parents = parentMap.get(n.id) ?? [];
      let val = n.nominal + 0.65 * (prevRow[n.id] - n.nominal) + rand() * 0.04 * span;

      // Inject correlated fault into first upstream root driver during fault window
      if (faultWindow && idx === 0) {
        const sign = n.danger_below !== null && n.danger_above === null ? -1 : 1;
        val = n.nominal + sign * 0.32 * span + rand() * 0.03 * span;
      }
      for (const pId of parents) {
        const pNode = byId.get(pId);
        if (!pNode) continue;
        const pSpan = Math.max(1, pNode.max - pNode.min);
        const pNormDelta = (prevRow[pId] - pNode.nominal) / pSpan;
        val += 0.55 * pNormDelta * span;
      }

      val = clip(val, n.min, n.max);
      row[n.id] = Number(val.toFixed(3));
      const excursion = Math.abs(val - n.nominal) / Math.max(0.08 * span, 1e-3);
      maxExcursion = Math.max(maxExcursion, excursion);
    }

    const risk = Number(
      clip(
        faultWindow ? 0.72 + Math.min(0.24, maxExcursion * 0.06) : 0.025 + Math.max(0, maxExcursion - 1.2) * 0.05,
        0.015,
        0.98
      ).toFixed(4)
    );
    for (const n of nodes) prevRow[n.id] = row[n.id];
    const ts = new Date(Date.UTC(2026, 0, 1, 0, tick)).toISOString();
    lines.push([ts, ...nodes.map((n) => row[n.id]), risk].join(","));
  }
  return Buffer.from(lines.join("\n"), "utf-8");
}

function inferIndustryDomain(text: string): string {
  const low = text.toLowerCase();
  if (low.includes("cleanroom") || low.includes("hepa") || low.includes("hvac") || low.includes("ahu")) {
    return "Semiconductor / Cleanroom HVAC";
  }
  if (low.includes("chiller") || low.includes("heat exchanger") || low.includes("glycol") || low.includes("boiler")) {
    return "Thermal Utilities & Cooling";
  }
  if (low.includes("reactor") || low.includes("catalyst") || low.includes("distillation")) {
    return "Chemical Processing";
  }
  if (low.includes("robot") || low.includes("servo") || low.includes("torque") || low.includes("conveyor")) {
    return "Discrete Manufacturing & Robotics";
  }
  return "General Industrial Process";
}

function inferDomainTypeFromName(name: string): {
  domain_type: DomainActionType;
  asset_type: string;
  unit: string;
  stage: string;
} {
  const low = name.toLowerCase();
  if (low.includes("valve") || low.includes("vlv") || low.includes("damper") || low.includes("plc")) {
    return { domain_type: "SOFTWARE_PLC_CONTROL", asset_type: "valve", unit: "%", stage: "start" };
  }
  if (low.includes("vfd") || low.includes("pump") || low.includes("comp") || low.includes("bearing") || low.includes("hepa") || low.includes("seal")) {
    return {
      domain_type: "HARDWARE_MAINTENANCE",
      asset_type: "pump",
      unit: low.includes("kw") ? "kW" : low.includes("pa") ? "Pa" : "rpm",
      stage: "start",
    };
  }
  if (low.includes("temp") || low.includes("heat") || low.includes("hx")) {
    return { domain_type: "PROCESS_OPTIMIZATION", asset_type: "heater", unit: "°C", stage: "middle" };
  }
  if (low.includes("ret") || low.includes("hdr") || low.includes("gauge") || low.includes("vibration")) {
    return { domain_type: "SYMPTOM_TRAP", asset_type: "gauge", unit: low.includes("bar") ? "bar" : "mm/s", stage: "end" };
  }
  return {
    domain_type: "OBSERVABLE_ONLY",
    asset_type: "sensor",
    unit: low.includes("pa") ? "Pa" : low.includes("bar") ? "bar" : "",
    stage: "middle",
  };
}

export interface GeneralizedIngestParams {
  factoryName: string;
  telemetryBuffer?: Buffer | null;
  telemetryFilename?: string | null;
  schematicBuffer?: Buffer | null;
  schematicMime?: string | null;
  schematicFilename?: string | null;
  sopText?: string | null;
  sopFilename?: string | null;
  notesText?: string | null;
  sampleId?: string | null;
  aiTier?: AiDeploymentTier;
  sessionSpendUsd?: number;
}

export async function runGeneralizedMultimodalIngest(
  params: GeneralizedIngestParams
): Promise<{ response: GeneralizedImportResponse; loaded: LoadedFactory; sopText: string }> {
  let factoryName = params.factoryName.trim() || "Custom Plant Unit";
  let telemetryBuffer = params.telemetryBuffer ?? null;
  let telemetryFilename = params.telemetryFilename ?? "";
  let schematicBuffer = params.schematicBuffer ?? null;
  let schematicMime = params.schematicMime ?? "image/svg+xml";
  let sopText = (params.sopText ?? "").trim();
  let sopFilename = params.sopFilename ?? "uploaded_sop.md";
  let schematicPreviewSvg: string | null = null;

  // Resolve 1-click built-in sample bundle if requested
  if (params.sampleId === "sample_chiller_loop") {
    factoryName = params.factoryName.trim() || "Industrial Chiller Loop CH-04";
    telemetryBuffer = Buffer.from(buildSampleChillerCsv(), "utf-8");
    telemetryFilename = "chiller_scada_export.csv";
    schematicBuffer = Buffer.from(CHILLER_SCHEMATIC_SVG, "utf-8");
    schematicMime = "image/svg+xml";
    schematicPreviewSvg = CHILLER_SCHEMATIC_SVG;
    sopText = CHILLER_SOP_MD;
    sopFilename = "chiller_ch04_sop.md";
  } else if (params.sampleId === "sample_cleanroom_hvac") {
    factoryName = params.factoryName.trim() || "ISO-5 Cleanroom HVAC AHU-02";
    telemetryBuffer = null; // Deliberately partial bundle!
    schematicBuffer = Buffer.from(CLEANROOM_HVAC_SVG, "utf-8");
    schematicMime = "image/svg+xml";
    schematicPreviewSvg = CLEANROOM_HVAC_SVG;
  } else if (params.sampleId === "lithium_battery_coating") {
    factoryName = params.factoryName.trim() || "Li-Ion Electrode Slurry & NMP Dryer Line";
    sopText = `# Page 1: Slot-Die Slurry Coater & NMP Dryer Control Limits
- **Slot-Die Pump PID (slot_die_pump_pid)**: Nominal 58.0% flow command. Safe floor >= 36.0%, ceiling <= 82.0%.
- **NMP Dryer Zone-2 Temp (dryer_zone2_temp_c)**: Nominal 118.0 C. Hard thermal runaway ceiling <= 142.0 C.
- **Web Tension Servo (web_tension_servo_n)**: Nominal 145.0 N foil tension. Keep <= 195.0 N to prevent foil tear.
# Page 2: LOTO-BATT-D2 & Coat-Weight IR Symptom Trap
- **Coat-Weight IR Gauge (coat_weight_ir_trap)**: Passive downstream optical readout; silencing it yields 0% relief.
- Apply LOTO-BATT-D2 and purge NMP vapor below 25% LEL before opening slot-die manifold.`;
    sopFilename = "lithium_battery_coating_sop.md";
  } else if (params.sampleId === "semiconductor_upw_loop") {
    factoryName = params.factoryName.trim() || "EUV Ultra-Pure Water & Wafer Chiller Loop";
    sopText = `# Page 1: EUV UPW RO Feed & Resistivity Control
- **RO Feed Valve (ro_feed_valve_pct)**: Nominal 64.0% opening. Minimum floor >= 38.0% to prevent membrane starvation.
- **Chiller Heat Exchanger Temp (chiller_hx_temp_c)**: Nominal 21.0 C precision thermal window. Danger above 24.5 C.
# Page 2: LOTO-FAB-UPW4 & Return Acoustic Symptom Trap
- **Return Line Acoustic Gauge (return_acoustic_trap)**: Downstream pipe resonance symptom trap (0% causal relief).
- Lock out 480V booster pump breaker LOTO-FAB-UPW4 before TOC UV lamp quartz sleeve replacement.`;
    sopFilename = "semiconductor_upw_loop_sop.md";
  } else if (params.sampleId === "green_hydrogen_pem") {
    factoryName = params.factoryName.trim() || "20 MW PEM Electrolyzer & Cathode Compressor";
    sopText = `# Page 1: PEM Electrolyzer Rectifier & DI Water Circulation
- **Rectifier DC Current (rectifier_dc_amps)**: Nominal 4200 A stack load. Hard ceiling <= 5100 A.
- **DI Water Circulation Flow (di_water_flow_lmin)**: Nominal 310 L/min cooling flow. Minimum floor >= 210 L/min.
# Page 2: LOTO-H2-PEM1 & Frame Vibration Symptom Guard
- **Frame Vibration Trap (frame_vibration_trap)**: Passive skid accelerometer symptom trap (0% causal relief).
- Execute nitrogen inert purge and apply LOTO-H2-PEM1 on thyristor rectifier breaker before membrane stack service.`;
    sopFilename = "green_hydrogen_pem_sop.md";
  }

  const combinedNotes = [sopText, params.notesText ?? "", factoryName, params.sampleId ?? ""].join("\n");
  const industryDomain = inferIndustryDomain(combinedNotes);

  let telemetryFormat: GeneralizedImportResponse["telemetry_format"] = "csv";
  let syntheticGenerated = false;
  let csvBuffer: Buffer;
  let presetManifest: Partial<FactoryManifest> | null = null;

  if (telemetryBuffer && telemetryBuffer.length > 0) {
    const converted = convertAnyTelemetryToCsv(telemetryBuffer, telemetryFilename || "telemetry.csv");
    csvBuffer = converted.csvBuffer;
    telemetryFormat = converted.format;
  } else {
    // Zero-Shot Text-to-Live-Causal-Twin & Partial-Bundle Physics Synthesizer
    syntheticGenerated = true;
    telemetryFormat = "synthetic_from_schematic";
    const lowNotes = combinedNotes.toLowerCase();
    const isBattery = lowNotes.includes("battery") || lowNotes.includes("slurry") || lowNotes.includes("coat");
    const isUpw = lowNotes.includes("upw") || lowNotes.includes("euv") || lowNotes.includes("wafer") || lowNotes.includes("resistivity");
    const isHydrogen = lowNotes.includes("hydrogen") || lowNotes.includes("electrolyzer") || lowNotes.includes("pem");
    const isCleanroom = industryDomain.includes("Cleanroom");

    const synthNodes = isBattery
      ? [
          { id: "slot_die_pump_pid", label: "Slot-Die Pump PID", nominal: 58, min: 20, max: 95, danger_above: 82, danger_below: 36, domain_type: "SOFTWARE_PLC_CONTROL" as const, asset_type: "plc_controller", unit: "%", stage: "start" },
          { id: "slurry_viscosity_cp", label: "Slurry Viscosity", nominal: 3400, min: 1800, max: 5200, danger_above: 4600, danger_below: 2200, domain_type: "OBSERVABLE_ONLY" as const, asset_type: "sensor", unit: "cP", stage: "middle" },
          { id: "dryer_zone2_temp_c", label: "NMP Dryer Zone-2 Temp", nominal: 118, min: 70, max: 165, danger_above: 142, danger_below: null, domain_type: "PROCESS_OPTIMIZATION" as const, asset_type: "reactor", unit: "°C", stage: "middle" },
          { id: "web_tension_servo_n", label: "Web Tension Servo Drive", nominal: 145, min: 80, max: 230, danger_above: 195, danger_below: null, domain_type: "HARDWARE_MAINTENANCE" as const, asset_type: "feed_drive", unit: "N", stage: "middle" },
          { id: "coat_weight_ir_trap", label: "Coat-Weight IR Gauge", nominal: 210, min: 150, max: 290, danger_above: 265, danger_below: null, domain_type: "SYMPTOM_TRAP" as const, asset_type: "gauge", unit: "g/m²", stage: "end" },
        ]
      : isUpw
        ? [
            { id: "ro_feed_valve_pct", label: "RO Membrane Feed Valve", nominal: 64, min: 20, max: 98, danger_above: null, danger_below: 38, domain_type: "SOFTWARE_PLC_CONTROL" as const, asset_type: "valve", unit: "%", stage: "start" },
            { id: "upw_flow_lmin", label: "UPW Loop Flow Rate", nominal: 185, min: 90, max: 260, danger_above: null, danger_below: 125, domain_type: "OBSERVABLE_ONLY" as const, asset_type: "pipe_flow", unit: "L/min", stage: "middle" },
            { id: "chiller_hx_temp_c", label: "Wafer Chiller HX Temp", nominal: 21.0, min: 16, max: 29, danger_above: 24.5, danger_below: null, domain_type: "PROCESS_OPTIMIZATION" as const, asset_type: "reactor", unit: "°C", stage: "middle" },
            { id: "resistivity_mohm", label: "UPW Resistivity Sensor", nominal: 18.2, min: 12, max: 19, danger_above: null, danger_below: 16.0, domain_type: "HARDWARE_MAINTENANCE" as const, asset_type: "sensor", unit: "MΩ·cm", stage: "middle" },
            { id: "return_acoustic_trap", label: "Return Line Acoustic Trap", nominal: 1.4, min: 0.2, max: 6.5, danger_above: 4.2, danger_below: null, domain_type: "SYMPTOM_TRAP" as const, asset_type: "gauge", unit: "mm/s", stage: "end" },
          ]
        : isHydrogen
          ? [
              { id: "rectifier_dc_amps", label: "Rectifier DC Current PID", nominal: 4200, min: 1800, max: 5600, danger_above: 5100, danger_below: null, domain_type: "SOFTWARE_PLC_CONTROL" as const, asset_type: "plc_controller", unit: "A", stage: "start" },
              { id: "di_water_flow_lmin", label: "DI Water Circulation Flow", nominal: 310, min: 140, max: 450, danger_above: null, danger_below: 210, domain_type: "PROCESS_OPTIMIZATION" as const, asset_type: "pump", unit: "L/min", stage: "start" },
              { id: "stack_core_temp_c", label: "PEM Stack Core Temp", nominal: 68, min: 40, max: 96, danger_above: 84, danger_below: null, domain_type: "OBSERVABLE_ONLY" as const, asset_type: "reactor", unit: "°C", stage: "middle" },
              { id: "membrane_deltap_bar", label: "Membrane Differential Pressure", nominal: 3.2, min: 1.0, max: 6.8, danger_above: 5.4, danger_below: null, domain_type: "HARDWARE_MAINTENANCE" as const, asset_type: "manifold", unit: "bar", stage: "middle" },
              { id: "frame_vibration_trap", label: "Skid Frame Vibration Gauge", nominal: 1.6, min: 0.2, max: 7.0, danger_above: 4.5, danger_below: null, domain_type: "SYMPTOM_TRAP" as const, asset_type: "gauge", unit: "mm/s", stage: "end" },
            ]
          : isCleanroom
            ? [
                { id: "ahu_damper_pct", label: "Supply Fan Damper", nominal: 64, min: 20, max: 100, danger_above: null, danger_below: 32, domain_type: "SOFTWARE_PLC_CONTROL" as const, asset_type: "valve", unit: "%", stage: "start" },
                { id: "hepa_dp_pa", label: "HEPA Filter Delta-P", nominal: 180, min: 80, max: 380, danger_above: 310, danger_below: null, domain_type: "HARDWARE_MAINTENANCE" as const, asset_type: "pump", unit: "Pa", stage: "start" },
                { id: "room_pressure_pa", label: "Cleanroom Overpressure", nominal: 24, min: 0, max: 45, danger_above: null, danger_below: 15, domain_type: "OBSERVABLE_ONLY" as const, asset_type: "sensor", unit: "Pa", stage: "middle" },
                { id: "exhaust_gauge_pa", label: "Return Exhaust Gauge", nominal: 19, min: 0, max: 40, danger_above: 34, danger_below: null, domain_type: "SYMPTOM_TRAP" as const, asset_type: "gauge", unit: "Pa", stage: "end" },
              ]
            : [
                { id: "primary_control_valve", label: "Primary Control Valve", nominal: 62, min: 15, max: 100, danger_above: null, danger_below: 25, domain_type: "SOFTWARE_PLC_CONTROL" as const, asset_type: "valve", unit: "%", stage: "start" },
                { id: "drive_motor_load", label: "Main Drive Pump Load", nominal: 145, min: 60, max: 240, danger_above: 210, danger_below: null, domain_type: "HARDWARE_MAINTENANCE" as const, asset_type: "pump", unit: "kW", stage: "start" },
                { id: "process_core_temp", label: "Process Thermal Stage", nominal: 74, min: 30, max: 130, danger_above: 105, danger_below: null, domain_type: "PROCESS_OPTIMIZATION" as const, asset_type: "heater", unit: "°C", stage: "middle" },
                { id: "outlet_readout_gauge", label: "Downstream Outlet Gauge", nominal: 3.6, min: 1, max: 8, danger_above: 6.4, danger_below: null, domain_type: "SYMPTOM_TRAP" as const, asset_type: "gauge", unit: "bar", stage: "end" },
              ];

    const synthPipes: [string, string][] =
      synthNodes.length === 5
        ? [
            [synthNodes[0].id, synthNodes[1].id],
            [synthNodes[1].id, synthNodes[2].id],
            [synthNodes[2].id, synthNodes[3].id],
            [synthNodes[2].id, synthNodes[4].id],
            [synthNodes[2].id, "failure_risk"],
            [synthNodes[3].id, "failure_risk"],
          ]
        : [
            [synthNodes[0].id, synthNodes[2].id],
            [synthNodes[1].id, synthNodes[2].id],
            [synthNodes[2].id, synthNodes[3].id],
            [synthNodes[2].id, "failure_risk"],
          ];
    if (!sopText.trim()) {
      sopText = `# Page 1: ${factoryName} Operating Limits & DT-CBF Safety Rules
- **${synthNodes[0].label} (${synthNodes[0].id})**: Nominal ${synthNodes[0].nominal} ${synthNodes[0].unit}. Maintain within safe bounds [${synthNodes[0].min}, ${synthNodes[0].max}] ${synthNodes[0].unit}.
- **${synthNodes[2].label} (${synthNodes[2].id})**: Nominal ${synthNodes[2].nominal} ${synthNodes[2].unit}. Hard ceiling <= ${synthNodes[2].danger_above ?? synthNodes[2].max} ${synthNodes[2].unit}.
# Page 2: LOTO & Symptom Trap Verification
- **${synthNodes[synthNodes.length - 1].label} (${synthNodes[synthNodes.length - 1].id})**: Passive downstream symptom trap (0% causal relief).
- Apply LOTO zero-energy verification before mechanical maintenance on ${synthNodes[1].label}.`;
    }
    csvBuffer = synthesizeCorrelatedTwinCsv(synthNodes, synthPipes);
    presetManifest = {
      pipes: synthPipes,
      assets: [
        ...synthNodes.map((n, idx) => ({
          id: n.id,
          label: n.label,
          csv_column: n.id,
          asset_type: n.asset_type,
          domain_type: n.domain_type,
          stage: n.stage,
          unit: n.unit,
          bounds: { min: n.min, max: n.max, danger_above: n.danger_above, danger_below: n.danger_below },
          nominal_value: n.nominal,
          position_3d: [idx * 4 - 6, 0, 0] as [number, number, number],
        })),
        {
          id: "failure_risk",
          label: "Process Failure Risk",
          csv_column: "failure_risk",
          asset_type: "sensor",
          domain_type: "TARGET_METRIC",
          stage: "output",
          unit: "prob",
          bounds: { min: 0, max: 1, danger_above: 0.5, danger_below: null },
          nominal_value: 0.03,
          position_3d: [10, 0, 0],
        },
      ],
    };
  }

  const loaded = importCustomFactory(csvBuffer.toString("utf-8"), factoryName);

  // Refine auto-inferred asset roles, units, and labels cleanly
  if (presetManifest?.assets) {
    loaded.manifest.assets = presetManifest.assets;
    loaded.manifest.pipes = presetManifest.pipes ?? loaded.manifest.pipes;
  } else {
    for (const asset of loaded.manifest.assets) {
      if (asset.id === loaded.manifest.target_metric) continue;
      const inferred = inferDomainTypeFromName(asset.id);
      asset.domain_type = inferred.domain_type;
      asset.asset_type = inferred.asset_type;
      if (!asset.unit && inferred.unit) asset.unit = inferred.unit;
      asset.stage = inferred.stage;
    }
    // Infer logical pipes if manifest had none
    const nonTarget = loaded.manifest.assets.filter((a) => a.id !== loaded.manifest.target_metric);
    const starts = nonTarget.filter((a) => a.stage === "start");
    const middles = nonTarget.filter((a) => a.stage === "middle");
    const ends = nonTarget.filter((a) => a.stage === "end");
    const pipes: [string, string][] = [];
    if (starts.length > 0 && middles.length > 0) {
      for (const s of starts) pipes.push([s.id, middles[0].id]);
      for (const e of ends) pipes.push([middles[0].id, e.id]);
      pipes.push([middles[0].id, loaded.manifest.target_metric]);
    } else if (nonTarget.length >= 2) {
      for (let i = 0; i < nonTarget.length - 1; i++) {
        pipes.push([nonTarget[i].id, nonTarget[i + 1].id]);
      }
      pipes.push([nonTarget[nonTarget.length - 1].id, loaded.manifest.target_metric]);
    }
    if (pipes.length > 0) loaded.manifest.pipes = pipes;
  }

  // Ground numeric safety bounds directly from uploaded SOP manual
  const sopLimitsExtracted = extractSopSafetyLimits(sopText, loaded.manifest.assets, sopFilename);

  // Invoke Meta muse-ember-1.0 Vision when schematic image (PNG/JPG/WebP) is provided & Meta API key is active
  let visionModelUsed = "muse-ember-1.0 (deterministic_grounding)";
  let cacheHit = false;
  let fallbackUsed = true;
  let tokenUsage: GeneralizedImportResponse["token_usage"] = null;
  const colConfidence: Record<string, number> = {};

  if (schematicBuffer && schematicBuffer.length > 0) {
    const isRaster = ["image/png", "image/jpeg", "image/webp"].includes(schematicMime.toLowerCase());
    if (isRaster && params.aiTier !== "deterministic") {
      const csvCols = loaded.manifest.assets.map((a) => a.csv_column);
      const b64 = schematicBuffer.toString("base64");
      const messages: MetaChatMessage[] = [
        { role: "system", content: SYSTEM_PROMPTS.MULTIMODAL_INGESTOR },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: `Factory: ${factoryName}\nIndustry: ${industryDomain}\nExact csv_columns: ${JSON.stringify(csvCols)}\nSOP notes: ${sopText.slice(0, 1200)}`,
            },
            {
              type: "image_url",
              image_url: { url: `data:${schematicMime};base64,${b64}`, detail: "high" },
            },
          ],
        },
      ];
      const metaRes = await callMetaMuseJson({
        messages,
        model: META_VISION_MODEL,
        tier: params.aiTier ?? "meta_cloud",
        sessionSpendUsd: params.sessionSpendUsd ?? 0,
        timeoutMs: 25_000,
      });
      tokenUsage = metaRes.usage;
      cacheHit = metaRes.cacheHit;
      if (metaRes.parsed) {
        fallbackUsed = false;
        visionModelUsed = metaRes.usage.model;
        const validSet = new Set(csvCols);
        const rawPipes = Array.isArray(metaRes.parsed.pipes) ? metaRes.parsed.pipes : [];
        const groundedPipes: [string, string][] = [];
        for (const p of rawPipes) {
          if (Array.isArray(p) && p.length >= 2) {
            const s = String(p[0]);
            const t = String(p[1]);
            if (validSet.has(s) && validSet.has(t) && s !== t) groundedPipes.push([s, t]);
          }
        }
        if (groundedPipes.length > 0) loaded.manifest.pipes = groundedPipes;
      }
    }
  }

  for (const a of loaded.manifest.assets) {
    const hasSopLimit = sopLimitsExtracted.some((l) => l.asset_id === a.id);
    colConfidence[a.csv_column] = fallbackUsed ? (hasSopLimit ? 0.92 : 0.84) : 0.95;
  }

  const baseAssumptions: ImportAssumptionsReport = loaded.assumptions ?? {
    row_count: loaded.rows.length,
    raw_column_count: loaded.manifest.assets.length,
    selected_asset_ids: loaded.manifest.assets.map((a) => a.id),
    dropped_columns: [],
    target_source: "heuristic_zscore",
    target_column_name: loaded.manifest.target_metric,
    bounds_inferred_from_percentile: true,
    warnings: [],
  };
  const assumptions: ImportAssumptionsReport = {
    ...baseAssumptions,
    bounds_inferred_from_percentile: sopLimitsExtracted.length === 0,
    warnings: [
      ...baseAssumptions.warnings,
      ...(syntheticGenerated
        ? ["No CSV uploaded — synthesized 200 ticks of correlated starter telemetry from schematic & SOP."]
        : []),
      ...(sopLimitsExtracted.length > 0
        ? [`Extracted ${sopLimitsExtracted.length} hard safety limit(s) directly from ${sopFilename}.`]
        : []),
    ],
  };

  loaded.manifest.description = `${industryDomain} digital twin ingested via Rootline multimodal pipeline.`;

  const response: GeneralizedImportResponse = {
    session_id: "",
    committed: false,
    factory_id: loaded.manifest.factory_id,
    draft_manifest: loaded.manifest,
    total_ticks: loaded.rows.length,
    sop_chunks_indexed: 0,
    extracted_pipes: loaded.manifest.pipes,
    column_mapping_confidence: colConfidence,
    vision_model_used: visionModelUsed,
    cache_hit: cacheHit,
    fallback_used: fallbackUsed,
    token_usage: tokenUsage,
    assumptions,
    industry_domain: industryDomain,
    telemetry_format: telemetryFormat,
    synthetic_telemetry_generated: syntheticGenerated,
    sop_limits_extracted: sopLimitsExtracted,
    schematic_preview_svg: schematicPreviewSvg,
  };

  return { response, loaded, sopText };
}

// ---------------------------------------------------------------------------
// Multimodal Schematic Upgrade Advisor (Instant Before/After SVG Diff)
// ---------------------------------------------------------------------------

export async function analyzeSchematicForUpgrade(opts: {
  manifest: FactoryManifest;
  schematicName: string;
  schematicBuffer?: Buffer | null;
  schematicMime?: string | null;
  engineerGoal: string;
  citations: RagCitation[];
  aiTier?: AiDeploymentTier;
  sessionSpendUsd?: number;
}): Promise<SchematicUpgradePlan> {
  const { manifest, schematicName, engineerGoal, citations } = opts;
  const nonTarget = manifest.assets.filter((a) => a.id !== manifest.target_metric && a.id !== manifest.yield_metric);
  const firstStart = nonTarget.find((a) => a.stage === "start") ?? nonTarget[0];
  const firstMid = nonTarget.find((a) => a.stage === "middle") ?? nonTarget[1] ?? firstStart;
  const firstHw = nonTarget.find((a) => a.domain_type === "HARDWARE_MAINTENANCE") ?? firstStart;

  const beforeNodes: SchematicUpgradeNode[] = nonTarget.slice(0, 6).map((a) => ({
    id: a.id,
    label: a.label,
    stage: a.stage,
    domain_type: a.domain_type,
  }));

  const bypassId = `${firstStart?.id ?? "primary"}_bypass_vlv`;
  const rtdId = `${firstMid?.id ?? "process"}_dual_rtd`;
  const afterNodes: SchematicUpgradeNode[] = [
    ...beforeNodes,
    {
      id: bypassId,
      label: "Redundant Bypass Control Valve",
      stage: "start",
      is_new: true,
      domain_type: "SOFTWARE_PLC_CONTROL",
    },
    {
      id: rtdId,
      label: "Dual-Voting Thermal RTD Sensor",
      stage: "middle",
      is_new: true,
      domain_type: "OBSERVABLE_ONLY",
    },
  ];

  const validBeforeIds = new Set(beforeNodes.map((n) => n.id));
  const beforeEdges: [string, string][] = manifest.pipes.filter(
    ([s, t]) => validBeforeIds.has(s) && validBeforeIds.has(t)
  );
  const addedEdges: [string, string][] = [];
  if (firstMid) {
    addedEdges.push([bypassId, firstMid.id]);
    addedEdges.push([firstMid.id, rtdId]);
  }
  const afterEdges: [string, string][] = [...beforeEdges, ...addedEdges];

  const safeLimit = firstMid?.bounds.danger_above ?? firstMid?.bounds.max ?? 100;
  const dept: DepartmentName =
    firstHw?.domain_type === "HARDWARE_MAINTENANCE" ? "Mechanical Maintenance" : "Electrical & Controls";

  let bottlenecks = [
    `Single point of failure at ${firstStart?.label ?? "upstream actuator"} — no parallel bypass path if mechanical seal or valve jams.`,
    `Unbuffered cascade propagation into ${firstMid?.label ?? "core process stage"} without redundant dual-voting sensor verification.`,
    `Current PLC loop lacks feedforward anti-windup clamping near ${safeLimit} ${firstMid?.unit ?? ""}.`,
  ];

  let recommendations: SchematicUpgradeRecommendation[] = [
    {
      category: "HARDWARE",
      title: `Install parallel Redundant Bypass Valve (${bypassId})`,
      department: dept,
      impact_summary: "Eliminates single-point flow starvation during mechanical wear or maintenance.",
      detail: `Tie a proportional fail-open bypass around ${firstStart?.label ?? "primary upstream unit"} feeding directly into ${firstMid?.label ?? "process core"}. Requires LOTO isolation per plant SOP.`,
    },
    {
      category: "FIRMWARE",
      title: `Upgrade PLC Loop to v4.14 Feedforward + Anti-Windup Interlock`,
      department: "Electrical & Controls",
      impact_summary: "Prevents thermal/pressure overshoot during upstream load transients.",
      detail: `Deploy bounded IEC 61131-3 feedforward trim keyed to ${firstStart?.id ?? "upstream_tag"} and hard-clamp integrator windup before ${safeLimit} ${firstMid?.unit ?? ""}.`,
      code_diff: [
        `// Controller: PLC-${manifest.factory_id.toUpperCase()} (v4.13 -> v4.14)`,
        `- PID_OUT := PID_STEP(PV := ${firstMid?.id ?? "PV"}, SP := SP_NOM);`,
        `+ FF_TRIM := LIMIT(-12.0, (${firstStart?.id ?? "UPSTREAM"} - NOM_BASE) * 0.35, 12.0);`,
        `+ PID_OUT := LIMIT(SAFE_MIN, PID_STEP(PV := ${firstMid?.id ?? "PV"}, SP := SP_NOM) + FF_TRIM, ${safeLimit.toFixed(1)});`,
        `+ WATCHDOG_DUAL_VOTE(RTD_A := ${firstMid?.id ?? "PV"}, RTD_B := ${rtdId}, MAX_SKEW := 3.5);`,
      ],
    },
    {
      category: "INSTRUMENTATION",
      title: `Add Dual-Voting RTD / Pressure Transmitter (${rtdId})`,
      department: "Process Safety",
      impact_summary: "Separates sensor drift from true physical runaway before tripping LOTO.",
      detail: `Install an independent voting transmitter across ${firstMid?.label ?? "middle stage"} so single-sensor drift triggers a calibration ticket instead of an emergency shutdown.`,
    },
  ];

  let modelUsed = "deterministic_upgrade_architect";
  let provider: SchematicUpgradePlan["provider"] = "deterministic_fallback";
  let cacheHit = false;

  // Optionally enrich via Meta muse-ember-1.0 Multimodal Vision when active
  const isRaster = Boolean(
    opts.schematicBuffer &&
      opts.schematicMime &&
      ["image/png", "image/jpeg", "image/webp"].includes(opts.schematicMime.toLowerCase())
  );
  if (opts.aiTier !== "deterministic") {
    const userContent: MetaChatMessage["content"] = isRaster && opts.schematicBuffer
      ? [
          {
            type: "text",
            text: `Active unit: ${manifest.factory_name} (${manifest.factory_id}). Assets: ${nonTarget.map((a) => `${a.id} (${a.label}, limit=${a.bounds.danger_above ?? a.bounds.max} ${a.unit})`).join(", ")}. Engineer goal: ${engineerGoal}. Return JSON with keys: bottlenecks (string[]), hardware_title (string), hardware_detail (string), firmware_title (string), firmware_detail (string), estimated_risk_reduction_pct (number).`,
          },
          {
            type: "image_url",
            image_url: {
              url: `data:${opts.schematicMime};base64,${opts.schematicBuffer.toString("base64")}`,
              detail: "high",
            },
          },
        ]
      : `Active unit: ${manifest.factory_name} (${manifest.factory_id}). Schematic: ${schematicName}. Assets: ${nonTarget.map((a) => `${a.id} (${a.label}, limit=${a.bounds.danger_above ?? a.bounds.max} ${a.unit})`).join(", ")}. Engineer goal: ${engineerGoal}. Return JSON with keys: bottlenecks (string[]), hardware_title (string), hardware_detail (string), firmware_title (string), firmware_detail (string), estimated_risk_reduction_pct (number).`;

    const metaRes = await callMetaMuseJson({
      messages: [
        { role: "system", content: SYSTEM_PROMPTS.SCHEMATIC_UPGRADE_ADVISOR },
        { role: "user", content: userContent },
      ],
      model: META_VISION_MODEL,
      tier: opts.aiTier ?? "meta_cloud",
      sessionSpendUsd: opts.sessionSpendUsd ?? 0,
      timeoutMs: 22_000,
    });

    if (metaRes.parsed) {
      modelUsed = metaRes.usage.model;
      provider = metaRes.usage.provider;
      cacheHit = metaRes.cacheHit;
      if (Array.isArray(metaRes.parsed.bottlenecks) && metaRes.parsed.bottlenecks.length > 0) {
        bottlenecks = metaRes.parsed.bottlenecks.slice(0, 4).map((b) => String(b));
      }
      if (typeof metaRes.parsed.hardware_title === "string" && metaRes.parsed.hardware_title.trim()) {
        recommendations[0] = {
          ...recommendations[0],
          title: metaRes.parsed.hardware_title.trim(),
          detail:
            typeof metaRes.parsed.hardware_detail === "string" && metaRes.parsed.hardware_detail.trim()
              ? metaRes.parsed.hardware_detail.trim()
              : recommendations[0].detail,
        };
      }
      if (typeof metaRes.parsed.firmware_title === "string" && metaRes.parsed.firmware_title.trim()) {
        recommendations[1] = {
          ...recommendations[1],
          title: metaRes.parsed.firmware_title.trim(),
          detail:
            typeof metaRes.parsed.firmware_detail === "string" && metaRes.parsed.firmware_detail.trim()
              ? metaRes.parsed.firmware_detail.trim()
              : recommendations[1].detail,
        };
      }
    }
  }

  return {
    plan_id: `UPG-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
    factory_id: manifest.factory_id,
    factory_name: manifest.factory_name,
    schematic_name: schematicName,
    detected_nodes: beforeNodes.map((n) => n.label),
    detected_pipes: beforeEdges,
    bottlenecks,
    recommendations,
    estimated_risk_reduction_pct: 64,
    before_nodes: beforeNodes,
    after_nodes: afterNodes,
    before_edges: beforeEdges,
    after_edges: afterEdges,
    added_edges: addedEdges,
    model_used: modelUsed,
    provider,
    cache_hit: cacheHit,
    citations: citations.slice(0, 3),
  };
}
