# Rootline — CausalTwin (`SNH-AI-01`) FastAPI & Client Mirror Reference

Base URL (local development): `http://127.0.0.1:8000`
Interactive Swagger UI: `http://127.0.0.1:8000/docs`

> **API Contract Status:** All `M0–M4`, `M4B/M5B`, Enterprise (`v3.2`), and Live Autonomous (`v3.3`) endpoints below are live in `backend/main.py` and mirrored in `frontend/src/api/types.ts` and `frontend/src/api/client.ts`.
> **Frontend Proxy Rule:** During local development, `frontend/vite.config.ts` proxies `/api/*` to `http://127.0.0.1:8000` (with optional `VITE_API_BASE_URL` override, default `""` so same-origin `/api/...` works identically under Vite dev, `vite preview`, and single-container serving without CORS issues).

---

## 1. Session Isolation Header (`X-Session-ID`), SSE Framing & CORS

Every stateful endpoint isolates factories, replay ticks, fitted SCM caches, token meters, and uploaded SOP chunks per browser tab via `X-Session-ID` (`TTLCache`, max 32 sessions, 15-minute idle TTL):
- **Standard REST calls:** Client sends `X-Session-ID: <uuid>` (generated once in `sessionStorage` on page load). If omitted, the server generates a new UUID and echoes `X-Session-ID` in the response headers.
- **`EventSource` (`GET /api/stream/{factory_id}`):** Because native browser `EventSource` cannot attach custom HTTP headers, **always pass `?session_id=<uuid>`** alongside `start_tick`, `max_ticks`, and `interval_ms`. Resolution priority on `/api/stream/{factory_id}` (`[M4B.1]`): `X-Session-ID` header → `session_id` query param → generate new UUID.
- **SSE Frame & Termination Contract:**
  - Server emits standard unnamed `message` frames: `data: <TelemetryTick JSON>\n\n` (parsed via `EventSource.onmessage`).
  - Once `max_ticks` or `total_ticks - 1` is reached, `[M4B.1]` emits a terminal frame: `event: done\ndata: {"reason":"completed"}\n\n`.
  - **Client termination rule:** Frontend attaches `es.addEventListener("done", () => es.close())` AND calls `es.close()` when received count reaches `max_ticks` or `tick.tick_index >= tick.total_ticks - 1` so `EventSource` never auto-reconnects into a loop.
- **CORS (`[M4B.1]` + `v6.2`):** Allowed methods include `GET`, `POST`, `DELETE`, `OPTIONS`; configure `CORS_ORIGINS` (comma-separated, e.g. `https://<app>.vercel.app`) for cross-origin cloud deployments. Keep Uvicorn `--workers 1` while `SESSION_STORE` is process-local.
- **SSE-Safe GZip Compression (`v6.2`):** Both `server.ts` and `backend/main.py` automatically GZip JSON responses `>= 1024 B` when the client sends `Accept-Encoding: gzip` (`-83.2%` wire savings on `/bootstrap`), while **strictly bypassing** SSE paths (`/api/stream/*`, `*/stream`, `*/live-monitor`) and `Accept: text/event-stream` so live events flush without buffering.

---

## 2. REST & SSE Endpoints (`backend/main.py`)

### 2.1 Implemented Endpoints (`M0–M4`)
| Method | Path | Purpose | Key Params / Body | Errors |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Runtime health, process RSS MB, active session count, bundled IDs | None | `200` |
| `GET` | `/api/factories` | List bundled factories + any custom factories committed in this session | Header `X-Session-ID` | `200` |
| `GET` | `/api/factories/template` | Starter `manifest_template` JSON + `sample_csv` for onboarding | None | `200` |
| `GET` | `/api/factories/{factory_id}/manifest` | Return full `FactoryManifest` | Path `factory_id` | `400`, `404` |
| `GET` | `/api/factories/{factory_id}/tick` | Seek or step replay cursor; returns `TelemetryTick` | Query `tick` (`ge=0`) or `step` (`0..50`) | `400`, `404` |
| `GET` | `/api/stream/{factory_id}` | Server-Sent Events (`text/event-stream`) emitting `TelemetryTick` JSON without mutating cursor | Query `session_id` (`[M4B]`), `start_tick`, `max_ticks` (`1..200`), `interval_ms` (`20..5000`) | `400`, `404` |
| `POST` | `/api/factories/import` | Multipart upload of `telemetry_csv` + optional `manifest_json` + optional `sop_file` (PDF/MD) | Query `preview` (`bool`, default `false`, `[M4B]`); Form `factory_name`; Files (`<=15 MB` CSV/SOP, `<=1 MB` JSON; `<=50,000` rows, `<=64` cols) | `400`, `413`, `422` |
| `POST` | `/api/docs/upload` | Upload/replace a PDF or Markdown SOP manual scoped to `(session_id, factory_id)` | Form `factory_id`; File `sop_file` (`<=15 MB`) | `400`, `404`, `413` |
| `POST` | `/api/analyze` | Run full LangGraph `Send()` causal discovery, TreeSHAP foil, SLSQP & Hybrid RAG dispatch | JSON `AnalyzeRequest` | `400`, `404`, `422` |
| `POST` | `/api/what-if` | Server-verified counterfactual pass using cached or self-healing fitted SCM | JSON `WhatIfRequest` | `400`, `404`, `422` |

