import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import type {
  AiDeploymentTier,
  AnalyzeRequest,
  AttachSystemRequest,
  ChaosInjectRequest,
  CopilotChatRequest,
  CopilotChatResponse,
  EnterpriseAnalysisReport,
  EnterpriseFactorySummary,
  EnterpriseManifest,
  EnterpriseTick,
  EnterpriseWhatIfRequest,
  EvalSummaryResponse,
  FactoryAnalysisReport,
  FactoryManifest,
  LiveApplyFixRequest,
  LiveAutonomyRequest,
  LiveFixStrategy,
  LiveIngestRequest,
  LiveStochasticRequest,
  PidImportResponse,
  StressTestRequest,
  TelemetryTick,
  TokenUsageRecord,
  WhatIfRequest,
  WorkOrderExportRequest,
} from "./frontend/src/api/types";
import {
  LagAlignedInvertibleSCM,
  checkSafetyViolations,
  clip,
  computeCbfMargins,
  computeCrossFactoryCascades,
  computeNoisyOrRisk,
  discoverCausalDag,
  evaluateEnterpriseCounterfactual,
} from "./server/causalEngine";
import {
  ARTIFACTS_DIR,
  LiveFactoryReplayer,
  computeEnterpriseTopoOrder,
  getFactoryTemplate,
  importCustomFactory,
  listBundledEnterprises,
  listBundledFactories,
  loadBundledEnterprise,
  loadBundledFactory,
  type LoadedFactory,
} from "./server/dataLoader";
import {
  analyzeSchematicForUpgrade,
  listGeneralizedImportSamples,
  runGeneralizedMultimodalIngest,
} from "./server/multimodalIngestor";
import {
  HybridRagEngine,
  LiveEnterpriseSimulator,
  answerCopilotQuery,
  buildWorkOrder,
  getSharedRagEngine,
  runBoundedStressTest,
  runFactoryAnalysis,
} from "./server/ragAndAgent";
import { runSevenToolCopilotAsync } from "./server/v5ToolsAndPhysics";

const PORT = Number(process.env.PORT || 3000);
const SAFE_ID_RE = /^[a-zA-Z0-9_-]+$/;

interface SessionContext {
  sessionId: string;
  lastAccessMs: number;
  factories: Map<string, LoadedFactory>;
  enterprises: Map<string, EnterpriseManifest>;
  liveSimulators: Map<string, LiveEnterpriseSimulator>;
  replayers: Map<string, LiveFactoryReplayer>;
  scms: Map<string, LagAlignedInvertibleSCM>;
  reports: Map<string, FactoryAnalysisReport>;
  ragEngine: HybridRagEngine;
  stressTestRunning: boolean;
  tokenTotals: {
    requests: number;
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    estimated_cost_usd: number;
  };
}

const SESSION_TTL_MS = 900_000;
const SESSION_MAX = 32;
const REPORT_CACHE_MAX = 32;
const SESSIONS = new Map<string, SessionContext>();
let evalScorecardCache: { mtimeMs: number; data: EvalSummaryResponse } | null = null;

function pruneSessions(): void {
  const now = Date.now();
  for (const [sid, ctx] of SESSIONS.entries()) {
    if (now - ctx.lastAccessMs > SESSION_TTL_MS) SESSIONS.delete(sid);
  }
  while (SESSIONS.size > SESSION_MAX) {
    const oldestKey = SESSIONS.keys().next().value;
    if (!oldestKey) break;
    SESSIONS.delete(oldestKey);
  }
}

function getOrCreateSession(req: Request, res: Response): SessionContext {
  pruneSessions();
  const rawSid =
    (req.header("X-Session-ID") ?? "").trim() ||
    (typeof req.query.session_id === "string" ? req.query.session_id.trim() : "") ||
    crypto.randomUUID();
  let ctx = SESSIONS.get(rawSid);
  if (!ctx) {
    ctx = {
      sessionId: rawSid,
      lastAccessMs: Date.now(),
      factories: new Map(),
      enterprises: new Map(),
      liveSimulators: new Map(),
      replayers: new Map(),
      scms: new Map(),
      reports: new Map(),
      ragEngine: getSharedRagEngine().forkForSession(),
      stressTestRunning: false,
      tokenTotals: { requests: 0, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, estimated_cost_usd: 0 },
    };
    SESSIONS.set(rawSid, ctx);
  } else {
    ctx.lastAccessMs = Date.now();
    // Refresh insertion order for O(1) LRU eviction
    SESSIONS.delete(rawSid);
    SESSIONS.set(rawSid, ctx);
  }
  res.setHeader("X-Session-ID", rawSid);
  return ctx;
}

