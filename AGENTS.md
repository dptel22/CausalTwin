# AGENTS.md — AI Coding Agent Guide for CausalTwin (`SNH-AI-01`)

Read this file before modifying code or adding features in `causaltwin`. It documents exact workspace commands, file ownership, hard architectural invariants, and the active build boundary.

---

## 1. Current Repository Map

```text
causaltwin/
├── AGENTS.md                         # You are here
├── README.md                         # Project overview, GitDiagram, scorecard & quickstart
├── Dockerfile                        # Non-root Python 3.12.8-slim single-worker image
├── pyproject.toml                    # Dependencies & pytest config (testpaths=["tests"], pythonpath=["."])
├── docs/
│   ├── ARCHITECTURE.md               # Module graph, sequence flow & planned frontend architecture
│   ├── API_REFERENCE.md              # FastAPI REST/SSE contracts & TS ScmSnapshot client spec
│   ├── MODEL_TRAINING_PLAN.md        # Track A CausalTCN + Track B QLoRA fine-tuning & token-metering plan
│   ├── ROADMAP.md                    # Completed milestones (M0-M4) & planned tasks (M5, M5B, M6)
│   └── SUBMISSION_DECK_GUIDE.md      # Official SNH'26 5-section PPT format & 10-item AI Track checklist
├── backend/
│   ├── config.py                     # Settings (BaseSettings): TTLCache, lag/alpha defaults, FastEmbed models
│   ├── main.py                       # FastAPI app (10 endpoints), X-Session-ID TTLCache, SSE stream
│   ├── models/
│   │   ├── __init__.py
│   │   └── schemas.py                # Pydantic v2 domain contracts (FactoryManifest, ScmSnapshot, etc.)
│   ├── ingestion/
│   │   ├── __init__.py
│   │   ├── factory_loader.py         # Bundled factories, raw CSV auto-inference, delimiter & NaN sanitization
│   │   └── stream_replayer.py        # LiveFactoryReplayer cursor + robust MAD z-score computation
│   ├── causal/
│   │   ├── __init__.py
│   │   ├── discovery.py              # PC (Fisher-Z) + lag scan + DirectLiNGAM tie-breaker + physical priors
│   │   ├── scm_engine.py             # LagAlignedInvertibleSCM, noise abduction, counterfactuals, ScmSnapshot
│   │   ├── recourse_optimizer.py     # SciPy SLSQP bounded solver + safety violation checker
│   │   └── correlation_foil.py       # XGBoost + native C++ TreeSHAP (pred_contribs=True) foil
│   ├── rag/
│   │   ├── __init__.py
│   │   └── hybrid_rag.py             # PyPDF/MD parser, BM25Okapi + FastEmbed/TF-IDF RRF + Cross-Encoder
│   ├── agent/
│   │   ├── __init__.py
│   │   └── workflow.py               # LangGraph StateGraph with Send() parallel fan-out workers
│   ├── eval/
│   │   ├── __init__.py
│   │   └── harness.py                # Deterministic schema, recall, safety, parity & latency evaluator
│   └── datasets/
│       ├── multistage_line/          # factory.json, ground_truth.json, telemetry.csv (400 ticks)
│       ├── skab_water_loop/          # factory.json, telemetry.csv (1147 ticks from Skoltech SKAB)
│       └── sops/                     # multistage_line_sop.md, skab_water_loop_sop.md
├── scripts/
│   └── run_eval_harness.py           # CLI verification runner asserting all quality gates
└── tests/
    ├── test_ingestion.py             # M1 tests (4 tests)
    ├── test_causal_engine.py         # M2 tests (3 tests)
    ├── test_rag_and_workflow.py      # M3 tests (2 tests)
    └── test_api.py                   # M4 tests (2 tests)
```

---

## 2. Standard Commands (Always Run Inside `causaltwin/`)

Use the workspace-local `.venv` (`causaltwin/.venv/Scripts/python.exe` on Windows):

```powershell
# 1. Run full test suite (11 tests)
.\.venv\Scripts\python.exe -m pytest -v

# 2. Run deterministic evaluation & schema parity suite
.\.venv\Scripts\python.exe -m scripts.run_eval_harness

# 3. Start local FastAPI backend
.\.venv\Scripts\uvicorn.exe backend.main:app --host 0.0.0.0 --port 8000 --workers 1
```

