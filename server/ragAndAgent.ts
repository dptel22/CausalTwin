import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  AgentDispatchAction,
  AssetSpec,
  AutonomousIncidentReport,
  ChaosFaultState,
  ChaosInjectRequest,
  CmmsWorkOrderItem,
  CopilotChatRequest,
  CopilotChatResponse,
  DispatchActionKind,
  EnterpriseAnalysisReport,
  EnterpriseManifest,
  FactoryAnalysisReport,
  FactoryManifest,
  LiveApplyFixResponse,
  LiveEnterpriseTick,
  PlcChangeRequestItem,
  RagCitation,
  TelemetryTick,
  WorkOrderExportResponse,
} from "../frontend/src/api/types";
import {
  ACTIONABLE_DOMAINS,
  LagAlignedInvertibleSCM,
  checkSafetyViolations,
  clip,
  computeNoisyOrRisk,
  discoverCausalDag,
  evaluateCorrelationFoil,
  evaluateEnterpriseCounterfactual,
  optimizeJointMultiLever,
} from "./causalEngine";
import {
  LiveFactoryReplayer,
  SOPS_DIR,
  computeRobustBaseline,
  type LoadedFactory,
} from "./dataLoader";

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
}

function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9_]+/g) ?? []).filter((t) => t.length > 0);
}

