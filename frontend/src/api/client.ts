import type {
  AiDeploymentTier,
  AnalyzeRequest,
  AttachSystemRequest,
  AutonomousIncidentReport,
  ChaosFaultState,
  ChaosInjectRequest,
  CopilotChatRequest,
  CopilotChatResponse,
  CounterfactualResult,
  DeleteFactoryResponse,
  EnterpriseAnalysisReport,
  EnterpriseBootstrapResponse,
  EnterpriseDetailResponse,
  EnterpriseListResponse,
  EnterpriseManifest,
  EnterpriseTick,
  EnterpriseWhatIfRequest,
  EnterpriseWhatIfResult,
  EvalSummaryResponse,
  FactoryAnalysisReport,
  FactoryListResponse,
  FactoryManifest,
  FactoryTemplateResponse,
  GeneralizedImportResponse,
  GeneralizedImportSampleInfo,
  HealthResponse,
  ImportFactoryResponse,
  ImportPreviewResponse,
  LiveApplyFixRequest,
  LiveApplyFixResponse,
  LiveEnterpriseTick,
  LiveIngestRequest,
  PidImportResponse,
  SopUploadResponse,
  StressTestRequest,
  StressTestResponse,
  TelemetryTick,
  WhatIfRequest,
  WorkOrderExportRequest,
  WorkOrderExportResponse,
} from "./types";

const SESSION_KEY = "causaltwin_session_id";
const API_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");

export class ApiError extends Error {
  status: number;
  detail: string;
  guidance: string;

  constructor(status: number, detail: string, guidance: string) {
    super(detail);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
    this.guidance = guidance;
  }
}

function guidanceForStatus(status: number, detail: string): string {
  switch (status) {
    case 400:
      return `Check file format, encoding, or tick bounds (${detail}).`;
    case 403:
      return "Bundled preset factories cannot be deleted.";
    case 404:
      return `Resource or endpoint was not found (${detail}). Confirm the backend server is up to date.`;
    case 413:
      return "Reduce file size (<= 15 MB CSV/SOP, <= 10 MB image) and keep CSVs within 50,000 rows and 64 columns.";
    case 422:
      return `Validation failed: ${detail}. Ensure >= 25 rows, >= 2 numeric columns, and valid asset targets.`;
    case 429:
      return detail.toLowerCase().includes("stress")
        ? "A stress test is currently running for this session. Wait a moment for it to finish before starting another."
        : `Request rate limit or busy state (${detail}). Wait a second and retry.`;
    default:
      if (status >= 500) {
        return "Backend returned a server error. Verify the server logs and retry.";
      }
      return "Check your connection to the Rootline backend and retry.";
  }
}

