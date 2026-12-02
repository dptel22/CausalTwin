# CausalTwin (`SNH-AI-01`) — Active Causal Root-Cause & Counterfactual Recourse Engine

**CausalTwin** discovers *why* industrial systems fail rather than only predicting *that* they will fail. When ten sensors alarm together during a cascading failure, correlation-based machine learning blames whichever downstream gauge correlates most strongly—yielding `~0%` real recovery.

CausalTwin isolates upstream drivers from downstream symptoms using time-lagged causal discovery, computes safety-bounded multi-lever interventions via **SciPy SLSQP**, coordinates parallel domain workers in **LangGraph** backed by **Hybrid Document RAG** (`BM25 + FastEmbed + Cross-Encoder`), exports a `<2 KB` **Structural Causal Model snapshot** targeting `<0.2 ms` client "What-If" sliders (`<= 4e-07` M0–M4 Python parity verified), and pairs a **Deterministic Math Firewall** with **Meta Llama API** vision/copilot workflows and a domain-agnostic **PyTorch `CausalTCN` (ONNX)**.

---

## System Architecture (GitDiagram Overview)

```mermaid
flowchart TB
    subgraph FE["Client Layer (frontend/ — Hallmark Rim: night 2D Control Room)"]
        LAND["/ Landing Page<br/>Correlation vs. Causation Visual Hook"]
        PID["/app Enterprise Map & 2D P&ID Control Room<br/>SVG + dagre + Live Demo Stage Bar + TCN Chips"]
        TERM["Inspector & Copilot Dock<br/>Levers + Live RAG/Safety Audit + Export WO"]
        EVAL_UI["/about Live AI Evaluation Page<br/>Hydrated via GET /api/eval/summary"]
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
| **M5 — 2D Hallmark P&ID UI** | React + TypeScript 3-route app (`/`, `/app`, `/about`), SVG + `dagre` P&ID schematic, `<0.2 ms` target sliders, Inspector & Copilot Dock, Import & WO modals | **Complete** | [frontend/](frontend/) ([ARCHITECTURE.md](docs/ARCHITECTURE.md) §4) |
| **M5B — `CausalTCN` & 6-Layer Eval** | Channel-independent ONNX `CausalTCN` (35 `SKAB` files, RTX 4050) + SFT dataset & Colab notebook + 6-layer evaluation scorecard (`scripts/run_eval_harness.py`) | **Complete** *(Colab T4 QLoRA weights optional)* | [scripts/train_causal_tcn.py](scripts/train_causal_tcn.py), [backend/ml/causal_tcn_infer.py](backend/ml/causal_tcn_infer.py), [artifacts/eval_scorecard.json](artifacts/eval_scorecard.json) |
| **v3.2 — Enterprise Multi-Factory Twin** | 4-factory connected enterprise DAG (`apex_industrial_corp`: Utilities -> Coating Line -> Curing/SKAB -> Chemical Reactor), tie-line cascades, 3-pane Obsidian Dark Mode Control Room | **Complete** | [backend/causal/enterprise_scm.py](backend/causal/enterprise_scm.py), [backend/ingestion/enterprise_loader.py](backend/ingestion/enterprise_loader.py), [frontend/src/components/EnterpriseTopologyCanvas.tsx](frontend/src/components/EnterpriseTopologyCanvas.tsx) |
| **v3.3 — Live Monitor, Chaos & RAG Proofs** | Continuous live `CausalTCN` ONNX + AR(1) enterprise stream, hidden-ground-truth random chaos testbed, foil vs. causal live remediation, external `/ingest`, live RAG/Firewall audit UI | **Complete** | [backend/ingestion/live_signal.py](backend/ingestion/live_signal.py), [frontend/src/components/LiveDemoStageBar.tsx](frontend/src/components/LiveDemoStageBar.tsx), [tests/test_live_monitor_and_chaos.py](tests/test_live_monitor_and_chaos.py) |
| **M6 — Packaging & Demo** | Single-container FastAPI SPA serving (`frontend/dist`), live E2E probe, 5-section SNH'26 deck | **In Progress** *(SPA serving & probe verified; pitch deck pending)* | See [docs/ROADMAP.md](docs/ROADMAP.md) & [docs/SUBMISSION_DECK_GUIDE.md](docs/SUBMISSION_DECK_GUIDE.md) |

---

## Measured Verification Scorecard (`v3.3`)

Every value below comes directly from running `pytest -v`, `vitest`, and `python -m scripts.run_eval_harness` under deterministic offline verification:

- **Backend Unit & Integration Tests (`.\.venv\Scripts\python.exe -m pytest -v`):** **`45 / 45` passed** in `11.09s` across 10 test modules (including `test_enterprise_engine.py`, `test_enterprise_api.py`, `test_live_monitor_and_chaos.py`, `test_causal_tcn.py`, `test_llm_firewall.py`, `test_m4b_api.py`, `test_m5b_eval.py`).
- **Frontend Verification (`npx tsc --noEmit`, `npm test -- --run`, `npm run build`):** `0` TypeScript errors, **`25 / 25` Vitest tests passed** across 4 test files, and clean Vite production bundle built to `frontend/dist/`.
- **Evaluation Harness (`.\.venv\Scripts\python.exe -m scripts.run_eval_harness`):**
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