### 2.2 New M4B/M5B Endpoints (`[M4B/M5B Contract]`)
| Method | Path | Purpose | Key Params / Body | Errors |
| :--- | :--- | :--- | :--- | :--- |
| `DELETE` | `/api/factories/{factory_id}` | Remove an already-committed custom factory & its SCM/SOP state from the caller's session | Path `factory_id`, Header `X-Session-ID` | `400`, `403`, `404` |
| `POST` | `/api/factories/import-pid` | Multimodal P&ID image + CSV header grounding via Meta `muse-ember-1.0` | Multipart: `pid_image` (`<=10 MB` PNG/JPG/WebP), `telemetry_csv` (`<=15 MB`, `<=50k/64`), optional `sop_file`, Form `factory_name` (`"Custom Factory"`), `commit` (`bool`, default `false`) | `400`, `413`, `422` |
| `POST` | `/api/copilot/chat` | Single-turn grounded Q&A & dispatch explanation under Deterministic Math Firewall | JSON `CopilotChatRequest` | `400`, `404`, `422` |
| `POST` | `/api/export/work-order` | 1-click CMMS JSON (`WorkOrderExportResponse`) or `text/markdown` ticket download | JSON `WorkOrderExportRequest` | `400`, `404`, `422` |
| `GET` | `/api/eval/summary` | Serve verified `artifacts/eval_scorecard.json`, model/RAG benchmarks & session token totals (`X-Session-ID` optional; omitting returns zeroed totals without creating a session) | Header `X-Session-ID` (optional) | `200` |

### 2.3 Upload Error Code Contract (`[M4B.1]` Alignment)
- **`413 Payload Too Large`:** Byte caps (`telemetry_csv > 15 MB`, `sop_file > 15 MB`, `manifest_json > 1 MB`, `pid_image > 10 MB`) **or** CSV structural bounds (`rows > 50_000` or `cols > 64`).
- **`422 Unprocessable Entity`:** Semantic CSV/schema failures (`< 25` rows, `< 2` numeric columns, invalid `manifest_json` schema, unknown `asset_id` in `/api/what-if`, output metric intervention, unsupported `pid_image` MIME outside PNG/JPG/WebP).
- **`400 Bad Request`:** Corrupt/unreadable file encoding or malformed PDF, invalid `factory_id` format, or out-of-range `tick_index`.
- **`403 Forbidden`:** Attempting `DELETE /api/factories/{factory_id}` on a bundled preset (`multistage_line`, `skab_water_loop`).

