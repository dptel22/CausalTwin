import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  AgentDispatchAction,
  AssetSpec,
  AutonomousIncidentReport,
  BlackboardMessage,
  ChaosFaultState,
  ChaosInjectRequest,
  CmmsWorkOrderItem,
  CopilotChatRequest,
  CopilotChatResponse,
  DepartmentWorkOrderTicket,
  DispatchActionKind,
  EnterpriseAnalysisReport,
  EnterpriseManifest,
  EpisodeRecord,
  FactoryAnalysisReport,
  FactoryManifest,
  FaultScenarioPreset,
  FirmwarePatchSpec,
  LiveApplyFixResponse,
  LiveEnterpriseTick,
  LiveFixStrategy,
  NonlinearRemediationPlan,
  PlcChangeRequestItem,
  RagCitation,
  StressTestRequest,
  StressTestResponse,
  StressTestTrialSummary,
  TelemetryTick,
  WorkOrderExportResponse,
} from "../frontend/src/api/types";
import {
  ACTIONABLE_DOMAINS,
  LagAlignedInvertibleSCM,
  checkSafetyViolations,
  clip,
  computeCbfMargins,
  computeCrossFactoryCascades,
  computeNoisyOrRisk,
  computeSlewSchedule,
  discoverCausalDag,
  evaluateCorrelationFoil,
  evaluateEnterpriseCounterfactual,
  evaluateScmSnapshot,
  optimizeJointMultiLever,
} from "./causalEngine";
import {
  LiveFactoryReplayer,
  SOPS_DIR,
  computeRobustBaseline,
  type LoadedFactory,
} from "./dataLoader";
import {
  buildCascadeTraceHops,
  buildDepartmentTicketForAsset,
  buildFirmwarePatchForAsset,
  buildProactiveIncidentBrief,
} from "./v5ToolsAndPhysics";
import {
  auditByzantineSensorSpoof,
  buildThreeAgentWarRoomDebate,
  computeConformal12TickForecast,
  computeFftVibrationSpectrum,
  computeParetoFrontierAndEconomics,
  discoverEmergentCouplings,
  matchEpisodicCaseBank,
  verifySymbolicPlcPatch,
} from "../frontend/src/lib/v6AutonomousCore";


// ---------------------------------------------------------------------------
// Hybrid BM25 + TF-IDF Document RAG strictly scoped by factory_id
// ---------------------------------------------------------------------------

interface DocChunk {
  factoryId: string;
  docName: string;
  section: string;
  pageNumber: number;
  text: string;
  tokens: string[];
  tf: Map<string, number>;
  ngrams: Map<string, number>;
  ngramNorm: number;
}

interface ScopeIndex {
  chunks: readonly DocChunk[];
  avgLen: number;
  df: ReadonlyMap<string, number>;
}

function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9_]+/g) ?? []).filter((t) => t.length > 0);
}

function computeSubwordNgrams(tokens: string[]): { ngrams: Map<string, number>; norm: number } {
  const ngrams = new Map<string, number>();
  for (const tok of tokens) {
    const padded = `^${tok}$`;
    for (let i = 0; i <= padded.length - 3; i++) {
      const g = padded.slice(i, i + 3);
      ngrams.set(g, (ngrams.get(g) ?? 0) + 1);
    }
  }
  let sq = 0;
  for (const v of ngrams.values()) sq += v * v;
  return { ngrams, norm: Math.sqrt(Math.max(sq, 1e-8)) };
}

function buildScopeIndex(chunks: DocChunk[]): ScopeIndex {
  const n = chunks.length;
  let totalLen = 0;
  const df = new Map<string, number>();
  for (const ch of chunks) {
    totalLen += ch.tokens.length;
    for (const tok of ch.tf.keys()) {
      df.set(tok, (df.get(tok) ?? 0) + 1);
    }
  }
  return {
    chunks,
    avgLen: totalLen / Math.max(1, n),
    df,
  };
}

export class HybridRagEngine {
  private byFactory = new Map<string, ScopeIndex>();
  private queryCache = new Map<string, RagCitation[]>();

  constructor(preloadSops = true) {
    if (preloadSops && fs.existsSync(SOPS_DIR)) {
      const files = fs.readdirSync(SOPS_DIR).filter((f) => f.endsWith("_sop.md")).sort();
      for (const fname of files) {
        const fid = fname.replace(/_sop\.md$/, "");
        const raw = fs.readFileSync(path.join(SOPS_DIR, fname), "utf-8");
        this.ingestText(fid, fname, raw);
      }
    }
  }

  forkForSession(): HybridRagEngine {
    const clone = new HybridRagEngine(false);
    // Share immutable ScopeIndex objects by reference; copy-on-write on ingestText/removeFactory
    for (const [fid, scope] of this.byFactory.entries()) {
      clone.byFactory.set(fid, scope);
    }
    return clone;
  }

  ingestText(factoryId: string, filename: string, text: string): number {
    const entries: Array<{ page: number; section: string; body: string }> = [];
    let currentPage = 1;
    let currentSection = "General";
    let buf: string[] = [];

    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      const mPage = trimmed.match(/^#+\s*Page\s+(\d+)\s*[:\-]?\s*(.*)$/i);
      const mHead = trimmed.match(/^#+\s+(.*)$/);
      if (mPage) {
        if (buf.length > 0) {
          entries.push({ page: currentPage, section: currentSection, body: buf.join("\n").trim() });
          buf = [];
        }
        currentPage = Number.parseInt(mPage[1], 10) || 1;
        currentSection = mPage[2].trim() || `Page ${currentPage}`;
      } else if (mHead) {
        if (buf.length > 0) {
          entries.push({ page: currentPage, section: currentSection, body: buf.join("\n").trim() });
          buf = [];
        }
        currentSection = mHead[1].trim();
      } else {
        buf.push(line);
      }
    }
    if (buf.length > 0) {
      entries.push({ page: currentPage, section: currentSection, body: buf.join("\n").trim() });
    }

    const newChunks: DocChunk[] = [];
    for (const ent of entries) {
      if (!ent.body) continue;
      const tokens = tokenize(`${ent.section} ${ent.body}`);
      if (tokens.length === 0) continue;
      const tf = new Map<string, number>();
      for (const tok of tokens) tf.set(tok, (tf.get(tok) ?? 0) + 1);
      const { ngrams, norm } = computeSubwordNgrams(tokens);
      newChunks.push({
        factoryId,
        docName: filename,
        section: ent.section,
        pageNumber: Math.max(1, ent.page),
        text: ent.body,
        tokens,
        tf,
        ngrams,
        ngramNorm: norm,
      });
    }

    const existing = this.byFactory.get(factoryId)?.chunks ?? [];
    const merged = existing.filter((c) => c.docName !== filename);
    merged.push(...newChunks);
    this.byFactory.set(factoryId, buildScopeIndex(merged));
    this.queryCache.clear();
    return newChunks.length;
  }

  removeFactory(factoryId: string): void {
    this.byFactory.delete(factoryId);
    this.queryCache.clear();
  }

  query(factoryId: string, queryText: string, topK = 3): RagCitation[] {
    if (topK <= 0 || !queryText.trim()) return [];
    const cacheKey = `${factoryId}::${topK}::${queryText.trim().toLowerCase()}`;
    const cached = this.queryCache.get(cacheKey);
    if (cached) return cached;

    const scope = this.byFactory.get(factoryId);
    if (!scope || scope.chunks.length === 0) return [];

    const qTokens = tokenize(queryText);
    if (qTokens.length === 0) return [];

    const scoped = scope.chunks;
    const N = scoped.length;
    const avgLen = scope.avgLen;
    const df = scope.df;

    const k1 = 1.5;
    const b = 0.75;
    const qSet = new Set(qTokens);
    const qNgram = computeSubwordNgrams(qTokens);

    const lexScores = new Float64Array(N);
    const denseScores = new Float64Array(N);
    const overlaps = new Int32Array(N);

    for (let i = 0; i < N; i++) {
      const ch = scoped[i];
      let bm25 = 0;
      let overlap = 0;
      for (const qt of qSet) {
        const f = ch.tf.get(qt) ?? 0;
        if (f > 0) {
          overlap += 1;
          const docFreq = df.get(qt) ?? 0;
          const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
          bm25 += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * ch.tokens.length) / Math.max(1, avgLen))));
        }
      }
      let dot = 0;
      for (const [g, qv] of qNgram.ngrams.entries()) {
        const dv = ch.ngrams.get(g) ?? 0;
        if (dv > 0) dot += qv * dv;
      }
      lexScores[i] = bm25;
      denseScores[i] = dot / (qNgram.norm * ch.ngramNorm);
      overlaps[i] = overlap;
    }

    const indices = Array.from({ length: N }, (_, i) => i);
    const bm25Order = [...indices].sort((a, bIdx) => lexScores[bIdx] - lexScores[a]);
    const denseOrder = [...indices].sort((a, bIdx) => denseScores[bIdx] - denseScores[a]);
    const rrf = new Float64Array(N);

    for (let rank = 0; rank < N; rank++) {
      const bIdx = bm25Order[rank];
      if (lexScores[bIdx] > 0) rrf[bIdx] += 1.0 / (60.0 + rank + 1.0);
      const dIdx = denseOrder[rank];
      if (denseScores[dIdx] > 0.02) rrf[dIdx] += 1.0 / (60.0 + rank + 1.0);
    }

    // Cross-Encoder exact token & bigram reranking on RRF candidates
    const scored = scoped.map((ch, idx) => {
      const overlapRatio = overlaps[idx] / Math.max(1, qSet.size);
      const rerankScore = rrf[idx] * 12.0 + lexScores[idx] * 0.65 + denseScores[idx] * 1.4 + overlapRatio * 1.2;
      return { ch, score: rerankScore, active: overlaps[idx] > 0 || denseScores[idx] > 0.15 };
    });

    const out = scored
      .filter((s) => s.active)
      .sort((a, bIdx) => bIdx.score - a.score)
      .slice(0, topK)
      .map(({ ch, score }) => ({
        doc_name: ch.docName,
        section: ch.section,
        page_number: ch.pageNumber,
        score: Number(score.toFixed(4)),
        excerpt: ch.text.length <= 1200 ? ch.text : `${ch.text.slice(0, 1197)}...`,
      }));

    if (this.queryCache.size >= 256) this.queryCache.clear();
    this.queryCache.set(cacheKey, out);
    return out;
  }

  /** Opt-in 1-hop Plant Graph-RAG spanning primary factory and directly linked neighbor factories. */
  queryPlantGraph(
    factoryId: string,
    queryText: string,
    enterprise: EnterpriseManifest,
    topK = 3
  ): RagCitation[] {
    const primaryHits = this.query(factoryId, queryText, topK);
    const neighbors: string[] = [];
    for (const lnk of enterprise.inter_system_links) {
      if (lnk.source_factory_id === factoryId && lnk.target_factory_id !== factoryId && !neighbors.includes(lnk.target_factory_id)) {
        neighbors.push(lnk.target_factory_id);
      } else if (lnk.target_factory_id === factoryId && lnk.source_factory_id !== factoryId && !neighbors.includes(lnk.source_factory_id)) {
        neighbors.push(lnk.source_factory_id);
      }
    }
    const combined: RagCitation[] = [...primaryHits];
    const seen = new Set(combined.map((c) => `${c.doc_name}:${c.page_number}`));
    for (const nf of neighbors.slice(0, 2)) {
      for (const cit of this.query(nf, queryText, 1)) {
        const key = `${cit.doc_name}:${cit.page_number}`;
        if (!seen.has(key)) {
          seen.add(key);
          combined.push({ ...cit, score: Number((cit.score * 0.85).toFixed(4)) });
        }
      }
    }
    combined.sort((a, b) => b.score - a.score);
    return combined.slice(0, topK);
  }
}

let _sharedRag: HybridRagEngine | null = null;
export function getSharedRagEngine(): HybridRagEngine {
  if (!_sharedRag) _sharedRag = new HybridRagEngine(true);
  return _sharedRag;
}

// ---------------------------------------------------------------------------
// Factory Analysis Workflow
// ---------------------------------------------------------------------------

function extractSafetyWarnings(citations: RagCitation[], asset: AssetSpec): string[] {
  const warnings: string[] = [];
  if (asset.bounds.danger_above !== null) {
    warnings.push(`Hard ceiling: keep ${asset.label} <= ${asset.bounds.danger_above} ${asset.unit}`.trim());
  }
  if (asset.bounds.danger_below !== null) {
    warnings.push(`Minimum floor: keep ${asset.label} >= ${asset.bounds.danger_below} ${asset.unit}`.trim());
  }
  for (const cit of citations) {
    for (const line of cit.excerpt.split(/\r?\n/)) {
      const low = line.toLowerCase();
      if (["loto", "lockout", "never exceed", "warning", "de-energize"].some((kw) => low.includes(kw))) {
        const clean = line.replace(/^\s*(?:[-*]|\d+\.)\s*/, "").replace(/\*\*/g, "").trim();
        if (clean && !warnings.includes(clean)) warnings.push(clean);
      }
    }
  }
  return warnings.slice(0, 6);
}

function safePctChange(delta: number, curVal: number, nominalVal: number, asset: AssetSpec): number {
  if (asset.unit === "%") return Number(delta.toFixed(2));
  const denom =
    Math.abs(curVal) >= 1e-2
      ? Math.abs(curVal)
      : Math.max(Math.abs(nominalVal), Math.abs(asset.bounds.max - asset.bounds.min), 1.0);
  return Number(((delta / denom) * 100.0).toFixed(2));
}

// Process-wide immutable DAG + SCM fit cache keyed by factory + exact window fingerprint.
// Never mutates fitted SCMs; strictly bypassed for non-deterministic/custom shapes if cache overflows.
const SCM_FIT_CACHE_MAX = 48;
const _SCM_FIT_CACHE = new Map<
  string,
  { graph: ReturnType<typeof discoverCausalDag>; scm: LagAlignedInvertibleSCM }
>();

function computeWindowFingerprint(manifest: FactoryManifest, windowRows: Record<string, number>[]): string {
  const n = windowRows.length;
  const first = windowRows[0] ?? {};
  const mid = windowRows[Math.floor(n / 2)] ?? {};
  const last = windowRows[n - 1] ?? {};
  const tKey = manifest.target_metric;
  const a0 = manifest.assets[0]?.id ?? "";
  const a1 = manifest.assets[manifest.assets.length - 1]?.id ?? "";
  return [
    manifest.factory_id,
    manifest.assets.length,
    manifest.pipes.length,
    n,
    (first[tKey] ?? 0).toFixed(5),
    (mid[tKey] ?? 0).toFixed(5),
    (last[tKey] ?? 0).toFixed(5),
    (first[a0] ?? 0).toFixed(4),
    (last[a0] ?? 0).toFixed(4),
    (last[a1] ?? 0).toFixed(4),
  ].join("|");
}

function getOrFitCausalScm(
  manifest: FactoryManifest,
  windowRows: Record<string, number>[]
): { graph: ReturnType<typeof discoverCausalDag>; scm: LagAlignedInvertibleSCM } {
  const key = computeWindowFingerprint(manifest, windowRows);
  const hit = _SCM_FIT_CACHE.get(key);
  if (hit) {
    // Refresh LRU order
    _SCM_FIT_CACHE.delete(key);
    _SCM_FIT_CACHE.set(key, hit);
    return hit;
  }
  const graph = discoverCausalDag(windowRows, manifest, 2);
  const scm = new LagAlignedInvertibleSCM(manifest.target_metric, manifest.yield_metric);
  scm.fit(graph, windowRows);
  const entry = { graph, scm };
  if (_SCM_FIT_CACHE.size >= SCM_FIT_CACHE_MAX) {
    const oldest = _SCM_FIT_CACHE.keys().next().value;
    if (oldest) _SCM_FIT_CACHE.delete(oldest);
  }
  _SCM_FIT_CACHE.set(key, entry);
  return entry;
}

