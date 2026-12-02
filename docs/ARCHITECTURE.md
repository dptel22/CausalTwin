# CausalTwin Architecture & 2D P&ID Spatial UI Specification

This document explains the **implemented backend architecture (`M0–M5B`, `v3.2–v3.3`)** and the **2D Hallmark `Rim: night` frontend Control Room (`frontend/`)**. For the formal EGM design rationale and critical user journeys, see [designs/causaltwin_v2_design.md](designs/causaltwin_v2_design.md).

---

## 1. Backend Module Dependency Graph (GitDiagram)

```mermaid
flowchart LR
    MAIN["backend/main.py<br/>FastAPI Gateway & Session TTLCache"] --> CFG["backend/config.py<br/>Settings & Meta Llama Env"]
    MAIN --> SCH["backend/models/schemas.py<br/>Pydantic v2 Contracts"]
    MAIN --> ING["backend/ingestion/factory_loader.py<br/>Bundled & Hardened CSV Import"]
    MAIN --> REP["backend/ingestion/stream_replayer.py<br/>LiveFactoryReplayer & MAD Z-Scores"]
    MAIN --> WF["backend/agent/workflow.py<br/>LangGraph Send() + Session CachePolicy"]
    MAIN --> RAG["backend/rag/hybrid_rag.py<br/>BM25 + Pre-Baked FastEmbed + Cross-Encoder"]
    MAIN --> DISC["backend/causal/discovery.py<br/>PC Fisher-Z + Lag Scan + DirectLiNGAM"]
    MAIN --> SCM["backend/causal/scm_engine.py<br/>LagAlignedInvertibleSCM"]
    MAIN --> OPT["backend/causal/recourse_optimizer.py<br/>Safety Bounds & SLSQP Solver"]

    ING --> TCN["backend/ml/causal_tcn_infer.py<br/>[M5B] Channel-Independent ONNX Risk Encoder"]
    MAIN --> LLM_PID["backend/llm/pid_vision.py<br/>[M4B] Llama-4-Maverick P&ID Vision + CSV Grounding"]
    MAIN --> LLM_COP["backend/llm/copilot.py<br/>[M4B] Math-Firewalled Copilot + Local GGUF Option"]
    MAIN --> WO["backend/export/work_order.py<br/>[M4B] CMMS JSON + LOTO Ticket Export"]
    LLM_PID & LLM_COP --> META["backend/llm/meta_client.py<br/>[M4B] OpenAI SDK -> Cloud Meta API / Local LLM"]

    WF --> DISC & SCM & OPT & RAG & SCH
    WF --> FOIL["backend/causal/correlation_foil.py<br/>XGBoost Native TreeSHAP Foil"]
    FOIL --> SCM & SCH
    OPT --> SCM & SCH
    SCM --> ING & SCH
    DISC --> SCH
    REP --> ING & SCH
    ING --> CFG & SCH
    RAG --> CFG & SCH

    EVAL["backend/eval/harness.py"] --> WF & SCM & OPT & ING & RAG & SCH
    CLI["scripts/run_eval_harness.py"] --> EVAL
```

---

## 2. End-to-End Request & Parallel Dispatch Flow

When an operator runs fault diagnosis (`POST /api/analyze`) or uses the 2D schematic and Copilot (`POST /api/copilot/chat`), CausalTwin executes this pipeline:

```mermaid
sequenceDiagram
    autonumber
    participant UI as 2D Hallmark P&ID Frontend (/, /app, /about)
    participant API as FastAPI (backend/main.py)
    participant REP as LiveFactoryReplayer
    participant LG as LangGraph Workflow (Session CachePolicy)
    participant CAUSAL as PC + SCM + TreeSHAP + SLSQP
    participant RAG as HybridRagEngine (Session Fork)
    participant LLM as Meta Llama API / Local GGUF

    UI->>API: POST /api/analyze (X-Session-ID, factory_id, tick_index)
    API->>REP: get_window(end_tick, window_size)
    REP-->>API: Trailing telemetry DataFrame + factual_row
    API->>LG: run_factory_analysis(manifest, window_df, session_id, ...)
    LG->>CAUSAL: discover_causal_dag() -> LagAlignedInvertibleSCM.fit()
    CAUSAL-->>LG: root_causes + correlation_foil (XGBoost TreeSHAP)

    par Send() Parallel Agent Fan-Out
        LG->>RAG: software_plc_agent -> query setpoint/process SOPs
        LG->>RAG: hardware_dispatch_agent -> query LOTO/bearing SOPs
        LG->>RAG: symptom_guard_agent -> verify 0% causal relief on traps
    end

    RAG-->>LG: Page-cited RagCitation objects
    LG->>CAUSAL: aggregate_joint_plan -> optimize_joint_multi_lever (SLSQP)
    CAUSAL-->>LG: Bounded optimal setpoints + ScmSnapshot (<2 KB)
    LG-->>API: FactoryAnalysisReport
    API-->>UI: 200 OK JSON + X-Session-ID header

    Note over UI: Operator drags on-node danger-zone slider on 2D P&ID SVG
    UI->>UI: Evaluates ScmSnapshot locally (target <0.2ms, 60 FPS)
    UI->>API: Debounced POST /api/what-if (exact server verification)
    API-->>UI: CounterfactualResult + safety_violations check

    Note over UI: Optional operator query or P&ID diagram upload
    UI->>API: POST /api/copilot/chat
    API->>LLM: Prompt w/ SLSQP setpoints & top-8 report RAG chunks
    LLM-->>API: JSON candidate + TokenUsageRecord
    API->>API: Deterministic Math & Prose Firewall verifies output
    API-->>UI: Firewall-verified CopilotChatResponse
```