### 2.4 Enterprise Multi-Factory & Live Autonomous Endpoints (`v3.2` & `v3.3`)
| Method | Path | Purpose | Key Params / Body | Errors |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/enterprises` | List session enterprises (`apex_industrial_corp`) and member factory summaries | Header `X-Session-ID` | `200` |
| `GET` | `/api/enterprises/{enterprise_id}` | Return `EnterpriseManifest` + member `FactoryManifest` map | Path `enterprise_id` | `400`, `404` |
| `GET` | `/api/enterprises/{enterprise_id}/bootstrap` | Single-round-trip `/app` mount bundle returning `{ session_id, enterprise, manifests, factory_summaries, live_tick, enterprise_report }` (`v6.2`) | Path `enterprise_id`, Query `mode` (`"live" \| "historical"`) | `400`, `404` |
| `GET` | `/api/enterprises/{enterprise_id}/tick` | Synchronized enterprise historical snapshot at offset-aligned tick | Query `tick`, `history` (`1..30`) | `400`, `404` |
| `GET` | `/api/enterprises/{enterprise_id}/stream` | Historical enterprise SSE (`EnterpriseTick` JSON) | Query `session_id`, `start_tick`, `max_ticks`, `interval_ms` | `400`, `404` |
| `POST` | `/api/enterprises/{enterprise_id}/analyze` | Parallel cross-factory causal diagnosis + cascade tracing (`mode: "historical" \| "live"`) | JSON `EnterpriseAnalyzeRequest` | `400`, `404`, `422` |
| `POST` | `/api/enterprises/{enterprise_id}/what-if` | Cross-factory counterfactual propagation across inter-system links | JSON `EnterpriseWhatIfRequest` | `400`, `404`, `422` |
| `POST` | `/api/enterprises/{enterprise_id}/systems` | Attach custom system + tie-line links to session enterprise DAG | JSON `AttachSystemRequest` | `400`, `404`, `422` |
| `GET` | `/api/enterprises/{enterprise_id}/live-monitor` | Continuous live AR(1) + ONNX `CausalTCN` SSE (`event: tick`, `event: incident`, `event: done`) | Query `session_id`, `max_ticks`, `interval_ms` | `400`, `404` |
| `POST` | `/api/enterprises/{enterprise_id}/chaos/inject` | Inject hidden-ground-truth random/targeted fault into live simulator | JSON `ChaosInjectRequest` | `400`, `404`, `422` |
| `POST` | `/api/enterprises/{enterprise_id}/chaos/clear` | Clear active chaos/overrides and reset simulator to nominal baseline | Header `X-Session-ID` | `400`, `404` |
| `POST` | `/api/enterprises/{enterprise_id}/live/autonomy` | Set the session-local monitoring mode (`"supervised"` or non-actuating `"autopilot"`) | JSON `LiveAutonomyRequest` | `400`, `404`, `422` |
| `POST` | `/api/enterprises/{enterprise_id}/live/stochastic` | Enable or disable session-local optional spontaneous SHS shocks | JSON `LiveStochasticRequest` | `400`, `404`, `422` |
| `POST` | `/api/enterprises/{enterprise_id}/live/apply-fix` | Apply `"foil"` vs. `"causal"` remediation in live simulator (`LiveApplyFixResponse`) | JSON `LiveApplyFixRequest` | `400`, `404`, `422` |
| `POST` | `/api/enterprises/{enterprise_id}/ingest` | External live SCADA sensor push (`LiveIngestRequest`); validates factory/asset IDs and finite bounds (`422` on invalid/non-finite), switches `telemetry_source` to `"external_live"`, and triggers blind autonomous diagnosis if risk `>= 0.25` | JSON `LiveIngestRequest` | `400`, `404`, `422` |

*(Note: `POST /api/copilot/chat` accepts `mode: "historical" | "live"`, `enterprise_id`, `ai_tier: "meta_cloud" | "onsite_edge" | "deterministic"`, `conversation_history` (up to 8 sanitized `user`/`assistant` turns), `selected_asset_id`, and `active_interventions` so multi-turn live queries ground Meta Cloud on exact live sensor readings, focused equipment, and What-If offsets while running a pre-LLM deictic safety firewall.)*

### 2.5 CausalTwin v5.0–v6.1 Multimodal Onboarding, Upgrade Advisor & Nonlinear Remediation Endpoints
| Method | Path | Purpose | Key Params / Body | Errors |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/factories/import-samples` | List built-in 1-click customer onboarding bundles (`sample_chiller_loop`, `sample_cleanroom_hvac`) | None | `200` |
| `POST` | `/api/factories/import-generalized` | Plug-and-play multimodal import accepting any mix of `telemetry_file` (`CSV/TSV/JSON/NDJSON`, quote-aware delimiter detection, linear `NaN` interpolation, constant-column drop, data-driven PCMCI DAG), `schematic_image` (`PNG/JPG/WebP/SVG`), `sop_file` (`PDF/MD/TXT`), `notes_text`, or `sample_id`; generates 200-tick physically correlated starter telemetry on partial bundles | Multipart form + `factory_name`, `ai_tier`, `commit` (`bool`) | `400`, `413`, `422` |
| `POST` | `/api/copilot/upgrade-schematic` | Analyze an uploaded or sample unit schematic via `muse-ember-1.0` / `muse-spark-1.3-contributor` (or on-site edge / deterministic) to return Hardware + IEC 61131-3 Firmware upgrade recommendations and Before/After SVG diff | Multipart `schematic_image` (optional) + `factory_id`, `goal`, `ai_tier` | `400`, `404`, `422` |
| `POST` | `/api/export/work-order` | Supports `mode: "live"` + `enterprise_id` (including live ticks `> 400`) and embeds live `department_tickets` and `firmware_patches` in `cmms_payload` and `markdown_ticket` | JSON `WorkOrderExportRequest` | `400`, `404`, `422` |
| `POST` | `/api/enterprises/{enterprise_id}/live/apply-fix` | Supports nonlinear multi-track strategies (`plc_ramp`, `stage_firmware`, `dispatch_dept_loto`, `sign_dept_loto`, `complete_hw_repair`, `causal`, `foil`, `loto_approve`) computed strictly from blind diagnosis; returns atomic `live_tick` snapshot | JSON `LiveApplyFixRequest` (`strategy`, optional `factory_id`, `asset_id`, `ticket_id`) | `400`, `404`, `422` |

