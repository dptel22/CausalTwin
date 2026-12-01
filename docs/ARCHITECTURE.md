# CausalTwin Architecture & Planned Spatial UI Specification

This document explains both the **implemented backend architecture** (`backend/`) and the **planned interactive frontend architecture** (`frontend/`).

---

## 1. Backend Module Dependency Graph (GitDiagram)

```mermaid
flowchart LR
    MAIN["backend/main.py<br/>FastAPI App & Session TTLCache"] --> CFG["backend/config.py<br/>Settings"]
    MAIN --> SCH["backend/models/schemas.py<br/>Pydantic v2 Contracts"]
    MAIN --> ING["backend/ingestion/factory_loader.py<br/>Bundled & Raw CSV Import"]
    MAIN --> REP["backend/ingestion/stream_replayer.py<br/>LiveFactoryReplayer & MAD Z-Scores"]
    MAIN --> WF["backend/agent/workflow.py<br/>LangGraph StateGraph + Send()"]
    MAIN --> RAG["backend/rag/hybrid_rag.py<br/>BM25 + FastEmbed/TF-IDF + Reranker"]
    MAIN --> DISC["backend/causal/discovery.py<br/>PC Fisher-Z + Lag Scan + DirectLiNGAM"]
    MAIN --> SCM["backend/causal/scm_engine.py<br/>LagAlignedInvertibleSCM"]
    MAIN --> OPT["backend/causal/recourse_optimizer.py<br/>Safety Bounds & SLSQP Solver"]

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

When a judge or operator runs diagnosis on a fault tick (`POST /api/analyze`), CausalTwin executes this deterministic pipeline:

```mermaid
sequenceDiagram
    autonumber
    participant UI as Browser / Spatial Frontend
    participant API as FastAPI (backend/main.py)
    participant REP as LiveFactoryReplayer
    participant LG as LangGraph Workflow
    participant CAUSAL as PC + SCM + TreeSHAP + SLSQP
    participant RAG as HybridRagEngine (Session Fork)

    UI->>API: POST /api/analyze (X-Session-ID, factory_id, tick_index)
    API->>REP: get_window(end_tick, window_size)
    REP-->>API: Trailing telemetry DataFrame + factual_row
    API->>LG: run_factory_analysis(manifest, window_df, rag_engine)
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

    Note over UI: User drags valve slider on 3D canvas
    UI->>UI: Evaluates ScmSnapshot locally in <0.2ms (60 FPS)
    UI->>API: Debounced POST /api/what-if (exact server verification)
    API-->>UI: CounterfactualResult + safety_violations check
```

---

## 3. Backend Subsystem Details

### 3.1 Ingestion, Sanitization & Zero-Config Auto-Inference (`backend/ingestion/`)
- **Bundled Datasets:**
  - `skab_water_loop`: Real Skoltech SKAB industrial water-circulation loop (`1,147` ticks, 8 physical telemetry channels + binary `anomaly`).
  - `multistage_line`: 3-Stage Precision Coating & Curing Line (`400` ticks, fault onset at tick `220`, concurrent Start PLC + Middle Pump + End Oven drivers plus two correlated downstream symptom traps `Exhaust_Temp_Gauge` and `Line_End_Vibration_Gauge`).
- **Custom Upload & Raw CSV Auto-Inference (`import_custom_factory`):**
  - Sniffs CSV delimiters (`,`, `;`, `\t`, `|`), strips UTF-8 BOM, sanitizes `ERR`/`NaN`/`±inf` cells via forward/backfill imputation, skips timestamps and changepoint metadata, detects target/yield columns, selects up to `max_auto_assets` sensors by 90th-percentile baseline shift, assigns domain actionability roles heuristically, and leaves `manifest.pipes` empty so topology is learned strictly from data.

### 3.2 Causal Discovery, SCM, Recourse & Foil (`backend/causal/`)
- **`discovery.py`:** Filters near-constant columns, runs `causallearn` `PC (Fisher-Z, stable=True)`, resolves undirected edges via time-lagged correlation scan (`lag = 1..max_lag`) and `DirectLiNGAM` non-Gaussian residual ordering, enforces physical sink invariants (`yield_metric` and `target_metric` cannot cause sensors; passive gauges/traps cannot cause upstream actuators), and eliminates cycles greedily to guarantee a valid DAG.
- **`scm_engine.py`:** Fits standardized lag-aligned Ridge mechanisms (and `LogisticRegression` for binary target columns like SKAB `anomaly`) with self-lag equilibrium gain $\gamma_j = (1 - \rho_{jj})^{-1}$ clamped to $[-0.75, 0.75]$, abducts factual noise, quantifies per-ancestor attribution share via single-node restoration, and exports a `<2 KB` `ScmSnapshot`.
- **`recourse_optimizer.py`:** Solves smooth logit-space `SciPy SLSQP` optimization with a slack penalty (`500 * slack^2`) subject to `_safe_actuator_bounds()` (2% span safety margin inside `danger_above`/`danger_below` limits). Never worsens baseline failure risk and verifies zero boundary violations via `check_safety_violations()`.
- **`correlation_foil.py`:** Trains a genuine shallow `XGBoost` model (`max_depth=2`, `colsample_bytree=0.4`, `tree_method="exact"`) on historical rows and selects the top feature purely by native C++ TreeSHAP (`pred_contribs=True`), then runs it through `scm.evaluate_counterfactual()` to quantify how much real causal relief correlation-based alerts actually achieve.

### 3.3 Hybrid Document RAG & LangGraph `Send()` Workflow (`backend/rag/`, `backend/agent/`)
- **`hybrid_rag.py`:** Parses page/section headers from Markdown and extracts text page-by-page from PDFs via `pypdf` (deduplicating stale uploads per `(factory_id, doc_name)`). Computes Reciprocal Rank Fusion (`RRF`) over `BM25Okapi` sparse lexical scores and dense embeddings (`FastEmbed` `BAAI/bge-small-en-v1.5` or offline `TfidfVectorizer` fallback), followed by `TextCrossEncoder` (`Xenova/ms-marco-MiniLM-L-6-v2`) reranking. Strict `factory_id` and session scoping prevents cross-tenant citation leakage.
- **`workflow.py`:** Runs `diagnose_factory`, fans out parallel workers via LangGraph `Send()` (`software_plc_agent` for PLC/process levers, `hardware_dispatch_agent` for LOTO mechanical work orders, `symptom_guard_agent` for up to 3 suppressed false alarms), and merges into `aggregate_joint_plan` which synchronizes `optimize_joint_multi_lever` setpoints into every worker action.

---

## 4. Planned Frontend Architecture (`frontend/` — Milestone 5)

To avoid multi-panel telemetry chart clutter, the planned web frontend divides the viewport into a **70% Spatial Digital Twin Floor** and a **30% Docked Agentic Recovery Terminal**, wired directly to the existing FastAPI routes and `ScmSnapshot` math.

### 4.1 Visual Layout & Design System Tokens
- **Palette (Industrial Control-Room Dark):**
  - Void & Chrome: `#080c12` (canvas void), `#0d131d` (header/HUD chrome), `rgba(13, 19, 29, 0.94)` with `backdrop-filter: blur(10px)` (floating inspector HUD), `#1c2738` (hairline borders).
  - Semantic 3-Face Shading (Top / Left / Right isometric faces):
    - **Controllable Causal Driver:** `#0ea5e9` / `#0369a1` / `#0c4a6e`
    - **Healthy / Stabilized Asset:** `#10b981` / `#047857` / `#064e3b`
    - **Suppressed False-Alarm Trap:** `#f59e0b` / `#b45309` / `#78350f`
    - **Critical / Overheating Cascade:** `#f43f5e` / `#be123c` / `#881337`
  - **Safety Red-Zone Slider Track:** Diagonal crimson hatch marking values beyond `bounds.danger_above` or `bounds.danger_below`.