---

## 3. Backend Subsystem Details

### 3.1 Ingestion, Sanitization & Unlabeled Telemetry Encoding (`backend/ingestion/`, `backend/ml/`)
- **Bundled Datasets:** `skab_water_loop` (`1,147` ticks, 8 telemetry channels + `anomaly`) and `multistage_line` (`400` ticks, fault onset at tick `220`, concurrent PLC + Pump + Oven drivers plus two correlated symptom traps).
- **Custom Upload Hardening (`M0–M4` + `[M4B.1]`):** Sniffs delimiters (`,`, `;`, `\t`, `|`), strips UTF-8 BOM, imputes `ERR`/`NaN`/`±inf`, and enforces `MAX_CSV_BYTES = 15 MB`, `MAX_CSV_ROWS = 50_000`, `MAX_CSV_COLS = 64` (`413` on overflow), and `>= 25` rows / `>= 2` numeric cols (`422`).
- **Stateless Preview & Cleanup:** `POST /api/factories/import?preview=true` returns `ImportAssumptionsReport` without mutating `ctx.factories` or `ctx.rag_engine`. Committed custom factories can be deleted via `DELETE /api/factories/{factory_id}`.
- **`[M5B.1]` `CausalTCN` ONNX Integration (`backend/ml/causal_tcn_infer.py`):** Scores unlabeled CSVs (`len(df) >= 30`, `C >= 2`) via channel-independent, permutation-invariant 1D `CausalTCN` calibrated to `[0.01, 0.99]`; left-pads ticks `0..28`; falls back explicitly to Heuristic MAD Z-Score Sigmoid when `< 30` rows or ONNX weights are absent.

### 3.2 Causal Discovery, SCM, Recourse & Foil (`backend/causal/`)
- **`discovery.py`:** Filters near-constant columns, runs `PC (Fisher-Z, stable=True)`, resolves undirected edges via time-lagged correlation scan and `DirectLiNGAM`, enforces physical sink invariants, and breaks cycles greedily.
- **`scm_engine.py`:** Fits standardized lag-aligned Ridge (and `LogisticRegression` for binary target metrics) with equilibrium gain $\gamma_j$ clamped to $[-0.75, 0.75]$, abducts factual noise, quantifies attribution share, and exports `<2 KB` `ScmSnapshot`.
- **`recourse_optimizer.py`:** Solves smooth logit-space `SciPy SLSQP` bounded inside `_safe_actuator_bounds()` (`2%` span safety margin inside `danger_above`/`danger_below`).
- **`correlation_foil.py`:** Selects the top feature strictly by shallow `XGBoost` native C++ TreeSHAP (`pred_contribs=True`) and tests it via `scm.evaluate_counterfactual()`.

### 3.3 Hybrid Document RAG & LangGraph `Send()` Workflow (`backend/rag/`, `backend/agent/`)
- **`hybrid_rag.py`:** Page-aware `pypdf`/Markdown ingestion, `BM25Okapi` + dense `FastEmbed` (`BAAI/bge-small-en-v1.5` or offline `TfidfVectorizer`) `RRF` + `Xenova/ms-marco-MiniLM-L-6-v2` Cross-Encoder reranking, isolated per judge via `fork_for_session()`. `[M4B.1]` pre-bakes ONNX weights into `/app/.fastembed_cache` inside `Dockerfile`.
- **`workflow.py`:** `diagnose_factory` (with `[M4B.1]` LangGraph `CachePolicy` keyed strictly by **`(session_id, factory_id, data_fingerprint, tick_index, window_size)`**) $\to$ conditional `Send()` workers (`software_plc_agent`, `hardware_dispatch_agent`, `symptom_guard_agent`) $\to$ `aggregate_joint_plan`.