---

## 3. Exact Request, Response & Workflow Payloads

### 3.1 Core Analysis & What-If (Live)
- **`AnalyzeRequest`:** `{ "factory_id": "multistage_line", "tick_index": 350, "window_size": 260 }` (`tick_index` may be `null` to use active replay cursor).
- **`WhatIfRequest`:** `{ "factory_id": "multistage_line", "tick_index": 350, "window_size": 260, "interventions": { "Inlet_PID_Setpoint": 50.0, "Pump_Bearing_Wear": 0.2, "Curing_Oven_Feed_Rate": 100.0 } }`

### 3.2 Stateless Import Preview (`POST /api/factories/import?preview=true`) & `DELETE` (`[M4B.1]`)
- **Preview vs. Commit Flow:**
  - When `preview=true`, `POST /api/factories/import` validates the CSV/manifest and generates `ImportPreviewResponse` **without mutating `ctx.factories` or indexing `sop_file` into `ctx.rag_engine`** (`preview_only: true`, `sop_chunks_indexed: 0`).
  - **Discard Preview:** Frontend simply closes the modal (no `DELETE` call needed because nothing was committed).
  - **Confirm Commit:** Frontend re-submits `POST /api/factories/import?preview=false` passing the original `telemetry_csv`, optional `sop_file`, and optionally the user-edited `manifest_json`.
  - **Delete Committed Factory:** Calling `DELETE /api/factories/{factory_id}` removes a previously committed custom factory from `ctx` and returns `200 OK`:
    ```json
    { "session_id": "uuid", "deleted": true, "factory_id": "custom_factory" }
    ```
- **`target_column_name` Rule:** Set to the matched CSV column name when `target_source == "real_column"`, or `"failure_risk"` when `target_source` is `"causal_tcn"` or `"heuristic_zscore"`.

### 3.3 Multimodal P&ID Vision Import (`POST /api/factories/import-pid`, `[M4B.2]`)
- **Stateless Draft Mode (`commit=false`, default):** Parses CSV headers + min/max/median stats, checks SHA-256 cache (`SHA-256(pid_image_bytes + sorted_csv_headers)` under `backend/datasets/pid_cache/`), runs `muse-ember-1.0` with `1` auto-repair retry and CSV-only fallback if offline, and skips indexing `sop_file` (`sop_chunks_indexed: 0`, `committed: false`).
- **Edit-Then-Commit Workflow:** To let the user inspect/edit asset roles and bounds inside `draft_manifest` before committing, Frontend displays `PidImportResponse`, allows edits to `draft_manifest`, and submits the final `manifest_json` + original `telemetry_csv` + optional `sop_file` to **`POST /api/factories/import?preview=false`**. (Setting `commit=true` on `/import-pid` directly commits the AI draft as-is without manual edits.)

