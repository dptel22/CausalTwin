# CausalTwin (`SNH-AI-01`) — Active Causal Root-Cause & Counterfactual Recourse Engine

**CausalTwin** discovers *why* complex industrial systems fail rather than merely predicting *that* they will fail. When ten sensors spike together during a cascading failure, conventional machine-learning monitors blame whichever downstream gauge correlates most strongly—wasting critical recovery time on symptoms that yield `~0%` relief.

CausalTwin separates upstream causal drivers from downstream symptoms using time-lagged causal discovery, computes safety-bounded minimum interventions via **SciPy SLSQP**, fans out parallel domain agents in **LangGraph** grounded in **Hybrid Document RAG** (`BM25 + FastEmbed + Cross-Encoder`), and exports a `<2 KB` **Structural Causal Model snapshot** for exact `60 FPS` browser-side "What-If" simulation.

---

## System Architecture (GitDiagram Overview)

```mermaid
flowchart TB
    subgraph FE["Planned Client Layer (frontend/ — Milestone 5)"]
        ISO["30-deg Isometric Factory Floor<br/>3-Face Extruded Assets & Animated Pipes"]
        HUD["Floating Spatial Inspector HUD<br/>Safety Red-Zone Sliders & 0.2ms SCM Mirror"]
        TERM["Recovery Terminal (&gt;_ causaltwin-copilot)<br/>Slash Commands & Cited Dispatch Cards"]
    end

    subgraph API["FastAPI Gateway (backend/main.py)"]
        HTTP["REST + SSE Endpoints<br/>X-Session-ID TTLCache Isolation"]
    end

    subgraph ING["1. Ingestion & Replay (backend/ingestion/)"]
        LOAD["factory_loader.py<br/>Bundled Factories & Zero-Config CSV Import"]
        REP["stream_replayer.py<br/>Tick Cursor & Robust MAD Z-Scores"]
    end

    subgraph CAUSAL["2. Causal Engine (backend/causal/)"]
        DISC["discovery.py<br/>PC Fisher-Z + Lag Scan + DirectLiNGAM"]
        SCM["scm_engine.py<br/>LagAlignedInvertibleSCM & ScmSnapshot Export"]
        OPT["recourse_optimizer.py<br/>SLSQP Single & Joint Multi-Lever Solver"]
        FOIL["correlation_foil.py<br/>XGBoost + Native C++ TreeSHAP Foil"]
    end

    subgraph AGENT["3. Parallel Agentic Dispatch & RAG (backend/agent/, backend/rag/)"]
        LG["workflow.py<br/>LangGraph Send() Parallel Fan-Out"]
        RAG["hybrid_rag.py<br/>PyPDF/MD + BM25 + FastEmbed + Cross-Encoder"]
    end

    subgraph EVAL["4. Verification (backend/eval/, scripts/)"]
        HARN["harness.py & run_eval_harness.py<br/>Schema, Recall, Parity & Latency Gates"]
    end

    FE -->|"REST / SSE / Multipart Upload"| HTTP
    HTTP --> LOAD & REP
    HTTP --> LG
    HTTP -->|"Cached SCM Simulation"| SCM
    REP -->|"Telemetry Window"| LG
    LG --> DISC --> SCM
    SCM --> OPT & FOIL
    LG -->|"Scoped SOP Queries"| RAG
    SCM -.->|"ScmSnapshot (<2 KB)"| HUD
    EVAL -->|"Verifies End-to-End"| LG
```

---

## What Is Built vs. What Is Next

| Milestone | Scope | Status | Key Modules |
| :--- | :--- | :---: | :--- |
| **M0 — Project Foundation** | Repo structure, settings, `pyproject.toml`, clean `.gitignore` | **Complete** | [backend/config.py](backend/config.py), [pyproject.toml](pyproject.toml) |
| **M1 — Ingestion & Datasets** | Pydantic v2 contracts, Skoltech `SKAB` real loop, `multistage_line` cascade, raw CSV auto-importer, tick replayer | **Complete** | [backend/models/schemas.py](backend/models/schemas.py), [backend/ingestion/factory_loader.py](backend/ingestion/factory_loader.py), [backend/ingestion/stream_replayer.py](backend/ingestion/stream_replayer.py) |
| **M2 — Causal & Recourse Core** | `PC (Fisher-Z)` + lag scan + `DirectLiNGAM`, lag-aligned SCM, `<2 KB` `ScmSnapshot`, `SciPy SLSQP` bounded solver, `XGBoost` native TreeSHAP foil | **Complete** | [backend/causal/discovery.py](backend/causal/discovery.py), [backend/causal/scm_engine.py](backend/causal/scm_engine.py), [backend/causal/recourse_optimizer.py](backend/causal/recourse_optimizer.py), [backend/causal/correlation_foil.py](backend/causal/correlation_foil.py) |
| **M3 — Hybrid RAG & LangGraph** | Page-aware `pypdf`/Markdown ingestion, `BM25` + `FastEmbed`/TF-IDF RRF + Cross-Encoder reranking, `LangGraph` `Send()` parallel dispatch | **Complete** | [backend/rag/hybrid_rag.py](backend/rag/hybrid_rag.py), [backend/agent/workflow.py](backend/agent/workflow.py) |
| **M4 — FastAPI, Eval & Docker** | Session-isolated API (`X-Session-ID` `TTLCache`), SSE live stream, `/api/what-if` self-healing SCM cache, deterministic eval harness, non-root `Dockerfile` | **Complete** | [backend/main.py](backend/main.py), [backend/eval/harness.py](backend/eval/harness.py), [Dockerfile](Dockerfile) |
| **M5 — Spatial Isometric Frontend** | Interactive 30-deg isometric factory floor, `<0.2 ms` client `ScmSnapshot` sliders with safety red-zones, docked `causaltwin-copilot` terminal, CSV import modal | **Next** | Planned under `frontend/` (see [docs/ROADMAP.md](docs/ROADMAP.md)) |
| **M5B — Custom Model Training & QLoRA** | PyTorch `CausalTCN` trained across all 35 `waico/SKAB` experiments + QLoRA fine-tuned `Qwen3` grounded copilot (`Unsloth + TRL`) + token-metering telemetry | **Next** | See [docs/MODEL_TRAINING_PLAN.md](docs/MODEL_TRAINING_PLAN.md) |
| **M6 — Deployment & Demo** | Full-stack containerization, concurrent session load check, SNH'26 submission deck & 3-min demo | **Planned** | See [docs/ROADMAP.md](docs/ROADMAP.md) & [docs/SUBMISSION_DECK_GUIDE.md](docs/SUBMISSION_DECK_GUIDE.md) |