### 3.4 Meta Llama API, Math Firewall, CMMS Export & Inbuilt Eval (`backend/llm/`, `backend/export/`)
- **`meta_client.py` (`[M4B.2]`):** OpenAI SDK targeting Cloud Meta API (`https://api.llama.com/compat/v1/`) or optional local Ollama/`llama-server` (`CAUSALTWIN_LOCAL_LLM_BASE_URL`) for air-gapped environments, scrubbing unsupported HTTP 400 parameters (`n > 1`, `modalities`, `audio`, `verbosity`, `web_search_options`) and recording `TokenUsageRecord`.
- **`pid_vision.py` (`[M4B.2]`):** Grounds `Llama-4-Maverick-17B-128E-Instruct-FP8` on `pid_image` + exact CSV headers/stats (`SHA-256(pid_image_bytes + sorted_csv_headers)` cache, `1` repair retry, CSV-only fallback).
- **`copilot.py` (`[M4B.2]`):** Enforces setpoint equality, retrieved SOP `(doc_name, page_number)` bounds, and prose numeric synchronization (`firewall_verified`, `firewall_corrected`).
- **`work_order.py` & `/api/eval/summary` (`[M4B.1–M4B.2]`):** Exports SAP PM / Maximo work-order JSON & Markdown LOTO tickets and serves `artifacts/eval_scorecard.json` + live session token totals.

---

## 4. Implemented Frontend & Live Enterprise Control Room (`frontend/`, `M5` + `v3.2–v3.3`)

> **EGM Consensus & Hallmark Selection:** Following our multi-lens Goldfish audit, the frontend implements a **2D Hallmark `Rim: night` Interactive Industrial P&ID & Multi-Factory Control Room** using **SVG + HTML + client-side `dagre` auto-layout** with zero Three.js or WebGL, plus Obsidian Dark Mode (`tokens.css` / `rim-night.css`).

> **Post-M5 UI Components (`v3.2–v3.3`):** `TwinWorkspacePage.tsx` orchestrates a 3-pane Control Room with `EnterpriseSidebar.tsx`, `EnterpriseTopologyCanvas.tsx` (pinch-to-zoom `0.15x–2.50x` + live `TCN: XX%` factory chips), `LiveDemoStageBar.tsx` (`Live Autonomous` vs. `Historical Replay` toggle, chaos testbed, foil vs. causal live buttons, incident ground-truth scorecard), and `ControlDock.tsx` (Equipment Controls, Actions & Foil, and Copilot with firewall proof chips and `Run Live RAG & Safety Test`).

### 4.0 Core UI & Tooling Decisions
| Topic | Decision |
| :--- | :--- |
| **Renderer** | **Pure SVG + HTML Interactive 2D P&ID Schematic** positioned automatically via client-side `dagre` (`report.causal_graph` + `manifest.pipes`). Zero `three`, `@react-three/fiber`, or GLB dependencies. |
| **Routes (3 Pages)** | **`/`** (Landing overview) $\to$ **`/app`** (Interactive CausalTwin Control Room) $\to$ **`/about`** (Architecture, Math Firewall & Live AI Evaluation Scorecard via `GET /api/eval/summary`). |
| **API Proxy** | `frontend/vite.config.ts` proxies `/api/*` to `VITE_API_BASE_URL \|\| "http://127.0.0.1:8000"` so same-origin `/api/...` works in Vite dev, `vite preview`, and Docker containers without CORS friction. |
| **Theme & Surfaces** | Hallmark `Rim: night`. Tokens from `theme.mjs scaffold rim --scope app` at `:root`. `0px` corners; `1px` hairlines; zero shadow/blur glow. |
| **Color Semantics** | **Orange** (`#ff6b1a`) = active fault/selected node, operator slider pin, danger ceiling hatch, `Apply fix`. **Sky-blue** (`#38bdf8`) = verified causal path, lag badges, `SLSQP` safe optimum pin. **Ruled grey hatch** = suppressed correlation trap (`0%` causal relief). Healthy nodes stay neutral ink on warm black. |
| **Typography** | **Switzer 400/500** (sentence case) for labels/prose; **Geist Mono** for values, z-scores, tick index, lag badges, latency, and token metrics. |