### 3.4 Multi-Turn Copilot Chat Under Pre-LLM Safety Firewall (`POST /api/copilot/chat`, `v6.1`)
- **Request (`CopilotChatRequest`):** Multi-turn operator query scoped to `(factory_id, enterprise_id, mode, tick_index, window_size)` plus optional `conversation_history` (strictly sanitized server-side: `user`/`assistant` roles only, max 8 turns, max 800 chars/turn — any injected `system` role is dropped), `selected_asset_id`, and finite `active_interventions`.
- **Pre-LLM Deictic Safety Firewall:** Evaluates explicit and pronoun/deictic override requests (e.g., `"Push it to 99%"` resolved via `selected_asset_id` or recent conversation history) plus LOTO bypass / prompt-injection phrases **before** invoking Meta Cloud. Refusals return `safety_override_rejected: true`, `inline_actions: []`, plain-English bounds guidance, and humanized SOP citations.
- **Adaptive Grounded Replies & Relevant-Only Actions:** Passes full human-labeled live sensor values (`simulated_live` or `external_live`), focused equipment, active What-If offsets, root causes, remediation tracks, and top SOP excerpts to Meta Cloud (`muse-ember-1.0` workhorse or `muse-spark-1.3-contributor` deep reasoning) with `useCache: false` and `temperature: 0.35`. Returns `0` action buttons on pure sensor lookups and `1–3` verified executable `inline_actions` only when relevant to the operator's question.
- **Firewall Flags (`firewall_verified` vs. `firewall_corrected`):**
  - `firewall_verified: true` — confirms all structured `actions[].recommended_value` match verified safe setpoints, prose is scrubbed of raw internal IDs/enums, and every `(doc_name, page_number)` citation exists in session RAG results.
  - `firewall_corrected: bool` — `true` iff the LLM emitted a drifted setpoint or ungrounded citation that the firewall overwrote/stripped before returning.

### 3.5 CMMS Work-Order Export (`POST /api/export/work-order`, `[M4B.2]` + `v5.0`)
- **`format: "json"` (default):** Returns `WorkOrderExportResponse` JSON containing typed `cmms_payload.work_orders: CmmsWorkOrderItem[]`, `cmms_payload.plc_change_requests: PlcChangeRequestItem[]`, live `department_tickets`, `firmware_patches`, `loto_checklist: string[]`, and embedded `markdown_ticket: string`.
- **`format: "markdown"`:** Returns raw `markdown_ticket` with `Content-Type: text/markdown; charset=utf-8` and `Content-Disposition: attachment; filename="<work_order_id>.md"`.

---

## 4. Complete TypeScript Contracts (`frontend/src/api/types.ts`)

Every type below mirrors `backend/models/schemas.py` and planned M4B/M5B Pydantic models verbatim:

