# CausalTwin (`SNH-AI-01`) — Active Causal Root-Cause & Counterfactual Recourse Engine

**CausalTwin** discovers *why* industrial systems fail rather than only predicting *that* they will fail. When ten sensors alarm together during a cascading failure, correlation-based machine learning blames whichever downstream gauge correlates most strongly—yielding `~0%` real recovery.

CausalTwin isolates upstream drivers from downstream symptoms using time-lagged causal discovery, computes safety-bounded multi-lever interventions via **SciPy SLSQP**, coordinates parallel domain workers in **LangGraph** backed by **Hybrid Document RAG** (`BM25 + FastEmbed + Cross-Encoder`), exports a `<2 KB` **Structural Causal Model snapshot** targeting `<0.2 ms` client "What-If" sliders (`<= 4e-07` M0–M4 Python parity verified), and pairs a **Deterministic Math Firewall** with **Meta Llama API** vision/copilot workflows and a domain-agnostic **PyTorch `CausalTCN` (ONNX)**.

---

## System Architecture (GitDiagram Overview)

```mermaid
flowchart TB
    subgraph FE["Client Layer (frontend/ — B2B Industrial SaaS, Hallmark Rim: night)"]
        LAND["/ Overview Landing Page<br/>Interactive Animated Mini-P&amp;ID + 5-Plant Quick-Launch"]
        PID["/app Control Room Simulator<br/>Nested Plant Sidebar + 2D P&amp;ID / Lazy 3D Twin / Table"]
        TERM["Operator Inspector &amp; Assistant<br/>Controls, Root-Cause Actions, SOP Q&amp;A, CMMS Export"]
        VAL_UI["/validation Validation &amp; FAQ<br/>Live SOP/Safety Check, Stress-Test Runner, FAQ &amp; Benchmarks"]
        CONT_UI["/contact Plant Pilot &amp; Integration<br/>B2B Engineering Inquiry Form &amp; Pilot Scope"]
    end

    subgraph API["FastAPI Gateway (backend/main.py — --workers 1)"]
        HTTP["REST + SSE (?session_id= + live-monitor)<br/>X-Session-ID TTLCache Isolation"]
    end

    subgraph ING["1. Ingestion, Live Simulator & Temporal ML"]
        LOAD["factory_loader.py & enterprise_loader.py<br/>Bundled Enterprise + CSV Caps (50k/64) + Preview"]
        TCN["causal_tcn_infer.py<br/>Channel-Independent ONNX Risk Encoder + Live Sliding Window"]
        REP["stream_replayer.py & live_signal.py<br/>Replay + Live AR(1) Simulator & Random Chaos Engine"]
    end

    subgraph CAUSAL["2. Deterministic Causal Core (backend/causal/)"]
        DISC["discovery.py<br/>PC Fisher-Z + Lag Scan + DirectLiNGAM"]
        SCM["scm_engine.py<br/>LagAlignedInvertibleSCM & ScmSnapshot Export"]
        OPT["recourse_optimizer.py<br/>SLSQP Single & Joint Multi-Lever Solver"]
        FOIL["correlation_foil.py<br/>XGBoost + Native C++ TreeSHAP Foil"]
    end

    subgraph AGENT["3. Parallel Dispatch, RAG & Math-Firewalled AI"]
        LG["workflow.py<br/>LangGraph Send() + Session CachePolicy [M4B]"]
        RAG["hybrid_rag.py<br/>PyPDF/MD + BM25 + Pre-Baked FastEmbed + Cross-Encoder"]
        LLM["backend/llm/ [M4B]<br/>Meta Llama API (Llama-4-Maverick P&ID + Copilot) + Ollama Q4_K_M"]
        WO["backend/export/work_order.py [M4B]<br/>CMMS JSON + LOTO Ticket Export"]
    end

    subgraph EVAL["4. Verification (backend/eval/, scripts/)"]
        HARN["harness.py & run_eval_harness.py<br/>6-Layer Scorecard -> artifacts/eval_scorecard.json"]
    end

    FE -->|"REST / SSE / Multipart Upload"| HTTP
    HTTP --> LOAD & REP & LLM & WO & HARN
    LOAD --> TCN
    HTTP --> LG
    HTTP -->|"Cached SCM Simulation"| SCM
    REP -->|"Telemetry Window"| LG
    LG --> DISC --> SCM
    SCM --> OPT & FOIL
    LG -->|"Scoped SOP Queries"| RAG
    LLM -->|"Verified Against"| OPT & RAG
    SCM -.->|"ScmSnapshot (<2 KB)"| PID
    HARN -->|"Verifies End-to-End"| LG
```

---

## What Is Built vs. Parallel Active Tracks

