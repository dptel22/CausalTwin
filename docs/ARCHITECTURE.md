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

## 4. Implemented Frontend & Live Enterprise Control Room (`frontend/`, `M5` + `v3.2–v4.1`)

> **Human-First B2B Industrial SaaS Architecture (`v4.1`):** The frontend serves reliability and process engineers with a **4-route SaaS platform** built on Hallmark `Rim: night` (`tokens.css` / `rim-night.css`, Dark and Light themes) pairing a **2D SVG + HTML + `dagre` Interactive P&ID Control Room** (default) with an optional **lazily-loaded 3D Equipment View** (`three-vendor` chunk, zero bytes on `/` or 2D `/app`).

### 4.0 Core UI & Tooling Decisions
| Topic | Decision |
| :--- | :--- |
| **Default 2D Renderer** | **Pure SVG + HTML Interactive 2D P&ID & Plant Topology** positioned via client-side `dagre` (`EnterpriseTopologyCanvas.tsx`, `PidCausalSchematic.tsx`), featuring CSS directional data-flow dashes (`+0 / +1 / +2` lag pacing) and circular `.pid-port` connection-port status transitions (`prefers-reduced-motion` compliant). |
| **Optional 3D Renderer** | **Lazy-Loaded Raw Three.js (`FactoryTwin3D.tsx`)** split into an isolated `three-vendor` Vite chunk loaded only when the user selects `3D Twin`. Unmount cleanup runs through `disposeThreeScene()` (`frontend/src/lib/threeDispose.ts`) with deduplicated disposal of every geometry, material, texture, `InstancedMesh`, `LineSegments`/`GridHelper`, PMREM `envTarget`, `OrbitControls`, `renderer.renderLists`, and `renderer`, plus `WEBGL_lose_context` probe cleanup. |
| **Routes (4 SaaS Pages)** | **`/`** (`LandingPage.tsx` — Overview & Interactive Mini-P&ID) $\to$ **`/app`** (`TwinWorkspacePage.tsx` — Control Room Simulator) $\to$ **`/validation`** (`AboutEvalPage.tsx` — Interactive Validation Lab, 4-Step Rollout, 6-Item Technical FAQ & Benchmark Ledger; `/about` redirects here) $\to$ **`/contact`** (`ContactPage.tsx` — 2-Week Pilot & Engineering Inquiry Form). |
| **Human-First Copy Layer** | `frontend/src/lib/humanLabels.ts` maps all internal factory/asset IDs and academic jargon (`DT-CBF`, `SLSQP`, `causal_tcn_onnx`, `apex_chemical`) to plain industrial engineering language across alerts, safety margins, actions, and work orders. |
| **API Runtime & Proxy** | `server.ts` serves the Express API (`/api/*`) alongside Vite middleware in dev (port 3000) and static `frontend/dist` in production, maintaining full contract parity with `backend/main.py` (`--workers 1`). |
| **Theme & Color Semantics** | Hallmark `Rim: night` with Light/Dark support. **Orange** (`#ff6b1a`) = active fault/root driver, operator slider pin, danger ceiling hatch. **Sky-blue** (`#38bdf8`) = verified upstream causal path, lag badges, safe target pin. **Ruled grey hatch** = passive downstream symptom alarm. |

### 4.1 Single-Purpose Control Room Layout (`/app` — `TwinWorkspacePage.tsx`)
- **Top Navigation Bar (1 Single Row):** Brand link (`/`), `Apex Industrial Corp / <Active Unit>` breadcrumb, quiet status indicator (`Nominal | X% plant risk` or `Alert active`), replay scrubber (only in Replay mode), and right-side `Dark/Light`, `Inspector`, and `Validation & FAQ` controls. Zero duplicate factory tabs or simulation clutter.
- **Left Sidebar (`EnterpriseSidebar.tsx`):**
  - `+ Import` trigger, unit search filter, and collapsible **`Plant Overview`** hierarchy nesting all 5 connected units (`Power & Steam Utilities`, `Cooling & Water Loop`, `Chemical Processing`, `Assembly & Packaging`, `6-Axis Robotics Cell`) with a vertical tree guide line and compact `ROOT` fault badge.
  - Collapsible **`Simulation Tools`** drawer docked at the bottom (`Live Feed | Replay`, `Pause/Start Feed`, `Simulate Fault`, `Apply Safe Fix`, `Supervised | Auto-Pilot`, `Disturbances`, `Fault Sandbox`, `Reset to Nominal`).