### Environment Variables
- `CAUSALTWIN_RAG_MODE`:
  - `auto` (default in runtime): uses `FastEmbed` ONNX (`BAAI/bge-small-en-v1.5` + `Xenova/ms-marco-MiniLM-L-6-v2`) when cached or `huggingface.co:443` is reachable; falls back cleanly to offline `BM25Okapi + TF-IDF` when offline.
  - `bm25_tfidf` (set automatically in `test_rag_and_workflow.py`, `test_api.py`, and `scripts/run_eval_harness.py`): forces deterministic fast offline retrieval with zero network calls or ONNX downloads.
- `FASTEMBED_CACHE_PATH`: overrides ONNX model cache directory (defaults to `<tempdir>/causaltwin_fastembed_cache`, set to `/app/.fastembed_cache` in `Dockerfile`).

---

## 3. Hard Architectural Invariants (Do Not Break)

1. **Per-Judge Session & RAG Isolation (`backend/main.py`):**
   - Every session accesses state via `X-Session-ID` backed by `SESSION_STORE` (`TTLCache`, maxsize 32, ttl 900s) and `ctx.rag_engine = get_rag_engine().fork_for_session()`.
   - Never share mutable uploaded CSVs, replayers, SCMs, or SOP RAG chunks across sessions.
   - Run Uvicorn with **`--workers 1`** unless `SESSION_STORE` is externalized to Redis.
2. **Exact Client-Server SCM Numerical Parity (`backend/causal/scm_engine.py` & `docs/API_REFERENCE.md`):**
   - `LagAlignedInvertibleSCM.export_scm_snapshot()` exports `<2 KB` JSON (`topo_order`, `factual_values`, `mechanisms` with `gamma`, `is_logit`, `weights`).
   - Any browser/TypeScript evaluator MUST mirror `evaluate_counterfactual()` identically (logit-space propagation for target risk metrics with `1e-4` clamp and `[-30, 30]` sigmoid clip). Current verified max error is `<= 4e-07` (harness gate: `< 1e-4`).
3. **Physical Safety Bounds & Healthy Control Restraint (`backend/causal/recourse_optimizer.py` & `backend/causal/scm_engine.py`):**
   - `_safe_actuator_bounds()` enforces a `2%` span margin inward from `danger_above` / `danger_below` (including negative bounds). Never loosen or bypass `check_safety_violations()`.
   - Healthy baselines (`baseline_risk < 0.15` in `decompose_root_causes()` and `_fan_out_workers()`) MUST emit **zero** actionable interventions.
4. **Honest Correlation Foil (`backend/causal/correlation_foil.py`):**
   - `evaluate_correlation_foil()` must select the top feature strictly from `XGBoost` native TreeSHAP (`pred_contribs=True`, tie-broken by `|Pearson r|`) without peeking at `manifest.pipes`, `domain_type`, or `ground_truth.json`.
   - Zero `shap`/`numba` dependency bloat—keep native `xgboost` `pred_contribs=True`.
5. **Security & Upload Validation (`backend/main.py` & `backend/ingestion/factory_loader.py`):**
   - Keep `_SAFE_ID_RE` (`^[a-zA-Z0-9_-]+$`) checks to prevent path traversal on `factory_id`.
   - Enforce upload caps (`MAX_CSV_BYTES = 15 MB`, `MAX_MANIFEST_BYTES = 1 MB`, `MAX_SOP_BYTES = 15 MB`) and explicit HTTP `400`/`404`/`413`/`422` errors (never bare 500s on invalid CSVs, PDFs, or output-metric interventions).

---

## 4. Handoff Status for Next Agents

- **Backend (M0–M4) is complete and verified.** Treat `backend/main.py` endpoints and `backend/models/schemas.py` contracts as stable unless an explicit API extension is required.
- **Next Active Target (M5 — `frontend/`):** Build the interactive Vite + React + TypeScript UI consuming `GET /api/factories`, `GET /api/factories/{id}/manifest`, `GET /api/factories/{id}/tick`, `GET /api/stream/{id}`, `POST /api/analyze`, `POST /api/what-if`, `POST /api/factories/import`, and `POST /api/docs/upload` per [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/ROADMAP.md](docs/ROADMAP.md).
- After any code change, always re-run `.\.venv\Scripts\python.exe -m pytest -v` and `.\.venv\Scripts\python.exe -m scripts.run_eval_harness`.