| Milestone | Scope | Status | Key Modules |
| :--- | :--- | :---: | :--- |
| **M0 — Project Foundation** | Repo structure, settings, `pyproject.toml`, `.gitignore` | **Complete** | [backend/config.py](backend/config.py), [pyproject.toml](pyproject.toml) |
| **M1 — Ingestion & Datasets** | Pydantic v2 contracts, Skoltech `SKAB` real loop, `multistage_line` cascade, raw CSV auto-importer, tick replayer | **Complete** | [backend/models/schemas.py](backend/models/schemas.py), [backend/ingestion/factory_loader.py](backend/ingestion/factory_loader.py), [backend/ingestion/stream_replayer.py](backend/ingestion/stream_replayer.py) |
| **M2 — Causal & Recourse Core** | `PC (Fisher-Z)` + lag scan + `DirectLiNGAM`, lag-aligned SCM, `<2 KB` `ScmSnapshot`, `SciPy SLSQP` solver, `XGBoost` native TreeSHAP foil | **Complete** | [backend/causal/discovery.py](backend/causal/discovery.py), [backend/causal/scm_engine.py](backend/causal/scm_engine.py), [backend/causal/recourse_optimizer.py](backend/causal/recourse_optimizer.py), [backend/causal/correlation_foil.py](backend/causal/correlation_foil.py) |
| **M3 — Hybrid RAG & LangGraph** | Page-aware `pypdf`/Markdown ingestion, `BM25` + `FastEmbed`/TF-IDF RRF + Cross-Encoder reranking, `LangGraph Send()` dispatch | **Complete** | [backend/rag/hybrid_rag.py](backend/rag/hybrid_rag.py), [backend/agent/workflow.py](backend/agent/workflow.py) |
| **M4 — FastAPI, Eval & Docker** | Session-isolated API (`X-Session-ID` `TTLCache`), SSE tick stream, `/api/what-if`, deterministic eval harness, non-root `Dockerfile` | **Complete** | [backend/main.py](backend/main.py), [backend/eval/harness.py](backend/eval/harness.py), [Dockerfile](Dockerfile) |
| **M4B — Meta Llama API & Hardening** | SSE `?session_id=`, CSV `?preview=true` + `50k/64` caps, `DELETE`, pre-baked `FastEmbed`, `Llama-4-Maverick` P&ID vision, firewalled Copilot, CMMS export, `/api/eval/summary` | **Complete** | [backend/llm/](backend/llm/), [backend/export/work_order.py](backend/export/work_order.py), [backend/main.py](backend/main.py) |
| **M5 — 2D Hallmark P&ID UI** | React + TypeScript app, SVG + `dagre` P&ID schematic, `<0.2 ms` target sliders, Inspector & Assistant Dock, Import & WO modals | **Complete** | [frontend/](frontend/) ([ARCHITECTURE.md](docs/ARCHITECTURE.md) §4) |
| **M5B — `CausalTCN` & 6-Layer Eval** | Channel-independent ONNX `CausalTCN` (35 `SKAB` files, RTX 4050) + SFT dataset & Colab notebook + 6-layer evaluation scorecard (`scripts/run_eval_harness.py`) | **Complete** *(Colab T4 QLoRA weights optional)* | [scripts/train_causal_tcn.py](scripts/train_causal_tcn.py), [backend/ml/causal_tcn_infer.py](backend/ml/causal_tcn_infer.py), [artifacts/eval_scorecard.json](artifacts/eval_scorecard.json) |
| **v3.2–v3.3 — Enterprise & Live Monitor** | Multi-factory connected enterprise DAG (`apex_industrial_corp`), continuous `CausalTCN` + AR(1) live stream, chaos testbed, foil vs. causal fixes, external `/ingest` | **Complete** | [backend/causal/enterprise_scm.py](backend/causal/enterprise_scm.py), [backend/ingestion/live_signal.py](backend/ingestion/live_signal.py), [frontend/src/components/EnterpriseTopologyCanvas.tsx](frontend/src/components/EnterpriseTopologyCanvas.tsx) |
| **v4.0 — 5-Plant Robotics, DT-CBF, Lazy 3D & Harness** | Added 5th unit (`apex_robotics_cell`, 7 tie-lines), DT-CBF safety barrier margins across Python & Node, lazy-loaded `three-vendor` 3D Twin (`FactoryTwin3D.tsx`), permanent verification playbooks (`docs/verification/`) & 7-gate `scripts/verify_all.mjs` | **Complete** | [server/causalEngine.ts](server/causalEngine.ts), [frontend/src/components/FactoryTwin3D.tsx](frontend/src/components/FactoryTwin3D.tsx), [scripts/verify_all.mjs](scripts/verify_all.mjs) |
| **v4.1 — Human-First SaaS UX, 2D Flow Transitions & WebGL Disposal** | 4-route B2B SaaS navigation (`/`, `/app`, `/validation`, `/contact`, `/about` redirect), decluttered single-purpose `/app` control room (nested `Plant Overview` sidebar + collapsible `Simulation Tools`, nominal-silent alert/LOTO strip, unified bottom canvas toolbar), upgraded 2D SVG flow/port CSS transitions (`EnterpriseTopologyCanvas`, `PidCausalSchematic`), plain-English `humanLabels.ts` translator, and exhaustive deduplicated WebGL `.dispose()` cleanup (`threeDispose.ts`) | **Complete** | [frontend/src/lib/threeDispose.ts](frontend/src/lib/threeDispose.ts), [frontend/src/lib/humanLabels.ts](frontend/src/lib/humanLabels.ts), [frontend/src/pages/ContactPage.tsx](frontend/src/pages/ContactPage.tsx), [frontend/src/pages/AboutEvalPage.tsx](frontend/src/pages/AboutEvalPage.tsx) |
| **v5.0 — Meta Muse Core Trio, Nonlinear 3-Track Remediation & Plug-and-Play Multimodal Onboarding** | Meta Muse router (`muse-ember-1.0`, `muse-spark-1.3-contributor`, on-site `muse-glimmer-30b` edge + deterministic 7-tool engine, `$5/session` spend cap, SHA-256 caching), proactive 7-tool Assistant with inline actions & Multimodal Schematic Upgrade Advisor (instant Before/After SVG Schematic Diff), plug-and-play generalized import (`CSV/TSV/JSON/NDJSON` + schematic + SOP + partial-bundle 200-tick correlated starter twin + 2 sample bundles), compact collapsible `FloatingIncidentDrawer` (`max-width: 404px`, `max-height: 50vh`), nonlinear 3-step remediation (PLC stabilization ramp + IEC 61131-3 firmware diff + department-routed stateful LOTO tickets), and live-aware Work Order export | **Complete** | [server/metaMuseClient.ts](server/metaMuseClient.ts), [server/multimodalIngestor.ts](server/multimodalIngestor.ts), [server/v5ToolsAndPhysics.ts](server/v5ToolsAndPhysics.ts), [frontend/src/components/FloatingIncidentDrawer.tsx](frontend/src/components/FloatingIncidentDrawer.tsx), [frontend/src/components/SchematicDiffCard.tsx](frontend/src/components/SchematicDiffCard.tsx) |
| **M6 — Packaging & Demo** | Single-container SPA serving (`frontend/dist`), live E2E probe, 5-section SNH'26 deck | **In Progress** *(SPA serving, 7-gate harness & Chromium E2E verified; pitch deck pending)* | See [docs/ROADMAP.md](docs/ROADMAP.md) & [docs/SUBMISSION_DECK_GUIDE.md](docs/SUBMISSION_DECK_GUIDE.md) |