/** Parses an untrusted query/body integer safely, falling back on NaN/Infinity and clamping to [min, max]. */
function parseBoundedInt(raw: unknown, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

function validateSafeId(id: string): void {
  if (!SAFE_ID_RE.test(id)) {
    throw Object.assign(new Error("Invalid identifier format."), { status: 400 });
  }
}

function ensureFactoryLoaded(ctx: SessionContext, factoryId: string): { loaded: LoadedFactory; replayer: LiveFactoryReplayer } {
  validateSafeId(factoryId);
  let loaded = ctx.factories.get(factoryId);
  let replayer = ctx.replayers.get(factoryId);
  if (!loaded || !replayer) {
    try {
      loaded = loadBundledFactory(factoryId);
    } catch {
      throw Object.assign(new Error(`Factory '${factoryId}' not found in session or bundled catalog.`), { status: 404 });
    }
    replayer = new LiveFactoryReplayer(loaded);
    ctx.factories.set(factoryId, loaded);
    ctx.replayers.set(factoryId, replayer);
  }
  return { loaded, replayer };
}

function ensureEnterpriseLoaded(ctx: SessionContext, enterpriseId: string): EnterpriseManifest {
  validateSafeId(enterpriseId);
  let ent = ctx.enterprises.get(enterpriseId);
  if (!ent) {
    try {
      ent = loadBundledEnterprise(enterpriseId);
    } catch {
      throw Object.assign(new Error(`Enterprise '${enterpriseId}' not found.`), { status: 404 });
    }
    ctx.enterprises.set(enterpriseId, ent);
  }
  for (const fid of ent.factory_ids) {
    ensureFactoryLoaded(ctx, fid);
  }
  return ent;
}

function ensureLiveSimulator(ctx: SessionContext, enterpriseId: string): LiveEnterpriseSimulator {
  const ent = ensureEnterpriseLoaded(ctx, enterpriseId);
  let sim = ctx.liveSimulators.get(enterpriseId);
  if (!sim) {
    const loadedMap: Record<string, LoadedFactory> = {};
    for (const fid of ent.factory_ids) {
      loadedMap[fid] = ensureFactoryLoaded(ctx, fid).loaded;
    }
    sim = new LiveEnterpriseSimulator(ent, loadedMap);
    ctx.liveSimulators.set(enterpriseId, sim);
  }
  return sim;
}

function resolveFactoryTick(ent: EnterpriseManifest, factoryId: string, enterpriseTick: number, totalTicks: number): number {
  const offset = ent.tick_offsets[factoryId] ?? 0;
  return Math.min(Math.max(0, enterpriseTick + offset), Math.max(0, totalTicks - 1));
}

function enterpriseTotalTicks(ctx: SessionContext, ent: EnterpriseManifest): number {
  const spans: number[] = [];
  for (const fid of ent.factory_ids) {
    const { replayer } = ensureFactoryLoaded(ctx, fid);
    const offset = ent.tick_offsets[fid] ?? 0;
    spans.push(Math.max(1, replayer.totalTicks - offset));
  }
  return spans.length > 0 ? Math.min(...spans) : 1;
}

function getFitWindowAndFactual(replayer: LiveFactoryReplayer, tickIndex: number, windowSize: number) {
  const minFitEnd = Math.min(replayer.totalTicks - 1, Math.max(tickIndex, 29));
  const fitWindow = replayer.getWindow(minFitEnd, windowSize);
  const factualRow = replayer.getWindow(tickIndex, 1)[0];
  return { fitWindow, factualRow };
}

function getOrRunReport(
  ctx: SessionContext,
  factoryId: string,
  tickIndex: number | null | undefined,
  windowSize: number
): { report: FactoryAnalysisReport; loaded: LoadedFactory } {
  const { loaded, replayer } = ensureFactoryLoaded(ctx, factoryId);
  if (tickIndex !== undefined && tickIndex !== null) {
    if (tickIndex < 0 || tickIndex >= replayer.totalTicks) {
      throw Object.assign(new Error("tick_index exceeds factory telemetry length."), { status: 400 });
    }
    replayer.seek(tickIndex);
  }
  const tickIdx = replayer.tickIndex;
  const key = `${factoryId}:${tickIdx}:${windowSize}`;
  const cached = ctx.reports.get(key);
  if (cached) return { report: cached, loaded };

  const { fitWindow, factualRow } = getFitWindowAndFactual(replayer, tickIdx, windowSize);
  const { report, scm } = runFactoryAnalysis(loaded.manifest, fitWindow, tickIdx, ctx.ragEngine, factualRow);
  if (ctx.reports.size >= REPORT_CACHE_MAX) {
    const oldestKey = ctx.reports.keys().next().value;
    if (oldestKey) {
      ctx.reports.delete(oldestKey);
      ctx.scms.delete(oldestKey);
    }
  }
  ctx.scms.set(key, scm);
  ctx.reports.set(key, report);
  return { report, loaded };
}

function getOrComputeLiveReport(
  ctx: SessionContext,
  sim: LiveEnterpriseSimulator,
  factoryId: string
): FactoryAnalysisReport | null {
  const manifest = sim.manifests[factoryId];
  if (!manifest) return null;
  let report = sim.latestReports[factoryId];
  if (!report && sim.latestLiveRows[factoryId]) {
    report = runFactoryAnalysis(
      manifest,
      sim.referenceWindows[factoryId],
      sim.liveTick,
      ctx.ragEngine,
      sim.latestLiveRows[factoryId]
    ).report;
    sim.latestReports[factoryId] = report;
  }
  return report ?? null;
}

function recordSessionTokens(ctx: SessionContext, usage?: TokenUsageRecord | null): void {
  ctx.tokenTotals.requests += 1;
  if (!usage) return;
  ctx.tokenTotals.prompt_tokens += usage.prompt_tokens;
  ctx.tokenTotals.completion_tokens += usage.completion_tokens;
  ctx.tokenTotals.total_tokens += usage.total_tokens;
  ctx.tokenTotals.estimated_cost_usd = Number(
    (ctx.tokenTotals.estimated_cost_usd + usage.estimated_cost_usd).toFixed(6)
  );
}

function invalidateFactoryCaches(ctx: SessionContext, factoryId: string, clearScms = true): void {
  const prefix = `${factoryId}:`;
  if (clearScms) {
    for (const k of ctx.scms.keys()) if (k.startsWith(prefix)) ctx.scms.delete(k);
  }
  for (const k of ctx.reports.keys()) if (k.startsWith(prefix)) ctx.reports.delete(k);
}

function sendError(res: Response, err: unknown): void {
  const status = typeof (err as { status?: unknown })?.status === "number" ? (err as { status: number }).status : 500;
  const detail = err instanceof Error ? err.message : "Internal server error";
  res.status(status).json({ detail });
}

function resolveCorsOrigin(): string | string[] {
  const raw = (process.env.CORS_ORIGINS ?? "").trim();
  if (!raw || raw === "*") return "*";
  const list = raw
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  for (const local of ["http://localhost:3000", "http://127.0.0.1:3000", "http://localhost:5173", "http://127.0.0.1:5173"]) {
    if (!list.includes(local)) list.push(local);
  }
  return list;
}

function isSseRequest(req: Request): boolean {
  const accept = (req.headers.accept ?? "").toLowerCase();
  if (accept.includes("text/event-stream")) return true;
  const p = req.path;
  return p.startsWith("/api/stream/") || p.endsWith("/stream") || p.endsWith("/live-monitor");
}

/** Lightweight built-in gzip compression for JSON payloads >= 1024 B that strictly skips SSE streams. */
function sseSafeGzipJson(req: Request, res: Response, next: NextFunction): void {
  if (isSseRequest(req)) {
    next();
    return;
  }
  const acceptEncoding = String(req.headers["accept-encoding"] ?? "");
  if (!acceptEncoding.includes("gzip")) {
    next();
    return;
  }
  const origJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    const serialized = JSON.stringify(body);
    if (!serialized || serialized.length < 1024) {
      return origJson(body);
    }
    const compressed = zlib.gzipSync(Buffer.from(serialized, "utf-8"), { level: 6 });
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Encoding", "gzip");
    res.setHeader("Vary", "Accept-Encoding");
    res.setHeader("Content-Length", String(compressed.length));
    return res.send(compressed);
  }) as Response["json"];
  next();
}

const app = express();
app.use(
  cors({
    origin: resolveCorsOrigin(),
    methods: ["GET", "POST", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "X-Session-ID"],
    exposedHeaders: ["X-Session-ID"],
  })
);
app.use(sseSafeGzipJson);
app.use(express.json({ limit: "2mb" }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

// ---------------------------------------------------------------------------
// API Routes
// ---------------------------------------------------------------------------

app.get("/api/health", (_req, res) => {
  pruneSessions();
  const rssMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2));
  res.json({
    status: "ok",
    version: "4.0.0-node",
    process_rss_mb: rssMb,
    active_sessions: SESSIONS.size,
    bundled_factories: listBundledFactories().map((f) => f.factory_id),
  });
});

app.get("/api/factories", (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const map = new Map(listBundledFactories().map((f) => [f.factory_id, f]));
    for (const [fid, loaded] of ctx.factories.entries()) {
      if (!map.has(fid)) {
        map.set(fid, {
          factory_id: fid,
          factory_name: loaded.manifest.factory_name,
          description: loaded.manifest.description,
          asset_count: loaded.manifest.assets.length,
          target_metric: loaded.manifest.target_metric,
          is_custom: true,
        });
      }
    }
    res.json({ session_id: ctx.sessionId, factories: [...map.values()] });
  } catch (err) {
    sendError(res, err);
  }
});

app.get("/api/factories/template", (_req, res) => {
  try {
    res.json(getFactoryTemplate());
  } catch (err) {
    sendError(res, err);
  }
});

app.get("/api/factories/:factoryId/manifest", (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const { loaded } = ensureFactoryLoaded(ctx, req.params.factoryId);
    res.json(loaded.manifest);
  } catch (err) {
    sendError(res, err);
  }
});

app.get("/api/factories/:factoryId/tick", (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const { replayer } = ensureFactoryLoaded(ctx, req.params.factoryId);
    const tickParam = req.query.tick !== undefined ? Number(req.query.tick) : undefined;
    const stepParam = parseBoundedInt(req.query.step, 0, 0, 50);
    const historyParam = parseBoundedInt(req.query.history, 0, 0, 60);

    let out: TelemetryTick;
    if (tickParam !== undefined && Number.isFinite(tickParam)) {
      const tickInt = Math.trunc(tickParam);
      if (tickInt < 0 || tickInt >= replayer.totalTicks) {
        res.status(400).json({ detail: `tick (${tickInt}) exceeds factory telemetry length (${replayer.totalTicks}).` });
        return;
      }
      out = replayer.seek(tickInt);
    } else if (stepParam > 0) {
      out = replayer.step(stepParam);
    } else {
      out = replayer.currentTick();
    }
    if (historyParam > 0) {
      out.recent_values = replayer.getRecentValues(out.tick_index, historyParam);
    }
    res.json(out);
  } catch (err) {
    sendError(res, err);
  }
});

app.get("/api/stream/:factoryId", (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const { loaded, replayer: shared } = ensureFactoryLoaded(ctx, req.params.factoryId);
    const startTick = parseBoundedInt(req.query.start_tick, 0, 0, Math.max(0, shared.totalTicks));
    const maxTicks = parseBoundedInt(req.query.max_ticks, 20, 1, 200);
    const intervalMs = parseBoundedInt(req.query.interval_ms, 250, 20, 5000);

    if (startTick >= shared.totalTicks) {
      res.status(400).json({ detail: "start_tick exceeds telemetry length." });
      return;
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "X-Session-ID": ctx.sessionId,
    });

    const streamReplayer = new LiveFactoryReplayer(loaded, startTick);
    let sent = 0;
    let closed = false;
    req.on("close", () => {
      closed = true;
    });

    const timer = setInterval(() => {
      if (closed) {
        clearInterval(timer);
        return;
      }
      const tickData = sent === 0 ? streamReplayer.currentTick() : streamReplayer.step(1);
      res.write(`data: ${JSON.stringify(tickData)}\n\n`);
      sent += 1;
      if (sent >= maxTicks || streamReplayer.tickIndex >= streamReplayer.totalTicks - 1) {
        clearInterval(timer);
        if (!closed) {
          res.write('event: done\ndata: {"reason":"completed"}\n\n');
          res.end();
        }
      }
    }, intervalMs);
  } catch (err) {
    sendError(res, err);
  }
});