```typescript
export type DomainActionType =
  | "SOFTWARE_PLC_CONTROL"
  | "HARDWARE_MAINTENANCE"
  | "PROCESS_OPTIMIZATION"
  | "OBSERVABLE_ONLY"
  | "SYMPTOM_TRAP"
  | "TARGET_METRIC";

export type EdgeStatus = "VERIFIED_CAUSAL" | "AMBIGUOUS_MEC" | "PRUNED_SPURIOUS";

export type DispatchActionKind =
  | "SOFTWARE_PATCH"
  | "HARDWARE_WORK_ORDER"
  | "PROCESS_ADJUSTMENT"
  | "SUPPRESSED_SYMPTOM";

export interface AssetBounds {
  min: number;
  max: number;
  danger_above: number | null;
  danger_below: number | null;
}

export interface AssetSpec {
  id: string;
  label: string;
  csv_column: string;
  asset_type: string;
  domain_type: DomainActionType;
  stage: string;
  unit: string;
  bounds: AssetBounds;
  nominal_value: number;
  position_3d: [number, number, number];
}

export interface FactoryManifest {
  factory_id: string;
  factory_name: string;
  description: string;
  target_metric: string;
  yield_metric: string | null;
  sampling_interval_sec: number;
  assets: AssetSpec[];
  pipes: [string, string][];
  sop_docs: string[];
  is_auto_inferred: boolean;
}

export interface HealthResponse {
  status: string;
  version: string;
  process_rss_mb: number;
  active_sessions: number;
  bundled_factories: string[];
}

export interface FactoryListItem {
  factory_id: string;
  factory_name: string;
  description: string;
  asset_count: number;
  target_metric: string;
  is_custom?: boolean;
}

export interface FactoryListResponse {
  session_id: string;
  factories: FactoryListItem[];
}

export interface FactoryTemplateResponse {
  manifest_template: FactoryManifest;
  sample_csv: string;
  instructions: string;
}

export interface TelemetryTick {
  factory_id: string;
  tick_index: number;
  total_ticks: number;
  timestamp: string;
  values: Record<string, number>;
  z_scores: Record<string, number>;
  anomalous_assets: string[];
  is_fault_active: boolean;
  failure_risk: number;
}

export interface AnalyzeRequest {
  factory_id: string;
  tick_index?: number | null;
  window_size?: number;
}

export interface WhatIfRequest {
  factory_id: string;
  tick_index?: number | null;
  window_size?: number;
  interventions: Record<string, number>;
}

export interface CausalEdge {
  source: string;
  target: string;
  weight: number;
  lag: number;
  p_value: number;
  status: EdgeStatus;
  plain_explanation: string;
}

export interface RootCauseItem {
  asset_id: string;
  label: string;
  domain_type: DomainActionType;
  stage: string;
  current_value: number;
  nominal_value: number;
  z_score: number;
  attribution_share: number;
  predicted_risk_if_fixed_alone: number;
  plain_reason: string;
}

export interface RagCitation {
  doc_name: string;
  section: string;
  page_number: number;
  score: number;
  excerpt: string;
}

export interface AgentDispatchAction {
  worker_name: string;
  action_kind: DispatchActionKind;
  asset_id: string;
  label: string;
  stage: string;
  priority: string;
  recommended_value: number | null;
  delta_value: number | null;
  pct_change: number | null;
  summary: string;
  plc_payload: Record<string, unknown> | null;
  assignee_role: string | null;
  safety_warnings: string[];
  citations: RagCitation[];
}

export interface CorrelationFoilReport {
  top_correlated_asset: string;
  top_correlated_label: string;
  pearson_correlation: number;
  treeshap_score: number;
  proposed_delta: number;
  predicted_risk_after_foil: number;
  causal_relief_delta: number;
  explanation: string;
}

export interface CounterfactualResult {
  interventions: Record<string, number>;
  baseline_risk: number;
  predicted_risk: number;
  risk_reduction: number;
  baseline_yield: number | null;
  predicted_yield: number | null;
  predicted_state: Record<string, number>;
  safety_violations: string[];
}

export interface ScmMechanismSpec {
  gamma: number;
  is_logit: boolean;
  weights: Record<string, number>;
}

export interface ScmSnapshot {
  topo_order: string[];
  factual_values: Record<string, number>;
  mechanisms: Record<string, ScmMechanismSpec>;
}

export interface FactoryAnalysisReport {
  factory_id: string;
  tick_index: number;
  factual_failure_risk: number;
  factual_yield: number | null;
  causal_graph: CausalEdge[];
  root_causes: RootCauseItem[];
  correlation_foil: CorrelationFoilReport;
  dispatch_actions: AgentDispatchAction[];
  joint_predicted_risk: number;
  joint_predicted_yield: number | null;
  joint_risk_reduction: number;
  scm_snapshot: ScmSnapshot;
  node_latencies_ms: Record<string, number>;
  total_latency_ms: number;
  executive_summary: string;
}

export interface TokenUsageRecord {
  provider: "meta_llama_api" | "local_qlora_gguf" | "deterministic_fallback";
  model: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  ttft_ms: number;
  total_latency_ms: number;
  tokens_per_sec: number;
  estimated_cost_usd: number;
  fallback_used: boolean;
}

export interface ImportAssumptionsReport {
  row_count: number;
  raw_column_count: number;
  selected_asset_ids: string[];
  dropped_columns: string[];
  target_source: "real_column" | "causal_tcn" | "heuristic_zscore";
  target_column_name: string;
  bounds_inferred_from_percentile: boolean;
  warnings: string[];
}

export interface ImportFactoryResponse {
  session_id: string;
  factory_id: string;
  manifest: FactoryManifest;
  total_ticks: number;
  sop_chunks_indexed: number;
  assumptions?: ImportAssumptionsReport;
}

export interface ImportPreviewResponse {
  session_id: string;
  preview_only: true;
  factory_id: string;
  manifest: FactoryManifest;
  total_ticks: number;
  sop_chunks_indexed: number;
  assumptions: ImportAssumptionsReport;
}

export interface DeleteFactoryResponse {
  session_id: string;
  deleted: boolean;
  factory_id: string;
}

export interface SopUploadResponse {
  session_id: string;
  factory_id: string;
  filename: string;
  chunks_indexed: number;
}

export interface PidImportResponse {
  session_id: string;
  committed: boolean;
  factory_id: string;
  draft_manifest: FactoryManifest;
  total_ticks: number;
  sop_chunks_indexed: number;
  extracted_pipes: [string, string][];
  column_mapping_confidence: Record<string, number>;
  vision_model_used: string;
  cache_hit: boolean;
  fallback_used: boolean;
  token_usage: TokenUsageRecord | null;
  assumptions: ImportAssumptionsReport;
}

export interface CopilotConversationTurn {
  role: "user" | "assistant";
  content: string;
}

export interface CopilotChatRequest {
  factory_id: string;
  tick_index?: number | null;
  window_size?: number;
  message: string;
  model_preference?: "auto" | "cloud_meta" | "local_gguf" | "deterministic";
  ai_tier?: "meta_cloud" | "onsite_edge" | "deterministic";
  mode?: "historical" | "live";
  enterprise_id?: string | null;
  conversation_history?: CopilotConversationTurn[];
  selected_asset_id?: string | null;
  active_interventions?: Record<string, number> | null;
}

export interface CopilotChatResponse {
  intent:
    | "APPLY_JOINT_FIX"
    | "EXPLAIN_TRAP"
    | "SAFETY_REFUSAL"
    | "INSPECT_SOP"
    | "SCHEMATIC_UPGRADE"
    | "PROACTIVE_BRIEFING"
    | "GENERAL_QA";
  answer: string;
  actions: AgentDispatchAction[];
  suppressed_explanation: string;
  safety_override_rejected: boolean;
  citations: RagCitation[];
  firewall_verified: boolean;
  firewall_corrected: boolean;
  token_usage: TokenUsageRecord;
  inline_actions?: Array<{ id: string; label: string; action_type: string; variant?: string }>;
  tool_traces?: Array<{ tool_name: string; summary: string }>;
}

export interface WorkOrderExportRequest {
  factory_id: string;
  tick_index?: number | null;
  window_size?: number;
  format?: "json" | "markdown";
}

export interface CmmsWorkOrderItem {
  work_order_item_id: string;
  asset_id: string;
  label: string;
  stage: string;
  priority: string;
  assignee_role: string;
  summary: string;
  safety_warnings: string[];
  citations: RagCitation[];
}

export interface PlcChangeRequestItem {
  asset_id: string;
  label: string;
  current_value: number;
  recommended_value: number;
  delta_value: number;
  pct_change: number;
  unit: string;
  plc_payload: Record<string, unknown>;
  safety_bounds_verified: boolean;
}

export interface WorkOrderExportResponse {
  work_order_id: string;
  generated_at_iso: string;
  factory_name: string;
  predicted_risk_before: number;
  predicted_risk_after: number;
  cmms_payload: {
    external_system_compat: ["SAP_PM", "IBM_MAXIMO"];
    priority: string;
    work_orders: CmmsWorkOrderItem[];
    plc_change_requests: PlcChangeRequestItem[];
  };
  loto_checklist: string[];
  markdown_ticket: string;
}

export interface EvalMetricRecord {
  factory_id: string;
  schema_valid: boolean;
  root_cause_recall: number;
  spurious_trap_suppressed: boolean;
  foil_causal_relief: number;
  joint_risk_before: number;
  joint_risk_after: number;
  safety_bounds_respected: boolean;
  rag_citation_count: number;
  scm_snapshot_max_abs_err: number;
  latency_ms: number;
  shd?: number | null;
  edge_f1?: number | null;
  token_usage?: TokenUsageRecord | null;
}

export interface CausalTcnBenchmarkRow {
  method: "heuristic_mad_zscore" | "rolling_xgboost" | "causal_tcn_onnx";
  pr_auc: number | null;
  window_f1: number | null;
  roc_auc: number | null;
  ece_calibrated: number | null;
  healthy_far: number | null;
  inference_ms: number | null;
  model_size_kb: number | null;
}

export interface CopilotAblationRow {
  variant: "base_llama32_3b" | "qlora_distilled_llama32_3b" | "cloud_meta_api";
  json_validity_pct: number | null;
  slsqp_faithfulness_pct: number | null;
  loto_refusal_pct: number | null;
  citation_grounding_pct: number | null;
  judge_groundedness_mean: number | null;
  mean_ttft_ms: number | null;
  tokens_per_sec: number | null;
}

export interface PidVisionBenchmark {
  model: string;
  first_pass_validity_pct: number | null;
  post_repair_validity_pct: number | null;
  csv_column_grounding_pct: number | null;
  pipe_edge_f1: number | null;
}

export interface RagBenchmarkRow {
  mode: "bm25_tfidf" | "auto_fastembed_onnx";
  hit_at_1: number | null;
  hit_at_3: number | null;
  mrr_at_3: number | null;
  page_exact_match_pct: number | null;
  cross_tenant_leak_rate: number | null;
  mean_query_latency_ms: number | null;
}

export interface EvalSummaryResponse {
  eval_scorecard: {
    records: EvalMetricRecord[];
    schema_pass_rate: number;
    mean_root_cause_recall: number;
    mean_latency_ms: number;
    process_rss_mb: number;
  } | null;
  model_benchmarks: {
    causal_tcn_skab: CausalTcnBenchmarkRow[];
    copilot_ablation: CopilotAblationRow[];
    pid_vision: PidVisionBenchmark | null;
  };
  rag_benchmarks: RagBenchmarkRow[];
  session_token_totals: {
    requests: number;
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    estimated_cost_usd: number;
  };
  measured_at_iso: string | null;
  rag_mode_active: string;
}
```