---

## Measured Verification Scorecard (`v4.1`)

Every value below comes directly from observed runs of `npm run verify:live`, `pytest -v`, `vitest`, and `python -m scripts.run_eval_harness`:

- **Master Automated Harness (`npm run verify:live`):** **`7 / 7` gates passed** (`0` failures):
  1. Python Static & Contract Parity (`scripts/verify_python_parity.py`): `50` files compiled, `0` warnings, `0` errors.
  2. CSS Token, Security & Copy Hygiene: `0` issues (`77` CSS custom properties verified, XSS/secret hygiene clean).
  3. Dual TypeScript Lint (`npm run lint`): `tsconfig.json` + `frontend/tsconfig.json` clean (`0` errors).
  4. Node Server Math, DT-CBF & API Tests (`server/causal.test.ts`): **`6 / 6` passed**.
  5. Frontend Vitest Suite (`frontend/vite.config.ts`): **`28 / 28` passed** across 5 test files (`scmEvaluator.test.ts`, `client.test.ts`, `dagLayout.test.ts`, `uiHelpers.test.ts`, `components.test.tsx`).
  6. Production Build & Three.js Lazy-Split Audit: Clean Vite build with `three-vendor` isolated & lazy-loaded (`0` Three.js bytes on `/` or 2D `/app`).
  7. Live HTTP/API Contract & Isolation Smoke (`http://localhost:3000`): All v4.0+ REST, DT-CBF, chaos/LOTO, stress-test validation, path-traversal, and session isolation checks passed.