export function getSessionId(): string {
  let sid = "";
  try {
    sid = sessionStorage.getItem(SESSION_KEY) || "";
    if (!sid) {
      sid =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `ct-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      sessionStorage.setItem(SESSION_KEY, sid);
    }
  } catch {
    sid = sid || `ct-${Date.now()}`;
  }
  return sid;
}

function saveSessionId(sid: string | null) {
  if (!sid) return;
  try {
    sessionStorage.setItem(SESSION_KEY, sid);
  } catch {
    // Ignore storage restrictions
  }
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const sid = getSessionId();
  const headers = new Headers(init.headers);
  headers.set("X-Session-ID", sid);
  if (init.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { ...init, headers });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Network request failed";
    throw new ApiError(0, msg, "Start the FastAPI backend on port 8000 and retry.");
  }

  saveSessionId(res.headers.get("X-Session-ID"));

  if (!res.ok) {
    let detail = res.statusText || `HTTP ${res.status}`;
    try {
      const payload = (await res.json()) as { detail?: unknown };
      if (typeof payload.detail === "string") {
        detail = payload.detail;
      } else if (payload.detail !== undefined) {
        detail = JSON.stringify(payload.detail);
      }
    } catch {
      // keep statusText
    }
    throw new ApiError(res.status, detail, guidanceForStatus(res.status, detail));
  }

  return (await res.json()) as T;
}

export function getHealth(): Promise<HealthResponse> {
  return apiFetch<HealthResponse>("/api/health");
}

export function listFactories(): Promise<FactoryListResponse> {
  return apiFetch<FactoryListResponse>("/api/factories");
}

export function getFactoryTemplate(): Promise<FactoryTemplateResponse> {
  return apiFetch<FactoryTemplateResponse>("/api/factories/template");
}

export function getFactoryManifest(factoryId: string): Promise<FactoryManifest> {
  return apiFetch<FactoryManifest>(`/api/factories/${encodeURIComponent(factoryId)}/manifest`);
}

export function getFactoryTick(
  factoryId: string,
  params: { tick?: number; step?: number; history?: number } = {}
): Promise<TelemetryTick> {
  const qs = new URLSearchParams();
  if (params.tick !== undefined) qs.set("tick", String(params.tick));
  if (params.step !== undefined) qs.set("step", String(params.step));
  if (params.history !== undefined) qs.set("history", String(params.history));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return apiFetch<TelemetryTick>(`/api/factories/${encodeURIComponent(factoryId)}/tick${suffix}`);
}

export interface StreamTicksOptions {
  factoryId: string;
  startTick: number;
  maxTicks?: number;
  intervalMs?: number;
  onTick: (tick: TelemetryTick) => void;
  onDone: () => void;
  onError: (msg: string) => void;
}

export function streamFactoryTicks(opts: StreamTicksOptions): () => void {
  const sid = getSessionId();
  const maxTicks = opts.maxTicks ?? 40;
  const intervalMs = opts.intervalMs ?? 250;
  const qs = new URLSearchParams({
    session_id: sid,
    start_tick: String(opts.startTick),
    max_ticks: String(maxTicks),
    interval_ms: String(intervalMs),
  });
  const url = `${API_BASE}/api/stream/${encodeURIComponent(opts.factoryId)}?${qs.toString()}`;
  const es = new EventSource(url);

  let count = 0;
  let closed = false;

  const stop = () => {
    if (closed) return;
    closed = true;
    es.close();
  };

  es.addEventListener("done", () => {
    stop();
    opts.onDone();
  });

  es.onmessage = (ev: MessageEvent<string>) => {
    if (closed) return;
    try {
      const tick = JSON.parse(ev.data) as TelemetryTick;
      count += 1;
      opts.onTick(tick);
      if (count >= maxTicks || tick.tick_index >= tick.total_ticks - 1) {
        stop();
        opts.onDone();
      }
    } catch {
      stop();
      opts.onError("Malformed telemetry tick from stream.");
    }
  };

  es.onerror = () => {
    if (closed) return;
    stop();
    opts.onError("Live telemetry stream interrupted.");
  };

  return stop;
}

export interface ImportFactoryParams {
  factoryName: string;
  telemetryCsv: File;
  manifestJson?: File | Blob | null;
  sopFile?: File | null;
  preview?: boolean;
}

export function importFactory(
  params: ImportFactoryParams
): Promise<ImportFactoryResponse | ImportPreviewResponse> {
  const form = new FormData();
  form.append("factory_name", params.factoryName);
  form.append("telemetry_csv", params.telemetryCsv);
  if (params.manifestJson) {
    form.append("manifest_json", params.manifestJson, "factory.json");
  }
  if (params.sopFile) {
    form.append("sop_file", params.sopFile);
  }
  const preview = Boolean(params.preview);
  return apiFetch<ImportFactoryResponse | ImportPreviewResponse>(
    `/api/factories/import?preview=${preview ? "true" : "false"}`,
    { method: "POST", body: form }
  );
}

export function deleteFactory(factoryId: string): Promise<DeleteFactoryResponse> {
  return apiFetch<DeleteFactoryResponse>(`/api/factories/${encodeURIComponent(factoryId)}`, {
    method: "DELETE",
  });
}

export interface ImportPidParams {
  factoryName: string;
  pidImage: File;
  telemetryCsv: File;
  sopFile?: File | null;
  commit?: boolean;
}

export function importPidFactory(params: ImportPidParams): Promise<PidImportResponse> {
  const form = new FormData();
  form.append("factory_name", params.factoryName);
  form.append("pid_image", params.pidImage);
  form.append("telemetry_csv", params.telemetryCsv);
  if (params.sopFile) {
    form.append("sop_file", params.sopFile);
  }
  form.append("commit", params.commit ? "true" : "false");
  return apiFetch<PidImportResponse>("/api/factories/import-pid", {
    method: "POST",
    body: form,
  });
}

export function uploadSopDoc(factoryId: string, sopFile: File): Promise<SopUploadResponse> {
  const form = new FormData();
  form.append("factory_id", factoryId);
  form.append("sop_file", sopFile);
  return apiFetch<SopUploadResponse>("/api/docs/upload", { method: "POST", body: form });
}

export function analyzeFactory(req: AnalyzeRequest): Promise<FactoryAnalysisReport> {
  return apiFetch<FactoryAnalysisReport>("/api/analyze", {
    method: "POST",
    body: JSON.stringify(req),
  });
}

export function simulateWhatIf(req: WhatIfRequest): Promise<CounterfactualResult> {
  return apiFetch<CounterfactualResult>("/api/what-if", {
    method: "POST",
    body: JSON.stringify(req),
  });
}

export function listImportSamples(): Promise<{ samples: GeneralizedImportSampleInfo[] }> {
  return apiFetch<{ samples: GeneralizedImportSampleInfo[] }>("/api/factories/import-samples");
}

export interface GeneralizedImportParams {
  factoryName?: string;
  telemetryFile?: File | null;
  schematicImage?: File | null;
  sopFile?: File | null;
  notesText?: string;
  sampleId?: string | null;
  aiTier?: AiDeploymentTier;
  commit?: boolean;
}

export function importGeneralizedFactory(
  params: GeneralizedImportParams
): Promise<GeneralizedImportResponse> {
  const form = new FormData();
  if (params.factoryName) form.append("factory_name", params.factoryName);
  if (params.telemetryFile) form.append("telemetry_file", params.telemetryFile);
  if (params.schematicImage) form.append("schematic_image", params.schematicImage);
  if (params.sopFile) form.append("sop_file", params.sopFile);
  if (params.notesText) form.append("notes_text", params.notesText);
  if (params.sampleId) form.append("sample_id", params.sampleId);
  if (params.aiTier) form.append("ai_tier", params.aiTier);
  form.append("commit", params.commit ? "true" : "false");
  return apiFetch<GeneralizedImportResponse>("/api/factories/import-generalized", {
    method: "POST",
    body: form,
  });
}

export function analyzeSchematicUpgrade(params: {
  factoryId: string;
  goal?: string;
  schematicImage?: File | null;
  aiTier?: AiDeploymentTier;
}): Promise<CopilotChatResponse> {
  const form = new FormData();
  form.append("factory_id", params.factoryId);
  if (params.goal) form.append("goal", params.goal);
  if (params.schematicImage) form.append("schematic_image", params.schematicImage);
  if (params.aiTier) form.append("ai_tier", params.aiTier);
  return apiFetch<CopilotChatResponse>("/api/copilot/upgrade-schematic", {
    method: "POST",
    body: form,
  });
}

export function sendCopilotChat(req: CopilotChatRequest): Promise<CopilotChatResponse> {
  return apiFetch<CopilotChatResponse>("/api/copilot/chat", {
    method: "POST",
    body: JSON.stringify(req),
  });
}

export function exportWorkOrder(req: WorkOrderExportRequest): Promise<WorkOrderExportResponse> {
  return apiFetch<WorkOrderExportResponse>("/api/export/work-order", {
    method: "POST",
    body: JSON.stringify({ ...req, format: req.format ?? "json" }),
  });
}

export function getEvalSummary(): Promise<EvalSummaryResponse> {
  return apiFetch<EvalSummaryResponse>("/api/eval/summary");
}

export function listEnterprises(): Promise<EnterpriseListResponse> {
  return apiFetch<EnterpriseListResponse>("/api/enterprises");
}

export function getEnterprise(enterpriseId: string): Promise<EnterpriseDetailResponse> {
  return apiFetch<EnterpriseDetailResponse>(`/api/enterprises/${encodeURIComponent(enterpriseId)}`);
}

export function bootstrapEnterprise(
  enterpriseId: string,
  mode: "live" | "historical" = "live"
): Promise<EnterpriseBootstrapResponse> {
  const qs = new URLSearchParams({ mode });
  return apiFetch<EnterpriseBootstrapResponse>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/bootstrap?${qs.toString()}`
  );
}

export function getEnterpriseTick(
  enterpriseId: string,
  params: { tick?: number; history?: number } = {}
): Promise<EnterpriseTick> {
  const qs = new URLSearchParams();
  if (params.tick !== undefined) qs.set("tick", String(params.tick));
  if (params.history !== undefined) qs.set("history", String(params.history));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return apiFetch<EnterpriseTick>(`/api/enterprises/${encodeURIComponent(enterpriseId)}/tick${suffix}`);
}

export interface StreamEnterpriseTicksOptions {
  enterpriseId: string;
  startTick: number;
  maxTicks?: number;
  intervalMs?: number;
  onTick: (tick: EnterpriseTick) => void;
  onDone: () => void;
  onError: (msg: string) => void;
}

export function streamEnterpriseTicks(opts: StreamEnterpriseTicksOptions): () => void {
  const sid = getSessionId();
  const maxTicks = opts.maxTicks ?? 40;
  const intervalMs = opts.intervalMs ?? 250;
  const qs = new URLSearchParams({
    session_id: sid,
    start_tick: String(opts.startTick),
    max_ticks: String(maxTicks),
    interval_ms: String(intervalMs),
  });
  const url = `${API_BASE}/api/enterprises/${encodeURIComponent(opts.enterpriseId)}/stream?${qs.toString()}`;
  const es = new EventSource(url);

  let count = 0;
  let closed = false;

  const stop = () => {
    if (closed) return;
    closed = true;
    es.close();
  };

  es.addEventListener("done", () => {
    stop();
    opts.onDone();
  });

  es.onmessage = (ev: MessageEvent<string>) => {
    if (closed) return;
    try {
      const tick = JSON.parse(ev.data) as EnterpriseTick;
      count += 1;
      opts.onTick(tick);
      if (count >= maxTicks || tick.tick_index >= tick.total_ticks - 1) {
        stop();
        opts.onDone();
      }
    } catch {
      stop();
      opts.onError("Malformed enterprise telemetry tick from stream.");
    }
  };

  es.onerror = () => {
    if (closed) return;
    stop();
    opts.onError("Enterprise live telemetry stream interrupted.");
  };

  return stop;
}

export function analyzeEnterprise(
  enterpriseId: string,
  req: { tick_index?: number | null; window_size?: number; mode?: "historical" | "live" } = {}
): Promise<EnterpriseAnalysisReport> {
  return apiFetch<EnterpriseAnalysisReport>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/analyze`,
    {
      method: "POST",
      body: JSON.stringify(req),
    }
  );
}

export function simulateEnterpriseWhatIf(
  enterpriseId: string,
  req: EnterpriseWhatIfRequest
): Promise<EnterpriseWhatIfResult> {
  return apiFetch<EnterpriseWhatIfResult>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/what-if`,
    {
      method: "POST",
      body: JSON.stringify(req),
    }
  );
}