---

## Measured Verification Scorecard

Every number below is directly measured by running `pytest -v` and `python -m scripts.run_eval_harness` against the current codebase (`CAUSALTWIN_RAG_MODE=bm25_tfidf` offline deterministic mode):

- **Unit & Integration Tests (`pytest -v`):** **11 / 11 passed** in `6.16s` covering ingestion edge cases, causal discovery, client-side SCM parity, Hybrid RAG PDF/Markdown deduplication, LangGraph parallel dispatch, and multi-tenant FastAPI isolation.
- **Evaluation Harness (`python -m scripts.run_eval_harness`):**
  - `schema_pass_rate`: **1.00** (`100%` Pydantic v2 serialization validity)
  - `mean_root_cause_recall`: **1.00** (`100%` across fault & healthy negative controls)
  - `mean_latency_ms`: **82.98 ms** (`process_rss_mb: 370.07 MB`)

| Benchmark Case | Risk Before | Risk After Joint SLSQP Fix | Root-Cause Recall | Trap Suppressed | Client SCM Max Abs Error | Latency |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **`multistage_line@t350`** *(Concurrent PLC + Pump + Oven)* | `96.53%` | **`5.01%`** | `1.00` | `True` (`8` SOP citations) | `2.5e-07` | `173.85 ms` |
| **`multistage_line@t80`** *(Healthy negative control)* | `2.46%` | **`2.46%`** *(0 false fixes)* | `1.00` | `True` | `0.0` | `37.99 ms` |
| **`skab_water_loop@t650`** *(Real Skoltech SKAB physical fault)* | `100.0%` | **`5.00%`** | `1.00` | `True` (`4` SOP citations) | `4.0e-07` | `37.09 ms` |

---

## Quickstart (Local Python 3.12 & Docker)

### Local Run (Using the Workspace `.venv`)
```powershell
# Run full test suite (11 tests)
.\.venv\Scripts\python.exe -m pytest -v

# Run deterministic evaluation scorecard
.\.venv\Scripts\python.exe -m scripts.run_eval_harness

# Start session-isolated FastAPI server (single worker required for in-process TTLCache)
.\.venv\Scripts\uvicorn.exe backend.main:app --host 0.0.0.0 --port 8000 --workers 1
```

Once running, open interactive OpenAPI docs at `http://127.0.0.1:8000/docs`.

### Docker Run
```bash
docker build -t causaltwin-backend .
docker run -p 8000:8000 -e CAUSALTWIN_RAG_MODE=auto causaltwin-backend
```

---

## Repository Documentation Index

- **[AGENTS.md](AGENTS.md)** — Onboarding guide for AI coding agents: exact workspace commands, architecture invariants, safety rules, and M5 frontend handoff boundaries.
- **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** — Deep technical design of the causal discovery/recourse backend, LangGraph `Send()` orchestration, Hybrid RAG pipeline, and the planned 30-degree Isometric UI + Recovery Terminal.
- **[docs/API_REFERENCE.md](docs/API_REFERENCE.md)** — Exact contract for all 10 FastAPI REST/SSE endpoints, session headers, Pydantic schemas, and the reference TypeScript `ScmSnapshot` evaluator.
- **[docs/ROADMAP.md](docs/ROADMAP.md)** — Grounded checklist of completed backend capabilities and exact next build tasks for Milestone 5 (`frontend/`), Milestone 5B (Model Training & QLoRA), and Milestone 6 (Deployment & Demo).
- **[docs/MODEL_TRAINING_PLAN.md](docs/MODEL_TRAINING_PLAN.md)** — Detailed blueprint for training PyTorch `CausalTCN` on all 35 real `waico/SKAB` experiments, QLoRA fine-tuning (`Qwen3-1.7B`/`4B` via Unsloth & TRL) within RTX 4050 6 GB / Colab T4 VRAM budgets, and token metering.
- **[docs/SUBMISSION_DECK_GUIDE.md](docs/SUBMISSION_DECK_GUIDE.md)** — Slide-by-slide mapping to the official SNH'26 PPT structure and 10-item AI Track checklist.