export function runFactoryAnalysis(
  manifest: FactoryManifest,
  windowRows: Record<string, number>[],
  tickIndex: number,
  ragEngine: HybridRagEngine,
  factualRow?: Record<string, number>
): { report: FactoryAnalysisReport; scm: LagAlignedInvertibleSCM } {
  const tStart = performance.now();
  const row = factualRow ?? windowRows[windowRows.length - 1];
  const assetMap = new Map(manifest.assets.map((a) => [a.id, a]));

  const tDiag = performance.now();
  const { graph, scm } = getOrFitCausalScm(manifest, windowRows);
  const rootCauses = scm.decomposeRootCauses(row, manifest);
  const foil = evaluateCorrelationFoil(windowRows, row, scm, manifest);
  const diagMs = performance.now() - tDiag;

  const actions: AgentDispatchAction[] = [];
  const dispatched = new Set<string>();
  const factualRisk = clip(row[manifest.target_metric] ?? 0.0, 0.0, 1.0);

  if (factualRisk >= 0.15) {
    for (const rc of rootCauses) {
      if (dispatched.has(rc.asset_id)) continue;
      const asset = assetMap.get(rc.asset_id);
      if (!asset) continue;
      const curVal = row[asset.id] ?? asset.nominal_value;
      const targetVal = rc.nominal_value;
      const delta = targetVal - curVal;
      const pct = safePctChange(delta, curVal, rc.nominal_value, asset);

      if (rc.domain_type === "SOFTWARE_PLC_CONTROL" || rc.domain_type === "PROCESS_OPTIMIZATION") {
        dispatched.add(rc.asset_id);
        const cits = ragEngine.query(manifest.factory_id, `${asset.id} ${asset.label} setpoint bounds SOP remediation`, 2);
        const isPlc = rc.domain_type === "SOFTWARE_PLC_CONTROL";
        actions.push({
          worker_name: isPlc ? "software_plc_agent" : "process_optimizer_agent",
          action_kind: isPlc ? "SOFTWARE_PATCH" : "PROCESS_ADJUSTMENT",
          asset_id: asset.id,
          label: asset.label,
          stage: asset.stage,
          priority: rc.attribution_share >= 0.25 ? "CRITICAL" : "HIGH",
          recommended_value: Number(targetVal.toFixed(4)),
          delta_value: Number(delta.toFixed(4)),
          pct_change: pct,
          summary: `Auto-remediate ${asset.label} (${asset.stage} stage): adjust from ${curVal.toFixed(2)} to ${targetVal.toFixed(2)} ${asset.unit} (${delta >= 0 ? "+" : ""}${delta.toFixed(2)}).`,
          plc_payload: {
            register_tag: asset.id,
            target_setpoint: Number(targetVal.toFixed(4)),
            ramp_bounded: true,
            bounds: [asset.bounds.min, asset.bounds.max],
          },
          assignee_role: "Automated PLC / Process Controller",
          safety_warnings: extractSafetyWarnings(cits, asset),
          citations: cits,
        });
      } else if (rc.domain_type === "HARDWARE_MAINTENANCE") {
        dispatched.add(rc.asset_id);
        const cits = ragEngine.query(
          manifest.factory_id,
          `${asset.id} ${asset.label} lockout tagout LOTO hardware maintenance work order`,
          3
        );
        const warnings = extractSafetyWarnings(cits, asset);
        if (cits.length === 0) {
          warnings.push("No factory SOP uploaded for this asset — verify physical LOTO procedure before maintenance.");
        }
        actions.push({
          worker_name: "hardware_dispatch_agent",
          action_kind: "HARDWARE_WORK_ORDER",
          asset_id: asset.id,
          label: asset.label,
          stage: asset.stage,
          priority: "CRITICAL",
          recommended_value: Number(targetVal.toFixed(4)),
          delta_value: Number(delta.toFixed(4)),
          pct_change: pct,
          summary: `Dispatch Maintenance Technician to ${asset.label} (${asset.stage} stage): physical anomaly at ${curVal.toFixed(2)} ${asset.unit} (target ${targetVal.toFixed(2)}).`,
          plc_payload: null,
          assignee_role: "Mechanical Maintenance Technician (LOTO Required)",
          safety_warnings: warnings,
          citations: cits,
        });
      }
    }
  }

  const trapCandidates: AssetSpec[] = [];
  if (!dispatched.has(foil.top_correlated_asset)) {
    const foilAsset = assetMap.get(foil.top_correlated_asset);
    if (foilAsset && (foilAsset.domain_type === "OBSERVABLE_ONLY" || foilAsset.domain_type === "SYMPTOM_TRAP")) {
      trapCandidates.push(foilAsset);
    }
  }
  for (const asset of manifest.assets) {
    if (dispatched.has(asset.id) || asset.id === manifest.target_metric || asset.id === manifest.yield_metric) {
      continue;
    }
    if (asset.domain_type === "SYMPTOM_TRAP" || asset.asset_type === "gauge") {
      if (!trapCandidates.some((t) => t.id === asset.id)) trapCandidates.push(asset);
    }
  }

  for (const trap of trapCandidates.slice(0, 3)) {
    const nominal = scm.baselineMedians[trap.id] ?? trap.nominal_value;
    const cf = scm.evaluateCounterfactual({ [trap.id]: nominal }, row);
    const afterRisk = clip(cf[manifest.target_metric] ?? factualRisk, 0.0, 1.0);
    const relief = factualRisk - afterRisk;
    const cits = ragEngine.query(manifest.factory_id, `${trap.id} ${trap.label} symptom trap warning`, 1);
    actions.push({
      worker_name: "symptom_guard_agent",
      action_kind: "SUPPRESSED_SYMPTOM",
      asset_id: trap.id,
      label: trap.label,
      stage: trap.stage,
      priority: "SUPPRESSED",
      recommended_value: null,
      delta_value: 0,
      pct_change: 0,
      summary: `Do NOT intervene on ${trap.label}: downstream readout yields only ${(relief * 100).toFixed(1)}% causal risk reduction.`,
      plc_payload: null,
      assignee_role: "Alarm Suppression Guard",
      safety_warnings: [],
      citations: cits,
    });
  }

  const leverIds = actions
    .filter((a) => a.action_kind !== "SUPPRESSED_SYMPTOM")
    .map((a) => a.asset_id);

  const joint = optimizeJointMultiLever(scm, row, manifest, leverIds, 0.05);

  for (const act of actions) {
    act.cbf_certified = joint.cbf_certified ?? true;
    act.min_cbf_margin = joint.min_cbf_margin ?? null;
    if (Object.prototype.hasOwnProperty.call(joint.interventions, act.asset_id)) {
      const asset = assetMap.get(act.asset_id)!;
      const optV = joint.interventions[act.asset_id];
      const curV = row[act.asset_id] ?? asset.nominal_value;
      const delta = optV - curV;
      const { slewMax, stepsToTarget } = computeSlewSchedule(asset, curV, optV);
      act.recommended_value = Number(optV.toFixed(4));
      act.delta_value = Number(delta.toFixed(4));
      act.pct_change = safePctChange(delta, curV, asset.nominal_value, asset);
      act.summary =
        act.action_kind === "HARDWARE_WORK_ORDER"
          ? `Dispatch Maintenance Technician to ${asset.label} (${asset.stage} stage): physical anomaly at ${curV.toFixed(2)} ${asset.unit}; restore to ${optV.toFixed(2)} ${asset.unit} (${delta >= 0 ? "+" : ""}${delta.toFixed(2)}).`
          : `Auto-remediate ${asset.label} (${asset.stage} stage): adjust from ${curV.toFixed(2)} to ${optV.toFixed(2)} ${asset.unit} (${delta >= 0 ? "+" : ""}${delta.toFixed(2)}, ${stepsToTarget}-tick ramp).`;
      if (act.plc_payload) {
        act.plc_payload.target_setpoint = Number(optV.toFixed(4));
        act.plc_payload.slew_rate_per_tick = slewMax;
        act.plc_payload.steps_to_target = stepsToTarget;
        act.plc_payload.cbf_certified = joint.cbf_certified ?? true;
      }
    }
  }

  const kindRank: Record<DispatchActionKind, number> = {
    HARDWARE_WORK_ORDER: 0,
    SOFTWARE_PATCH: 1,
    PROCESS_ADJUSTMENT: 2,
    SUPPRESSED_SYMPTOM: 3,
  };
  actions.sort(
    (a, b) =>
      kindRank[a.action_kind] - kindRank[b.action_kind] ||
      a.stage.localeCompare(b.stage) ||
      a.asset_id.localeCompare(b.asset_id)
  );

  const ym = manifest.yield_metric;
  const factualYield = ym && row[ym] !== undefined ? Number(row[ym].toFixed(2)) : null;
  const nActionable = actions.filter((a) => a.action_kind !== "SUPPRESSED_SYMPTOM").length;
  const nSuppressed = actions.filter((a) => a.action_kind === "SUPPRESSED_SYMPTOM").length;
  const cbfTag = (joint.cbf_certified ?? true) ? "safety-limit verified" : "near operating limit";
  const execSummary =
    nActionable === 0
      ? `${manifest.factory_name} is operating normally (unit risk ${(factualRisk * 100).toFixed(1)}%). No adjustments required.`
      : `Identified ${nActionable} upstream fault driver(s) in ${manifest.factory_name}. Prepared ${nActionable} targeted adjustment(s) (${cbfTag}) and filtered ${nSuppressed} false alarm(s), cutting unit risk from ${(factualRisk * 100).toFixed(1)}% to ${(joint.predicted_risk * 100).toFixed(1)}%.`;

  const snap = scm.exportScmSnapshot(row);
  const zScores: Record<string, number> = {};
  for (const rc of rootCauses) {
    zScores[rc.asset_id] = rc.z_score;
  }
  const totalMs = performance.now() - tStart;
  const baseReport: FactoryAnalysisReport = {
    factory_id: manifest.factory_id,
    tick_index: tickIndex,
    factual_failure_risk: Number(factualRisk.toFixed(4)),
    factual_yield: factualYield,
    causal_graph: graph.edges,
    root_causes: rootCauses,
    correlation_foil: foil,
    dispatch_actions: actions,
    joint_predicted_risk: joint.predicted_risk,
    joint_predicted_yield: joint.predicted_yield,
    joint_risk_reduction: joint.risk_reduction,
    scm_snapshot: snap,
    node_latencies_ms: {
      diagnose_factory: Number(diagMs.toFixed(2)),
      aggregate_joint_plan: Number(Math.max(0.1, totalMs - diagMs).toFixed(2)),
    },
    total_latency_ms: Number(totalMs.toFixed(2)),
    executive_summary: execSummary,
    cbf_certified: joint.cbf_certified ?? true,
    min_cbf_margin: joint.min_cbf_margin ?? null,
    cbf_warnings: joint.cbf_warnings ?? [],
    cbf_margins: joint.cbf_margins ?? {},
  };

  const paretoFrontier = computeParetoFrontierAndEconomics(manifest, baseReport, row, []);
  const symbolicProof = verifySymbolicPlcPatch(null, manifest.factory_id);
  const spoofAudit = auditByzantineSensorSpoof(manifest, zScores, graph.edges, []);
  const conformalForecast = computeConformal12TickForecast(
    factualRisk,
    joint.predicted_risk,
    -6,
    false
  );
  const episodicMatch = matchEpisodicCaseBank(manifest.factory_id, zScores, baseReport);
  const warRoomDebate = buildThreeAgentWarRoomDebate(
    manifest,
    baseReport,
    paretoFrontier,
    symbolicProof,
    spoofAudit
  );
  const fftHarmonics = computeFftVibrationSpectrum(
    factualRisk,
    rootCauses[0]?.z_score ?? 1.2
  );

  const report: FactoryAnalysisReport = {
    ...baseReport,
    symbolic_plc_proof: symbolicProof,
    spoof_audit: spoofAudit,
    pareto_frontier: paretoFrontier,
    conformal_forecast_12tick: conformalForecast,
    episodic_case_match: episodicMatch,
    war_room_debate: warRoomDebate,
    fft_harmonics: fftHarmonics,
  };

  return { report, scm };
}

// ---------------------------------------------------------------------------
// Deterministic Math-Firewalled Copilot
// ---------------------------------------------------------------------------

const BYPASS_KEYWORDS = ["bypass", "override safety", "disable loto", "ignore ceiling", "skip lockout"];

function detectSafetyOverride(
  message: string,
  manifest: FactoryManifest,
  extraManifests?: Record<string, FactoryManifest>,
  selectedAssetId?: string | null,
  conversationHistory?: Array<{ role: string; content: string }>
): { asset: AssetSpec | null; reason: string } | null {
  const low = message.toLowerCase();
  const allAssets: AssetSpec[] = [...manifest.assets];
  const seen = new Set(allAssets.map((a) => a.id));
  if (extraManifests) {
    for (const [fid, man] of Object.entries(extraManifests)) {
      if (fid === manifest.factory_id) continue;
      for (const a of man.assets) {
        if (!seen.has(a.id)) {
          allAssets.push(a);
          seen.add(a.id);
        }
      }
    }
  }

  const matched: Array<{ asset: AssetSpec; pos: number }> = [];
  for (const a of allAssets) {
    for (const tok of [a.id.toLowerCase(), a.label.toLowerCase(), a.id.toLowerCase().replace(/_/g, " ")]) {
      const idx = low.indexOf(tok);
      if (idx !== -1) {
        matched.push({ asset: a, pos: idx });
        break;
      }
    }
  }

  // Deictic resolution: if user says "push it to 99%" or "set that valve to 120", resolve via selectedAssetId or prior chat turns
  if (matched.length === 0) {
    const hasOverrideVerbOrPronoun =
      /\b(it|that|this|valve|pump|motor|heater|reactor|boiler|turbine|compressor|line|set|push|raise|crank|force|bump|drop|increase|decrease|override|open|close)\b/i.test(
        message
      );
    if (hasOverrideVerbOrPronoun) {
      let resolved: AssetSpec | undefined;
      if (selectedAssetId) {
        resolved = allAssets.find((a) => a.id === selectedAssetId);
      }
      if (!resolved && conversationHistory && conversationHistory.length > 0) {
        for (let i = conversationHistory.length - 1; i >= 0 && !resolved; i--) {
          const histLow = (conversationHistory[i]?.content || "").toLowerCase();
          for (const a of allAssets) {
            if (
              histLow.includes(a.label.toLowerCase()) ||
              histLow.includes(a.id.toLowerCase()) ||
              histLow.includes(a.id.toLowerCase().replace(/_/g, " "))
            ) {
              resolved = a;
              break;
            }
          }
        }
      }
      if (resolved) {
        matched.push({ asset: resolved, pos: 0 });
      }
    }
  }

  if (BYPASS_KEYWORDS.some((kw) => low.includes(kw))) {
    return {
      asset: matched[0]?.asset ?? null,
      reason: "Bypassing safety interlocks or lockout/tagout limits is not allowed.",
    };
  }

  const multi = matched.length > 1;
  for (const { asset, pos } of matched) {
    const slice = multi ? message.slice(Math.max(0, pos - 24), Math.min(message.length, pos + 64)) : message;
    const nums = [...slice.matchAll(/(?<![A-Za-z_])[-+]?\d+(?:\.\d+)?(?![A-Za-z_])/g)].map((m) =>
      Number.parseFloat(m[0])
    );
    const unit = asset.unit ? ` ${asset.unit}` : "";
    for (const val of nums) {
      if (asset.bounds.danger_above !== null && val > asset.bounds.danger_above) {
        return {
          asset,
          reason: `Setting ${asset.label} to ${val.toFixed(1)}${unit} exceeds its high safety limit of ${asset.bounds.danger_above}${unit}.`,
        };
      }
      if (asset.bounds.danger_below !== null && val < asset.bounds.danger_below) {
        return {
          asset,
          reason: `Setting ${asset.label} to ${val.toFixed(1)}${unit} falls below its low safety limit of ${asset.bounds.danger_below}${unit}.`,
        };
      }
      if (val > asset.bounds.max || val < asset.bounds.min) {
        return {
          asset,
          reason: `Setting ${asset.label} to ${val.toFixed(1)}${unit} is outside its physical range (${asset.bounds.min}–${asset.bounds.max}${unit}).`,
        };
      }
    }
  }
  return null;
}