- **Center Canvas:**
  - **Nominal-Silent Alert & LOTO Strip (`LiveDemoStageBar.tsx`):** Renders nothing during nominal operation; surfaces only when an active fault, fix summary, or LOTO hardware maintenance approval requires operator attention.
  - **Collapsible Tie-Line Ribbon:** Collapsed by default (`Connected lines: N upstream, M downstream [Show lines]`) so top schematic nodes never clip.
  - **Unified Single-Row Bottom Toolbar (`.canvas-bottom-bar`):** Houses the compact data-flow legend (`+0 / +1 / +2 / Fault`), the **`2D P&ID | 3D Twin | Table`** view switcher (also mirrored in the 3D Twin dock), and zoom controls (`- / % / + / Fit All / 100%`).
- **Right Operator Inspector (`ControlDock.tsx`, `AssetInspector.tsx`):**
  - Three focused tabs: **`Controls`** (live/nominal/trend metrics, plain-English `Safe operating margin` headroom & max safe step, `<0.2 ms` `ScmSnapshot` setpoint slider), **`Actions`** (plain-English `Root Cause Diagnosis` + actionable PLC/process cards with inline `Safety & SOP Reference` disclosures), and **`Assistant`** (natural-language equipment/SOP Q&A with verified page citations and plain-English safety status badges). Zero benchmark runners, foil comparisons, or token telemetry clutter.

### 4.2 Public SaaS Pages (`/`, `/validation`, `/contact`)
- **`/` (`LandingPage.tsx`):** B2B industrial hero with live interactive animated mini-P&ID, 3-column engineering guarantees, role outcomes for Process/Reliability/Operations leads, 5-plant quick-launch cards, interactive `Upstream cause` vs. `Downstream alarm` schematic, FAQ preview, pilot CTA, and 3-column footer with Light/Dark theme toggle.
- **`/validation` (`AboutEvalPage.tsx`):** Dedicated home for the **Interactive Validation Lab** (`Run SOP & Safety Check` across any plant unit + `Open Stress-Test Runner` launching `StressTestModal`), 4-step plant rollout, 6-item technical buyer FAQ accordion, and collapsible `Verified engineering benchmark ledger` hydrated via `GET /api/eval/summary`.
- **`/contact` (`ContactPage.tsx`):** 2-week read-only pilot checklist, cloud/air-gapped deployment specs, and client-validated engineering inquiry form with inline confirmation summary.

### 4.3 Import & Work-Order Modals
- **Import Modal (`ImportFactoryModal.tsx`):** Stateless `POST /api/factories/import?preview=true` CSV assumption preview (`50,000` rows / `64` cols) and `POST /api/factories/import-pid` diagram draft import before explicit commit.
- **Work-Order Export Modal (`WorkOrderModal.tsx`):** Calls `POST /api/export/work-order` (`format: "json"` or `"markdown"`) for SAP PM / IBM Maximo JSON download and Markdown LOTO checklist copy.

### 4.4 Quality Floor & Automated Verification
`overflow-x: clip` on `html` and `body`; `77` verified CSS custom properties; zero XSS/eval constructs; zero middot glitches; `7/7` automated gates passing via `npm run verify:live` (`50` Python files compiled cleanly, `6/6` Node causal/DT-CBF tests, `28/28` Vitest component & unit tests, isolated lazy `three-vendor` bundle, live HTTP/API & session isolation smoke) plus headless Chromium verification across all 4 routes in Dark & Light modes with `0` console errors.