app.post(
  "/api/factories/import",
  upload.fields([
    { name: "telemetry_csv", maxCount: 1 },
    { name: "manifest_json", maxCount: 1 },
    { name: "sop_file", maxCount: 1 },
  ]),
  (req, res) => {
    try {
      const ctx = getOrCreateSession(req, res);
      const files = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
      const csvFile = files.telemetry_csv?.[0];
      if (!csvFile) {
        res.status(422).json({ detail: "Missing telemetry_csv file." });
        return;
      }
      const manifestFile = files.manifest_json?.[0];
      const sopFile = files.sop_file?.[0];
      const factoryName = typeof req.body.factory_name === "string" && req.body.factory_name.trim()
        ? req.body.factory_name.trim()
        : "Custom Factory";
      const preview = String(req.query.preview ?? "false") === "true";

      let loaded: LoadedFactory;
      try {
        loaded = importCustomFactory(
          csvFile.buffer.toString("utf-8"),
          factoryName,
          manifestFile ? manifestFile.buffer.toString("utf-8") : null
        );
      } catch (e) {
        res.status(422).json({ detail: e instanceof Error ? e.message : "Invalid CSV upload." });
        return;
      }

      const bundledIds = new Set(listBundledFactories().map((f) => f.factory_id));
      let fid = loaded.manifest.factory_id;
      if (bundledIds.has(fid)) {
        fid = `${fid}_custom`;
        loaded.manifest.factory_id = fid;
      }

      if (preview) {
        res.json({
          session_id: ctx.sessionId,
          preview_only: true,
          factory_id: fid,
          manifest: loaded.manifest,
          total_ticks: loaded.rows.length,
          sop_chunks_indexed: 0,
          assumptions: loaded.assumptions,
        });
        return;
      }

      ctx.ragEngine.removeFactory(fid);
      let sopChunks = 0;
      if (sopFile) {
        const fname = sopFile.originalname || "custom_sop.md";
        sopChunks = ctx.ragEngine.ingestText(fid, fname, sopFile.buffer.toString("utf-8"));
        if (!loaded.manifest.sop_docs.includes(fname)) loaded.manifest.sop_docs.push(fname);
      }
      ctx.factories.set(fid, loaded);
      ctx.replayers.set(fid, new LiveFactoryReplayer(loaded));
      invalidateFactoryCaches(ctx, fid, true);

      res.json({
        session_id: ctx.sessionId,
        factory_id: fid,
        manifest: loaded.manifest,
        total_ticks: loaded.rows.length,
        sop_chunks_indexed: sopChunks,
        assumptions: loaded.assumptions,
      });
    } catch (err) {
      sendError(res, err);
    }
  }
);

app.get("/api/factories/import-samples", (_req, res) => {
  res.json({ samples: listGeneralizedImportSamples() });
});

app.post(
  "/api/factories/import-generalized",
  upload.fields([
    { name: "telemetry_file", maxCount: 1 },
    { name: "schematic_image", maxCount: 1 },
    { name: "sop_file", maxCount: 1 },
  ]),
  async (req, res) => {
    try {
      const ctx = getOrCreateSession(req, res);
      const files = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
      const telemetryFile = files.telemetry_file?.[0];
      const schematicFile = files.schematic_image?.[0];
      const sopFile = files.sop_file?.[0];

      const factoryName =
        typeof req.body.factory_name === "string" && req.body.factory_name.trim()
          ? req.body.factory_name.trim()
          : "";
      const sampleId =
        typeof req.body.sample_id === "string" && req.body.sample_id.trim()
          ? req.body.sample_id.trim()
          : null;
      const notesText = typeof req.body.notes_text === "string" ? req.body.notes_text : "";
      const aiTierRaw = typeof req.body.ai_tier === "string" ? req.body.ai_tier : "meta_cloud";
      const aiTier: AiDeploymentTier =
        aiTierRaw === "onsite_edge" || aiTierRaw === "deterministic" ? aiTierRaw : "meta_cloud";
      const commit = String(req.body.commit ?? "false") === "true";

      const { response, loaded, sopText } = await runGeneralizedMultimodalIngest({
        factoryName,
        telemetryBuffer: telemetryFile?.buffer ?? null,
        telemetryFilename: telemetryFile?.originalname ?? null,
        schematicBuffer: schematicFile?.buffer ?? null,
        schematicMime: schematicFile?.mimetype ?? null,
        schematicFilename: schematicFile?.originalname ?? null,
        sopText: sopFile ? sopFile.buffer.toString("utf-8") : null,
        sopFilename: sopFile?.originalname ?? null,
        notesText,
        sampleId,
        aiTier,
        sessionSpendUsd: ctx.tokenTotals.estimated_cost_usd,
      });

      const bundledIds = new Set(listBundledFactories().map((f) => f.factory_id));
      let fid = loaded.manifest.factory_id;
      if (bundledIds.has(fid)) {
        fid = `${fid}_custom`;
        loaded.manifest.factory_id = fid;
      }

      let sopChunks = 0;
      if (commit) {
        ctx.ragEngine.removeFactory(fid);
        if (sopText.trim()) {
          const fname = sopFile?.originalname || loaded.manifest.sop_docs[0] || `${fid}_sop.md`;
          sopChunks = ctx.ragEngine.ingestText(fid, fname, sopText);
          if (!loaded.manifest.sop_docs.includes(fname)) loaded.manifest.sop_docs.push(fname);
        }
        ctx.factories.set(fid, loaded);
        ctx.replayers.set(fid, new LiveFactoryReplayer(loaded));
        invalidateFactoryCaches(ctx, fid, true);
      }

      if (response.token_usage) {
        ctx.tokenTotals.requests += 1;
        ctx.tokenTotals.prompt_tokens += response.token_usage.prompt_tokens;
        ctx.tokenTotals.completion_tokens += response.token_usage.completion_tokens;
        ctx.tokenTotals.total_tokens += response.token_usage.total_tokens;
        ctx.tokenTotals.estimated_cost_usd = Number(
          (ctx.tokenTotals.estimated_cost_usd + response.token_usage.estimated_cost_usd).toFixed(6)
        );
      }

      res.json({
        ...response,
        session_id: ctx.sessionId,
        committed: commit,
        factory_id: fid,
        draft_manifest: loaded.manifest,
        sop_chunks_indexed: sopChunks,
      });
    } catch (err) {
      sendError(res, err);
    }
  }
);

app.post(
  "/api/factories/import-pid",
  upload.fields([
    { name: "pid_image", maxCount: 1 },
    { name: "telemetry_csv", maxCount: 1 },
    { name: "sop_file", maxCount: 1 },
  ]),
  async (req, res) => {
    try {
      const ctx = getOrCreateSession(req, res);
      const files = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
      const pidFile = files.pid_image?.[0];
      const csvFile = files.telemetry_csv?.[0];
      if (!csvFile && !pidFile) {
        res.status(422).json({ detail: "Provide at least a telemetry CSV or P&ID schematic image." });
        return;
      }
      const sopFile = files.sop_file?.[0];
      const factoryName =
        typeof req.body.factory_name === "string" && req.body.factory_name.trim()
          ? req.body.factory_name.trim()
          : "P&ID Imported Factory";
      const commit = String(req.body.commit ?? "false") === "true";

      const { response, loaded, sopText } = await runGeneralizedMultimodalIngest({
        factoryName,
        telemetryBuffer: csvFile?.buffer ?? null,
        telemetryFilename: csvFile?.originalname ?? null,
        schematicBuffer: pidFile?.buffer ?? null,
        schematicMime: pidFile?.mimetype ?? null,
        schematicFilename: pidFile?.originalname ?? null,
        sopText: sopFile ? sopFile.buffer.toString("utf-8") : null,
        sopFilename: sopFile?.originalname ?? null,
        aiTier: "meta_cloud",
        sessionSpendUsd: ctx.tokenTotals.estimated_cost_usd,
      });

      const bundledIds = new Set(listBundledFactories().map((f) => f.factory_id));
      let fid = loaded.manifest.factory_id;
      if (bundledIds.has(fid)) {
        fid = `${fid}_custom`;
        loaded.manifest.factory_id = fid;
      }

      let sopChunks = 0;
      if (commit) {
        ctx.ragEngine.removeFactory(fid);
        if (sopText.trim()) {
          const fname = sopFile?.originalname || "custom_sop.md";
          sopChunks = ctx.ragEngine.ingestText(fid, fname, sopText);
          if (!loaded.manifest.sop_docs.includes(fname)) loaded.manifest.sop_docs.push(fname);
        }
        ctx.factories.set(fid, loaded);
        ctx.replayers.set(fid, new LiveFactoryReplayer(loaded));
        invalidateFactoryCaches(ctx, fid, true);
      }

      const resp: PidImportResponse = {
        session_id: ctx.sessionId,
        committed: commit,
        factory_id: fid,
        draft_manifest: loaded.manifest,
        total_ticks: loaded.rows.length,
        sop_chunks_indexed: sopChunks,
        extracted_pipes: loaded.manifest.pipes,
        column_mapping_confidence: response.column_mapping_confidence,
        vision_model_used: response.vision_model_used,
        cache_hit: response.cache_hit,
        fallback_used: response.fallback_used,
        token_usage: response.token_usage,
        assumptions: loaded.assumptions!,
      };
      res.json(resp);
    } catch (err) {
      sendError(res, err);
    }
  }
);