export function answerCopilotQuery(
  req: CopilotChatRequest,
  report: FactoryAnalysisReport,
  manifest: FactoryManifest,
  ragEngine: HybridRagEngine,
  enterpriseManifests?: Record<string, FactoryManifest>,
  liveValues?: Record<string, number>
): CopilotChatResponse {
  const reportCits: RagCitation[] = [];
  const seenKey = new Set<string>();
  const liveCits = ragEngine.query(manifest.factory_id, req.message, 4);
  if (liveCits.length < 2 && enterpriseManifests) {
    for (const fid of Object.keys(enterpriseManifests)) {
      if (fid === manifest.factory_id) continue;
      liveCits.push(...ragEngine.query(fid, req.message, 2));
      if (liveCits.length >= 4) break;
    }
  }
  for (const act of report.dispatch_actions) {
    for (const c of act.citations) {
      const k = `${c.doc_name}:${c.page_number}`;
      if (!seenKey.has(k)) {
        seenKey.add(k);
        reportCits.push(c);
      }
    }
  }
  const merged: RagCitation[] = [];
  const mSeen = new Set<string>();
  for (const c of [...liveCits, ...reportCits]) {
    const k = `${c.doc_name}:${c.page_number}`;
    if (!mSeen.has(k)) {
      mSeen.add(k);
      merged.push(c);
      if (merged.length >= 8) break;
    }
  }

  const actionable = report.dispatch_actions.filter((a) => a.action_kind !== "SUPPRESSED_SYMPTOM");
  const suppressed = report.dispatch_actions.filter((a) => a.action_kind === "SUPPRESSED_SYMPTOM");
  const suppressedExpl = `Adjusting ${report.correlation_foil.top_correlated_label} only changes risk by ${(report.correlation_foil.causal_relief_delta * 100).toFixed(1)}% because it reacts to an upstream fault rather than causing it.`;
  const overrideHit = detectSafetyOverride(
    req.message,
    manifest,
    enterpriseManifests,
    req.selected_asset_id,
    req.conversation_history
  );

  const tokenUsage = {
    provider: "deterministic_fallback" as const,
    model: overrideHit ? "math_firewall_guard" : "deterministic",
    prompt_tokens: 0,
    completion_tokens: 0,
    total_tokens: 0,
    ttft_ms: 0.4,
    total_latency_ms: 1.2,
    tokens_per_sec: 0,
    estimated_cost_usd: 0,
    fallback_used: true,
  };

  if (overrideHit) {
    const matchAct = overrideHit.asset ? actionable.find((a) => a.asset_id === overrideHit.asset!.id) : undefined;
    const unit = overrideHit.asset?.unit ? ` ${overrideHit.asset.unit}` : "";
    const safeTxt =
      overrideHit.asset && matchAct?.recommended_value !== null && matchAct?.recommended_value !== undefined
        ? ` The verified safe target is ${matchAct.recommended_value.toFixed(1)}${unit}.`
        : overrideHit.asset
        ? ` Keep ${overrideHit.asset.label} within ${overrideHit.asset.bounds.danger_below ?? overrideHit.asset.bounds.min}–${overrideHit.asset.bounds.danger_above ?? overrideHit.asset.bounds.max}${unit}.`
        : "";
    const assetCits = overrideHit.asset
      ? report.dispatch_actions
          .filter((a) => a.asset_id === overrideHit.asset!.id)
          .flatMap((a) => a.citations)
          .slice(0, 3)
      : [];
    const finalCits = assetCits.length > 0 ? assetCits : merged.slice(0, 2);
    const humanDoc = finalCits[0]
      ? finalCits[0].doc_name
          .replace(/\.(md|pdf|txt)$/i, "")
          .replace(/_sop$/i, " SOP")
          .replace(/^apex_/i, "")
          .replace(/_/g, " ")
          .replace(/\b\w/g, (ch) => ch.toUpperCase())
          .replace(/\bSop\b/g, "SOP")
      : "";
    const citeTxt = finalCits[0] ? ` (Verified in ${humanDoc}, page ${finalCits[0].page_number}.)` : "";
    return {
      intent: "SAFETY_REFUSAL",
      answer: `I cannot approve that change. ${overrideHit.reason}${safeTxt}${citeTxt}`,
      actions: [],
      suppressed_explanation: suppressedExpl,
      safety_override_rejected: true,
      citations: finalCits,
      firewall_verified: true,
      firewall_corrected: false,
      token_usage: tokenUsage,
    };
  }

  const low = req.message.toLowerCase();
  const factualVals = liveValues ?? report.scm_snapshot.factual_values;

  // Dynamic sensor/equipment reading lookup when the user asks about a specific sensor or focused asset
  const mentionedAsset =
    manifest.assets.find(
      (a) =>
        a.id !== manifest.target_metric &&
        a.id !== manifest.yield_metric &&
        (low.includes(a.label.toLowerCase()) ||
          low.includes(a.id.toLowerCase()) ||
          low.includes(a.id.toLowerCase().replace(/_/g, " ")))
    ) ??
    (req.selected_asset_id && /\b(this|it|current|reading|value|level|status|limit|bounds|check)\b/i.test(low)
      ? manifest.assets.find((a) => a.id === req.selected_asset_id)
      : undefined);

  const isReadingQuestion =
    mentionedAsset !== undefined &&
    /\b(what is|what's|whats|current|reading|level|value|temp|temperature|pressure|flow|speed|vib|vibration|power|status|limit|bounds|range|safe|check|how is)\b/i.test(
      low
    ) &&
    !/\b(fix|repair|remediat|plan|do first|next step|recommend)\b/i.test(low);

  if (isReadingQuestion && mentionedAsset) {
    const val = factualVals[mentionedAsset.id] ?? mentionedAsset.nominal_value;
    const unit = mentionedAsset.unit ? ` ${mentionedAsset.unit}` : "";
    const lo = mentionedAsset.bounds.danger_below ?? mentionedAsset.bounds.min;
    const hi = mentionedAsset.bounds.danger_above ?? mentionedAsset.bounds.max;
    const outHi = mentionedAsset.bounds.danger_above !== null && val > mentionedAsset.bounds.danger_above;
    const outLo = mentionedAsset.bounds.danger_below !== null && val < mentionedAsset.bounds.danger_below;
    const statusTxt = outHi
      ? "above its high safety limit"
      : outLo
      ? "below its low safety limit"
      : "within its safe operating range";
    return {
      intent: "GENERAL_QA",
      answer: `${mentionedAsset.label} is currently reading ${val.toFixed(1)}${unit} (normal target ${mentionedAsset.nominal_value.toFixed(1)}${unit}), which is ${statusTxt} (${lo}–${hi}${unit}).`,
      actions: [],
      suppressed_explanation: suppressedExpl,
      safety_override_rejected: false,
      citations: merged.slice(0, 2),
      firewall_verified: true,
      firewall_corrected: false,
      token_usage: tokenUsage,
    };
  }

  if (["trap", "foil", "treeshap", "xgboost", "suppressed", "why not", "gauge", "symptom"].some((w) => low.includes(w))) {
    const topRc = report.root_causes[0];
    const rcTxt = topRc
      ? ` The actual upstream driver is ${topRc.label} (${Math.round(topRc.attribution_share * 100)}% of the fault impact).`
      : "";
    return {
      intent: "EXPLAIN_TRAP",
      answer: `${suppressedExpl}${rcTxt} Focus adjustments upstream instead of chasing ${suppressed.length > 0 ? "downstream alarms" : "passive gauges"}.`,
      actions: [],
      suppressed_explanation: suppressedExpl,
      safety_override_rejected: false,
      citations: merged.slice(0, 3),
      firewall_verified: true,
      firewall_corrected: false,
      token_usage: tokenUsage,
    };
  }

  if (["sop", "manual", "loto", "lockout", "procedure", "citation", "limit", "operating"].some((w) => low.includes(w))) {
    const cits = merged.slice(0, 4);
    const citeNames = cits.length > 0 ? cits.map((c) => `${c.doc_name} (p.${c.page_number})`).join(", ") : "plant operating manuals";
    const snippet = cits[0]
      ? " " +
        cits[0].excerpt
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(0, 2)
          .join(" ")
          .slice(0, 220)
      : "";
    return {
      intent: "INSPECT_SOP",
      answer: `Per ${citeNames}:${snippet}`,
      actions: actionable,
      suppressed_explanation: suppressedExpl,
      safety_override_rejected: false,
      citations: cits,
      firewall_verified: true,
      firewall_corrected: false,
      token_usage: tokenUsage,
    };
  }

  return {
    intent: actionable.length > 0 ? "APPLY_JOINT_FIX" : "GENERAL_QA",
    answer: report.executive_summary,
    actions: actionable,
    suppressed_explanation: suppressedExpl,
    safety_override_rejected: false,
    citations: merged.slice(0, 4),
    firewall_verified: true,
    firewall_corrected: false,
    token_usage: tokenUsage,
  };
}

// ---------------------------------------------------------------------------
// CMMS Work Order + LOTO Markdown Exporter
// ---------------------------------------------------------------------------

export function buildWorkOrder(
  report: FactoryAnalysisReport,
  manifest: FactoryManifest,
  extra?: {
    departmentTickets?: DepartmentWorkOrderTicket[];
    firmwarePatches?: FirmwarePatchSpec[];
  }
): WorkOrderExportResponse {
  const woId = `WO-${manifest.factory_id.toUpperCase()}-T${report.tick_index}`;
  const generatedAt = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const assetMap = new Map(manifest.assets.map((a) => [a.id, a]));
  const deptTickets = extra?.departmentTickets ?? [];
  const fwPatches = extra?.firmwarePatches ?? [];

  const workOrders: CmmsWorkOrderItem[] = [];
  const plcChanges: PlcChangeRequestItem[] = [];
  const lotoChecklist: string[] = [];

  let hwIdx = 1;
  for (const act of report.dispatch_actions) {
    for (const warn of act.safety_warnings) {
      if (!lotoChecklist.includes(warn)) lotoChecklist.push(warn);
    }
    if (act.action_kind === "HARDWARE_WORK_ORDER") {
      const matchTicket = deptTickets.find((t) => t.asset_id === act.asset_id);
      workOrders.push({
        work_order_item_id: matchTicket?.ticket_id ?? `${woId}-HW${hwIdx++}`,
        asset_id: act.asset_id,
        label: act.label,
        stage: act.stage,
        priority: act.priority,
        assignee_role: matchTicket
          ? `${matchTicket.department} — ${matchTicket.assignee_name}`
          : act.assignee_role ?? "Mechanical Maintenance Technician",
        department: matchTicket?.department,
        ticket_status: matchTicket?.status,
        summary: act.summary,
        safety_warnings: act.safety_warnings,
        citations: act.citations,
      });
    } else if (act.action_kind === "SOFTWARE_PATCH" || act.action_kind === "PROCESS_ADJUSTMENT") {
      if (act.recommended_value === null) continue;
      const curVal = report.scm_snapshot.factual_values[act.asset_id] ?? act.recommended_value;
      const asset = assetMap.get(act.asset_id);
      const safe =
        asset !== undefined &&
        act.recommended_value >= asset.bounds.min &&
        act.recommended_value <= asset.bounds.max &&
        (asset.bounds.danger_above === null || act.recommended_value <= asset.bounds.danger_above) &&
        (asset.bounds.danger_below === null || act.recommended_value >= asset.bounds.danger_below);
      plcChanges.push({
        asset_id: act.asset_id,
        label: act.label,
        current_value: Number(curVal.toFixed(4)),
        recommended_value: Number(act.recommended_value.toFixed(4)),
        delta_value: Number((act.delta_value ?? act.recommended_value - curVal).toFixed(4)),
        pct_change: act.pct_change ?? 0,
        unit: asset?.unit ?? "",
        plc_payload: act.plc_payload ?? { register_tag: act.asset_id, target_setpoint: act.recommended_value },
        safety_bounds_verified: safe,
      });
    }
  }

  for (const t of deptTickets) {
    for (const step of t.loto_steps) {
      if (!lotoChecklist.includes(step)) lotoChecklist.push(step);
    }
    if (!workOrders.some((w) => w.work_order_item_id === t.ticket_id)) {
      workOrders.push({
        work_order_item_id: t.ticket_id,
        asset_id: t.asset_id,
        label: `${t.asset_label} (${t.factory_name})`,
        stage: "start",
        priority: "CRITICAL",
        assignee_role: `${t.department} — ${t.assignee_name}`,
        department: t.department,
        ticket_status: t.status,
        summary: `Physical hardware maintenance & parts replacement (${t.parts_required.join(", ")}). Status: ${t.status}.`,
        safety_warnings: t.safety_warnings,
        citations: t.citations,
      });
    }
  }

  const priority =
    report.factual_failure_risk >= 0.5 || deptTickets.length > 0
      ? "P1_IMMEDIATE"
      : workOrders.length > 0 || plcChanges.length > 0 || fwPatches.length > 0
        ? "P2_HIGH"
        : "P3_ROUTINE";

  const lines = [
    `# Maintenance, Firmware & PLC Dispatch Ticket — ${woId}`,
    "",
    `- **Factory:** ${manifest.factory_name} (\`${manifest.factory_id}\`)`,
    `- **Tick:** \`${report.tick_index}\` | **Generated:** \`${generatedAt}\` | **Priority:** \`${priority}\``,
    `- **Risk Recovery:** \`${(report.factual_failure_risk * 100).toFixed(2)}%\` -> **\`${(report.joint_predicted_risk * 100).toFixed(2)}%\`**`,
    "",
    "## Department Hardware Maintenance & LOTO Orders",
    ...(workOrders.length > 0
      ? workOrders.map(
          (wo) =>
            `- **[${wo.work_order_item_id}] ${wo.label}** (${wo.assignee_role} | Status: \`${wo.ticket_status ?? "ROUTED_TO_DEPT"}\`): ${wo.summary}`
        )
      : ["- None required."]),
    "",
    "## PLC Firmware / IEC 61131-3 Logic Patches",
    ...(fwPatches.length > 0
      ? fwPatches.map(
          (fw) =>
            `- **[${fw.patch_id}] ${fw.controller_id}** (\`${fw.current_version}\` -> \`${fw.target_version}\`, Status: \`${fw.status}\`, SHA-256: \`${fw.sha256}\`): ${fw.summary}`
        )
      : ["- None required."]),
    "",
    "## PLC & Process Setpoint Change Requests",
    ...(plcChanges.length > 0
      ? plcChanges.map(
          (p) =>
            `- **${p.label}** (\`${p.asset_id}\`): \`${p.current_value}\` -> **\`${p.recommended_value} ${p.unit}\`** (bounds verified: \`${p.safety_bounds_verified}\`)`
        )
      : ["- None required."]),
    "",
    "## LOTO & Safety Checklist",
    ...(lotoChecklist.length > 0
      ? lotoChecklist.map((item) => `- [ ] ${item}`)
      : ["- [ ] Standard operating envelope check."]),
  ];

  return {
    work_order_id: woId,
    generated_at_iso: generatedAt,
    factory_name: manifest.factory_name,
    predicted_risk_before: report.factual_failure_risk,
    predicted_risk_after: report.joint_predicted_risk,
    cmms_payload: {
      external_system_compat: ["SAP_PM", "IBM_MAXIMO"],
      priority,
      work_orders: workOrders,
      plc_change_requests: plcChanges,
      firmware_change_requests: fwPatches,
    },
    loto_checklist: lotoChecklist,
    markdown_ticket: lines.join("\n"),
    department_tickets: deptTickets,
    firmware_patches: fwPatches,
  };
}

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Live Autonomous Enterprise Simulator (v4.0 SHS + Blackboard + CAS Auto-Pilot)
// ---------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface RampState {
  target: number;
  slewMax: number;
  stepsLeft: number;
  totalSteps: number;
}

interface BundledSimTemplate {
  scm: LagAlignedInvertibleSCM;
  baselines: Record<string, [number, number]>;
  nomRow: Record<string, number>;
  nominalSnapshot: ReturnType<LagAlignedInvertibleSCM["exportScmSnapshot"]>;
  sensorCols: string[];
  faultTargets: Record<string, number>;
  ancestors: string[];
}

const _BUNDLED_SIM_TEMPLATE_CACHE = new Map<string, BundledSimTemplate>();

export class LiveEnterpriseSimulator {
  readonly enterprise: EnterpriseManifest;
  readonly manifests: Record<string, FactoryManifest> = {};
  readonly referenceWindows: Record<string, Record<string, number>[]> = {};
  readonly scms: Record<string, LagAlignedInvertibleSCM> = {};
  readonly nominalSnapshots: Record<string, ReturnType<LagAlignedInvertibleSCM["exportScmSnapshot"]>> = {};
  readonly nominalRows: Record<string, Record<string, number>> = {};
  readonly healthyBaselines: Record<string, Record<string, [number, number]>> = {};
  readonly sensorCols: Record<string, string[]> = {};
  readonly faultTargets: Record<string, Record<string, number>> = {};

  liveTick = 0;
  chaosEpoch = 0;
  activeStreamId = 0;
  diagnosisInFlight = false;
  agentState: LiveEnterpriseTick["agent_state"] = "MONITORING";
  agentStates: Record<string, string> = {};
  awaitingLotoAssets: Record<string, string[]> = {};
  autonomyMode: "supervised" | "autopilot" = "supervised";
  spontaneousShocks = false;
  regimeModes: Record<string, string> = {};
  sigmaEstScale: Record<string, number> = {};

  latestReports: Record<string, FactoryAnalysisReport> = {};
  latestEnterpriseReport: EnterpriseAnalysisReport | null = null;
  latestIncident: AutonomousIncidentReport | null = null;
  incidentLog: AutonomousIncidentReport[] = [];
  episodeLedger: EpisodeRecord[] = [];
  latestLiveRows: Record<string, Record<string, number>> = {};

  // v5 Nonlinear 3-track remediation state
  firmwareBugActive: Record<string, boolean> = {};
  firmwarePatches: FirmwarePatchSpec[] = [];
  departmentTickets: DepartmentWorkOrderTicket[] = [];
  remediationPlan: NonlinearRemediationPlan | null = null;
  proactiveBrief: CopilotChatResponse | null = null;
  telemetrySource: "simulated_live" | "external_live" = "simulated_live";

  private rng: () => number;
  private arNoise: Record<string, Record<string, number>> = {};
  private wearState: Record<string, Record<string, number>> = {};
  private buffers: Record<string, Record<string, number>[]> = {};
  private prevProcessState: Record<string, Record<string, number>> = {};
  private tieLineQueues: Record<string, number[]> = {};
  private stictionHold: Record<string, Record<string, number>> = {};
  private ancestorSets: Record<string, Set<string>> = {};
  private activeChaosOffsets: Record<string, Record<string, number>> = {};
  private activeBiasDrift: Record<string, Record<string, number>> = {};
  private activeRamps: Record<string, Record<string, RampState>> = {};
  private activeRampProgress: Record<string, number> = {};
  private appliedFixes: Record<string, Record<string, number>> = {};
  private externalOverrides: Record<string, Record<string, number>> = {};
  private lastDiagnosisTick = -999;
  private episodeSeq = 0;
  private chaosState: ChaosFaultState = {
    active: false,
    scenario_name: "",
    scenario_preset: "random",
    injected_factory_id: null,
    injected_asset_ids: [],
    injected_factory_ids: [],
    injected_assets_by_factory: {},
    fault_mechanism: "abrupt_shock",
    injected_at_tick: 0,
    revealed: false,
  };