### 4.1 Workspace Layout (`/app`)
- **Top Control Bar:** Brand link (`/`), Factory Preset Switcher, SSE Live Tick Scrubber (`Play/Pause` via `?session_id=<uuid>`, closing `EventSource` on `done` or `max_ticks`; `Jump to Fault`), View Switcher (`2D P&ID Schematic` / `Sortable Asset Table`), `Import Factory`, `Export Work Order`, and link to `/about`.
- **Main Split (~70% Schematic / ~30% Docked Terminal; stacks below `60rem`):**
  - **70% 2D P&ID Causal Flow Schematic (`PidCausalSchematic.tsx`):**
    - Renders ISA-style SVG glyphs keyed strictly from real manifest `asset_type` values (`plc_controller`, `feed_drive` $\to$ Controller; `pipe_flow`, `valve` $\to$ Flow Valve; `pump` $\to$ Pump; `manifold`, `reactor` $\to$ Process Vessel; `gauge`, `sensor` $\to$ Gauge; `risk_monitor`, `yield_meter` $\to$ Target KPI).
    - Draws `causal_graph` edges: **solid sky-blue animated pulse** for `VERIFIED_CAUSAL` with monospace `+N tick lag` badges; **dashed sky-blue** for `AMBIGUOUS_MEC`; muted static lines for inactive background pipes (`prefers-reduced-motion` pauses pulses).
    - Displays one hero measurement in Geist Mono (`factual_failure_risk` struck above `joint_predicted_risk`, plus tick and timestamp).
    - Anchors an **on-node docked inspector** with z-score, attribution %, LOTO warnings, Correlation Foil badge + `Jump to root cause`, and `<0.2 ms` target **Counterfactual Lever Slider** (`ScmSnapshot` + orange danger zones + orange/sky-blue pins + debounced `POST /api/what-if`).
  - **30% Docked Recovery & Copilot Terminal (`RecoveryTerminal.tsx`):**
    - Ruled dispatch cards (`SOFTWARE_PATCH`, `PROCESS_ADJUSTMENT`, `HARDWARE_WORK_ORDER`, `SUPPRESSED_SYMPTOM`) with inline expandable SOP citations.
    - Quick commands (`/analyze`, `/test-foil` highlighting foil trap delta, `/apply-joint-fix`, `/sop-manual` opening SOP drawer, `/export-wo`, `/reset`).
    - Natural-language Copilot input (`POST /api/copilot/chat`) + compact `TokenUsageRecord` readout.

### 4.2 Landing Page (`/`) & Live Eval Page (`/about`)
- **`/` (`LandingPage.tsx`):** Plain-English summary of why correlation fails on cascades, interactive SVG comparison strip (`Correlation Trap` vs. `CausalTwin SLSQP` `96.5% -> 5.0%`), single primary CTA to `/app`.
- **`/about` (`AboutEvalPage.tsx`):** Fetches `GET /api/eval/summary` on mount and renders: (a) scorecard cards (`schema_pass_rate`, `mean_root_cause_recall`, `mean_latency_ms`, `scm_snapshot_max_abs_err`), (b) typed 3-way `CausalTCN` & `QLoRA` tables showing `[Pending M5B run]` when null, (c) neural vs. offline RAG latency table, and (d) live session Meta Llama API token spend.

### 4.3 Truthful Import Modal & CMMS Export Modal
- **Import Modal (`ImportFactoryModal.tsx`):**
  1. **Raw CSV + SOP Upload:** Calls `POST /api/factories/import?preview=true` (stateless) and shows the `"What we assumed"` table (`dropped_columns`, `target_source`, safety bounds warning). Closing discards with zero orphan state; Confirm commits by re-posting with `preview=false` (+ optional edited `manifest_json`).
  2. **P&ID Diagram + CSV AI Import:** Posts `pid_image` + `telemetry_csv` (+ optional `sop_file`) to `POST /api/factories/import-pid` (`commit=false`), renders extracted pipes, `Llama-4-Maverick` mapping confidence, `TokenUsageRecord`, and lets the user edit `draft_manifest` before committing via `POST /api/factories/import?preview=false`.
- **Work-Order Export Modal (`WorkOrderModal.tsx`):** Calls `POST /api/export/work-order` (`format: "json"` or `"markdown"`) with 1-click Copy Markdown and Download JSON.

### 4.4 Quality Floor & Performance Budget
`overflow-x: clip` on `html` and `body`; Hallmark CSS stamp on line 1; eight interactive control states + `:focus-visible`; zero `transition: all`; zero invented figures; full loading, empty, error (`400`/`403`/`404`/`413`/`422`), and populated states on every region. Verification targets after M5 build: `LCP < 2.5 s`, `INP < 200 ms`, `CLS < 0.1`, `<0.2 ms` client slider execution, `0` console errors.