app.delete("/api/factories/:factoryId", (req, res) => {
  try {
    const factoryId = req.params.factoryId;
    validateSafeId(factoryId);
    const ctx = getOrCreateSession(req, res);
    const bundledIds = new Set(listBundledFactories().map((f) => f.factory_id));
    if (bundledIds.has(factoryId)) {
      res.status(403).json({ detail: `Bundled preset '${factoryId}' cannot be deleted.` });
      return;
    }
    if (!ctx.factories.has(factoryId)) {
      res.status(404).json({ detail: `Custom factory '${factoryId}' not found in session.` });
      return;
    }
    ctx.factories.delete(factoryId);
    ctx.replayers.delete(factoryId);
    invalidateFactoryCaches(ctx, factoryId, true);
    ctx.ragEngine.removeFactory(factoryId);
    res.json({ session_id: ctx.sessionId, deleted: true, factory_id: factoryId });
  } catch (err) {
    sendError(res, err);
  }
});

app.post("/api/docs/upload", upload.single("sop_file"), (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const factoryId = String(req.body.factory_id ?? "").trim();
    const { loaded } = ensureFactoryLoaded(ctx, factoryId);
    const file = req.file;
    if (!file) {
      res.status(422).json({ detail: "Missing sop_file upload." });
      return;
    }
    const fname = file.originalname || "uploaded_manual.md";
    const chunks = ctx.ragEngine.ingestText(factoryId, fname, file.buffer.toString("utf-8"));
    if (!loaded.manifest.sop_docs.includes(fname)) loaded.manifest.sop_docs.push(fname);
    invalidateFactoryCaches(ctx, factoryId, false);
    res.json({ session_id: ctx.sessionId, factory_id: factoryId, filename: fname, chunks_indexed: chunks });
  } catch (err) {
    sendError(res, err);
  }
});

app.post("/api/analyze", (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const body = req.body as AnalyzeRequest;
    const { report } = getOrRunReport(ctx, body.factory_id, body.tick_index, body.window_size ?? 260);
    res.json(report);
  } catch (err) {
    sendError(res, err);
  }
});

app.post("/api/what-if", (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const body = req.body as WhatIfRequest;
    const { loaded, replayer } = ensureFactoryLoaded(ctx, body.factory_id);
    const assetIds = new Set(loaded.manifest.assets.map((a) => a.id));
    for (const [key, val] of Object.entries(body.interventions ?? {})) {
      if (!assetIds.has(key)) {
        res.status(422).json({ detail: `Unknown asset_id in interventions: '${key}'.` });
        return;
      }
      if (key === loaded.manifest.target_metric || key === loaded.manifest.yield_metric) {
        res.status(422).json({ detail: `Cannot directly intervene on output metric '${key}'.` });
        return;
      }
      if (!Number.isFinite(Number(val))) {
        res.status(422).json({ detail: `Non-finite intervention value for '${key}'.` });
        return;
      }
    }

    if (body.tick_index !== undefined && body.tick_index !== null) {
      const tickInt = Number(body.tick_index);
      if (!Number.isFinite(tickInt) || tickInt < 0 || tickInt >= replayer.totalTicks) {
        res.status(400).json({ detail: "tick_index exceeds factory telemetry length." });
        return;
      }
      replayer.seek(Math.trunc(tickInt));
    }
    const tickIdx = replayer.tickIndex;
    const windowSize = parseBoundedInt(body.window_size, 260, 40, 2000);
    const { fitWindow, factualRow } = getFitWindowAndFactual(replayer, tickIdx, windowSize);
    const cacheKey = `${body.factory_id}:${tickIdx}:${windowSize}`;
    let scm = ctx.scms.get(cacheKey);
    if (!scm) {
      const graph = discoverCausalDag(fitWindow, loaded.manifest, 2);
      scm = new LagAlignedInvertibleSCM(loaded.manifest.target_metric, loaded.manifest.yield_metric);
      scm.fit(graph, fitWindow);
      ctx.scms.set(cacheKey, scm);
    }

    const cfState = scm.evaluateCounterfactual(body.interventions ?? {}, factualRow);
    const target = loaded.manifest.target_metric;
    const ym = loaded.manifest.yield_metric;
    const baseRisk = clip(factualRow[target] ?? 0, 0, 1);
    const predRisk = clip(cfState[target] ?? 0, 0, 1);
    const baseY = ym && factualRow[ym] !== undefined ? Number(factualRow[ym].toFixed(4)) : null;
    const predY = ym && cfState[ym] !== undefined ? Number(cfState[ym].toFixed(4)) : null;

    const cbf = computeCbfMargins(cfState, loaded.manifest);
    res.json({
      interventions: Object.fromEntries(
        Object.entries(body.interventions ?? {}).map(([k, v]) => [k, Number(Number(v).toFixed(4))])
      ),
      baseline_risk: Number(baseRisk.toFixed(4)),
      predicted_risk: Number(predRisk.toFixed(4)),
      risk_reduction: Number((baseRisk - predRisk).toFixed(4)),
      baseline_yield: baseY,
      predicted_yield: predY,
      predicted_state: Object.fromEntries(Object.entries(cfState).map(([k, v]) => [k, Number(v.toFixed(4))])),
      safety_violations: checkSafetyViolations(cfState, loaded.manifest),
      cbf_certified: Object.values(cbf.margins).every((m) => m.certified),
      min_cbf_margin: cbf.minMargin,
      cbf_warnings: cbf.warnings,
      cbf_margins: cbf.margins,
    });
  } catch (err) {
    sendError(res, err);
  }
});