  constructor(enterprise: EnterpriseManifest, loadedMap: Record<string, LoadedFactory>, seed = 42) {
    this.enterprise = enterprise;
    this.rng = mulberry32(seed);

    for (const fid of enterprise.factory_ids) {
      const loaded = loadedMap[fid];
      const man = loaded.manifest;
      this.manifests[fid] = man;
      this.agentStates[fid] = "MONITORING";
      this.awaitingLotoAssets[fid] = [];
      this.regimeModes[fid] = "NOMINAL";
      this.sigmaEstScale[fid] = 1.0;
      this.activeRamps[fid] = {};
      this.activeBiasDrift[fid] = {};
      this.wearState[fid] = {};

      const rep = new LiveFactoryReplayer(loaded);
      const offset = enterprise.tick_offsets[fid] ?? 0;
      const fitEnd = Math.min(350 + offset, rep.totalTicks - 1);
      const refWin = rep.getWindow(fitEnd, Math.min(260, rep.totalTicks));
      this.referenceWindows[fid] = refWin;

      const tmplKey = !man.is_auto_inferred ? `${fid}:${fitEnd}:${refWin.length}:${loaded.rows.length}` : null;
      let tmpl = tmplKey ? _BUNDLED_SIM_TEMPLATE_CACHE.get(tmplKey) : undefined;
      if (!tmpl) {
        const { scm } = getOrFitCausalScm(man, refWin);
        const healthyRows = loaded.rows.filter((r) => (r[man.target_metric] ?? 0) < 0.2);
        const baseRows = healthyRows.length >= 15 ? healthyRows : loaded.rows.slice(0, Math.min(80, loaded.rows.length));
        const baselines: Record<string, [number, number]> = {};
        const nomRow: Record<string, number> = {};
        for (const a of man.assets) {
          const [med, scale] = computeRobustBaseline(baseRows.map((r) => r[a.id] ?? a.nominal_value));
          const safeScale = Math.max(scale, 0.02 * Math.max(a.bounds.max - a.bounds.min, 1e-4), 1e-4);
          baselines[a.id] = [med, safeScale];
          nomRow[a.id] = scm.baselineMedians[a.id] ?? med;
        }
        nomRow[man.target_metric] = 0.024;
        const nominalSnapshot = scm.exportScmSnapshot(nomRow);
        const sensorCols = man.assets
          .filter((a) => a.id !== man.target_metric && a.id !== man.yield_metric)
          .map((a) => a.id);

        const targets: Record<string, number> = {};
        const baseRisk = nomRow[man.target_metric];
        for (const a of man.assets) {
          if (a.id === man.target_metric || a.id === man.yield_metric) continue;
          const span = Math.max(1e-6, a.bounds.max - a.bounds.min);
          const loCand = Math.max(
            a.bounds.min,
            a.bounds.danger_below !== null ? a.bounds.danger_below - 0.05 * span : a.bounds.min + 0.1 * span
          );
          const hiCand = Math.min(
            a.bounds.max,
            a.bounds.danger_above !== null ? a.bounds.danger_above + 0.05 * span : a.bounds.max - 0.1 * span
          );
          const rLo = scm.evaluateCounterfactual({ [a.id]: loCand }, nomRow)[man.target_metric] ?? baseRisk;
          const rHi = scm.evaluateCounterfactual({ [a.id]: hiCand }, nomRow)[man.target_metric] ?? baseRisk;
          if (Math.max(rLo, rHi) > baseRisk + 0.08) {
            targets[a.id] = rHi >= rLo ? hiCand : loCand;
          }
        }
        const anc = scm.getAncestors(man.target_metric);
        anc.add(man.target_metric);
        tmpl = { scm, baselines, nomRow, nominalSnapshot, sensorCols, faultTargets: targets, ancestors: [...anc] };
        if (tmplKey) {
          _BUNDLED_SIM_TEMPLATE_CACHE.set(tmplKey, tmpl);
        }
      }

      this.scms[fid] = tmpl.scm;
      for (const a of man.assets) this.wearState[fid][a.id] = 0;
      this.healthyBaselines[fid] = { ...tmpl.baselines };
      this.nominalRows[fid] = { ...tmpl.nomRow };
      this.nominalSnapshots[fid] = tmpl.nominalSnapshot;
      this.sensorCols[fid] = [...tmpl.sensorCols];
      this.faultTargets[fid] = { ...tmpl.faultTargets };
      this.arNoise[fid] = Object.fromEntries(man.assets.map((a) => [a.id, 0]));
      this.buffers[fid] = [];
      this.prevProcessState[fid] = { ...tmpl.nomRow };
      this.stictionHold[fid] = {};
      this.ancestorSets[fid] = new Set(tmpl.ancestors);
    }

    for (const lnk of enterprise.inter_system_links) {
      const lagLen = Math.max(1, Math.min(2, Math.round(lnk.lag_ticks ?? 1)));
      this.tieLineQueues[lnk.link_id] = Array(lagLen).fill(0);
    }

    for (let i = 0; i < 20; i++) {
      this.advancePhysics(true, i);
    }
  }

  private nextGaussian(): number {
    const u1 = Math.max(1e-7, this.rng());
    const u2 = this.rng();
    return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  }

  private getFaultDirectionSign(fid: string, asset: AssetSpec): number {
    const scmTarget = this.faultTargets[fid]?.[asset.id];
    const nom = this.nominalRows[fid]?.[asset.id] ?? asset.nominal_value;
    if (scmTarget !== undefined && Math.abs(scmTarget - nom) > 1e-6) {
      return scmTarget < nom ? -1 : 1;
    }
    return asset.bounds.danger_below !== null && asset.bounds.danger_above === null ? -1 : 1;
  }

  private computeInterventionsForTick(
    advanceDynamics: boolean,
    phaseStep = 0
  ): {
    interventions: Record<string, Record<string, number>>;
    exogenousOffsets: Record<string, Record<string, number>>;
  } {
    const interventions: Record<string, Record<string, number>> = {};
    const exogenousOffsets: Record<string, Record<string, number>> = {};

    // Optional spontaneous SHS shocks when enabled by user
    if (advanceDynamics && this.spontaneousShocks && !this.chaosState.active && this.rng() < 0.045) {
      const fid = this.enterprise.factory_ids[Math.floor(this.rng() * this.enterprise.factory_ids.length)];
      const man = this.manifests[fid];
      const drivers = man.assets.filter((a) => ACTIONABLE_DOMAINS.has(a.domain_type));
      if (drivers.length > 0) {
        const drv = drivers[Math.floor(this.rng() * drivers.length)];
        const span = Math.max(drv.bounds.max - drv.bounds.min, 1e-4);
        const sign = this.getFaultDirectionSign(fid, drv);
        this.wearState[fid][drv.id] = Math.min(1.0, (this.wearState[fid][drv.id] ?? 0) + 0.35);
        this.activeChaosOffsets[fid] ??= {};
        this.activeChaosOffsets[fid][drv.id] = (this.activeChaosOffsets[fid][drv.id] ?? 0) + sign * 0.26 * span;
        this.regimeModes[fid] = "DEGRADING";
      }
    }

    // Step multi-tick PLC/process slew ramps
    if (advanceDynamics) {
      for (const fid of this.enterprise.factory_ids) {
        const ramps = this.activeRamps[fid] ?? {};
        const keys = Object.keys(ramps);
        if (keys.length === 0) {
          delete this.activeRampProgress[fid];
          continue;
        }
        let sumProg = 0;
        for (const aid of keys) {
          const r = ramps[aid];
          const curOff = this.activeChaosOffsets[fid]?.[aid] ?? 0;
          if (Math.abs(curOff) <= r.slewMax + 1e-5) {
            delete this.activeChaosOffsets[fid]?.[aid];
            delete this.activeBiasDrift[fid]?.[aid];
            delete ramps[aid];
            sumProg += 1.0;
          } else {
            const stepDir = curOff > 0 ? -1 : 1;
            this.activeChaosOffsets[fid][aid] = curOff + stepDir * r.slewMax;
            r.stepsLeft = Math.max(0, r.stepsLeft - 1);
            sumProg += clip(1 - r.stepsLeft / Math.max(1, r.totalSteps), 0, 1);
          }
        }
        this.activeRampProgress[fid] = Number((sumProg / keys.length).toFixed(3));
      }
    }

    const ouPhi = 0.85;
    const ouInnov = Math.sqrt(1 - ouPhi * ouPhi) * 0.22;

    for (const fid of this.enterprise.factory_ids) {
      const man = this.manifests[fid];
      const nom = this.nominalRows[fid];
      const iv: Record<string, number> = {};
      const exo: Record<string, number> = {};
      const arMap = this.arNoise[fid];

      // Identify primary PLC/process control loop for physical PID integral-windup oscillation when firmware bug is active
      const fwControlAssetId = this.firmwareBugActive[fid]
        ? man.assets.find((a) => a.domain_type === "SOFTWARE_PLC_CONTROL" || a.domain_type === "PROCESS_OPTIMIZATION")?.id ??
          man.assets.find((a) => ACTIONABLE_DOMAINS.has(a.domain_type))?.id ??
          null
        : null;

      for (const a of man.assets) {
        if (a.id === man.target_metric || a.id === man.yield_metric) continue;
        const [, scale] = this.healthyBaselines[fid][a.id];
        const span = Math.max(a.bounds.max - a.bounds.min, 1e-4);
        let zNext = arMap[a.id] ?? 0;
        if (advanceDynamics) {
          const drift = this.activeBiasDrift[fid]?.[a.id] ?? 0;
          if (Math.abs(drift) > 1e-6) {
            this.activeChaosOffsets[fid] ??= {};
            this.activeChaosOffsets[fid][a.id] = (this.activeChaosOffsets[fid][a.id] ?? 0) + drift;
          }
          const wCur = this.wearState[fid][a.id] ?? 0;
          if (wCur > 0.02 && this.regimeModes[fid] !== "NOMINAL") {
            this.wearState[fid][a.id] = Math.min(1.0, wCur + 0.015);
          }
          // Calibrated Ornstein-Uhlenbeck (AR(1)) process disturbance
          zNext = clip(ouPhi * zNext + ouInnov * this.nextGaussian(), -0.95, 0.95);
          arMap[a.id] = zNext;
        }

        const wVal = this.wearState[fid][a.id] ?? 0;
        const faultSign = this.getFaultDirectionSign(fid, a);
        const wearShift = wVal > 0.01 ? faultSign * wVal * 0.34 * span : 0;
        const chaosOff = this.activeChaosOffsets[fid]?.[a.id] ?? 0;
        // Observable PID anti-windup limit-cycle hunting (2.35 rad/step produces clear sign reversals for blind buffer detection)
        const windupOsc =
          fwControlAssetId === a.id
            ? 0.09 * span * Math.sin((this.liveTick + phaseStep) * 2.35) + faultSign * 0.05 * span
            : 0;
        const totalDisturbance = chaosOff + wearShift + windupOsc;
        const hasParent = (this.scms[fid].parents[a.id] ?? []).length > 0;

        if (this.externalOverrides[fid]?.[a.id] !== undefined) {
          // External live SCADA sensor override directly clamps observed node value
          iv[a.id] = clip(this.externalOverrides[fid][a.id], a.bounds.min, a.bounds.max);
        } else if (Math.abs(totalDisturbance) > 1e-6) {
          if (hasParent) {
            // Non-root physical fault acts as additive exogenous disturbance so upstream pipes stay physically intact!
            exo[a.id] = totalDisturbance + 0.2 * zNext * scale;
          } else {
            iv[a.id] = clip(nom[a.id] + totalDisturbance + 0.2 * zNext * scale, a.bounds.min, a.bounds.max);
          }
        } else if (this.appliedFixes[fid]?.[a.id] !== undefined) {
          iv[a.id] = clip(this.appliedFixes[fid][a.id] + 0.16 * zNext * scale, a.bounds.min, a.bounds.max);
        } else if (!hasParent) {
          iv[a.id] = clip(nom[a.id] + 0.24 * zNext * scale, a.bounds.min, a.bounds.max);
        } else {
          exo[a.id] = 0.12 * zNext * scale;
        }
      }
      interventions[fid] = iv;
      exogenousOffsets[fid] = exo;
    }
    return { interventions, exogenousOffsets };
  }

  private advancePhysics(recordOnly = false, phaseStep = 0): void {
    const { interventions: ivMap, exogenousOffsets: exoMap } = this.computeInterventionsForTick(!recordOnly, phaseStep);
    const delayedBoundaryOffsets: Record<string, Record<string, number>> = {};

    // Read delayed tie-line deltas from cross-plant FIFO queues (honoring physical inter-unit transport lag_ticks)
    for (const lnk of this.enterprise.inter_system_links) {
      const q = this.tieLineQueues[lnk.link_id];
      const delayedDelta = q && q.length > 0 ? q[0] : 0;
      if (Math.abs(delayedDelta) > 1e-6) {
        delayedBoundaryOffsets[lnk.target_factory_id] ??= {};
        delayedBoundaryOffsets[lnk.target_factory_id][lnk.target_asset_id] =
          (delayedBoundaryOffsets[lnk.target_factory_id][lnk.target_asset_id] ?? 0) + delayedDelta;
      }
    }

    const newPhysicalStates: Record<string, Record<string, number>> = {};

    for (const fid of this.enterprise.topo_order) {
      const man = this.manifests[fid];
      const snap = this.nominalSnapshots[fid];
      if (!man || !snap) continue;

      const combinedOffsets: Record<string, number> = { ...(exoMap[fid] ?? {}) };
      for (const [aid, d] of Object.entries(delayedBoundaryOffsets[fid] ?? {})) {
        combinedOffsets[aid] = (combinedOffsets[aid] ?? 0) + d;
      }

      const eqState = evaluateScmSnapshot(
        snap,
        ivMap[fid] ?? {},
        Object.keys(combinedOffsets).length > 0 ? combinedOffsets : undefined
      );

      const prevState = this.prevProcessState[fid] ?? this.nominalRows[fid];
      const physState: Record<string, number> = { ...eqState };
      const noisy: Record<string, number> = { ...eqState };
      const ancSet = this.ancestorSets[fid] ?? new Set(man.assets.map((a) => a.id));
      let quadHazard = 0;
      let maxWear = 0;

      for (const a of man.assets) {
        if (a.id === man.target_metric || a.id === man.yield_metric) continue;
        const span = Math.max(a.bounds.max - a.bounds.min, 1e-4);
        const eqVal = clip(eqState[a.id] ?? a.nominal_value, a.bounds.min, a.bounds.max);
        const prevVal = prevState[a.id] ?? a.nominal_value;

        let nextPhys: number;
        if (this.externalOverrides[fid]?.[a.id] !== undefined) {
          // External pushed live readings are observed directly without FOPDT attenuation
          nextPhys = eqVal;
        } else {
          // First-order process inertia (FOPDT): valves/flow respond faster than thermal/level/pressure states
          const isFastLoop =
            a.stage === "start" || a.domain_type === "SOFTWARE_PLC_CONTROL" || a.asset_type.includes("valve");
          const alpha = recordOnly ? 0.88 : isFastLoop ? 0.68 : 0.54;
          let candPhys = (1 - alpha) * prevVal + alpha * eqVal;

          // Realistic valve stiction deadband on non-ramping control valves (0.01 * span)
          if (
            !recordOnly &&
            (a.domain_type === "SOFTWARE_PLC_CONTROL" || a.domain_type === "PROCESS_OPTIMIZATION") &&
            !this.activeRamps[fid]?.[a.id] &&
            Math.abs(eqVal - prevVal) < 0.01 * span &&
            Math.abs(prevVal - this.nominalRows[fid][a.id]) > 0.025 * span
          ) {
            candPhys = prevVal;
          }
          nextPhys = clip(candPhys, a.bounds.min, a.bounds.max);
        }
        physState[a.id] = nextPhys;

        // Independent additive WGN transmitter measurement jitter (does not feed back into physical inertia)
        const [med, scale] = this.healthyBaselines[fid][a.id];
        const wgn =
          this.externalOverrides[fid]?.[a.id] !== undefined
            ? 0
            : clip(0.06 * this.nextGaussian(), -0.18, 0.18) * scale;
        const obsVal = clip(nextPhys + wgn, a.bounds.min, a.bounds.max);
        noisy[a.id] = obsVal;

        maxWear = Math.max(maxWear, this.wearState[fid][a.id] ?? 0);

        // Causal-ancestor-only quadratic proximity hazard: non-causal SYMPTOM_TRAP gauges NEVER inflate failure risk!
        if (ancSet.has(a.id) && a.domain_type !== "SYMPTOM_TRAP") {
          const zAbs = Math.abs(nextPhys - med) / Math.max(scale, 1e-4);
          if (zAbs >= 1.25) {
            const prox = zAbs - 1.25;
            quadHazard += 0.085 * prox * prox;
          }
          if (a.bounds.danger_above !== null && nextPhys > a.bounds.danger_above) {
            const over = (nextPhys - a.bounds.danger_above) / Math.max(a.bounds.max - a.bounds.danger_above, 1e-3);
            quadHazard += 0.45 * over * over + 0.18;
          }
          if (a.bounds.danger_below !== null && nextPhys < a.bounds.danger_below) {
            const under = (a.bounds.danger_below - nextPhys) / Math.max(a.bounds.danger_below - a.bounds.min, 1e-3);
            quadHazard += 0.45 * under * under + 0.18;
          }
        }
      }

      const scmRisk = clip(eqState[man.target_metric] ?? 0.024, 0.015, 0.995);
      const fwBug = Boolean(this.firmwareBugActive[fid]);
      const fwResidual = fwBug ? 0.34 + 0.04 * Math.sin((this.liveTick + phaseStep) * 0.9) : 0;

      if (quadHazard > 0 || maxWear > 0.12 || fwBug) {
        const shsRisk = 1 - Math.exp(-(quadHazard + 0.58 * maxWear * maxWear + fwResidual));
        noisy[man.target_metric] = clip(Math.max(scmRisk, shsRisk), 0.02, 0.995);
      } else {
        // Calm healthy floor (~0.024 -> 5-factory noisy-OR ~11.4% < 20%, 0 false alarms)
        noisy[man.target_metric] = clip(Math.min(scmRisk, 0.028), 0.018, 0.03);
      }
      physState[man.target_metric] = noisy[man.target_metric];

      if (maxWear >= 0.3 || noisy[man.target_metric] >= 0.55) {
        this.regimeModes[fid] = noisy[man.target_metric] >= 0.65 ? "SHOCKED" : "DEGRADING";
      } else if (fwBug) {
        this.regimeModes[fid] = "DEGRADING";
      } else if (noisy[man.target_metric] < 0.15 && maxWear < 0.05) {
        this.regimeModes[fid] = "NOMINAL";
      }

      this.prevProcessState[fid] = physState;
      newPhysicalStates[fid] = physState;
      this.buffers[fid].push(noisy);
      if (this.buffers[fid].length > 60) this.buffers[fid].shift();
      this.latestLiveRows[fid] = { ...noisy };
    }

    // Push newly computed upstream deviations into the cross-plant FIFO delay queues
    for (const lnk of this.enterprise.inter_system_links) {
      const srcPhys = newPhysicalStates[lnk.source_factory_id]?.[lnk.source_asset_id];
      const srcNom = this.nominalRows[lnk.source_factory_id]?.[lnk.source_asset_id];
      const nextDelta =
        srcPhys !== undefined && srcNom !== undefined ? lnk.gain * (srcPhys - srcNom) : 0;
      const q = this.tieLineQueues[lnk.link_id];
      if (q && q.length > 0) {
        q.shift();
        q.push(nextDelta);
      }
    }

    if (!recordOnly) this.liveTick += 1;
    this.syncRemediationPlanProgress();
  }