- **Headless Chromium Visual & Lifecycle Verification (`playwright-cli` at `1440×900`):** Verified `/` (Dark), `/app` Plant Overview (Dark & Light), `/app?factory=apex_chemical` 2D P&ID + Actions tab + 3D Twin lazy mount/unmount disposal, `/validation`, and `/contact` with **`0` console errors and `0` warnings**.
- **Python Backend Pytest Suite (`.venv` on Python 3.12):** **`45 / 45` passed** in `11.09s` across 10 test modules (`test_enterprise_engine.py`, `test_enterprise_api.py`, `test_live_monitor_and_chaos.py`, `test_causal_tcn.py`, `test_llm_firewall.py`, `test_m4b_api.py`, `test_m5b_eval.py`).
- **Evaluation Harness (`python -m scripts.run_eval_harness`):**
  - `schema_pass_rate`: **`1.00`** (`100%` Pydantic v2 serialization validity)
  - `mean_root_cause_recall`: **`1.00`** (`100%` across fault & healthy negative controls)
  - `mean_latency_ms`: **`86.49 ms`** (`process_rss_mb: 386.47 MB`)

| Benchmark Case | Risk Before | Risk After Joint SLSQP Fix | Root-Cause Recall | Trap Suppressed | Client SCM Max Abs Error | Latency (`bm25_tfidf`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **`multistage_line@t350`** *(Concurrent PLC + Pump + Oven)* | `96.53%` | **`5.01%`** | `1.00` | `True` (`8` SOP citations) | `2.5e-07` | `178.88 ms` |
| **`multistage_line@t80`** *(Healthy negative control)* | `2.46%` | **`2.46%`** *(0 false fixes)* | `1.00` | `True` | `0.0` | `37.55 ms` |
| **`skab_water_loop@t650`** *(Real Skoltech SKAB physical fault)* | `100.0%` | **`5.00%`** | `1.00` | `True` (`4` SOP citations) | `4.0e-07` | `43.04 ms` |

---

## Quickstart (Local Python 3.12 & Docker)

### Local Run (Using the Workspace `.venv`)
```powershell
# Run full test suite
.\.venv\Scripts\python.exe -m pytest -v

# Run evaluation scorecard
.\.venv\Scripts\python.exe -m scripts.run_eval_harness

# Start session-isolated FastAPI server (single worker required for in-process TTLCache)
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 0.0.0.0 --port 8000 --workers 1
```
Interactive OpenAPI docs live at `http://127.0.0.1:8000/docs`.

### Docker Run
```bash
docker build -t causaltwin-backend .
docker run -p 8000:8000 -e CAUSALTWIN_RAG_MODE=auto -e LLAMA_API_KEY="$LLAMA_API_KEY" causaltwin-backend
```

---

## Repository Documentation Index

- **[AGENTS.md](AGENTS.md)** — Agent onboarding, **parallel Backend/Frontend file ownership**, invariants, and env configuration.
- **[docs/designs/causaltwin_v2_concepts_brief.md](docs/designs/causaltwin_v2_concepts_brief.md)** — EGM brainstorm synthesis, resolved contradictions, and rejected alternatives.
- **[docs/designs/causaltwin_v2_design.md](docs/designs/causaltwin_v2_design.md)** — Authoritative EGM technical specification, CUJs, and file-by-file plan.
- **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** — Backend module graph, sequence diagram, and **Hallmark `Rim: night` 2D P&ID UI spec** (`frontend/`).
- **[docs/API_REFERENCE.md](docs/API_REFERENCE.md)** — Frozen REST/SSE contract (M0–M4 + M4B/M5B) and TypeScript `ScmSnapshot` reference evaluator.
- **[docs/EVALUATION_SPEC.md](docs/EVALUATION_SPEC.md)** — 6-layer inbuilt AI engineering metrics, ablations, token telemetry, and release gates.
- **[docs/MODEL_TRAINING_PLAN.md](docs/MODEL_TRAINING_PLAN.md)** — Channel-independent `CausalTCN` (RTX 4050) + Meta Llama API teacher $\to$ Colab T4 QLoRA `Llama-3.2-3B-Instruct`.
- **[docs/SKILLS_AND_MCPS_PLAYBOOK.md](docs/SKILLS_AND_MCPS_PLAYBOOK.md)** — Per-task audit of best skills & MCP servers vs. intentionally excluded tooling.
- **[docs/ROADMAP.md](docs/ROADMAP.md)** — Conflict-free parallel checklist for Backend Agent (`M4B`/`M5B`), Frontend Agent (`M5`), and `M6`.
- **[docs/SUBMISSION_DECK_GUIDE.md](docs/SUBMISSION_DECK_GUIDE.md)** — Slide-by-slide mapping to the official SNH'26 PPT structure and 10-item AI Track checklist.