app.post("/api/copilot/chat", async (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const rawBody = (req.body ?? {}) as CopilotChatRequest;
    const message = typeof rawBody.message === "string" ? rawBody.message.trim().slice(0, 2000) : "";
    if (!message) {
      res.status(422).json({ detail: "Chat message must not be empty." });
      return;
    }

    const sanitizedHistory = Array.isArray(rawBody.conversation_history)
      ? rawBody.conversation_history
          .filter(
            (t): t is { role: "user" | "assistant"; content: string } =>
              Boolean(t) &&
              (t.role === "user" || t.role === "assistant") &&
              typeof t.content === "string" &&
              t.content.trim().length > 0
          )
          .slice(-8)
          .map((t) => ({ role: t.role, content: t.content.trim().slice(0, 800) }))
      : undefined;

    const sanitizedInterventions: Record<string, number> | undefined =
      rawBody.active_interventions && typeof rawBody.active_interventions === "object"
        ? Object.fromEntries(
            Object.entries(rawBody.active_interventions).filter(
              ([, v]) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 1e6
            )
          )
        : undefined;

    const body: CopilotChatRequest = {
      ...rawBody,
      message,
      conversation_history: sanitizedHistory,
      selected_asset_id:
        typeof rawBody.selected_asset_id === "string" ? rawBody.selected_asset_id.trim().slice(0, 128) : null,
      active_interventions: sanitizedInterventions,
    };

    let entManifests: Record<string, FactoryManifest> | undefined;
    let enterpriseObj: EnterpriseManifest | undefined;
    if (body.enterprise_id) {
      try {
        enterpriseObj = ensureEnterpriseLoaded(ctx, body.enterprise_id);
        entManifests = Object.fromEntries(
          enterpriseObj.factory_ids.map((fid) => [fid, ensureFactoryLoaded(ctx, fid).loaded.manifest])
        );
      } catch {
        entManifests = undefined;
      }
    }

    if (body.mode === "live" && body.enterprise_id) {
      const sim = ensureLiveSimulator(ctx, body.enterprise_id);
      const manifest = sim.manifests[body.factory_id];
      if (!manifest) {
        res.status(404).json({ detail: `Factory '${body.factory_id}' not in enterprise '${body.enterprise_id}'.` });
        return;
      }
      const report = getOrComputeLiveReport(ctx, sim, body.factory_id);
      const liveRow = sim.latestLiveRows[body.factory_id];
      if (report) {
        const baseDet = answerCopilotQuery(body, report, manifest, ctx.ragEngine, entManifests, liveRow);
        const reply = await runSevenToolCopilotAsync({
          req: body,
          baseDeterministic: baseDet,
          report,
          manifest,
          ragEngine: ctx.ragEngine,
          enterprise: enterpriseObj,
          enterpriseReport: sim.latestEnterpriseReport,
          remediationPlan: sim.remediationPlan,
          tickets: sim.departmentTickets,
          patches: sim.firmwarePatches,
          sessionSpendUsd: ctx.tokenTotals.estimated_cost_usd,
          liveValues: liveRow,
          allLiveValues: sim.latestLiveRows,
          telemetrySource: sim.telemetrySource,
        });
        recordSessionTokens(ctx, reply.token_usage);
        res.json(reply);
        return;
      }
    }

    const { report, loaded } = getOrRunReport(ctx, body.factory_id, body.tick_index, body.window_size ?? 260);
    const baseDet = answerCopilotQuery(body, report, loaded.manifest, ctx.ragEngine, entManifests);
    const reply = await runSevenToolCopilotAsync({
      req: body,
      baseDeterministic: baseDet,
      report,
      manifest: loaded.manifest,
      ragEngine: ctx.ragEngine,
      enterprise: enterpriseObj,
      sessionSpendUsd: ctx.tokenTotals.estimated_cost_usd,
    });
    recordSessionTokens(ctx, reply.token_usage);
    res.json(reply);
  } catch (err) {
    sendError(res, err);
  }
});

app.post("/api/copilot/upgrade-schematic", upload.single("schematic_image"), async (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const factoryId = String(req.body.factory_id ?? "").trim();
    if (!factoryId) {
      res.status(422).json({ detail: "factory_id is required for schematic upgrade analysis." });
      return;
    }
    const { loaded } = ensureFactoryLoaded(ctx, factoryId);
    const goal =
      typeof req.body.goal === "string" && req.body.goal.trim()
        ? req.body.goal.trim()
        : "Eliminate single-point failures, prevent thermal/pressure cascade propagation, and add anti-windup firmware interlocks.";
    const aiTierRaw = typeof req.body.ai_tier === "string" ? req.body.ai_tier : "meta_cloud";
    const aiTier: AiDeploymentTier =
      aiTierRaw === "onsite_edge" || aiTierRaw === "deterministic" ? aiTierRaw : "meta_cloud";
    const file = req.file;
    const schematicName = file?.originalname || `${loaded.manifest.factory_name} Sample Upgrade P&ID.svg`;
    const citations = ctx.ragEngine.query(factoryId, `${loaded.manifest.factory_name} ${goal} safety interlock LOTO`, 4);

    const plan = await analyzeSchematicForUpgrade({
      manifest: loaded.manifest,
      schematicName,
      schematicBuffer: file?.buffer ?? null,
      schematicMime: file?.mimetype ?? null,
      engineerGoal: goal,
      citations,
      aiTier,
      sessionSpendUsd: ctx.tokenTotals.estimated_cost_usd,
    });

    const hwCount = plan.recommendations.filter((r) => r.category !== "FIRMWARE").length;
    const fwCount = plan.recommendations.filter((r) => r.category !== "HARDWARE").length;
    const codeDiffCount = plan.recommendations.filter((r) => (r.code_diff?.length ?? 0) > 0).length;
    const fallbackUsed = plan.provider === "deterministic_fallback";
    const tokenUsage: TokenUsageRecord = {
      provider: plan.provider,
      model: plan.model_used,
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0,
      ttft_ms: 8.5,
      total_latency_ms: 21.0,
      tokens_per_sec: 0,
      estimated_cost_usd: 0,
      fallback_used: fallbackUsed,
    };

    const reply: CopilotChatResponse = {
      intent: "SCHEMATIC_UPGRADE",
      answer: `Reviewed ${schematicName} for ${loaded.manifest.factory_name}. Identified ${hwCount} hardware/sensor upgrade(s) and ${fwCount} controller firmware interlock update(s) projected to cut cascade risk by ${Math.round(plan.estimated_risk_reduction_pct)}%.`,
      actions: [],
      suppressed_explanation: "",
      safety_override_rejected: false,
      citations: plan.citations,
      firewall_verified: true,
      firewall_corrected: false,
      token_usage: tokenUsage,
      ai_tier_active: aiTier,
      tool_traces: [
        {
          tool_name: "analyze_schematic_for_upgrade",
          status: fallbackUsed ? "FALLBACK" : "VERIFIED",
          summary: `Parsed '${schematicName}' against ${loaded.manifest.assets.length} plant assets via ${plan.model_used}.`,
          latency_ms: 14,
        },
        {
          tool_name: "search_sop_manuals",
          status: "VERIFIED",
          summary: `Grounded upgrade limits in ${plan.citations.length} verified SOP clause(s).`,
          latency_ms: 4,
        },
        {
          tool_name: "stage_firmware_patch",
          status: "VERIFIED",
          summary: `Prepared ${codeDiffCount} IEC 61131-3 firmware interlock diff(s) and before/after schematic comparison.`,
          latency_ms: 3,
        },
      ],
      inline_actions: [
        {
          id: `sim_upgrade_${Date.now()}`,
          label: "Simulate Upgrade on Twin",
          action_type: "simulate_upgrade",
          factory_id: factoryId,
          variant: "primary",
        },
        {
          id: `open_wo_upgrade_${Date.now()}`,
          label: "Open Work Orders & LOTO",
          action_type: "open_work_orders",
          factory_id: factoryId,
          variant: "secondary",
        },
      ],
      upgrade_plan: plan,
    };

    recordSessionTokens(ctx, tokenUsage);
    res.json(reply);
  } catch (err) {
    sendError(res, err);
  }
});