- **Typography:** `Space Grotesk` (headers), `Inter` (plain-English causal copy), `JetBrains Mono` with `font-variant-numeric: tabular-nums` (telemetry readouts, slider values, terminal transcript).

### 4.2 Interactive 30-Degree Isometric Factory Floor (70% Viewport)
- **Projection:** Uses `manifest.assets[].position_3d` and `manifest.pipes[]` projected at true 30 degrees (`tileW / tileH ≈ 1.732`):
  - `sx = originX + (gx - gy) * (tileW / 2)`
  - `sy = originY + (gx + gy) * (tileH / 2) - gz`
- **Depth Sorting:** Strict Painter's algorithm sorted ascending by `(gx + gy)` so foreground equipment naturally occludes rear conduits.
- **Animated Conduits:** Renders orthogonal/direct pipes from `causal_graph` edges (with fallback to `manifest.pipes`), flowing dashed streams, and discrete packet pulses tinted by upstream risk and `EdgeStatus` (`VERIFIED_CAUSAL` solid vs. `AMBIGUOUS_MEC` dashed amber).
- **Floating Spatial Inspector HUD (On Asset Click):**
  - **Actionable Lever Card:** Slider bounded to `[bounds.min, bounds.max]` with hatched danger zones (`danger_above`/`danger_below`), clickable **SLSQP Optimal Pin** (`action.recommended_value`), and instant `<0.2 ms` browser counterfactual risk/yield update via `ScmSnapshot` (plus debounced `POST /api/what-if` confirmation).
  - **Hardware LOTO Work Order Card:** Displays `safety_warnings` and page-cited SOP excerpts.
  - **Suppressed Symptom Card:** Explains `correlation_foil` (`0.0%` relief) and offers a 1-click `[Jump to Root Cause]` button.

### 4.3 Docked Agentic Recovery Terminal (`>_ causaltwin-copilot`, 30% Viewport)
- Displays structured, color-coded event badges (`[CAUSAL-DAG]`, `[XGBOOST-FOIL]`, `[SLSQP]`, `[LANGGRAPH-FANOUT]`, `[HYBRID-RAG]`) directly synchronized with the 3D floor.
- Supports 1-click command chips and text commands:
  - `/analyze` — Calls `POST /api/analyze` at the current tick and animates discovered causal paths.
  - `/test-foil` — Simulates the `correlation_foil` recommendation via `ScmSnapshot`, showing risk staying critical (`~96%`).
  - `/apply-joint-fix` — Smoothly animates all recommended sliders to `SLSQP` setpoints and updates pipe pulses to emerald.
  - `/sop-manual` — Expands `dispatch_actions[].citations` with clickable document/page previews.
  - `/reset` — Resets sliders to factual baseline values at the active tick.
- Includes a clean **Import Your Own Factory** modal calling `GET /api/factories/template`, `POST /api/factories/import`, and `POST /api/docs/upload`.