---

## 5. Reference Client-Side `ScmSnapshot` Evaluator (TypeScript)

Evaluating `scm_snapshot` directly in the browser mirrors Python `LagAlignedInvertibleSCM.evaluate_counterfactual()` within verified test parity `<= 4e-07` (`< 0.2 ms` browser drag execution target, to verify in M5):

```typescript
function logit(p: number): number {
  const c = Math.min(Math.max(p, 1e-4), 1.0 - 1e-4);
  return Math.log(c / (1.0 - c));
}

function sigmoid(z: number): number {
  const zc = Math.min(Math.max(z, -30.0), 30.0);
  return 1.0 / (1.0 + Math.exp(-zc));
}

export function evaluateScmSnapshot(
  snapshot: ScmSnapshot,
  interventions: Record<string, number>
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
    const entries = Object.entries(mech.weights);
    if (entries.length === 0) {
      cf[node] = fVal;
      deltas[node] = 0.0;
      continue;
    }
    const weightedSum = entries.reduce(
      (acc, [parentId, weight]) => acc + weight * (deltas[parentId] ?? 0.0),
      0.0
    );
    const lin = mech.gamma * weightedSum;
    deltas[node] = lin;
    cf[node] = mech.is_logit ? sigmoid(logit(fVal) + lin) : fVal + lin;
  }

  return cf;
}
```