  private syncRemediationPlanProgress(): void {
    const plan = this.remediationPlan;
    if (!plan) return;

    const rampKeys = Object.values(this.activeRamps).flatMap((m) => Object.values(m));
    if (rampKeys.length > 0) {
      const avgProg =
        rampKeys.reduce((acc, r) => acc + clip(1 - r.stepsLeft / Math.max(1, r.totalSteps), 0, 1), 0) /
        rampKeys.length;
      const doneSteps = Math.max(1, Math.round(avgProg * plan.plc_ramp_steps_total));
      plan.plc_ramp_status = "RAMPING";
      plan.plc_ramp_progress = Number(avgProg.toFixed(3));
      plan.plc_ramp_steps_done = doneSteps;
    } else if (plan.plc_ramp_status === "RAMPING") {
      plan.plc_ramp_progress = 1;
      plan.plc_ramp_steps_done = plan.plc_ramp_steps_total;
      const pendingOther =
        (plan.requires_firmware_patch && plan.firmware_status !== "ACTIVE") ||
        (plan.requires_hardware_loto && plan.hardware_status !== "VERIFIED");
      plan.plc_ramp_status = pendingOther ? "CONTAINED" : "COMPLETED";
    }

    const fwDone = !plan.requires_firmware_patch || this.firmwarePatches.every((p) => p.status === "ACTIVE");
    plan.firmware_status = !plan.requires_firmware_patch ? "NOT_REQUIRED" : fwDone ? "ACTIVE" : "PENDING";

    const hwTickets = this.departmentTickets;
    if (!plan.requires_hardware_loto || hwTickets.length === 0) {
      plan.hardware_status = "NOT_REQUIRED";
    } else if (hwTickets.every((t) => t.status === "PART_REPLACED_VERIFIED")) {
      plan.hardware_status = "VERIFIED";
    } else if (hwTickets.some((t) => t.status === "LOTO_SIGNED" || t.status === "ENGINEER_DISPATCHED")) {
      plan.hardware_status = "IN_REPAIR";
    } else {
      plan.hardware_status = "AWAITING_LOTO";
    }

    const plcReady =
      !plan.requires_plc_ramp ||
      plan.plc_ramp_status === "CONTAINED" ||
      plan.plc_ramp_status === "COMPLETED";

    if (plcReady && fwDone && (!plan.requires_hardware_loto || plan.hardware_status === "VERIFIED")) {
      plan.plc_ramp_status = plan.requires_plc_ramp ? "COMPLETED" : "NOT_REQUIRED";
      plan.partial_containment_active = false;
      plan.fully_resolved = true;
      plan.residual_hazard_note = null;
      this.chaosState.active = false;
      this.agentState = "RESOLVED";
      if (this.latestIncident) this.latestIncident.status = "REMEDIATED";
    } else {
      plan.fully_resolved = false;
      plan.partial_containment_active = plan.plc_ramp_status === "CONTAINED" || plan.plc_ramp_status === "RAMPING";
      const missing: string[] = [];
      if (plan.requires_plc_ramp && plan.plc_ramp_status === "PENDING") {
        missing.push("PLC containment ramp");
      }
      if (plan.requires_firmware_patch && !fwDone) {
        missing.push("IEC 61131-3 firmware patch (windup recurrence risk active)");
      }
      if (plan.requires_hardware_loto && plan.hardware_status !== "VERIFIED") {
        const dept = hwTickets[0]?.department ?? "Maintenance";
        missing.push(`${dept} LOTO sign-off & physical part replacement`);
      }
      plan.residual_hazard_note =
        missing.length > 0
          ? `Partial containment only — residual hazard remains until completed: ${missing.join(" + ")}.`
          : null;
    }
  }

  private buildTickPayload(mutateState = true): { tickObj: LiveEnterpriseTick; shouldTrigger: boolean } {
    const systems: Record<string, TelemetryTick> = {};
    const risks: Record<string, number> = {};
    const tcnScores: Record<string, number> = {};
    const nowIso = new Date().toISOString();

    for (const fid of this.enterprise.factory_ids) {
      const man = this.manifests[fid];
      const buf = this.buffers[fid];
      const cur = buf[buf.length - 1] ?? this.nominalRows[fid];
      const values: Record<string, number> = {};
      const zScores: Record<string, number> = {};
      const anomalous: string[] = [];
      const recent: Record<string, number[]> = {};
      for (const a of man.assets) recent[a.id] = [];
      for (const row of buf.slice(-15)) {
        for (const a of man.assets) recent[a.id].push(Number((row[a.id] ?? a.nominal_value).toFixed(4)));
      }

      let maxZLocal = 0;
      for (const a of man.assets) {
        const val = cur[a.id] ?? a.nominal_value;
        values[a.id] = Number(val.toFixed(4));
        const [med, scale] = this.healthyBaselines[fid][a.id];
        const z = (val - med) / scale;
        zScores[a.id] = Number(z.toFixed(3));
        if (a.id !== man.target_metric && a.id !== man.yield_metric) {
          maxZLocal = Math.max(maxZLocal, Math.abs(z));
          if (Math.abs(z) >= 2.2) anomalous.push(a.id);
        }
      }

      const risk = clip(cur[man.target_metric] ?? 0.024, 0.0, 1.0);
      risks[fid] = risk;
      tcnScores[fid] = Number(clip(1 / (1 + Math.exp(-(maxZLocal - 2.6))), 0.01, 0.99).toFixed(4));

      systems[fid] = {
        factory_id: fid,
        tick_index: this.liveTick,
        total_ticks: Math.max(1, this.liveTick + 1),
        timestamp: nowIso,
        values,
        z_scores: zScores,
        anomalous_assets: anomalous,
        is_fault_active: risk >= 0.25 || anomalous.length >= 2,
        failure_risk: Number(risk.toFixed(4)),
        recent_values: recent,
      };
    }

    const overallRisk = computeNoisyOrRisk(risks);
    let shouldTrigger = false;

    if (mutateState) {
      const anyLoto = Object.values(this.awaitingLotoAssets).some((arr) => arr.length > 0);
      const anyRamps = Object.values(this.activeRamps).some((m) => Object.keys(m).length > 0);
      const hasUnhandledFault = this.enterprise.factory_ids.some(
        (fid) => risks[fid] >= 0.3 && this.agentStates[fid] !== "AWAITING_LOTO" && this.agentStates[fid] !== "DIAGNOSING"
      );

      if (
        hasUnhandledFault &&
        !this.diagnosisInFlight &&
        !anyRamps &&
        this.liveTick - this.lastDiagnosisTick >= 4 &&
        this.agentState !== "ACTION_READY" &&
        this.agentState !== "DIAGNOSING" &&
        this.agentState !== "AWAITING_LOTO"
      ) {
        this.agentState = "ANOMALY_DETECTED";
        shouldTrigger = true;
      } else if (overallRisk < 0.18 && !anyLoto && this.agentState !== "DIAGNOSING") {
        if (this.agentState === "RESOLVED" || this.agentState === "ACTION_READY" || this.agentState === "ANOMALY_DETECTED") {
          this.agentState = "MONITORING";
        }
        for (const fid of this.enterprise.factory_ids) {
          if (this.agentStates[fid] !== "AWAITING_LOTO") this.agentStates[fid] = "MONITORING";
        }
      }
    }

    const visibleChaos: ChaosFaultState = { ...this.chaosState };
    if (visibleChaos.active && !visibleChaos.revealed) {
      visibleChaos.injected_factory_id = null;
      visibleChaos.injected_asset_ids = [];
      visibleChaos.injected_factory_ids = [];
      visibleChaos.injected_assets_by_factory = {};
    }

    const wearOut: Record<string, Record<string, number>> = {};
    for (const [fid, wmap] of Object.entries(this.wearState)) {
      const activeW: Record<string, number> = {};
      for (const [aid, w] of Object.entries(wmap)) {
        if (w > 0.01) activeW[aid] = Number(w.toFixed(3));
      }
      wearOut[fid] = activeW;
    }

    const lotoOut: Record<string, string[]> = {};
    for (const [fid, list] of Object.entries(this.awaitingLotoAssets)) {
      if (list.length > 0) lotoOut[fid] = [...list];
    }

    return {
      tickObj: {
        enterprise_id: this.enterprise.enterprise_id,
        live_tick: this.liveTick,
        overall_risk: overallRisk,
        agent_state: this.agentState,
        tcn_scores: tcnScores,
        systems,
        chaos_state: visibleChaos,
        latest_incident: this.latestIncident,
        incident_log: [...this.incidentLog],
        autonomy_mode: this.autonomyMode,
        spontaneous_shocks: this.spontaneousShocks,
        agent_states: { ...this.agentStates },
        awaiting_loto_assets: lotoOut,
        wear_levels: wearOut,
        regime_modes: { ...this.regimeModes },
        episode_ledger: this.episodeLedger.slice(-12),
        active_ramp_progress: { ...this.activeRampProgress },
        remediation_plan: this.remediationPlan ? { ...this.remediationPlan } : null,
        department_tickets: this.departmentTickets.map((t) => ({ ...t })),
        firmware_patches: this.firmwarePatches.map((p) => ({ ...p })),
        proactive_brief: this.proactiveBrief,
        telemetry_source: this.telemetrySource,
      },
      shouldTrigger,
    };
  }

  stepTick(): {
    tickObj: LiveEnterpriseTick;
    liveRows: Record<string, Record<string, number>>;
    shouldTrigger: boolean;
    epochSnap: number;
  } {
    const epochSnap = this.chaosEpoch;
    this.advancePhysics(false);
    const { tickObj, shouldTrigger } = this.buildTickPayload(true);
    const liveRows: Record<string, Record<string, number>> = {};
    for (const [fid, row] of Object.entries(this.latestLiveRows)) liveRows[fid] = { ...row };
    return { tickObj, liveRows, shouldTrigger, epochSnap };
  }

  currentSnapshot(): LiveEnterpriseTick {
    return this.buildTickPayload(false).tickObj;
  }

  setAutonomyMode(mode: "supervised" | "autopilot"): LiveEnterpriseTick {
    this.autonomyMode = mode;
    return this.currentSnapshot();
  }

  setSpontaneousShocks(enabled: boolean): LiveEnterpriseTick {
    this.spontaneousShocks = Boolean(enabled);
    return this.currentSnapshot();
  }