export function attachSystemToEnterprise(
  enterpriseId: string,
  req: AttachSystemRequest
): Promise<EnterpriseManifest> {
  return apiFetch<EnterpriseManifest>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/systems`,
    {
      method: "POST",
      body: JSON.stringify(req),
    }
  );
}

export interface StreamLiveMonitorOptions {
  enterpriseId: string;
  maxTicks?: number;
  intervalMs?: number;
  onTick: (tick: LiveEnterpriseTick) => void;
  onIncident: (incident: AutonomousIncidentReport) => void;
  onDone: () => void;
  onError: (msg: string) => void;
}

export function streamLiveEnterpriseMonitor(opts: StreamLiveMonitorOptions): () => void {
  const sid = getSessionId();
  const maxTicks = opts.maxTicks ?? 600;
  const intervalMs = opts.intervalMs ?? 600;
  const qs = new URLSearchParams({
    session_id: sid,
    max_ticks: String(maxTicks),
    interval_ms: String(intervalMs),
  });
  const url = `${API_BASE}/api/enterprises/${encodeURIComponent(opts.enterpriseId)}/live-monitor?${qs.toString()}`;

  const MAX_RETRIES = 4;
  let retryCount = 0;
  let closed = false;
  let activeEs: EventSource | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const stop = () => {
    if (closed) return;
    closed = true;
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (activeEs) {
      activeEs.close();
      activeEs = null;
    }
  };

  const connect = () => {
    if (closed) return;
    const es = new EventSource(url);
    activeEs = es;

    es.addEventListener("done", () => {
      es.close();
      if (activeEs === es) activeEs = null;
      if (!closed) {
        // Seamlessly auto-renew the live SSE stream so live monitoring never stalls silently
        retryTimer = setTimeout(() => {
          retryTimer = null;
          connect();
        }, 200);
      }
    });

    es.addEventListener("tick", (ev: Event) => {
      if (closed) return;
      try {
        const msgEv = ev as MessageEvent<string>;
        const tick = JSON.parse(msgEv.data) as LiveEnterpriseTick;
        retryCount = 0;
        opts.onTick(tick);
      } catch {
        stop();
        opts.onError("Malformed live monitor tick payload.");
      }
    });

    es.addEventListener("incident", (ev: Event) => {
      if (closed) return;
      try {
        const msgEv = ev as MessageEvent<string>;
        const inc = JSON.parse(msgEv.data) as AutonomousIncidentReport;
        opts.onIncident(inc);
      } catch {
        // ignore malformed secondary incident frame
      }
    });

    es.onerror = () => {
      if (closed) return;
      es.close();
      if (activeEs === es) activeEs = null;
      if (retryCount < MAX_RETRIES) {
        const delayMs = 600 * Math.pow(2, retryCount);
        retryCount += 1;
        retryTimer = setTimeout(() => {
          retryTimer = null;
          connect();
        }, delayMs);
      } else {
        stop();
        opts.onError("Live autonomous monitor disconnected.");
      }
    };
  };

  connect();
  return stop;
}

export function injectEnterpriseChaos(
  enterpriseId: string,
  req: ChaosInjectRequest = { mode: "random" }
): Promise<ChaosFaultState & { live_tick?: LiveEnterpriseTick }> {
  return apiFetch<ChaosFaultState & { live_tick?: LiveEnterpriseTick }>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/chaos/inject`,
    {
      method: "POST",
      body: JSON.stringify(req),
    }
  );
}