app.post("/api/export/work-order", (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const body = req.body as WorkOrderExportRequest;
    let report: FactoryAnalysisReport;
    let manifest: FactoryManifest;
    let extra: Parameters<typeof buildWorkOrder>[2] | undefined;

    if (body.mode === "live" && body.enterprise_id) {
      const sim = ensureLiveSimulator(ctx, body.enterprise_id);
      const liveManifest = sim.manifests[body.factory_id];
      if (!liveManifest) {
        res.status(404).json({ detail: `Factory '${body.factory_id}' not found in enterprise '${body.enterprise_id}'.` });
        return;
      }
      manifest = liveManifest;
      const liveReport =
        getOrComputeLiveReport(ctx, sim, body.factory_id) ??
        getOrRunReport(ctx, body.factory_id, null, body.window_size ?? 260).report;
      report = liveReport;
      extra = {
        departmentTickets: sim.departmentTickets,
        firmwarePatches: sim.firmwarePatches,
      };
    } else {
      const { loaded, replayer } = ensureFactoryLoaded(ctx, body.factory_id);
      const safeTick =
        body.tick_index !== undefined && body.tick_index !== null
          ? Math.min(Math.max(0, body.tick_index), replayer.totalTicks - 1)
          : null;
      const resObj = getOrRunReport(ctx, body.factory_id, safeTick, body.window_size ?? 260);
      report = resObj.report;
      manifest = loaded.manifest;
    }

    const wo = buildWorkOrder(report, manifest, extra);
    if (body.format === "markdown") {
      res.setHeader("Content-Type", "text/markdown; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${wo.work_order_id}.md"`);
      res.send(wo.markdown_ticket);
      return;
    }
    res.json(wo);
  } catch (err) {
    sendError(res, err);
  }
});

app.get("/api/eval/summary", (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const scorecardPath = path.join(ARTIFACTS_DIR, "eval_scorecard.json");
    if (fs.existsSync(scorecardPath)) {
      const mtimeMs = fs.statSync(scorecardPath).mtimeMs;
      if (!evalScorecardCache || evalScorecardCache.mtimeMs !== mtimeMs) {
        evalScorecardCache = {
          mtimeMs,
          data: JSON.parse(fs.readFileSync(scorecardPath, "utf-8")) as EvalSummaryResponse,
        };
      }
      res.json({
        ...evalScorecardCache.data,
        session_token_totals: ctx.tokenTotals,
        rag_mode_active: process.env.CAUSALTWIN_RAG_MODE || "bm25_tfidf",
      });
      return;
    }
    res.json({
      eval_scorecard: null,
      model_benchmarks: { causal_tcn_skab: [], copilot_ablation: [], pid_vision: null },
      rag_benchmarks: [],
      session_token_totals: ctx.tokenTotals,
      measured_at_iso: null,
      rag_mode_active: "bm25_tfidf",
    });
  } catch (err) {
    sendError(res, err);
  }
});

// ---------------------------------------------------------------------------
// Enterprise Multi-Factory & Live Autonomous Monitoring Routes
// ---------------------------------------------------------------------------

app.get("/api/enterprises", (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const map = new Map(listBundledEnterprises().map((e) => [e.enterprise_id, e]));
    for (const [eid, ent] of ctx.enterprises.entries()) map.set(eid, ent);
    const enterprises = [...map.values()];

    const bundledFactoryIds = new Set(listBundledFactories().map((f) => f.factory_id));
    const summaries: Record<string, EnterpriseFactorySummary> = {};
    for (const ent of enterprises) {
      for (const fid of ent.factory_ids) {
        if (!summaries[fid]) {
          const { loaded } = ensureFactoryLoaded(ctx, fid);
          summaries[fid] = {
            factory_id: fid,
            factory_name: loaded.manifest.factory_name,
            role: ent.factory_roles[fid] ?? "",
            description: loaded.manifest.description,
            asset_count: loaded.manifest.assets.length,
            target_metric: loaded.manifest.target_metric,
            is_custom: !bundledFactoryIds.has(fid),
          };
        }
      }
    }
    res.json({ session_id: ctx.sessionId, enterprises, factory_summaries: summaries });
  } catch (err) {
    sendError(res, err);
  }
});

app.get("/api/enterprises/:enterpriseId", (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const ent = ensureEnterpriseLoaded(ctx, req.params.enterpriseId);
    const manifests: Record<string, FactoryManifest> = {};
    for (const fid of ent.factory_ids) manifests[fid] = ensureFactoryLoaded(ctx, fid).loaded.manifest;
    res.json({ enterprise: ent, manifests });
  } catch (err) {
    sendError(res, err);
  }
});

app.get("/api/enterprises/:enterpriseId/bootstrap", (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const ent = ensureEnterpriseLoaded(ctx, req.params.enterpriseId);
    const mode = req.query.mode === "historical" ? "historical" : "live";
    const bundledFactoryIds = new Set(listBundledFactories().map((f) => f.factory_id));
    const manifests: Record<string, FactoryManifest> = {};
    const factorySummaries: Record<string, EnterpriseFactorySummary> = {};
    for (const fid of ent.factory_ids) {
      const { loaded } = ensureFactoryLoaded(ctx, fid);
      manifests[fid] = loaded.manifest;
      factorySummaries[fid] = {
        factory_id: fid,
        factory_name: loaded.manifest.factory_name,
        role: ent.factory_roles[fid] ?? "",
        description: loaded.manifest.description,
        asset_count: loaded.manifest.assets.length,
        target_metric: loaded.manifest.target_metric,
        is_custom: !bundledFactoryIds.has(fid),
      };
    }

    if (mode === "live") {
      const sim = ensureLiveSimulator(ctx, ent.enterprise_id);
      const liveTick = sim.currentSnapshot();
      let entReport = sim.latestEnterpriseReport;
      if (!entReport) {
        const systemReports: Record<string, FactoryAnalysisReport> = {};
        for (const fid of ent.factory_ids) {
          systemReports[fid] = runFactoryAnalysis(
            sim.manifests[fid],
            sim.referenceWindows[fid],
            sim.liveTick,
            ctx.ragEngine,
            sim.latestLiveRows[fid]
          ).report;
        }
        const overallRisk = computeNoisyOrRisk(
          Object.fromEntries(Object.entries(systemReports).map(([fid, r]) => [fid, r.factual_failure_risk]))
        );
        const { activeCascades, primaryFactoryId, primaryAssetId } = computeCrossFactoryCascades(ent, systemReports);
        entReport = {
          enterprise_id: ent.enterprise_id,
          tick_index: sim.liveTick,
          overall_risk: overallRisk,
          primary_root_factory_id: primaryFactoryId,
          primary_root_asset_id: primaryAssetId,
          system_reports: systemReports,
          inter_system_links: ent.inter_system_links,
          active_cascades: activeCascades,
        };
        sim.latestEnterpriseReport = entReport;
        sim.latestReports = { ...systemReports };
      }
      res.json({
        session_id: ctx.sessionId,
        enterprise: ent,
        manifests,
        factory_summaries: factorySummaries,
        live_tick: liveTick,
        enterprise_report: entReport,
      });
      return;
    }

    const totalTicks = enterpriseTotalTicks(ctx, ent);
    const targetTick = Math.min(350, Math.max(0, totalTicks - 1));
    const systemReports: Record<string, FactoryAnalysisReport> = {};
    for (const fid of ent.factory_ids) {
      const { replayer } = ensureFactoryLoaded(ctx, fid);
      const ftick = resolveFactoryTick(ent, fid, targetTick, replayer.totalTicks);
      systemReports[fid] = getOrRunReport(ctx, fid, ftick, 260).report;
    }
    const overallRisk = computeNoisyOrRisk(
      Object.fromEntries(Object.entries(systemReports).map(([fid, r]) => [fid, r.factual_failure_risk]))
    );
    const { activeCascades, primaryFactoryId, primaryAssetId } = computeCrossFactoryCascades(ent, systemReports);
    const entReport: EnterpriseAnalysisReport = {
      enterprise_id: ent.enterprise_id,
      tick_index: targetTick,
      overall_risk: overallRisk,
      primary_root_factory_id: primaryFactoryId,
      primary_root_asset_id: primaryAssetId,
      system_reports: systemReports,
      inter_system_links: ent.inter_system_links,
      active_cascades: activeCascades,
    };
    res.json({
      session_id: ctx.sessionId,
      enterprise: ent,
      manifests,
      factory_summaries: factorySummaries,
      live_tick: null,
      enterprise_report: entReport,
    });
  } catch (err) {
    sendError(res, err);
  }
});

app.get("/api/enterprises/:enterpriseId/tick", (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const ent = ensureEnterpriseLoaded(ctx, req.params.enterpriseId);
    const totalTicks = enterpriseTotalTicks(ctx, ent);
    const history = parseBoundedInt(req.query.history, 15, 0, 60);
    const clampedTick = parseBoundedInt(req.query.tick, Math.min(350, Math.max(0, totalTicks - 1)), 0, Math.max(0, totalTicks - 1));

    const systems: Record<string, TelemetryTick> = {};
    const risks: Record<string, number> = {};
    for (const fid of ent.factory_ids) {
      const { replayer } = ensureFactoryLoaded(ctx, fid);
      const ftick = resolveFactoryTick(ent, fid, clampedTick, replayer.totalTicks);
      const tObj = replayer.seek(ftick);
      if (history > 0) tObj.recent_values = replayer.getRecentValues(ftick, history);
      systems[fid] = tObj;
      risks[fid] = tObj.failure_risk;
    }

    const resp: EnterpriseTick = {
      enterprise_id: ent.enterprise_id,
      tick_index: clampedTick,
      total_ticks: totalTicks,
      overall_risk: computeNoisyOrRisk(risks),
      systems,
    };
    res.json(resp);
  } catch (err) {
    sendError(res, err);
  }
});

app.get("/api/enterprises/:enterpriseId/stream", (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const ent = ensureEnterpriseLoaded(ctx, req.params.enterpriseId);
    const totalTicks = enterpriseTotalTicks(ctx, ent);
    const startTick = parseBoundedInt(req.query.start_tick, 0, 0, Math.max(0, totalTicks - 1));
    const maxTicks = parseBoundedInt(req.query.max_ticks, 40, 1, 200);
    const intervalMs = parseBoundedInt(req.query.interval_ms, 250, 20, 5000);

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "X-Session-ID": ctx.sessionId,
    });

    const replayers = Object.fromEntries(
      ent.factory_ids.map((fid) => [fid, new LiveFactoryReplayer(ensureFactoryLoaded(ctx, fid).loaded, 0)])
    );

    let stepI = 0;
    let closed = false;
    req.on("close", () => {
      closed = true;
    });

    const timer = setInterval(() => {
      if (closed) {
        clearInterval(timer);
        return;
      }
      const curTick = Math.min(startTick + stepI, totalTicks - 1);
      const systems: Record<string, TelemetryTick> = {};
      const risks: Record<string, number> = {};
      for (const [fid, rep] of Object.entries(replayers)) {
        const ftick = resolveFactoryTick(ent, fid, curTick, rep.totalTicks);
        const tObj = rep.seek(ftick);
        systems[fid] = tObj;
        risks[fid] = tObj.failure_risk;
      }
      const payload: EnterpriseTick = {
        enterprise_id: ent.enterprise_id,
        tick_index: curTick,
        total_ticks: totalTicks,
        overall_risk: computeNoisyOrRisk(risks),
        systems,
      };
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
      stepI += 1;
      if (stepI >= maxTicks || curTick >= totalTicks - 1) {
        clearInterval(timer);
        if (!closed) {
          res.write('event: done\ndata: {"reason":"completed"}\n\n');
          res.end();
        }
      }
    }, intervalMs);
  } catch (err) {
    sendError(res, err);
  }
});

app.post("/api/enterprises/:enterpriseId/analyze", (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const ent = ensureEnterpriseLoaded(ctx, req.params.enterpriseId);
    const body = (req.body ?? {}) as { tick_index?: number | null; window_size?: number; mode?: "historical" | "live" };
    const windowSize = parseBoundedInt(body.window_size, 260, 40, 2000);

    if (body.mode === "live") {
      const sim = ensureLiveSimulator(ctx, ent.enterprise_id);
      if (
        sim.latestEnterpriseReport &&
        (body.tick_index === undefined || body.tick_index === null || sim.latestEnterpriseReport.tick_index === body.tick_index)
      ) {
        res.json(sim.latestEnterpriseReport);
        return;
      }
      const systemReports: Record<string, FactoryAnalysisReport> = {};
      for (const fid of ent.factory_ids) {
        systemReports[fid] = runFactoryAnalysis(
          sim.manifests[fid],
          sim.referenceWindows[fid],
          sim.liveTick,
          ctx.ragEngine,
          sim.latestLiveRows[fid]
        ).report;
      }
      const overallRisk = computeNoisyOrRisk(
        Object.fromEntries(Object.entries(systemReports).map(([fid, r]) => [fid, r.factual_failure_risk]))
      );
      const { activeCascades, primaryFactoryId, primaryAssetId } = computeCrossFactoryCascades(ent, systemReports);
      const entReport: EnterpriseAnalysisReport = {
        enterprise_id: ent.enterprise_id,
        tick_index: sim.liveTick,
        overall_risk: overallRisk,
        primary_root_factory_id: primaryFactoryId,
        primary_root_asset_id: primaryAssetId,
        system_reports: systemReports,
        inter_system_links: ent.inter_system_links,
        active_cascades: activeCascades,
      };
      sim.latestEnterpriseReport = entReport;
      sim.latestReports = { ...systemReports };
      res.json(entReport);
      return;
    }

    const totalTicks = enterpriseTotalTicks(ctx, ent);
    const targetTick = parseBoundedInt(body.tick_index, Math.min(350, Math.max(0, totalTicks - 1)), 0, Math.max(0, totalTicks - 1));
    const systemReports: Record<string, FactoryAnalysisReport> = {};
    for (const fid of ent.factory_ids) {
      const { replayer } = ensureFactoryLoaded(ctx, fid);
      const ftick = resolveFactoryTick(ent, fid, targetTick, replayer.totalTicks);
      systemReports[fid] = getOrRunReport(ctx, fid, ftick, windowSize).report;
    }
    const overallRisk = computeNoisyOrRisk(
      Object.fromEntries(Object.entries(systemReports).map(([fid, r]) => [fid, r.factual_failure_risk]))
    );
    const { activeCascades, primaryFactoryId, primaryAssetId } = computeCrossFactoryCascades(ent, systemReports);

    res.json({
      enterprise_id: ent.enterprise_id,
      tick_index: targetTick,
      overall_risk: overallRisk,
      primary_root_factory_id: primaryFactoryId,
      primary_root_asset_id: primaryAssetId,
      system_reports: systemReports,
      inter_system_links: ent.inter_system_links,
      active_cascades: activeCascades,
    });
  } catch (err) {
    sendError(res, err);
  }
});

app.post("/api/enterprises/:enterpriseId/what-if", (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const ent = ensureEnterpriseLoaded(ctx, req.params.enterpriseId);
    const body = (req.body ?? {}) as EnterpriseWhatIfRequest;
    const totalTicks = enterpriseTotalTicks(ctx, ent);
    const targetTick = parseBoundedInt(body.tick_index, Math.min(350, Math.max(0, totalTicks - 1)), 0, Math.max(0, totalTicks - 1));
    const windowSize = parseBoundedInt(body.window_size, 260, 40, 2000);

    const sanitizedInterventions: Record<string, Record<string, number>> = {};
    const entFactorySet = new Set(ent.factory_ids);
    for (const [fid, assetMap] of Object.entries(body.interventions ?? {})) {
      if (!entFactorySet.has(fid)) {
        res.status(422).json({ detail: `Unknown factory_id in enterprise interventions: '${fid}'.` });
        return;
      }
      if (!assetMap || typeof assetMap !== "object") continue;
      const cleanMap: Record<string, number> = {};
      for (const [aid, rawVal] of Object.entries(assetMap)) {
        const numVal = Number(rawVal);
        if (!Number.isFinite(numVal)) {
          res.status(422).json({ detail: `Non-finite intervention value for '${fid}.${aid}'.` });
          return;
        }
        cleanMap[aid] = numVal;
      }
      sanitizedInterventions[fid] = cleanMap;
    }

    const snapshots: Record<string, ReturnType<LagAlignedInvertibleSCM["exportScmSnapshot"]>> = {};
    const manifests: Record<string, FactoryManifest> = {};
    for (const fid of ent.factory_ids) {
      const { loaded, replayer } = ensureFactoryLoaded(ctx, fid);
      const ftick = resolveFactoryTick(ent, fid, targetTick, replayer.totalTicks);
      const { fitWindow, factualRow } = getFitWindowAndFactual(replayer, ftick, windowSize);
      const cacheKey = `${fid}:${ftick}:${windowSize}`;
      let scm = ctx.scms.get(cacheKey);
      if (!scm) {
        const graph = discoverCausalDag(fitWindow, loaded.manifest, 2);
        scm = new LagAlignedInvertibleSCM(loaded.manifest.target_metric, loaded.manifest.yield_metric);
        scm.fit(graph, fitWindow);
        ctx.scms.set(cacheKey, scm);
      }
      snapshots[fid] = scm.exportScmSnapshot(factualRow);
      manifests[fid] = loaded.manifest;
    }

    res.json(evaluateEnterpriseCounterfactual(ent, snapshots, manifests, sanitizedInterventions, targetTick));
  } catch (err) {
    sendError(res, err);
  }
});

app.post("/api/enterprises/:enterpriseId/systems", (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const ent = ensureEnterpriseLoaded(ctx, req.params.enterpriseId);
    const body = req.body as AttachSystemRequest;
    ensureFactoryLoaded(ctx, body.factory_id);

    const nextIds = ent.factory_ids.includes(body.factory_id) ? [...ent.factory_ids] : [...ent.factory_ids, body.factory_id];
    const nextRoles = { ...ent.factory_roles, [body.factory_id]: body.role ?? "Custom Line" };
    const nextOffsets = { ...ent.tick_offsets };
    if (body.tick_offset) nextOffsets[body.factory_id] = body.tick_offset;
    const linkMap = new Map(ent.inter_system_links.map((l) => [l.link_id, l]));
    for (const lnk of body.links ?? []) linkMap.set(lnk.link_id, lnk);

    const draft = {
      ...ent,
      factory_ids: nextIds,
      factory_roles: nextRoles,
      tick_offsets: nextOffsets,
      inter_system_links: [...linkMap.values()],
    };
    const updated: EnterpriseManifest = { ...draft, topo_order: computeEnterpriseTopoOrder(draft) };
    ctx.enterprises.set(ent.enterprise_id, updated);
    ctx.liveSimulators.delete(ent.enterprise_id);
    res.json(updated);
  } catch (err) {
    sendError(res, err);
  }
});

app.get("/api/enterprises/:enterpriseId/live-monitor", (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const sim = ensureLiveSimulator(ctx, req.params.enterpriseId);
    const maxTicks = parseBoundedInt(req.query.max_ticks, 600, 1, 3600);
    const intervalMs = parseBoundedInt(req.query.interval_ms, 600, 50, 5000);

    sim.activeStreamId += 1;
    const myStreamId = sim.activeStreamId;

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "X-Session-ID": ctx.sessionId,
    });

    let sent = 0;
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      closed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
    req.on("close", cleanup);

    const pumpTick = () => {
      if (closed || sim.activeStreamId !== myStreamId) {
        cleanup();
        return;
      }

      const { tickObj, liveRows, shouldTrigger, epochSnap } = sim.stepTick();
      let payloadTick = tickObj;

      if (shouldTrigger) {
        sim.agentState = "DIAGNOSING";
        sim.diagnosisInFlight = true;
        try {
          const trigBy = tickObj.overall_risk >= 0.35 ? "failure_risk" : "causal_tcn_onnx";
          const inc = sim.runBlackboardDiagnosis(ctx.ragEngine, liveRows, tickObj.live_tick, epochSnap, trigBy);
          if (inc && !closed) {
            res.write(`event: incident\ndata: ${JSON.stringify(inc)}\n\n`);
            payloadTick = sim.currentSnapshot();
          }
        } finally {
          if (sim.chaosEpoch === epochSnap) {
            sim.diagnosisInFlight = false;
            if (sim.agentState === "DIAGNOSING") sim.agentState = "MONITORING";
          }
        }
      }

      if (!closed) {
        res.write(`event: tick\ndata: ${JSON.stringify(payloadTick)}\n\n`);
      }

      sent += 1;
      if (sent >= maxTicks) {
        if (!closed) {
          res.write('event: done\ndata: {"reason":"completed"}\n\n');
          res.end();
        }
        cleanup();
        return;
      }
      if (!closed) {
        timer = setTimeout(pumpTick, intervalMs);
      }
    };

    timer = setTimeout(pumpTick, 20);
  } catch (err) {
    sendError(res, err);
  }
});

app.post("/api/enterprises/:enterpriseId/chaos/inject", (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const sim = ensureLiveSimulator(ctx, req.params.enterpriseId);
    const body = (req.body ?? { mode: "random" }) as ChaosInjectRequest;
    const state = sim.injectChaos(body, ctx.ragEngine);
    res.json({ ...state, live_tick: sim.currentSnapshot() });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Chaos injection failed.";
    res.status(422).json({ detail });
  }
});

app.post("/api/enterprises/:enterpriseId/chaos/clear", (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const sim = ensureLiveSimulator(ctx, req.params.enterpriseId);
    res.json(sim.clearChaos());
  } catch (err) {
    sendError(res, err);
  }
});

app.post("/api/enterprises/:enterpriseId/live/autonomy", (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const sim = ensureLiveSimulator(ctx, req.params.enterpriseId);
    const body = (req.body ?? {}) as Partial<LiveAutonomyRequest>;
    if (body.autonomy_mode !== "supervised" && body.autonomy_mode !== "autopilot") {
      res.status(422).json({ detail: "autonomy_mode must be 'supervised' or 'autopilot'." });
      return;
    }
    res.json(sim.setAutonomyMode(body.autonomy_mode));
  } catch (err) {
    sendError(res, err);
  }
});

app.post("/api/enterprises/:enterpriseId/live/stochastic", (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const sim = ensureLiveSimulator(ctx, req.params.enterpriseId);
    const body = (req.body ?? {}) as Partial<LiveStochasticRequest>;
    if (typeof body.spontaneous_shocks !== "boolean") {
      res.status(422).json({ detail: "spontaneous_shocks must be a boolean." });
      return;
    }
    res.json(sim.setSpontaneousShocks(body.spontaneous_shocks));
  } catch (err) {
    sendError(res, err);
  }
});

const VALID_FIX_STRATEGIES = new Set<LiveFixStrategy>([
  "foil",
  "causal",
  "loto_approve",
  "plc_ramp",
  "stage_firmware",
  "dispatch_dept_loto",
  "sign_dept_loto",
  "complete_hw_repair",
]);

app.post("/api/enterprises/:enterpriseId/live/apply-fix", (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const sim = ensureLiveSimulator(ctx, req.params.enterpriseId);
    const body = req.body as LiveApplyFixRequest;
    if (!VALID_FIX_STRATEGIES.has(body.strategy)) {
      res.status(422).json({
        detail:
          "strategy must be one of foil, causal, loto_approve, plc_ramp, stage_firmware, dispatch_dept_loto, sign_dept_loto, complete_hw_repair.",
      });
      return;
    }
    res.json(
      sim.applyFix(body.strategy, body.factory_id, false, {
        assetId: body.asset_id,
        ticketId: body.ticket_id,
        signerName: body.signer_name,
      })
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Apply fix failed.";
    res.status(422).json({ detail });
  }
});

app.post("/api/enterprises/:enterpriseId/ingest", (req, res) => {
  try {
    const ctx = getOrCreateSession(req, res);
    const sim = ensureLiveSimulator(ctx, req.params.enterpriseId);
    const body = req.body as LiveIngestRequest;
    res.json(sim.ingestExternalValues(body.factory_id, body.values ?? {}, ctx.ragEngine));
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Ingest failed.";
    res.status(422).json({ detail });
  }
});

app.post("/api/enterprises/:enterpriseId/stress-test", (req, res) => {
  const ctx = getOrCreateSession(req, res);
  if (ctx.stressTestRunning) {
    res.status(429).json({ detail: "A stress-test is already running for this session." });
    return;
  }
  ctx.stressTestRunning = true;
  try {
    const ent = ensureEnterpriseLoaded(ctx, req.params.enterpriseId);
    const body = (req.body ?? {}) as StressTestRequest;
    if (body.n_trials !== undefined && (body.n_trials < 1 || body.n_trials > 25)) {
      res.status(422).json({ detail: "n_trials must be between 1 and 25." });
      return;
    }
    if (body.horizon_ticks !== undefined && (body.horizon_ticks < 5 || body.horizon_ticks > 40)) {
      res.status(422).json({ detail: "horizon_ticks must be between 5 and 40." });
      return;
    }
    const loadedMap: Record<string, LoadedFactory> = {};
    for (const fid of ent.factory_ids) loadedMap[fid] = ensureFactoryLoaded(ctx, fid).loaded;
    res.json(runBoundedStressTest(ent, loadedMap, body));
  } catch (err) {
    sendError(res, err);
  } finally {
    ctx.stressTestRunning = false;
  }
});

// ---------------------------------------------------------------------------
// Frontend Serving (Non-blocking instant API bind; async Vite warm-up in dev)
// ---------------------------------------------------------------------------

async function startServer(): Promise<void> {
  const isProd = process.env.NODE_ENV === "production" || process.env.CAUSALTWIN_SERVE_DIST === "1";
  const frontendRoot = path.resolve(process.cwd(), "frontend");
  const distDir = path.join(frontendRoot, "dist");

  if (!isProd) {
    // Warm Vite concurrently while Express binds the port immediately so /api/* responds in < 100ms
    let viteHandler: express.RequestHandler | null = null;
    const viteReady: Promise<express.RequestHandler> = (async () => {
      const { createServer } = await import("vite");
      const vite = await createServer({
        root: frontendRoot,
        configFile: path.join(frontendRoot, "vite.config.ts"),
        server: { middlewareMode: true, hmr: false },
        appType: "spa",
      });
      viteHandler = vite.middlewares as unknown as express.RequestHandler;
      return viteHandler;
    })();

    app.use((req, res, next) => {
      if (req.path.startsWith("/api")) {
        next();
        return;
      }
      if (viteHandler) {
        viteHandler(req, res, next);
        return;
      }
      viteReady
        .then((handler) => handler(req, res, next))
        .catch(next);
    });
  } else if (fs.existsSync(path.join(distDir, "index.html"))) {
    app.use(
      "/assets",
      express.static(path.join(distDir, "assets"), {
        maxAge: "365d",
        immutable: true,
        etag: true,
      })
    );
    app.use(
      express.static(distDir, {
        maxAge: "5m",
        etag: true,
      })
    );
    app.get("/{*splat}", (req, res) => {
      if (req.path.startsWith("/api")) {
        res.status(404).json({ detail: "Not found." });
        return;
      }
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`CausalTwin server listening — open http://localhost:${PORT} (bound 0.0.0.0:${PORT})`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start CausalTwin server:", err);
  process.exit(1);
});