---

## 6. CausalTwin v4.0 Extensions (5-Plant Enterprise, DT-CBF, SHS Autonomy & Stress-Test)

All v4.0 routes are implemented in parity across both `backend/main.py` (FastAPI) and `server.ts` (Express live preview) and continuously checked by `python3 scripts/verify_python_parity.py`:

| Endpoint | Request Body / Params | Response Contract & Safety Guarantees |
| :--- | :--- | :--- |
| `POST /api/what-if` | `WhatIfRequest` | `CounterfactualResult` extended with DT-CBF fields: `cbf_certified: boolean`, `min_cbf_margin: number \| null`, `cbf_warnings: string[]`, `cbf_margins: Record<string, CbfMarginItem>`. |
| `GET /api/enterprises/apex_industrial_corp` | `X-Session-ID` | 5-plant enterprise DAG (`apex_utilities`, `skab_water_loop`, `apex_chemical`, `multistage_line`, `apex_robotics_cell`) and 7 directed `inter_system_links`. |
| `POST /api/enterprises/{id}/live/autonomy` | `{ "autonomy_mode": "supervised" \| "autopilot" }` | `LiveEnterpriseTick`; in `autopilot`, hardware maintenance actions pause cleanly at `agent_state = "AWAITING_LOTO"` with `awaiting_loto_assets: Record<string, string[]>`. |
| `POST /api/enterprises/{id}/live/stochastic` | `{ "spontaneous_shocks": boolean }` | `LiveEnterpriseTick` toggling SHS spontaneous wear/shock events. |
| `POST /api/enterprises/{id}/live/apply-fix` | `{ "strategy": "foil" \| "causal" \| "loto_approve", "factory_id"?: string \| null }` | `LiveApplyFixResponse` with `ramp_steps`, `awaiting_loto_assets`, and `episode_record` (`EpisodeRecord` with `predicted_risk_after`, `observed_risk_after`, `falsification_error`, `sigma_est_scale`). |
| `POST /api/enterprises/{id}/ingest` | `{ "factory_id": string, "values": Record<string, number> }` | Validates factory/asset IDs and finite numeric ranges (`422` on invalid input), switches `LiveEnterpriseTick.telemetry_source` to `"external_live"`, and runs blind Blackboard diagnosis when risk `>= 0.25`. |
| `POST /api/enterprises/{id}/stress-test` | `{ "n_trials": 3..25, "horizon_ticks": 10..40, "seed"?: number }` | `StressTestResponse` running genuine fitted SCM + Budhathoki Shapley + coupled-lever DT-CBF vs. TreeSHAP Foil vs. non-ancestor Placebo; rejects out-of-range bounds (`400`/`422`) and concurrent session stress-tests (`429`). |