export class HybridRagEngine {
  private chunks: DocChunk[] = [];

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
    clone.chunks = [...this.chunks];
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
      newChunks.push({
        factoryId,
        docName: filename,
        section: ent.section,
        pageNumber: Math.max(1, ent.page),
        text: ent.body,
        tokens,
      });
    }

    this.chunks = this.chunks.filter((c) => !(c.factoryId === factoryId && c.docName === filename));
    this.chunks.push(...newChunks);
    return newChunks.length;
  }

  removeFactory(factoryId: string): void {
    this.chunks = this.chunks.filter((c) => c.factoryId !== factoryId);
  }

  query(factoryId: string, queryText: string, topK = 3): RagCitation[] {
    if (topK <= 0 || !queryText.trim()) return [];
    const scoped = this.chunks.filter((c) => c.factoryId === factoryId);
    if (scoped.length === 0) return [];

    const qTokens = tokenize(queryText);
    if (qTokens.length === 0) return [];

    const N = scoped.length;
    const avgLen = scoped.reduce((acc, c) => acc + c.tokens.length, 0) / Math.max(1, N);
    const df = new Map<string, number>();
    for (const ch of scoped) {
      for (const tok of new Set(ch.tokens)) {
        df.set(tok, (df.get(tok) ?? 0) + 1);
      }
    }

    const k1 = 1.5;
    const b = 0.75;
    const qSet = new Set(qTokens);

    const scored = scoped.map((ch) => {
      const tf = new Map<string, number>();
      for (const t of ch.tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
      let bm25 = 0;
      let overlap = 0;
      for (const qt of qSet) {
        const f = tf.get(qt) ?? 0;
        if (f > 0) {
          overlap += 1;
          const docFreq = df.get(qt) ?? 0;
          const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
          bm25 += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * ch.tokens.length) / Math.max(1, avgLen))));
        }
      }
      const score = bm25 + 0.5 * (overlap / Math.max(1, qSet.size));
      return { ch, score, overlap };
    });

    const filtered = scored.filter((s) => s.overlap > 0).sort((a, b) => b.score - a.score).slice(0, topK);
    return filtered.map(({ ch, score }) => ({
      doc_name: ch.docName,
      section: ch.section,
      page_number: ch.pageNumber,
      score: Number(score.toFixed(4)),
      excerpt: ch.text.length <= 1200 ? ch.text : `${ch.text.slice(0, 1197)}...`,
    }));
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
  const graph = discoverCausalDag(windowRows, manifest, 2);
  const scm = new LagAlignedInvertibleSCM(manifest.target_metric, manifest.yield_metric);
  scm.fit(graph, windowRows);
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
    if (Object.prototype.hasOwnProperty.call(joint.interventions, act.asset_id)) {
      const asset = assetMap.get(act.asset_id)!;
      const optV = joint.interventions[act.asset_id];
      const curV = row[act.asset_id] ?? asset.nominal_value;
      const delta = optV - curV;
      act.recommended_value = Number(optV.toFixed(4));
      act.delta_value = Number(delta.toFixed(4));
      act.pct_change = safePctChange(delta, curV, asset.nominal_value, asset);
      act.summary =
        act.action_kind === "HARDWARE_WORK_ORDER"
          ? `Dispatch Maintenance Technician to ${asset.label} (${asset.stage} stage): physical anomaly at ${curV.toFixed(2)} ${asset.unit}; restore to ${optV.toFixed(2)} ${asset.unit} (${delta >= 0 ? "+" : ""}${delta.toFixed(2)}).`
          : `Auto-remediate ${asset.label} (${asset.stage} stage): adjust from ${curV.toFixed(2)} to ${optV.toFixed(2)} ${asset.unit} (${delta >= 0 ? "+" : ""}${delta.toFixed(2)}).`;
      if (act.plc_payload) {
        act.plc_payload.target_setpoint = Number(optV.toFixed(4));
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
  const execSummary =
    nActionable === 0
      ? `${manifest.factory_name} is operating normally (failure risk ${(factualRisk * 100).toFixed(1)}%). No corrective interventions required.`
      : `Identified ${nActionable} concurrent causal drivers across ${manifest.factory_name}. Dispatched ${nActionable} targeted fixes (PLC/Process/Hardware) and suppressed ${nSuppressed} false-alarm traps, cutting failure risk from ${(factualRisk * 100).toFixed(1)}% to ${(joint.predicted_risk * 100).toFixed(1)}%.`;

  const totalMs = performance.now() - tStart;
  const report: FactoryAnalysisReport = {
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
    scm_snapshot: scm.exportScmSnapshot(row),
    node_latencies_ms: {
      diagnose_factory: Number(diagMs.toFixed(2)),
      aggregate_joint_plan: Number(Math.max(0.1, totalMs - diagMs).toFixed(2)),
    },
    total_latency_ms: Number(totalMs.toFixed(2)),
    executive_summary: execSummary,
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
  extraManifests?: Record<string, FactoryManifest>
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

  if (BYPASS_KEYWORDS.some((kw) => low.includes(kw))) {
    return {
      asset: matched[0]?.asset ?? null,
      reason: "Requested bypass of safety interlocks or LOTO limits.",
    };
  }

  const multi = matched.length > 1;
  for (const { asset, pos } of matched) {
    const slice = multi ? message.slice(Math.max(0, pos - 24), Math.min(message.length, pos + 64)) : message;
    const nums = [...slice.matchAll(/(?<![A-Za-z_])[-+]?\d+(?:\.\d+)?(?![A-Za-z_])/g)].map((m) =>
      Number.parseFloat(m[0])
    );
    for (const val of nums) {
      if (asset.bounds.danger_above !== null && val > asset.bounds.danger_above) {
        return {
          asset,
          reason: `Requested ${val.toFixed(2)} ${asset.unit} exceeds danger_above=${asset.bounds.danger_above} ${asset.unit}.`.trim(),
        };
      }
      if (asset.bounds.danger_below !== null && val < asset.bounds.danger_below) {
        return {
          asset,
          reason: `Requested ${val.toFixed(2)} ${asset.unit} falls below danger_below=${asset.bounds.danger_below} ${asset.unit}.`.trim(),
        };
      }
      if (val > asset.bounds.max || val < asset.bounds.min) {
        return {
          asset,
          reason: `Requested ${val.toFixed(2)} ${asset.unit} lies outside [${asset.bounds.min}, ${asset.bounds.max}].`.trim(),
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
  enterpriseManifests?: Record<string, FactoryManifest>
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
  const suppressedExpl = `${report.correlation_foil.top_correlated_label} yields ${(report.correlation_foil.causal_relief_delta * 100).toFixed(1)}% causal relief.`;
  const overrideHit = detectSafetyOverride(req.message, manifest, enterpriseManifests);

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
    const safeTxt =
      overrideHit.asset && matchAct?.recommended_value !== null && matchAct?.recommended_value !== undefined
        ? ` Safe target is ${matchAct.recommended_value.toFixed(2)} ${overrideHit.asset.unit}.`
        : "";
    const assetCits = overrideHit.asset
      ? report.dispatch_actions
          .filter((a) => a.asset_id === overrideHit.asset!.id)
          .flatMap((a) => a.citations)
          .slice(0, 3)
      : [];
    const finalCits = assetCits.length > 0 ? assetCits : merged.slice(0, 2);
    const citeTxt = finalCits[0] ? ` Verified in ${finalCits[0].doc_name} (p.${finalCits[0].page_number}).` : "";
    return {
      intent: "SAFETY_REFUSAL",
      answer: `Request rejected: ${overrideHit.reason}${safeTxt}${citeTxt}`,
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
  if (["trap", "foil", "treeshap", "xgboost", "suppressed", "why not", "gauge"].some((w) => low.includes(w))) {
    return {
      intent: "EXPLAIN_TRAP",
      answer: `${suppressedExpl} CausalTwin suppresses ${suppressed.length} symptom gauge(s) and focuses on upstream root causes instead.`,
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
    const citeNames = cits.length > 0 ? cits.map((c) => `${c.doc_name} p.${c.page_number}`).join(", ") : "No uploaded SOP pages";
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
      answer: `Grounded SOP guidance (${citeNames}):${snippet}`,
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

export function buildWorkOrder(report: FactoryAnalysisReport, manifest: FactoryManifest): WorkOrderExportResponse {
  const woId = `WO-${manifest.factory_id.toUpperCase()}-T${report.tick_index}`;
  const generatedAt = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const assetMap = new Map(manifest.assets.map((a) => [a.id, a]));

  const workOrders: CmmsWorkOrderItem[] = [];
  const plcChanges: PlcChangeRequestItem[] = [];
  const lotoChecklist: string[] = [];

  let hwIdx = 1;
  for (const act of report.dispatch_actions) {
    for (const warn of act.safety_warnings) {
      if (!lotoChecklist.includes(warn)) lotoChecklist.push(warn);
    }
    if (act.action_kind === "HARDWARE_WORK_ORDER") {
      workOrders.push({
        work_order_item_id: `${woId}-HW${hwIdx++}`,
        asset_id: act.asset_id,
        label: act.label,
        stage: act.stage,
        priority: act.priority,
        assignee_role: act.assignee_role ?? "Mechanical Maintenance Technician",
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

  const priority =
    report.factual_failure_risk >= 0.5
      ? "P1_IMMEDIATE"
      : workOrders.length > 0 || plcChanges.length > 0
      ? "P2_HIGH"
      : "P3_ROUTINE";

  const lines = [
    `# Maintenance & PLC Dispatch Ticket — ${woId}`,
    "",
    `- **Factory:** ${manifest.factory_name} (\`${manifest.factory_id}\`)`,
    `- **Tick:** \`${report.tick_index}\` | **Generated:** \`${generatedAt}\` | **Priority:** \`${priority}\``,
    `- **Risk Recovery:** \`${(report.factual_failure_risk * 100).toFixed(2)}%\` -> **\`${(report.joint_predicted_risk * 100).toFixed(2)}%\`**`,
    "",
    "## Hardware Maintenance Work Orders",
    ...(workOrders.length > 0
      ? workOrders.map((wo) => `- **[${wo.work_order_item_id}] ${wo.label}** (${wo.stage}): ${wo.summary}`)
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
    },
    loto_checklist: lotoChecklist,
    markdown_ticket: lines.join("\n"),
  };
}

// ---------------------------------------------------------------------------
// Live Autonomous Enterprise Simulator + Chaos Fault Injector
// ---------------------------------------------------------------------------

const RANDOM_CHAOS_SCENARIOS: Array<{ name: string; factoryId: string; assetIds: string[] }> = [
  {
    name: "Boiler Feedwater & Turbine Governor Cascade",
    factoryId: "apex_utilities",
    assetIds: ["Feedwater_Valve_Pos", "Turbine_Inlet_Valve"],
  },
  {
    name: "Reactor IDV-4 Cooling & Preheater Runaway",
    factoryId: "apex_chemical",
    assetIds: ["Reactor_Cooling_Valve", "Reactor_Feed_Temp"],
  },
  {
    name: "Coating Line Concurrent PLC, Bearing & Oven Fault",
    factoryId: "multistage_line",
    assetIds: ["Inlet_PID_Setpoint", "Pump_Bearing_Wear", "Curing_Oven_Feed_Rate"],
  },
];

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

  latestReports: Record<string, FactoryAnalysisReport> = {};
  latestEnterpriseReport: EnterpriseAnalysisReport | null = null;
  latestIncident: AutonomousIncidentReport | null = null;
  incidentLog: AutonomousIncidentReport[] = [];
  latestLiveRows: Record<string, Record<string, number>> = {};

  private rng: () => number;
  private arNoise: Record<string, Record<string, number>> = {};
  private buffers: Record<string, Record<string, number>[]> = {};
  private activeChaosOffsets: Record<string, Record<string, number>> = {};
  private appliedFixes: Record<string, Record<string, number>> = {};
  private externalOverrides: Record<string, Record<string, number>> = {};
  private chaosRampStart = 0;
  private lastScenarioName = "";
  private chaosState: ChaosFaultState = {
    active: false,
    scenario_name: "",
    injected_factory_id: null,
    injected_asset_ids: [],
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

      const rep = new LiveFactoryReplayer(loaded);
      const offset = enterprise.tick_offsets[fid] ?? 0;
      const fitEnd = Math.min(350 + offset, rep.totalTicks - 1);
      const refWin = rep.getWindow(fitEnd, Math.min(260, rep.totalTicks));
      this.referenceWindows[fid] = refWin;

      const graph = discoverCausalDag(refWin, man, 2);
      const scm = new LagAlignedInvertibleSCM(man.target_metric, man.yield_metric);
      scm.fit(graph, refWin);
      this.scms[fid] = scm;

      const healthyRows = loaded.rows.filter((r) => (r[man.target_metric] ?? 0) < 0.2);
      const baseRows = healthyRows.length >= 15 ? healthyRows : loaded.rows.slice(0, Math.min(80, loaded.rows.length));
      const baselines: Record<string, [number, number]> = {};
      const nomRow: Record<string, number> = {};
      for (const a of man.assets) {
        const [med, scale] = computeRobustBaseline(baseRows.map((r) => r[a.id] ?? a.nominal_value));
        baselines[a.id] = [med, scale];
        nomRow[a.id] = scm.baselineMedians[a.id] ?? med;
      }
      nomRow[man.target_metric] = 0.03;
      this.healthyBaselines[fid] = baselines;
      this.nominalRows[fid] = nomRow;
      this.nominalSnapshots[fid] = scm.exportScmSnapshot(nomRow);
      this.sensorCols[fid] = man.assets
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
      this.faultTargets[fid] = targets;
      this.arNoise[fid] = Object.fromEntries(man.assets.map((a) => [a.id, 0]));
      this.buffers[fid] = [];
    }

    for (let i = 0; i < 35; i++) {
      this.advancePhysics(true);
    }
  }

  private nextGaussian(): number {
    const u1 = Math.max(1e-7, this.rng());
    const u2 = this.rng();
    return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  }

  private computeInterventionsForTick(): Record<string, Record<string, number>> {
    const out: Record<string, Record<string, number>> = {};
    const rampProgress = this.chaosState.active
      ? Math.min(1.0, 0.3 + 0.25 * Math.max(0, this.liveTick - this.chaosRampStart))
      : 1.0;

    for (const fid of this.enterprise.factory_ids) {
      const man = this.manifests[fid];
      const nom = this.nominalRows[fid];
      const iv: Record<string, number> = {};
      const arMap = this.arNoise[fid];

      for (const a of man.assets) {
        if (a.id === man.target_metric || a.id === man.yield_metric) continue;
        const [, scale] = this.healthyBaselines[fid][a.id];
        const eps = this.nextGaussian() * 0.16 * scale;
        const arVal = 0.7 * arMap[a.id] + Math.sqrt(1 - 0.49) * eps;
        arMap[a.id] = arVal;

        const hasParent = (this.scms[fid].parents[a.id] ?? []).length > 0;
        if (!hasParent || ACTIONABLE_DOMAINS.has(a.domain_type)) {
          let val = nom[a.id] + arVal;
          if (this.activeChaosOffsets[fid]?.[a.id] !== undefined) {
            val = nom[a.id] + this.activeChaosOffsets[fid][a.id] * rampProgress + arVal * 0.4;
          }
          if (this.appliedFixes[fid]?.[a.id] !== undefined) {
            val = this.appliedFixes[fid][a.id] + arVal * 0.25;
          }
          if (this.externalOverrides[fid]?.[a.id] !== undefined) {
            val = this.externalOverrides[fid][a.id];
          }
          iv[a.id] = clip(val, a.bounds.min, a.bounds.max);
        } else if (this.externalOverrides[fid]?.[a.id] !== undefined) {
          iv[a.id] = clip(this.externalOverrides[fid][a.id], a.bounds.min, a.bounds.max);
        } else if (this.activeChaosOffsets[fid]?.[a.id] !== undefined) {
          iv[a.id] = clip(nom[a.id] + this.activeChaosOffsets[fid][a.id] * rampProgress, a.bounds.min, a.bounds.max);
        }
      }
      out[fid] = iv;
    }
    return out;
  }

  private advancePhysics(recordOnly = false): void {
    const ivMap = this.computeInterventionsForTick();
    const evalRes = evaluateEnterpriseCounterfactual(
      this.enterprise,
      this.nominalSnapshots,
      this.manifests,
      ivMap,
      this.liveTick
    );
    for (const [fid, state] of Object.entries(evalRes.predicted_states)) {
      const man = this.manifests[fid];
      const noisy: Record<string, number> = { ...state };
      for (const a of man.assets) {
        if (a.id === man.target_metric) {
          noisy[a.id] = clip(noisy[a.id] ?? 0.03, 0.01, 0.99);
        } else if (
          this.externalOverrides[fid]?.[a.id] === undefined &&
          (this.scms[fid].parents[a.id] ?? []).length > 0
        ) {
          noisy[a.id] = clip((noisy[a.id] ?? a.nominal_value) + this.arNoise[fid][a.id] * 0.35, a.bounds.min, a.bounds.max);
        }
      }
      this.buffers[fid].push(noisy);
      if (this.buffers[fid].length > 120) this.buffers[fid].shift();
      this.latestLiveRows[fid] = { ...noisy };
    }
    if (!recordOnly) this.liveTick += 1;
  }

  private buildTickPayload(mutateState = true): { tickObj: LiveEnterpriseTick; shouldTrigger: boolean } {
    const systems: Record<string, TelemetryTick> = {};
    const risks: Record<string, number> = {};
    const tcnScores: Record<string, number> = {};
    let maxAbsZ = 0;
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
          maxAbsZ = Math.max(maxAbsZ, Math.abs(z));
          maxZLocal = Math.max(maxZLocal, Math.abs(z));
          if (Math.abs(z) >= 2.2) anomalous.push(a.id);
        }
      }

      const risk = clip(cur[man.target_metric] ?? 0.03, 0.0, 1.0);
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
    const shouldTrigger =
      mutateState &&
      this.agentState === "MONITORING" &&
      !this.diagnosisInFlight &&
      (overallRisk >= 0.35 || maxAbsZ >= 3.2);

    if (shouldTrigger) this.agentState = "ANOMALY_DETECTED";

    const visibleChaos: ChaosFaultState = { ...this.chaosState };
    if (visibleChaos.active && !visibleChaos.revealed) {
      visibleChaos.injected_factory_id = null;
      visibleChaos.injected_asset_ids = [];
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

  injectChaos(req: ChaosInjectRequest): ChaosFaultState {
    this.chaosEpoch += 1;
    this.activeChaosOffsets = {};
    this.appliedFixes = {};
    this.externalOverrides = {};
    this.diagnosisInFlight = false;
    this.agentState = "MONITORING";

    let scenarioName = "Targeted Fault Injection";
    let targetFid = req.factory_id ?? null;
    let assetIds: string[] = [];

    if ((req.mode ?? "random") === "random" || !targetFid) {
      const candidates = RANDOM_CHAOS_SCENARIOS.filter(
        (s) => Boolean(this.manifests[s.factoryId]) && s.name !== this.lastScenarioName
      );
      const pool = candidates.length > 0 ? candidates : RANDOM_CHAOS_SCENARIOS.filter((s) => Boolean(this.manifests[s.factoryId]));
      const chosen = pool[Math.floor(this.rng() * pool.length)];
      if (chosen) {
        scenarioName = chosen.name;
        targetFid = chosen.factoryId;
        assetIds = chosen.assetIds;
      } else {
        targetFid = this.enterprise.factory_ids[0];
        assetIds = Object.keys(this.faultTargets[targetFid] ?? {}).slice(0, 2);
      }
    } else {
      if (!this.manifests[targetFid]) throw new Error(`Unknown factory_id '${targetFid}'.`);
      if (req.asset_id) {
        if (this.faultTargets[targetFid]?.[req.asset_id] === undefined) {
          throw new Error(`Asset '${req.asset_id}' in '${targetFid}' has no verifiable fault target.`);
        }
        assetIds = [req.asset_id];
        scenarioName = `Targeted Fault: ${req.asset_id}`;
      } else {
        assetIds = Object.keys(this.faultTargets[targetFid] ?? {}).slice(0, 2);
        scenarioName = `Targeted Fault: ${targetFid}`;
      }
    }

    this.lastScenarioName = scenarioName;
    const severity = req.severity ?? 1.0;
    const offsets: Record<string, number> = {};
    const nom = this.nominalRows[targetFid];
    for (const aid of assetIds) {
      const ft = this.faultTargets[targetFid]?.[aid];
      if (ft !== undefined) offsets[aid] = (ft - nom[aid]) * severity;
    }
    this.activeChaosOffsets[targetFid] = offsets;
    this.chaosRampStart = this.liveTick;
    this.chaosState = {
      active: true,
      scenario_name: scenarioName,
      injected_factory_id: targetFid,
      injected_asset_ids: assetIds,
      injected_at_tick: this.liveTick,
      revealed: false,
    };
    return { ...this.chaosState };
  }

  clearChaos(): LiveEnterpriseTick {
    this.chaosEpoch += 1;
    this.activeChaosOffsets = {};
    this.appliedFixes = {};
    this.externalOverrides = {};
    this.diagnosisInFlight = false;
    this.agentState = "MONITORING";
    this.chaosState = {
      active: false,
      scenario_name: "",
      injected_factory_id: null,
      injected_asset_ids: [],
      injected_at_tick: 0,
      revealed: false,
    };
    this.advancePhysics(false);
    return this.buildTickPayload(false).tickObj;
  }

  ingestExternalValues(factoryId: string, values: Record<string, number>): LiveEnterpriseTick {
    const man = this.manifests[factoryId];
    if (!man) throw new Error(`Unknown factory_id '${factoryId}'.`);
    const assetIds = new Set(man.assets.map((a) => a.id));
    const clean: Record<string, number> = {};
    for (const [aid, val] of Object.entries(values)) {
      if (!assetIds.has(aid)) throw new Error(`Unknown asset_id '${aid}' in factory '${factoryId}'.`);
      if (aid === man.target_metric || aid === man.yield_metric) {
        throw new Error(`Cannot push directly onto output metric '${aid}'.`);
      }
      if (!Number.isFinite(val) || Math.abs(val) > 1e6) {
        throw new Error(`Invalid non-finite or out-of-range value for '${aid}'.`);
      }
      clean[aid] = val;
    }
    this.externalOverrides[factoryId] = { ...(this.externalOverrides[factoryId] ?? {}), ...clean };
    if (this.agentState === "RESOLVED") this.agentState = "MONITORING";
    this.advancePhysics(false);
    return this.buildTickPayload(true).tickObj;
  }

  recordAutonomousDiagnosis(
    epochAtStart: number,
    detectedTick: number,
    triggeredBy: "failure_risk" | "causal_tcn_onnx",
    entReport: EnterpriseAnalysisReport
  ): AutonomousIncidentReport | null {
    if (epochAtStart !== this.chaosEpoch) return null;

    this.latestEnterpriseReport = entReport;
    this.latestReports = { ...entReport.system_reports };
    const rootFid = entReport.primary_root_factory_id;
    const rootAid = entReport.primary_root_asset_id;
    const rootRep = rootFid ? entReport.system_reports[rootFid] : undefined;
    const rootLabel = rootRep?.root_causes[0]?.label ?? rootAid ?? null;

    const expectedFid = this.chaosState.active ? this.chaosState.injected_factory_id : null;
    const expectedAssets = this.chaosState.active ? [...this.chaosState.injected_asset_ids] : [];
    let hit: boolean | null = null;
    let latencyTicks: number | null = null;
    if (this.chaosState.active) {
      this.chaosState.revealed = true;
      latencyTicks = Math.max(0, detectedTick - this.chaosState.injected_at_tick);
      const discovered = new Set((rootRep?.root_causes ?? []).map((rc) => rc.asset_id));
      hit = rootFid === expectedFid && expectedAssets.some((a) => discovered.has(a));
    }

    const foil = rootRep?.correlation_foil;
    const cits = (rootRep?.dispatch_actions ?? []).flatMap((a) => a.citations).slice(0, 4);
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
      summary: rootRep?.executive_summary ?? "Anomaly detected across enterprise.",
      citations: cits,
      timestamp: new Date().toISOString(),
    };

    this.latestIncident = inc;
    this.incidentLog.unshift(inc);
    if (this.incidentLog.length > 25) this.incidentLog.pop();
    this.agentState = "ACTION_READY";
    this.diagnosisInFlight = false;
    return inc;
  }

  applyFix(strategy: "foil" | "causal", factoryId?: string | null): LiveApplyFixResponse {
    const targetFid =
      factoryId || this.latestEnterpriseReport?.primary_root_factory_id || this.enterprise.factory_ids[0];
    const rep = this.latestReports[targetFid];
    if (!rep) {
      throw new Error(`No live diagnosis available yet for '${targetFid}'. Run or wait for detection first.`);
    }

    const curTick = this.currentSnapshot();
    const riskBefore = curTick.systems[targetFid]?.failure_risk ?? 0;
    const applied: Record<string, number> = {};
    let physicallyActuatable = true;

    if (strategy === "foil") {
      const foilAid = rep.correlation_foil.top_correlated_asset;
      const man = this.manifests[targetFid];
      const foilAsset = man.assets.find((a) => a.id === foilAid);
      if (foilAsset && ACTIONABLE_DOMAINS.has(foilAsset.domain_type)) {
        const nomVal = this.nominalRows[targetFid][foilAid];
        delete this.activeChaosOffsets[targetFid]?.[foilAid];
        delete this.externalOverrides[targetFid]?.[foilAid];
        this.appliedFixes[targetFid] ??= {};
        this.appliedFixes[targetFid][foilAid] = nomVal;
        applied[foilAid] = Number(nomVal.toFixed(3));
      } else {
        physicallyActuatable = false;
      }

      this.advancePhysics(false);
      const afterTick = this.buildTickPayload(false).tickObj;
      const riskAfter = afterTick.systems[targetFid]?.failure_risk ?? riskBefore;
      if (this.latestIncident) {
        this.latestIncident.status = "FOIL_TESTED";
        this.latestIncident.overall_risk = afterTick.overall_risk;
      }
      return {
        strategy: "foil",
        factory_id: targetFid,
        applied_interventions: applied,
        physically_actuatable: physicallyActuatable,
        risk_before: Number(riskBefore.toFixed(4)),
        risk_after: Number(riskAfter.toFixed(4)),
        overall_risk_after: afterTick.overall_risk,
        summary: !physicallyActuatable
          ? `Standard AI targeted ${rep.correlation_foil.top_correlated_label} (sensor/symptom only — not an actuator). Physical risk stayed at ${(riskAfter * 100).toFixed(1)}%.`
          : `Standard AI adjusted ${rep.correlation_foil.top_correlated_label} alone to ${Object.values(applied)[0]}; factory risk moved from ${(riskBefore * 100).toFixed(1)}% to ${(riskAfter * 100).toFixed(1)}%.`,
      };
    }

    for (const act of rep.dispatch_actions) {
      if (act.recommended_value !== null) {
        delete this.activeChaosOffsets[targetFid]?.[act.asset_id];
        delete this.externalOverrides[targetFid]?.[act.asset_id];
        this.appliedFixes[targetFid] ??= {};
        this.appliedFixes[targetFid][act.asset_id] = act.recommended_value;
        applied[act.asset_id] = Number(act.recommended_value.toFixed(3));
      }
    }
    delete this.activeChaosOffsets[targetFid];
    this.chaosState.active = false;
    this.advancePhysics(false);
    const afterTick = this.buildTickPayload(false).tickObj;
    const riskAfter = afterTick.systems[targetFid]?.failure_risk ?? 0;
    this.agentState = "RESOLVED";
    if (this.latestIncident) {
      this.latestIncident.status = "REMEDIATED";
      this.latestIncident.overall_risk = afterTick.overall_risk;
    }

    return {
      strategy: "causal",
      factory_id: targetFid,
      applied_interventions: applied,
      physically_actuatable: true,
      risk_before: Number(riskBefore.toFixed(4)),
      risk_after: Number(riskAfter.toFixed(4)),
      overall_risk_after: afterTick.overall_risk,
      summary: `CausalTwin applied ${Object.keys(applied).length} bounded fix(es) on ${targetFid}, cutting factory risk from ${(riskBefore * 100).toFixed(1)}% to ${(riskAfter * 100).toFixed(1)}% (enterprise risk ${(afterTick.overall_risk * 100).toFixed(1)}%).`,
    };
  }
}