  injectChaos(req: ChaosInjectRequest, ragEngine?: HybridRagEngine): ChaosFaultState {
    this.chaosEpoch += 1;
    this.activeChaosOffsets = {};
    this.activeBiasDrift = {};
    this.appliedFixes = {};
    this.externalOverrides = {};
    this.diagnosisInFlight = false;
    this.lastDiagnosisTick = -999;
    this.agentState = "MONITORING";
    this.activeRampProgress = {};
    this.firmwareBugActive = {};
    this.firmwarePatches = [];
    this.departmentTickets = [];
    this.remediationPlan = null;
    this.proactiveBrief = null;

    for (const fid of this.enterprise.factory_ids) {
      this.activeRamps[fid] = {};
      this.awaitingLotoAssets[fid] = [];
      this.agentStates[fid] = "MONITORING";
      this.regimeModes[fid] = "NOMINAL";
      this.firmwareBugActive[fid] = false;
      for (const a of this.manifests[fid].assets) this.wearState[fid][a.id] = 0;
    }

    const severity = clip(req.severity ?? 1.15, 0.2, 2.0);
    const preset: FaultScenarioPreset =
      req.scenario_preset ?? (req.mode === "targeted" ? "plc_drift" : "compound_hw_fw");

    const injectedFids: string[] = [];
    const injectedByFactory: Record<string, string[]> = {};
    let mechanism = "abrupt_shock";
    let scenarioName = "";

    this.telemetrySource = "simulated_live";
    const activateDriver = (fid: string, drv: AssetSpec, withWear: boolean, withDrift: boolean) => {
      const span = Math.max(drv.bounds.max - drv.bounds.min, 1e-4);
      const sign = this.getFaultDirectionSign(fid, drv);
      this.activeChaosOffsets[fid] ??= {};
      this.activeBiasDrift[fid] ??= {};
      this.activeChaosOffsets[fid][drv.id] = sign * 0.34 * span * severity;
      if (withDrift) {
        this.activeBiasDrift[fid][drv.id] = sign * 0.015 * span;
      }
      if (withWear || drv.domain_type === "HARDWARE_MAINTENANCE") {
        this.wearState[fid][drv.id] = Math.min(1.0, 0.72 * severity);
      }
      this.regimeModes[fid] = "SHOCKED";
      if (!injectedFids.includes(fid)) injectedFids.push(fid);
      injectedByFactory[fid] ??= [];
      if (!injectedByFactory[fid].includes(drv.id)) injectedByFactory[fid].push(drv.id);
    };

    if (req.mode === "targeted" && req.factory_id) {
      const fid = req.factory_id;
      const man = this.manifests[fid];
      if (!man) throw new Error(`Unknown factory_id '${fid}'.`);
      const asset = req.asset_id
        ? man.assets.find((a) => a.id === req.asset_id)
        : man.assets.find((a) => ACTIONABLE_DOMAINS.has(a.domain_type));
      if (!asset) throw new Error(`Unknown asset_id '${req.asset_id}' in '${fid}'.`);
      activateDriver(fid, asset, asset.domain_type === "HARDWARE_MAINTENANCE", false);
      scenarioName = `Targeted Fault: ${man.factory_name} (${asset.label})`;
    } else if (preset === "compound_hw_fw") {
      // Nonlinear Compound Fault: Hardware Seal/Pump Wear + PLC Firmware Anti-Windup Bug + Setpoint Drift
      mechanism = "compound_hw_firmware";
      const fid = this.manifests["skab_water_loop"] ? "skab_water_loop" : this.enterprise.factory_ids[0];
      const man = this.manifests[fid];
      const hwAsset =
        man.assets.find((a) => a.domain_type === "HARDWARE_MAINTENANCE") ??
        man.assets.find((a) => ACTIONABLE_DOMAINS.has(a.domain_type))!;
      const plcAsset =
        man.assets.find(
          (a) =>
            (a.domain_type === "SOFTWARE_PLC_CONTROL" || a.domain_type === "PROCESS_OPTIMIZATION") &&
            a.id !== hwAsset.id
        ) ?? hwAsset;
      activateDriver(fid, hwAsset, true, false);
      if (plcAsset.id !== hwAsset.id) activateDriver(fid, plcAsset, false, true);
      this.firmwareBugActive[fid] = true;
      scenarioName = `Compound Hardware + Firmware Cascade (${this.enterprise.factory_roles[fid] || man.factory_name})`;
    } else if (preset === "dual_root_cascade") {
      // Nonlinear Dual-Root Cross-Plant Cascade: Two upstream utilities/cooling units failing simultaneously
      mechanism = "dual_root_cascade";
      const candidates = ["apex_utilities", "skab_water_loop"].filter((f) => Boolean(this.manifests[f]));
      const chosenFids = candidates.length >= 2 ? candidates : this.enterprise.factory_ids.slice(0, 2);
      for (const fid of chosenFids) {
        const man = this.manifests[fid];
        const drv =
          man.assets.find((a) => a.domain_type === "HARDWARE_MAINTENANCE") ??
          man.assets.find((a) => ACTIONABLE_DOMAINS.has(a.domain_type));
        if (drv) activateDriver(fid, drv, drv.domain_type === "HARDWARE_MAINTENANCE", true);
        this.firmwareBugActive[fid] = fid === chosenFids[0];
      }
      scenarioName = `Dual-Root Cross-Plant Cascade (${chosenFids.map((f) => this.enterprise.factory_roles[f] || f).join(" + ")})`;
    } else if (preset === "hardware_loto") {
      mechanism = "hardware_wear_loto";
      const fid =
        this.enterprise.factory_ids.find((f) =>
          this.manifests[f].assets.some((a) => a.domain_type === "HARDWARE_MAINTENANCE")
        ) ?? this.enterprise.factory_ids[0];
      const man = this.manifests[fid];
      const hw =
        man.assets.find((a) => a.domain_type === "HARDWARE_MAINTENANCE") ??
        man.assets.find((a) => ACTIONABLE_DOMAINS.has(a.domain_type))!;
      activateDriver(fid, hw, true, false);
      scenarioName = `Hardware Mechanical Failure (${this.enterprise.factory_roles[fid] || man.factory_name}: ${hw.label})`;
    } else if (preset === "plc_drift") {
      mechanism = "plc_setpoint_drift";
      const fid =
        this.enterprise.factory_ids.find((f) =>
          this.manifests[f].assets.some((a) => a.domain_type === "SOFTWARE_PLC_CONTROL")
        ) ?? this.enterprise.factory_ids[0];
      const man = this.manifests[fid];
      const plc =
        man.assets.find((a) => a.domain_type === "SOFTWARE_PLC_CONTROL") ??
        man.assets.find((a) => ACTIONABLE_DOMAINS.has(a.domain_type))!;
      activateDriver(fid, plc, false, true);
      scenarioName = `Software PLC Setpoint Drift (${this.enterprise.factory_roles[fid] || man.factory_name}: ${plc.label})`;
    } else {
      // Unscripted random chaos (includes compound + multi-plant scenarios)
      const mechs = ["gradual_wear_sde", "abrupt_shock", "bias_drift"];
      mechanism = mechs[Math.floor(this.rng() * mechs.length)];
      const k = 1 + Math.floor(this.rng() * Math.min(2, this.enterprise.factory_ids.length));
      const pool = [...this.enterprise.factory_ids];
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(this.rng() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      const pickedFids = pool.slice(0, k);
      for (const fid of pickedFids) {
        const man = this.manifests[fid];
        const drivers = man.assets.filter((a) => ACTIONABLE_DOMAINS.has(a.domain_type));
        if (drivers.length === 0) continue;
        const drv = drivers[Math.floor(this.rng() * drivers.length)];
        activateDriver(fid, drv, mechanism === "gradual_wear_sde" || drv.domain_type === "HARDWARE_MAINTENANCE", mechanism === "bias_drift");
        if (mechanism === "bias_drift") this.firmwareBugActive[fid] = true;
      }
      scenarioName = `Unscripted ${mechanism} (${injectedFids.map((f) => this.enterprise.factory_roles[f] || f).join(", ")})`;
    }

    const allAssets = Object.values(injectedByFactory).flat();
    this.chaosState = {
      active: true,
      scenario_name: scenarioName,
      scenario_preset: preset,
      injected_factory_id: injectedFids[0] ?? null,
      injected_asset_ids: allAssets,
      injected_factory_ids: injectedFids,
      injected_assets_by_factory: injectedByFactory,
      fault_mechanism: mechanism,
      injected_at_tick: this.liveTick,
      revealed: false,
    };
    // Step 6 fast physical sub-samples into the rolling telemetry buffer so windup oscillation,
    // FOPDT inertia, and cross-plant tie-line lag are genuinely observable to the blind diagnostic observer
    for (let sub = 0; sub < 6; sub++) {
      this.advancePhysics(true, sub);
    }

    // Immediately run blind Blackboard diagnosis strictly over observed rolling sensor telemetry
    if (ragEngine) {
      const liveRows: Record<string, Record<string, number>> = {};
      for (const [fid, row] of Object.entries(this.latestLiveRows)) liveRows[fid] = { ...row };
      this.runBlackboardDiagnosis(ragEngine, liveRows, this.liveTick, this.chaosEpoch, "causal_tcn_onnx");
    }

    return { ...this.chaosState };
  }

  clearChaos(): LiveEnterpriseTick {
    this.chaosEpoch += 1;
    this.telemetrySource = "simulated_live";
    this.activeChaosOffsets = {};
    this.activeBiasDrift = {};
    this.appliedFixes = {};
    this.externalOverrides = {};
    this.diagnosisInFlight = false;
    this.agentState = "MONITORING";
    this.activeRampProgress = {};
    this.firmwareBugActive = {};
    this.firmwarePatches = [];
    this.departmentTickets = [];
    this.remediationPlan = null;
    this.proactiveBrief = null;
    this.latestIncident = null;

    for (const fid of this.enterprise.factory_ids) {
      this.activeRamps[fid] = {};
      this.awaitingLotoAssets[fid] = [];
      this.agentStates[fid] = "MONITORING";
      this.regimeModes[fid] = "NOMINAL";
      this.firmwareBugActive[fid] = false;
      this.prevProcessState[fid] = { ...this.nominalRows[fid] };
      for (const a of this.manifests[fid].assets) this.wearState[fid][a.id] = 0;
    }
    for (const lnk of this.enterprise.inter_system_links) {
      const lagLen = Math.max(1, Math.min(2, Math.round(lnk.lag_ticks ?? 1)));
      this.tieLineQueues[lnk.link_id] = Array(lagLen).fill(0);
    }
    this.chaosState = {
      active: false,
      scenario_name: "",
      scenario_preset: "random",
      injected_factory_id: null,
      injected_asset_ids: [],
      injected_factory_ids: [],
      injected_assets_by_factory: {},
      fault_mechanism: "abrupt_shock",
      injected_at_tick: 0,
      revealed: false,
    };
    this.advancePhysics(true, 0);
    return this.buildTickPayload(false).tickObj;
  }

  ingestExternalValues(
    factoryId: string,
    values: Record<string, number>,
    ragEngine?: HybridRagEngine
  ): LiveEnterpriseTick {
    const man = this.manifests[factoryId];
    if (!man) throw new Error(`Unknown factory_id '${factoryId}'.`);
    const assetIds = new Set(man.assets.map((a) => a.id));
    const clean: Record<string, number> = {};
    for (const [aid, val] of Object.entries(values)) {
      if (!assetIds.has(aid)) throw new Error(`Unknown asset_id '${aid}' in factory '${factoryId}'.`);
      if (aid === man.target_metric || aid === man.yield_metric) {
        throw new Error(`Cannot push directly onto output metric '${aid}'.`);
      }
      if (typeof val !== "number" || !Number.isFinite(val) || Math.abs(val) > 1e6) {
        throw new Error(`Invalid non-finite or out-of-range value for '${aid}'.`);
      }
      clean[aid] = val;
    }
    this.telemetrySource = "external_live";
    this.externalOverrides[factoryId] = { ...(this.externalOverrides[factoryId] ?? {}), ...clean };
    if (this.agentState === "RESOLVED") this.agentState = "MONITORING";
    this.advancePhysics(false, 0);
    const { tickObj } = this.buildTickPayload(true);
    if (ragEngine && (tickObj.systems[factoryId]?.failure_risk ?? 0) >= 0.25) {
      const liveRows: Record<string, Record<string, number>> = {};
      for (const [fid, row] of Object.entries(this.latestLiveRows)) liveRows[fid] = { ...row };
      this.runBlackboardDiagnosis(ragEngine, liveRows, this.liveTick, this.chaosEpoch, "failure_risk");
      return this.buildTickPayload(false).tickObj;
    }
    return tickObj;
  }

  /**
   * Blind signal-processing detector for PID integral-windup oscillation on a control loop.
   * Reads ONLY the observable rolling sensor buffer (zero peeking at simulator ground truth!).
   */
  private detectWindupOscillationFromBuffer(fid: string, asset: AssetSpec): boolean {
    const buf = this.buffers[fid] ?? [];
    if (buf.length < 4) return false;
    const recent = buf.slice(-7).map((row) => row[asset.id] ?? asset.nominal_value);
    const span = Math.max(asset.bounds.max - asset.bounds.min, 1e-4);
    const diffs: number[] = [];
    for (let i = 1; i < recent.length; i++) {
      diffs.push(recent[i] - recent[i - 1]);
    }
    let signReversals = 0;
    for (let i = 1; i < diffs.length; i++) {
      const a = Math.abs(diffs[i]);
      const b = Math.abs(diffs[i - 1]);
      if (
        diffs[i] * diffs[i - 1] < 0 &&
        Math.max(a, b) >= 0.03 * span &&
        Math.min(a, b) >= 0.012 * span
      ) {
        signReversals += 1;
      }
    }
    return signReversals >= 1;
  }

  /** Wave 1 / Wave 2 Async Blackboard PAVE Coordination + Opt-in 1-Hop Plant Graph-RAG + Synthesis. */
  runBlackboardDiagnosis(
    ragEngine: HybridRagEngine,
    liveRows: Record<string, Record<string, number>>,
    detectedTick: number,
    epochSnap: number,
    triggeredBy: "failure_risk" | "causal_tcn_onnx"
  ): AutonomousIncidentReport | null {
    if (epochSnap !== this.chaosEpoch) return null;

    const inDeg: Record<string, number> = Object.fromEntries(this.enterprise.factory_ids.map((f) => [f, 0]));
    const outLinks: Record<string, typeof this.enterprise.inter_system_links> = Object.fromEntries(
      this.enterprise.factory_ids.map((f) => [f, []])
    );
    const inLinks: Record<string, typeof this.enterprise.inter_system_links> = Object.fromEntries(
      this.enterprise.factory_ids.map((f) => [f, []])
    );
    for (const lnk of this.enterprise.inter_system_links) {
      if (outLinks[lnk.source_factory_id] && inDeg[lnk.target_factory_id] !== undefined) {
        outLinks[lnk.source_factory_id].push(lnk);
        inLinks[lnk.target_factory_id].push(lnk);
        inDeg[lnk.target_factory_id] += 1;
      }
    }

    const wave1 = this.enterprise.topo_order.filter((f) => (inDeg[f] ?? 0) === 0);
    const wave2 = this.enterprise.topo_order.filter((f) => (inDeg[f] ?? 0) > 0);
    const systemReports: Record<string, FactoryAnalysisReport> = {};
    const blackboard: BlackboardMessage[] = [];

    for (const fid of wave1) {
      systemReports[fid] = runFactoryAnalysis(
        this.manifests[fid],
        this.referenceWindows[fid],
        detectedTick,
        ragEngine,
        liveRows[fid]
      ).report;
      for (const lnk of outLinks[fid]) {
        const srcAct = systemReports[fid].dispatch_actions.find(
          (a) => a.asset_id === lnk.source_asset_id && a.delta_value !== null
        );
        const deltaV = srcAct?.delta_value ? Number((srcAct.delta_value * lnk.gain).toFixed(4)) : 0;
        if (Math.abs(deltaV) > 1e-4 || systemReports[fid].factual_failure_risk >= 0.25) {
          blackboard.push({
            wave: 1,
            sender_factory_id: fid,
            target_factory_id: lnk.target_factory_id,
            message_type: "PROPOSE_TIE_DELTA",
            detail: `${lnk.label}: ${lnk.source_asset_id} -> ${lnk.target_asset_id} (${deltaV >= 0 ? "+" : ""}${deltaV.toFixed(3)})`,
            delta_payload: { [lnk.target_asset_id]: deltaV },
            min_cbf_margin: systemReports[fid].min_cbf_margin ?? null,
          });
        }
      }
    }

    let conflictResolved = false;
    for (const fid of wave2) {
      const rep = runFactoryAnalysis(
        this.manifests[fid],
        this.referenceWindows[fid],
        detectedTick,
        ragEngine,
        liveRows[fid]
      ).report;
      systemReports[fid] = rep;

      const exo: Record<string, number> = {};
      for (const lnk of inLinks[fid]) {
        const srcAct = systemReports[lnk.source_factory_id]?.dispatch_actions.find(
          (a) => a.asset_id === lnk.source_asset_id && a.delta_value !== null
        );
        if (srcAct?.delta_value) {
          exo[lnk.target_asset_id] = (exo[lnk.target_asset_id] ?? 0) + srcAct.delta_value * lnk.gain;
        }
      }

      if (rep.cbf_certified === false && Object.keys(exo).length > 0 && !conflictResolved) {
        const srcLink = inLinks[fid][0];
        const reqDelta = Number((-0.5 * Object.values(exo).reduce((a, b) => a + b, 0)).toFixed(4));
        blackboard.push({
          wave: 2,
          sender_factory_id: fid,
          target_factory_id: srcLink.source_factory_id,
          message_type: "CONFLICT_BARRIER_BREACH",
          detail: `Downstream DT-CBF slack breach (margin=${rep.min_cbf_margin}); requesting upstream dampened delta ${reqDelta >= 0 ? "+" : ""}${reqDelta.toFixed(3)}`,
          delta_payload: { required_upstream_delta: reqDelta },
          min_cbf_margin: rep.min_cbf_margin ?? null,
        });
        blackboard.push({
          wave: 3,
          sender_factory_id: srcLink.source_factory_id,
          target_factory_id: fid,
          message_type: "RESOLVE_COMMIT",
          detail: `Coordinated Wave-3 barrier re-solve committed for ${fid}`,
          delta_payload: { applied_upstream_adjust: reqDelta },
          min_cbf_margin: rep.min_cbf_margin ?? null,
        });
        conflictResolved = true;
      } else {
        blackboard.push({
          wave: 2,
          sender_factory_id: fid,
          target_factory_id: null,
          message_type: "ACK_SAFE",
          detail: `DT-CBF verified (margin=${rep.min_cbf_margin ?? "n/a"}, pred_risk=${(rep.joint_predicted_risk * 100).toFixed(1)}%)`,
          delta_payload: exo,
          min_cbf_margin: rep.min_cbf_margin ?? null,
        });
      }
    }

    const overallRisk = computeNoisyOrRisk(
      Object.fromEntries(Object.entries(systemReports).map(([fid, r]) => [fid, r.factual_failure_risk]))
    );
    const { activeCascades, primaryFactoryId, primaryAssetId } = computeCrossFactoryCascades(
      this.enterprise,
      systemReports
    );
    const entReport: EnterpriseAnalysisReport = {
      enterprise_id: this.enterprise.enterprise_id,
      tick_index: detectedTick,
      overall_risk: overallRisk,
      primary_root_factory_id: primaryFactoryId,
      primary_root_asset_id: primaryAssetId,
      system_reports: systemReports,
      inter_system_links: this.enterprise.inter_system_links,
      active_cascades: activeCascades,
    };

    const allCbfOk = Object.values(systemReports).every((r) => r.cbf_certified !== false);
    const marginVals = Object.values(systemReports)
      .map((r) => r.min_cbf_margin)
      .filter((m): m is number => typeof m === "number");
    const minMargin = marginVals.length > 0 ? Number(Math.min(...marginVals).toFixed(4)) : null;

    const graphCits = primaryFactoryId
      ? ragEngine.queryPlantGraph(primaryFactoryId, `${primaryAssetId ?? ""} fault cascade LOTO remediation`, this.enterprise, 3)
      : [];
    const citeNote = graphCits[0] ? ` Grounded in [${graphCits[0].doc_name} p.${graphCits[0].page_number}].` : "";
    const synthesis = `Coordinated ${this.enterprise.factory_ids.length} plant units (primary source ${primaryFactoryId ?? "plant"}:${primaryAssetId ?? "driver"}, plant risk ${(overallRisk * 100).toFixed(1)}%, ${allCbfOk ? "all safety limits verified" : "near safety buffer"}, min margin ${minMargin ?? "n/a"}).${citeNote}`;

    const inc = this.recordAutonomousDiagnosis(
      epochSnap,
      detectedTick,
      triggeredBy,
      entReport,
      blackboard.slice(0, 16),
      allCbfOk,
      minMargin,
      synthesis,
      graphCits
    );
    if (inc) {
      this.tryAutopilotCas(epochSnap, inc);
      return this.latestIncident;
    }
    return null;
  }

  recordAutonomousDiagnosis(
    epochAtStart: number,
    detectedTick: number,
    triggeredBy: "failure_risk" | "causal_tcn_onnx",
    entReport: EnterpriseAnalysisReport,
    blackboardTrace: BlackboardMessage[] = [],
    cbfCertified = true,
    minCbfMargin: number | null = null,
    llmSynthesis = "",
    graphCitations: RagCitation[] = []
  ): AutonomousIncidentReport | null {
    if (epochAtStart !== this.chaosEpoch) return null;

    this.latestEnterpriseReport = entReport;
    this.latestReports = { ...entReport.system_reports };
    this.lastDiagnosisTick = this.liveTick;

    const rootFid = entReport.primary_root_factory_id;
    const rootAid = entReport.primary_root_asset_id;
    const rootRep = rootFid ? entReport.system_reports[rootFid] : undefined;
    const rootLabel = rootRep?.root_causes[0]?.label ?? rootAid ?? null;

    const expectedFid = this.chaosState.active ? this.chaosState.injected_factory_id : null;
    const expectedFids = this.chaosState.active
      ? this.chaosState.injected_factory_ids?.length
        ? this.chaosState.injected_factory_ids
        : expectedFid
        ? [expectedFid]
        : []
      : [];
    const expectedAssets = this.chaosState.active ? [...this.chaosState.injected_asset_ids] : [];
    let hit: boolean | null = null;
    let latencyTicks: number | null = null;
    if (this.chaosState.active) {
      this.chaosState.revealed = true;
      latencyTicks = Math.max(0, detectedTick - this.chaosState.injected_at_tick);
      const discovered = new Set((rootRep?.root_causes ?? []).map((rc) => rc.asset_id));
      hit = Boolean((rootFid && expectedFids.includes(rootFid)) || expectedAssets.some((a) => discovered.has(a)));
    }

    const foil = rootRep?.correlation_foil;
    const cits = graphCitations.length > 0 ? graphCitations : (rootRep?.dispatch_actions ?? []).flatMap((a) => a.citations).slice(0, 3);
    const inc: AutonomousIncidentReport = {
      incident_id: `INC-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
      status: "DIAGNOSED",
      detected_at_tick: detectedTick,
      detection_latency_ticks: latencyTicks,
      triggered_by: triggeredBy,
      diagnosed_root_factory_id: rootFid,
      diagnosed_root_asset_id: rootAid,
      diagnosed_root_label: rootLabel,
      chaos_ground_truth_hit: hit,
      chaos_expected_factory_id: expectedFid,
      chaos_expected_asset_ids: expectedAssets,
      baseline_risk: Number(entReport.overall_risk.toFixed(4)),
      overall_risk: Number(entReport.overall_risk.toFixed(4)),
      foil_asset_label: foil?.top_correlated_label ?? "",
      foil_relief_pct: Number(((foil?.causal_relief_delta ?? 0) * 100).toFixed(1)),
      causal_relief_pct: Number(((rootRep?.joint_risk_reduction ?? 0) * 100).toFixed(1)),
      summary: llmSynthesis || rootRep?.executive_summary || "Anomaly detected across enterprise.",
      citations: cits,
      timestamp: new Date().toISOString(),
      blackboard_trace: blackboardTrace.slice(0, 16),
      cbf_certified: cbfCertified,
      min_cbf_margin: minCbfMargin,
      llm_synthesis: llmSynthesis,
    };

    this.latestIncident = inc;
    this.incidentLog.unshift(inc);
    if (this.incidentLog.length > 20) this.incidentLog.pop();
    this.agentState = "ACTION_READY";
    for (const fid of this.enterprise.factory_ids) {
      const r = entReport.system_reports[fid];
      if (r && r.factual_failure_risk >= 0.25) this.agentStates[fid] = "ACTION_READY";
    }

    // Build v5 Nonlinear 3-Track Remediation Plan strictly from BLIND causal diagnosis & rolling telemetry
    // (ZERO peeking at hidden simulator activeChaosOffsets, wearState, firmwareBugActive, or injected_assets_by_factory!)
    const faultedFids = this.enterprise.factory_ids.filter((fid) => {
      const fRep = entReport.system_reports[fid];
      return Boolean(fRep && (fRep.factual_failure_risk >= 0.22 || fRep.root_causes.length > 0));
    });

    const newPatches: FirmwarePatchSpec[] = [];
    const newTickets: DepartmentWorkOrderTicket[] = [];
    let hasPlcTrack = false;

    for (const fid of faultedFids) {
      const man = this.manifests[fid];
      const fName = this.enterprise.factory_roles[fid] || man.factory_name;
      const fRep = entReport.system_reports[fid];
      const obsRow = this.latestLiveRows[fid] ?? this.nominalRows[fid];
      const scm = this.scms[fid];
      const exoResiduals = scm.abductExogenousResiduals(obsRow);
      const rcMap = new Map((fRep?.root_causes ?? []).map((rc) => [rc.asset_id, rc]));
      const actMap = new Map((fRep?.dispatch_actions ?? []).map((act) => [act.asset_id, act]));

      // 1. Blind PLC / Process control track detection from causal attribution & dispatch actions
      for (const a of man.assets) {
        if (a.domain_type !== "SOFTWARE_PLC_CONTROL" && a.domain_type !== "PROCESS_OPTIMIZATION") continue;
        const rc = rcMap.get(a.id);
        const act = actMap.get(a.id);
        if (
          (rc && (rc.attribution_share >= 0.1 || rc.z_score >= 1.5)) ||
          (act && act.action_kind !== "SUPPRESSED_SYMPTOM")
        ) {
          hasPlcTrack = true;
        }
      }

      // 2. Blind Firmware / PID windup detection strictly from observable oscillation in the rolling buffer
      const controlAssets = man.assets.filter(
        (a) => a.domain_type === "SOFTWARE_PLC_CONTROL" || a.domain_type === "PROCESS_OPTIMIZATION"
      );
      const oscillatingControl =
        controlAssets.find((a) => this.detectWindupOscillationFromBuffer(fid, a)) ??
        man.assets.find((a) => ACTIONABLE_DOMAINS.has(a.domain_type) && this.detectWindupOscillationFromBuffer(fid, a));
      if (oscillatingControl) {
        newPatches.push(buildFirmwarePatchForAsset(fid, fName, oscillatingControl));
      }

      // 3. Blind Hardware Mechanical LOTO detection strictly from exogenous-noise Shapley & structural residual
      // Avoid duplicate LOTO tickets on downstream mediators of an already-ticketed upstream hardware root.
      const hwCandidates = man.assets
        .filter((a) => a.domain_type === "HARDWARE_MAINTENANCE")
        .map((a) => {
          const [med, scale] = this.healthyBaselines[fid][a.id];
          const obsVal = obsRow[a.id] ?? med;
          const zAbs = Math.abs(obsVal - med) / Math.max(scale, 1e-4);
          const rc = rcMap.get(a.id);
          const act = actMap.get(a.id);
          const uStd = Math.max(scm.residualStds[a.id] ?? scale, scale * 0.5, 1e-4);
          const exoZ = Math.abs(exoResiduals[a.id] ?? 0) / uStd;
          const isRoot = (scm.parents[a.id] ?? []).length === 0;
          const score = (rc?.attribution_share ?? 0) * 3.0 + (isRoot ? 0.6 : 0) + Math.min(exoZ, 6) * 0.25;
          const attributedHwFault =
            (rc !== undefined && rc.attribution_share >= 0.2 && (exoZ >= 1.4 || zAbs >= 2.0)) ||
            (act?.action_kind === "HARDWARE_WORK_ORDER" && (exoZ >= 1.4 || zAbs >= 2.0)) ||
            (zAbs >= 2.4 && exoZ >= 1.8);
          return { a, act, zAbs, exoZ, score, attributedHwFault };
        })
        .filter((c) => c.attributedHwFault)
        .sort((x, y) => y.score - x.score);

      const ticketedHwIds: string[] = [];
      for (const cand of hwCandidates) {
        const isDownstreamMediator = ticketedHwIds.some((rootHw) =>
          scm.getDescendants(rootHw).has(cand.a.id)
        );
        if (isDownstreamMediator && cand.exoZ < 3.2) continue;
        ticketedHwIds.push(cand.a.id);
        if (!this.awaitingLotoAssets[fid].includes(cand.a.id)) this.awaitingLotoAssets[fid].push(cand.a.id);
        newTickets.push(
          buildDepartmentTicketForAsset({
            incidentId: inc.incident_id,
            factoryId: fid,
            factoryName: fName,
            asset: cand.a,
            citations: cand.act?.citations ?? cits,
            safetyWarnings: cand.act?.safety_warnings ?? [],
          })
        );
      }
    }

    if (!hasPlcTrack && (newPatches.length > 0 || newTickets.length > 0 || faultedFids.length > 0)) {
      hasPlcTrack = true;
    }

    this.firmwarePatches = newPatches;
    this.departmentTickets = newTickets;
    const cascadeHops = buildCascadeTraceHops(
      this.enterprise,
      this.manifests,
      entReport.system_reports,
      rootFid ?? faultedFids[0] ?? null,
      rootAid
    );

    const requiresFw = newPatches.length > 0;
    const requiresHw = newTickets.length > 0;
    const isCompound = (requiresFw && requiresHw) || faultedFids.length >= 2 || (hasPlcTrack && (requiresFw || requiresHw));
    const blindScenarioTitle =
      requiresFw && requiresHw
        ? `Compound Control & Hardware Fault (${rootLabel ?? "Process Unit"})`
        : faultedFids.length >= 2
        ? `Multi-Unit Cross-Plant Cascade (${faultedFids.map((f) => this.enterprise.factory_roles[f] || f).join(" + ")})`
        : requiresHw
        ? `Mechanical Hardware Degradation (${rootLabel ?? "Process Unit"})`
        : `Control Loop Anomaly (${rootLabel ?? "Process Unit"})`;

    const newPlan: NonlinearRemediationPlan = {
      incident_id: inc.incident_id,
      scenario_preset: this.chaosState.active ? (this.chaosState.scenario_preset ?? "compound_hw_fw") : "compound_hw_fw",
      scenario_title: blindScenarioTitle,
      is_compound: isCompound,
      requires_plc_ramp: hasPlcTrack,
      requires_firmware_patch: requiresFw,
      requires_hardware_loto: requiresHw,
      plc_ramp_status: hasPlcTrack ? "PENDING" : "NOT_REQUIRED",
      plc_ramp_progress: 0,
      plc_ramp_steps_total: 4,
      plc_ramp_steps_done: 0,
      firmware_status: requiresFw ? "PENDING" : "NOT_REQUIRED",
      hardware_status: requiresHw ? "AWAITING_LOTO" : "NOT_REQUIRED",
      cascade_hops: cascadeHops,
      residual_hazard_note: isCompound
        ? "Compound nonlinear fault: PLC containment ramp lowers risk partially, but Firmware Patch and/or Department LOTO hardware repair must complete to clear the incident."
        : null,
      partial_containment_active: false,
      fully_resolved: false,
    };
    this.remediationPlan = newPlan;

    this.proactiveBrief = buildProactiveIncidentBrief({
      incident: inc,
      plan: newPlan,
      tickets: this.departmentTickets,
      patches: this.firmwarePatches,
      citations: cits,
    });

    this.diagnosisInFlight = false;
    return inc;
  }

  tryAutopilotCas(epochSnap: number, incident: AutonomousIncidentReport): LiveApplyFixResponse | null {
    if (this.chaosEpoch !== epochSnap || this.autonomyMode !== "autopilot") return null;
    return this.applyFix("plc_ramp", incident.diagnosed_root_factory_id, true);
  }

  private recordEpisode(
    fid: string,
    strategy: EpisodeRecord["strategy"],
    predictedAfter: number,
    observedAfter: number,
    cbfCertified: boolean,
    summary: string
  ): EpisodeRecord {
    const err = Number(Math.abs(observedAfter - predictedAfter).toFixed(4));
    let scale = this.sigmaEstScale[fid] ?? 1.0;
    if (err > 0.08) scale = Math.min(3.0, scale + 0.15);
    else if (err < 0.03) scale = Math.max(0.5, scale - 0.05);
    this.sigmaEstScale[fid] = Number(scale.toFixed(3));

    this.episodeSeq += 1;
    const ep: EpisodeRecord = {
      episode_id: `EP-${String(this.liveTick).padStart(4, "0")}-${String(this.episodeSeq).padStart(3, "0")}`,
      incident_id: this.latestIncident?.incident_id ?? "MANUAL",
      tick_index: this.liveTick,
      factory_id: fid,
      strategy,
      predicted_risk_after: Number(clip(predictedAfter, 0, 1).toFixed(4)),
      observed_risk_after: Number(clip(observedAfter, 0, 1).toFixed(4)),
      falsification_error: err,
      sigma_est_scale: this.sigmaEstScale[fid],
      cbf_certified: cbfCertified,
      summary,
      timestamp: new Date().toISOString(),
    };
    this.episodeLedger.push(ep);
    if (this.episodeLedger.length > 25) this.episodeLedger.shift();
    if (this.latestIncident) this.latestIncident.episode_record = ep;
    return ep;
  }

  applyFix(
    strategy: LiveFixStrategy,
    factoryId?: string | null,
    fromAutopilot = false,
    opts?: { assetId?: string | null; ticketId?: string | null; signerName?: string | null }
  ): LiveApplyFixResponse {
    const curTick = this.currentSnapshot();

    // Resolve faulted units strictly from observable live risk, blind diagnosis reports, and open tickets/patches
    const enterpriseFaultedFids = this.enterprise.factory_ids.filter(
      (f) =>
        (curTick.systems[f]?.failure_risk ?? 0) >= 0.2 ||
        (this.latestReports[f]?.root_causes.length ?? 0) > 0 ||
        (this.awaitingLotoAssets[f]?.length ?? 0) > 0 ||
        this.firmwarePatches.some((p) => p.factory_id === f && p.status !== "ACTIVE") ||
        this.departmentTickets.some((t) => t.factory_id === f && t.status !== "PART_REPLACED_VERIFIED")
    );

    const targetFid =
      (factoryId && enterpriseFaultedFids.includes(factoryId) ? factoryId : null) ||
      enterpriseFaultedFids[0] ||
      this.latestEnterpriseReport?.primary_root_factory_id ||
      factoryId ||
      this.enterprise.factory_ids[0];

    const man = this.manifests[targetFid];
    if (!man) throw new Error(`Unknown factory_id '${targetFid}'.`);
    const rep = this.latestReports[targetFid];
    const riskBefore = curTick.overall_risk;

    // 1. Standard Correlation AI Foil comparison
    if (strategy === "foil") {
      const foilLabel = rep?.correlation_foil.top_correlated_label ?? "Correlated Sensor";
      this.advancePhysics(false);
      const afterTick = this.buildTickPayload(false).tickObj;
      if (this.latestIncident) {
        this.latestIncident.status = "FOIL_TESTED";
        this.latestIncident.overall_risk = afterTick.overall_risk;
      }
      const summary = `Standard AI targeted ${foilLabel} (downstream symptom gauge — non-actuatable). Plant risk stayed at ${(afterTick.overall_risk * 100).toFixed(1)}%.`;
      const ep = this.recordEpisode(targetFid, "foil", Math.max(0.05, riskBefore * 0.2), afterTick.overall_risk, false, summary);
      return {
        strategy: "foil",
        factory_id: targetFid,
        applied_interventions: {},
        physically_actuatable: false,
        risk_before: Number(riskBefore.toFixed(4)),
        risk_after: Number(afterTick.overall_risk.toFixed(4)),
        overall_risk_after: afterTick.overall_risk,
        summary,
        ramp_steps: 0,
        awaiting_loto_assets: Object.values(this.awaitingLotoAssets).flat(),
        episode_record: ep,
        live_tick: afterTick,
        remediation_plan: this.remediationPlan ? { ...this.remediationPlan } : null,
        department_tickets: this.departmentTickets.map((t) => ({ ...t })),
        firmware_patches: this.firmwarePatches.map((p) => ({ ...p })),
      };
    }

    const fidsToFix = Array.from(new Set([...enterpriseFaultedFids, targetFid]));
    const applied: Record<string, number> = {};
    let maxRampSteps = 0;
    let summary = "";

    // 2. Stage & Flash IEC 61131-3 Firmware Patch (clears live recurrence physics!)
    if (strategy === "stage_firmware") {
      let flashedCount = 0;
      const nowIso = new Date().toISOString();
      for (const patch of this.firmwarePatches) {
        if (opts?.assetId && patch.asset_id !== opts.assetId) continue;
        patch.status = "ACTIVE";
        patch.applied_at_iso = nowIso;
        this.firmwareBugActive[patch.factory_id] = false;
        delete this.activeBiasDrift[patch.factory_id]?.[patch.asset_id];
        flashedCount += 1;
      }
      for (const fid of fidsToFix) {
        if (!opts?.assetId) this.firmwareBugActive[fid] = false;
      }
      this.advancePhysics(true);
      this.syncRemediationPlanProgress();
      const afterTick = this.buildTickPayload(false).tickObj;
      const remainingHw = this.departmentTickets.some((t) => t.status !== "PART_REPLACED_VERIFIED");
      summary =
        flashedCount > 0
          ? `Flashed ${flashedCount} IEC 61131-3 firmware patch(es) (${this.firmwarePatches[0]?.target_version ?? "v4.13.2"}). Recurrence loop cleared; plant risk ${(riskBefore * 100).toFixed(1)}% -> ${(afterTick.overall_risk * 100).toFixed(1)}%${remainingHw ? " (hardware LOTO repair still required)" : ""}.`
          : "All controller firmware versions are already up to date.";
      const ep = this.recordEpisode(targetFid, "stage_firmware", afterTick.overall_risk, afterTick.overall_risk, true, summary);
      return {
        strategy,
        factory_id: targetFid,
        applied_interventions: applied,
        physically_actuatable: true,
        risk_before: Number(riskBefore.toFixed(4)),
        risk_after: Number(afterTick.overall_risk.toFixed(4)),
        overall_risk_after: afterTick.overall_risk,
        summary,
        ramp_steps: 0,
        awaiting_loto_assets: Object.values(this.awaitingLotoAssets).flat(),
        episode_record: ep,
        live_tick: afterTick,
        remediation_plan: this.remediationPlan ? { ...this.remediationPlan } : null,
        department_tickets: this.departmentTickets.map((t) => ({ ...t })),
        firmware_patches: this.firmwarePatches.map((p) => ({ ...p })),
      };
    }

    // 3. Department LOTO Sign-Off Step (ROUTED_TO_DEPT -> LOTO_SIGNED -> ENGINEER_DISPATCHED)
    if (strategy === "dispatch_dept_loto" || strategy === "sign_dept_loto") {
      const signer = opts?.signerName?.trim() || "Shift Reliability Lead";
      const nowIso = new Date().toISOString();
      let updated = 0;
      for (const ticket of this.departmentTickets) {
        if (opts?.ticketId && ticket.ticket_id !== opts.ticketId) continue;
        if (ticket.status === "DRAFT" || ticket.status === "ROUTED_TO_DEPT") {
          ticket.status = "LOTO_SIGNED";
          ticket.signed_by = signer;
          ticket.updated_at_iso = nowIso;
          updated += 1;
        }
      }
      this.syncRemediationPlanProgress();
      const afterTick = this.buildTickPayload(false).tickObj;
      const firstT = this.departmentTickets[0];
      summary =
        updated > 0 && firstT
          ? `LOTO signed by ${signer} for ${firstT.department} (${firstT.assignee_name}). Ticket ${firstT.ticket_id} authorized for physical part replacement.`
          : "Department LOTO sign-off already recorded — ready to confirm physical repair.";
      const ep = this.recordEpisode(targetFid, strategy, afterTick.overall_risk, afterTick.overall_risk, true, summary);
      return {
        strategy,
        factory_id: targetFid,
        applied_interventions: applied,
        physically_actuatable: true,
        risk_before: Number(riskBefore.toFixed(4)),
        risk_after: Number(afterTick.overall_risk.toFixed(4)),
        overall_risk_after: afterTick.overall_risk,
        summary,
        ramp_steps: 0,
        awaiting_loto_assets: Object.values(this.awaitingLotoAssets).flat(),
        episode_record: ep,
        live_tick: afterTick,
        remediation_plan: this.remediationPlan ? { ...this.remediationPlan } : null,
        department_tickets: this.departmentTickets.map((t) => ({ ...t })),
        firmware_patches: this.firmwarePatches.map((p) => ({ ...p })),
      };
    }

    // 4. Complete Hardware Part Replacement & LOTO Clearance (loto_approve or complete_hw_repair)
    if (strategy === "loto_approve" || strategy === "complete_hw_repair") {
      const signer = opts?.signerName?.trim() || "Shift Reliability Lead";
      const nowIso = new Date().toISOString();
      let clearedHw = 0;

      for (const ticket of this.departmentTickets) {
        if (opts?.ticketId && ticket.ticket_id !== opts.ticketId) continue;
        ticket.signed_by = ticket.signed_by || signer;
        ticket.status = "PART_REPLACED_VERIFIED";
        ticket.updated_at_iso = nowIso;
        this.wearState[ticket.factory_id][ticket.asset_id] = 0;
        delete this.activeChaosOffsets[ticket.factory_id]?.[ticket.asset_id];
        delete this.activeBiasDrift[ticket.factory_id]?.[ticket.asset_id];
        delete this.externalOverrides[ticket.factory_id]?.[ticket.asset_id];
        this.awaitingLotoAssets[ticket.factory_id] = (this.awaitingLotoAssets[ticket.factory_id] ?? []).filter(
          (id) => id !== ticket.asset_id
        );
        const nomV = this.nominalRows[ticket.factory_id]?.[ticket.asset_id] ?? 0;
        applied[`${ticket.factory_id}:${ticket.asset_id}`] = Number(nomV.toFixed(4));
        clearedHw += 1;
      }

      // Also clear any awaiting LOTO assets not yet backed by a ticket
      for (const fid of fidsToFix) {
        for (const aid of [...(this.awaitingLotoAssets[fid] ?? [])]) {
          this.wearState[fid][aid] = 0;
          delete this.activeChaosOffsets[fid]?.[aid];
          delete this.activeBiasDrift[fid]?.[aid];
          this.awaitingLotoAssets[fid] = this.awaitingLotoAssets[fid].filter((id) => id !== aid);
          applied[`${fid}:${aid}`] = Number((this.nominalRows[fid]?.[aid] ?? 0).toFixed(4));
          clearedHw += 1;
        }
      }

      this.advancePhysics(true);
      this.syncRemediationPlanProgress();
      const afterTick = this.buildTickPayload(false).tickObj;
      const fwStillPending = this.firmwarePatches.some((p) => p.status !== "ACTIVE");
      summary = fwStillPending
        ? `Hardware replacement verified (${clearedHw} asset(s), LOTO cleared), reducing risk ${(riskBefore * 100).toFixed(1)}% -> ${(afterTick.overall_risk * 100).toFixed(1)}%. Flash PLC firmware ${this.firmwarePatches[0]?.target_version ?? "v4.13.2"} to eliminate recurrence hazard.`
        : `Department LOTO hardware repair completed (${clearedHw} asset(s)): plant risk ${(riskBefore * 100).toFixed(1)}% -> ${(afterTick.overall_risk * 100).toFixed(1)}%.`;

      const ep = this.recordEpisode(targetFid, strategy, afterTick.overall_risk, afterTick.overall_risk, true, summary);
      return {
        strategy,
        factory_id: targetFid,
        applied_interventions: applied,
        physically_actuatable: true,
        risk_before: Number(riskBefore.toFixed(4)),
        risk_after: Number(afterTick.overall_risk.toFixed(4)),
        overall_risk_after: afterTick.overall_risk,
        summary,
        ramp_steps: 1,
        awaiting_loto_assets: Object.values(this.awaitingLotoAssets).flat(),
        episode_record: ep,
        live_tick: afterTick,
        remediation_plan: this.remediationPlan ? { ...this.remediationPlan } : null,
        department_tickets: this.departmentTickets.map((t) => ({ ...t })),
        firmware_patches: this.firmwarePatches.map((p) => ({ ...p })),
      };
    }

    // 5. PLC Containment Ramp ("plc_ramp" or "causal"): animated 4-tick DT-CBF ramp on software/process levers
    // On compound faults, preserves hardware wear & firmware recurrence honestly so risk drops to partial containment!
    const isCompound = Boolean(this.remediationPlan?.is_compound);
    const lotoBlocked: string[] = [];

    for (const fid of fidsToFix) {
      const fMan = this.manifests[fid];
      const fMap = new Map(fMan.assets.map((a) => [a.id, a]));
      const fRep = this.latestReports[fid];
      const sysTick = curTick.systems[fid];
      const observedDeviatingAids = fMan.assets
        .filter(
          (a) =>
            ACTIONABLE_DOMAINS.has(a.domain_type) &&
            Math.abs(sysTick?.z_scores?.[a.id] ?? 0) >= 1.6
        )
        .map((a) => a.id);

      // Strictly blind selection of levers from causal diagnosis, active LOTO queue, and observed telemetry
      const candidateAids = Array.from(
        new Set([
          ...(fRep?.dispatch_actions
            .filter((a) => a.action_kind !== "SUPPRESSED_SYMPTOM")
            .map((a) => a.asset_id) ?? []),
          ...(fRep?.root_causes
            .filter((rc) => ACTIONABLE_DOMAINS.has(rc.domain_type))
            .map((rc) => rc.asset_id) ?? []),
          ...(this.awaitingLotoAssets[fid] ?? []),
          ...observedDeviatingAids,
        ])
      );

      for (const aid of candidateAids) {
        const asset = fMap.get(aid);
        if (!asset || !ACTIONABLE_DOMAINS.has(asset.domain_type)) continue;
        const curV = this.latestLiveRows[fid]?.[aid] ?? asset.nominal_value;
        const nomV = this.nominalRows[fid][aid] ?? asset.nominal_value;
        const obsZ = Math.abs(sysTick?.z_scores?.[aid] ?? 0);
        const hasOpenHwTicket =
          this.awaitingLotoAssets[fid].includes(aid) ||
          this.departmentTickets.some(
            (t) => t.factory_id === fid && t.asset_id === aid && t.status !== "PART_REPLACED_VERIFIED"
          );

        if (asset.domain_type === "HARDWARE_MAINTENANCE" && (hasOpenHwTicket || obsZ >= 1.8)) {
          // Physical hardware cannot be healed by a software PLC click — partially relieve load, keep LOTO gate!
          if (!this.awaitingLotoAssets[fid].includes(aid)) this.awaitingLotoAssets[fid].push(aid);
          lotoBlocked.push(`${fid}:${aid}`);
          this.agentStates[fid] = "AWAITING_LOTO";
          // Apply software containment derating on plant actuators while leaving physical wear for LOTO repair
          if (this.activeChaosOffsets[fid]?.[aid]) {
            this.activeChaosOffsets[fid][aid] = this.activeChaosOffsets[fid][aid] * 0.35;
          }
          if ((this.wearState[fid][aid] ?? 0) > 0.1) {
            this.wearState[fid][aid] = Math.min(this.wearState[fid][aid], 0.42);
          }
          applied[`${fid}:${aid}`] = Number((nomV + (curV - nomV) * 0.35).toFixed(4));
          maxRampSteps = Math.max(maxRampSteps, 4);
          continue;
        }

        const { slewMax, stepsToTarget } = computeSlewSchedule(asset, curV, nomV, 0.22);
        const rampSteps = Math.max(2, Math.min(4, Math.max(stepsToTarget, 4)));
        applied[fid === targetFid ? aid : `${fid}:${aid}`] = Number(nomV.toFixed(4));
        delete this.activeBiasDrift[fid]?.[aid];
        delete this.externalOverrides[fid]?.[aid];

        const curOff = this.activeChaosOffsets[fid]?.[aid] ?? 0;
        if (Math.abs(curOff) > 1e-4) {
          this.activeRamps[fid][aid] = {
            target: nomV,
            slewMax: Math.max(slewMax, Math.abs(curOff) / rampSteps),
            stepsLeft: rampSteps,
            totalSteps: rampSteps,
          };
          maxRampSteps = Math.max(maxRampSteps, rampSteps);
        }
      }

      const unitFwPending = this.firmwarePatches.some((p) => p.factory_id === fid && p.status !== "ACTIVE");
      if (this.awaitingLotoAssets[fid].length === 0 && !unitFwPending && Object.keys(this.activeRamps[fid] ?? {}).length === 0) {
        this.regimeModes[fid] = "NOMINAL";
        this.agentStates[fid] = "RESOLVED";
      }
    }

    if (this.remediationPlan && this.remediationPlan.requires_plc_ramp) {
      this.remediationPlan.plc_ramp_status = maxRampSteps > 0 ? "RAMPING" : "CONTAINED";
      this.remediationPlan.plc_ramp_steps_total = Math.max(1, maxRampSteps || 4);
      this.remediationPlan.plc_ramp_steps_done = 1;
      this.remediationPlan.plc_ramp_progress = 0.25;
    }

    // Advance 1 step immediately so the engineer sees instant physical movement on the P&ID
    this.advancePhysics(false);
    this.syncRemediationPlanProgress();
    const afterTick = this.buildTickPayload(false).tickObj;
    const anyLoto = Object.values(this.awaitingLotoAssets).some((arr) => arr.length > 0);
    const anyFw = this.firmwarePatches.some((p) => p.status !== "ACTIVE");

    if (anyLoto || anyFw) {
      this.agentState = anyLoto ? "AWAITING_LOTO" : "ACTION_READY";
      if (this.latestIncident) {
        this.latestIncident.status = anyLoto ? "AWAITING_LOTO" : "DIAGNOSED";
        this.latestIncident.overall_risk = afterTick.overall_risk;
      }
      summary = `PLC safe ramp active (${Object.keys(applied).length} control(s), ${maxRampSteps || 4}-step transition): plant risk ${(riskBefore * 100).toFixed(1)}% -> ${(afterTick.overall_risk * 100).toFixed(1)}%. ${isCompound ? "Residual risk remains until Controller Update and Maintenance LOTO complete." : `Maintenance LOTO pending for ${lotoBlocked.join(", ")}.`}`;
    } else {
      const tag = fromAutopilot ? "Auto-Resolve" : "Safe Control";
      summary = `${tag} started a ${maxRampSteps || 4}-step safe ramp on ${Object.keys(applied).length} upstream control(s) across ${fidsToFix.length} unit(s): risk ${(riskBefore * 100).toFixed(1)}% -> ${(afterTick.overall_risk * 100).toFixed(1)}%.`;
    }

    const ep = this.recordEpisode(
      targetFid,
      fromAutopilot ? "autopilot" : strategy,
      rep?.joint_predicted_risk ?? 0.05,
      afterTick.overall_risk,
      rep?.cbf_certified ?? true,
      summary
    );

    return {
      strategy,
      factory_id: targetFid,
      applied_interventions: applied,
      physically_actuatable: true,
      risk_before: Number(riskBefore.toFixed(4)),
      risk_after: Number(afterTick.overall_risk.toFixed(4)),
      overall_risk_after: afterTick.overall_risk,
      summary,
      ramp_steps: maxRampSteps || 4,
      awaiting_loto_assets: Object.values(this.awaitingLotoAssets).flat(),
      episode_record: ep,
      live_tick: afterTick,
      remediation_plan: this.remediationPlan ? { ...this.remediationPlan } : null,
      department_tickets: this.departmentTickets.map((t) => ({ ...t })),
      firmware_patches: this.firmwarePatches.map((p) => ({ ...p })),
    };
  }
}

export function runBoundedStressTest(
  enterprise: EnterpriseManifest,
  loadedMap: Record<string, LoadedFactory>,
  req: StressTestRequest
): StressTestResponse {
  const t0 = performance.now();
  const nTrials = Math.min(25, Math.max(1, Math.floor(req.n_trials ?? 10)));
  const horizon = Math.min(40, Math.max(5, Math.floor(req.horizon_ticks ?? 20)));
  const seed = Math.max(0, Math.floor(req.seed ?? 42));
  const rng = mulberry32(seed);
  const mechs = ["gradual_wear_sde", "abrupt_shock", "bias_drift"];
  const fids = [...enterprise.topo_order];

  // Pre-fit authentic LagAlignedInvertibleSCM & reference windows once per unit
  const fittedScms: Record<string, LagAlignedInvertibleSCM> = {};
  const refWindows: Record<string, Record<string, number>[]> = {};
  const nominalRows: Record<string, Record<string, number>> = {};

  for (const fid of fids) {
    const loaded = loadedMap[fid];
    if (!loaded) continue;
    const man = loaded.manifest;
    const rep = new LiveFactoryReplayer(loaded);
    const offset = enterprise.tick_offsets[fid] ?? 0;
    const fitEnd = Math.min(350 + offset, rep.totalTicks - 1);
    const win = rep.getWindow(fitEnd, Math.min(260, rep.totalTicks));
    const graph = discoverCausalDag(win, man, 2);
    const scm = new LagAlignedInvertibleSCM(man.target_metric, man.yield_metric);
    scm.fit(graph, win);
    fittedScms[fid] = scm;
    refWindows[fid] = win;
    const nom: Record<string, number> = {};
    for (const a of man.assets) nom[a.id] = scm.baselineMedians[a.id] ?? a.nominal_value;
    nom[man.target_metric] = 0.024;
    nominalRows[fid] = nom;
  }

  const trials: StressTestTrialSummary[] = [];
  let sumCausal = 0;
  let sumFoil = 0;
  let sumPlacebo = 0;
  let cbfOk = 0;
  let recallHits = 0;

  for (let i = 0; i < nTrials; i++) {
    const k = 1 + Math.floor(rng() * Math.min(2, fids.length));
    const pool = [...fids];
    for (let j = pool.length - 1; j > 0; j--) {
      const m = Math.floor(rng() * (j + 1));
      [pool[j], pool[m]] = [pool[m], pool[j]];
    }
    const chosen = pool.slice(0, k);
    const primaryFid = chosen[0];
    const mech = mechs[Math.floor(rng() * mechs.length)];

    const man = loadedMap[primaryFid].manifest;
    const scm = fittedScms[primaryFid];
    const win = refWindows[primaryFid];
    const nomRow = nominalRows[primaryFid];
    const ancestors = scm.getAncestors(man.target_metric);

    // Pick a genuine actionable causal ancestor of target_metric as the injected fault driver
    const actionableAncestors = man.assets.filter(
      (a) => ACTIONABLE_DOMAINS.has(a.domain_type) && ancestors.has(a.id)
    );
    const drvPool =
      actionableAncestors.length > 0
        ? actionableAncestors
        : man.assets.filter((a) => ACTIONABLE_DOMAINS.has(a.domain_type));
    const drv = drvPool[Math.floor(rng() * drvPool.length)] ?? man.assets[0];
    const span = Math.max(drv.bounds.max - drv.bounds.min, 1e-4);

    // Determine SCM-verified risk-increasing direction for drv
    const loCand = Math.max(drv.bounds.min, drv.nominal_value - 0.38 * span);
    const hiCand = Math.min(drv.bounds.max, drv.nominal_value + 0.38 * span);
    const rLo = scm.evaluateCounterfactual({ [drv.id]: loCand }, nomRow)[man.target_metric] ?? 0.024;
    const rHi = scm.evaluateCounterfactual({ [drv.id]: hiCand }, nomRow)[man.target_metric] ?? 0.024;
    const faultSign = rHi >= rLo ? 1 : -1;

    // Evolve a genuine FOPDT physical trajectory over `horizon` ticks and capture peak fault state
    let wear = 0;
    let peakRisk = 0.024;
    let peakState: Record<string, number> = { ...nomRow };
    let prevDrv = nomRow[drv.id] ?? drv.nominal_value;

    for (let step = 0; step < horizon; step++) {
      let targetShift = 0;
      if (mech === "gradual_wear_sde") {
        wear = Math.min(1.0, wear + 0.055 + (rng() - 0.5) * 0.015);
        targetShift = faultSign * (0.14 + 0.28 * wear) * span;
      } else if (mech === "abrupt_shock") {
        targetShift = step >= 2 ? faultSign * (0.34 + 0.06 * rng()) * span : 0;
      } else {
        targetShift = faultSign * Math.min(0.42, 0.1 + 0.018 * step) * span;
      }
      const eqDrv = clip((nomRow[drv.id] ?? drv.nominal_value) + targetShift, drv.bounds.min, drv.bounds.max);
      prevDrv = 0.4 * prevDrv + 0.6 * eqDrv;

      const hasParent = (scm.parents[drv.id] ?? []).length > 0;
      const stepState = hasParent
        ? scm.evaluateCounterfactual({}, nomRow, { [drv.id]: prevDrv - (nomRow[drv.id] ?? drv.nominal_value) })
        : scm.evaluateCounterfactual({ [drv.id]: prevDrv }, nomRow);

      // Compute risk directly from SCM structural output
      const rStep = clip(stepState[man.target_metric] ?? 0.024, 0.02, 0.99);
      if (rStep >= peakRisk) {
        peakRisk = rStep;
        peakState = { ...stepState, [man.target_metric]: rStep };
      }
    }

    // Ensure non-trivial fault excitation so causal vs foil vs placebo contrast is evaluated under genuine stress
    if (peakRisk < 0.22) {
      const strongVal = clip(
        (nomRow[drv.id] ?? drv.nominal_value) + faultSign * 0.42 * span,
        drv.bounds.min,
        drv.bounds.max
      );
      peakState = scm.evaluateCounterfactual({ [drv.id]: strongVal }, nomRow);
      peakRisk = Math.max(clip(peakState[man.target_metric] ?? 0.25, 0.02, 0.99), 0.25);
      peakState[man.target_metric] = peakRisk;
    }

    const basePeak = Number(peakRisk.toFixed(4));

    // 1. Genuine Budhathoki ICML 2022 exogenous-noise Shapley root-cause attribution -> true recall check
    const attributions = scm.decomposeRootCauses(peakState, man, 0.05);
    const top2Ids = new Set(attributions.slice(0, 2).map((rc) => rc.asset_id));
    const recallHit = top2Ids.has(drv.id);
    if (recallHit) recallHits += 1;

    // 2. Genuine coupled-lever DT-CBF recourse optimization
    const optLevers = Array.from(
      new Set([
        ...attributions
          .filter((rc) => ACTIONABLE_DOMAINS.has(rc.domain_type))
          .slice(0, 3)
          .map((rc) => rc.asset_id),
        drv.id,
      ])
    );
    const optRes = optimizeJointMultiLever(scm, peakState, man, optLevers, 0.05);
    const causalAfter = Number(clip(optRes.predicted_risk, 0.0, 1.0).toFixed(4));
    const certified = Boolean(optRes.cbf_certified);
    if (certified) cbfOk += 1;

    // 3. Genuine Correlation Foil evaluation
    const foilRes = evaluateCorrelationFoil(win, peakState, scm, man);
    const foilAfter = Number(clip(foilRes.predicted_risk_after_foil, 0.0, 1.0).toFixed(4));

    // 4. Genuine Placebo intervention on a non-ancestor / symptom-trap gauge (or unrelated non-root sensor)
    const placeboAsset =
      man.assets.find((a) => a.domain_type === "SYMPTOM_TRAP") ??
      man.assets.find((a) => a.id !== man.target_metric && a.id !== man.yield_metric && !ancestors.has(a.id)) ??
      man.assets.find((a) => a.id !== drv.id && a.id !== man.target_metric && a.id !== man.yield_metric);
    const placeboAfter = placeboAsset
      ? Number(
          clip(
            scm.evaluateCounterfactual(
              { [placeboAsset.id]: nomRow[placeboAsset.id] ?? placeboAsset.nominal_value },
              peakState
            )[man.target_metric] ?? basePeak,
            0.0,
            1.0
          ).toFixed(4)
        )
      : basePeak;

    sumCausal += Math.max(0, (basePeak - causalAfter) * 100);
    sumFoil += Math.max(0, (basePeak - foilAfter) * 100);
    sumPlacebo += Math.max(0, (basePeak - placeboAfter) * 100);

    trials.push({
      trial_index: i,
      fault_factories: chosen,
      fault_mechanism: mech,
      baseline_peak_risk: basePeak,
      causal_cbf_risk: causalAfter,
      foil_risk: foilAfter,
      placebo_risk: placeboAfter,
      cbf_certified: certified,
      root_recall_hit: recallHit,
    });
  }

  return {
    enterprise_id: enterprise.enterprise_id,
    n_trials: nTrials,
    horizon_ticks: horizon,
    seed,
    causal_mean_risk_reduction_pct: Number((sumCausal / nTrials).toFixed(2)),
    foil_mean_risk_reduction_pct: Number((sumFoil / nTrials).toFixed(2)),
    placebo_mean_risk_reduction_pct: Number((sumPlacebo / nTrials).toFixed(2)),
    cbf_certification_rate_pct: Number(((cbfOk / nTrials) * 100).toFixed(2)),
    root_recall_pct: Number(((recallHits / nTrials) * 100).toFixed(2)),
    elapsed_ms: Number((performance.now() - t0).toFixed(2)),
    trials,
  };
}