export function clearEnterpriseChaos(enterpriseId: string): Promise<LiveEnterpriseTick> {
  return apiFetch<LiveEnterpriseTick>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/chaos/clear`,
    { method: "POST" }
  );
}

export function applyLiveEnterpriseFix(
  enterpriseId: string,
  req: LiveApplyFixRequest
): Promise<LiveApplyFixResponse> {
  return apiFetch<LiveApplyFixResponse>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/live/apply-fix`,
    {
      method: "POST",
      body: JSON.stringify(req),
    }
  );
}

export function ingestLiveSensorPush(
  enterpriseId: string,
  req: LiveIngestRequest
): Promise<LiveEnterpriseTick> {
  return apiFetch<LiveEnterpriseTick>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/ingest`,
    {
      method: "POST",
      body: JSON.stringify(req),
    }
  );
}

export function setEnterpriseAutonomy(
  enterpriseId: string,
  mode: "supervised" | "autopilot"
): Promise<LiveEnterpriseTick> {
  return apiFetch<LiveEnterpriseTick>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/live/autonomy`,
    {
      method: "POST",
      body: JSON.stringify({ autonomy_mode: mode }),
    }
  );
}

export function setEnterpriseStochastic(
  enterpriseId: string,
  enabled: boolean
): Promise<LiveEnterpriseTick> {
  return apiFetch<LiveEnterpriseTick>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/live/stochastic`,
    {
      method: "POST",
      body: JSON.stringify({ spontaneous_shocks: enabled }),
    }
  );
}

export function runEnterpriseStressTest(
  enterpriseId: string,
  req: StressTestRequest = { n_trials: 10, horizon_ticks: 20 },
  signal?: AbortSignal
): Promise<StressTestResponse> {
  return apiFetch<StressTestResponse>(
    `/api/enterprises/${encodeURIComponent(enterpriseId)}/stress-test`,
    {
      method: "POST",
      body: JSON.stringify(req),
      signal,
    }
  );
}
