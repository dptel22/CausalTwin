# AGENTS.md — AI Coding Agent Guide for CausalTwin (`SNH-AI-01`)

Read this file before modifying code or adding features in `CausalTwin`. It defines workspace commands, **parallel Backend vs. Frontend file ownership**, hard architectural invariants, and environment configuration.

---

## 1. Repository Map (Implemented `M0–M4` & Planned Parallel `M4B`/`M5`/`M5B`)

```text
CausalTwin/
├── AGENTS.md                         # You are here
├── README.md                         # Overview, GitDiagram, verified scorecard & doc index
├── Dockerfile                        # Non-root Python 3.12-slim single-worker image ([M4B.1]: pre-baked FastEmbed + COPY artifacts)
├── pyproject.toml                    # Dependencies & pytest config (testpaths=["tests"], pythonpath=["."])
├── docs/
│   ├── ARCHITECTURE.md               # Module graph, sequence flow & Hallmark Rim: night 2D P&ID UI spec
│   ├── API_REFERENCE.md              # Frozen Backend <-> Frontend REST/SSE contracts & TypeScript client spec
│   ├── EVALUATION_SPEC.md            # 6-layer automated AI evaluation metrics, ablations & release gates
│   ├── MODEL_TRAINING_PLAN.md        # Track A CausalTCN (ONNX) + Track B Meta API -> Colab QLoRA Llama-3.2-3B
│   ├── ROADMAP.md                    # Completed (M0-M4) & parallel Backend (M4B/M5B) + Frontend (M5) tracks
│   ├── SKILLS_AND_MCPS_PLAYBOOK.md   # Best skill + MCP routing per task & excluded-tool guardrails
│   ├── SUBMISSION_DECK_GUIDE.md      # Official SNH'26 5-section PPT & 10-item AI Track checklist
│   └── designs/
│       ├── causaltwin_v2_concepts_brief.md       # EGM brainstorm brief (authoritative)
│       ├── causaltwin_v2_design.md               # Formal EGM technical design doc (approved)
│       └── import-your-factory_concepts_brief.md # Legacy brainstorm brief (superseded)
├── backend/
│   ├── config.py                     # Settings: TTLCache, lag/alpha, FastEmbed (+ [M4B] Meta Llama API & CSV caps)
│   ├── main.py                       # FastAPI gateway (10 live M0-M4 endpoints + 5 planned M4B endpoints)
│   ├── models/schemas.py             # Pydantic v2 domain contracts
│   ├── ingestion/                    # factory_loader.py & stream_replayer.py
│   ├── causal/                       # discovery.py, scm_engine.py, recourse_optimizer.py, correlation_foil.py
│   ├── rag/hybrid_rag.py             # PyPDF/MD + BM25Okapi + FastEmbed/TF-IDF RRF + Cross-Encoder
│   ├── agent/workflow.py             # LangGraph StateGraph + Send() fan-out (+ [M4B] session CachePolicy)
│   ├── llm/                          # [M4B Planned] meta_client.py, pid_vision.py, copilot.py
│   ├── ml/                           # [M5B Planned] causal_tcn_infer.py + exported ONNX weights
│   ├── export/                       # [M4B Planned] work_order.py (CMMS JSON + Markdown LOTO)
│   ├── eval/harness.py               # Layer 1 verified harness (+ [M5B.3] 6-layer suite -> artifacts/eval_scorecard.json)
│   └── datasets/                     # multistage_line/, skab_water_loop/, sops/, pid_cache/ [M4B]
├── frontend/                         # [M5 Planned — Frontend Agent Exclusive] Vite + React + TS + dagre 2D P&ID
├── notebooks/                        # [M5B Planned] causaltwin_qlora_t4.ipynb (Colab T4 Linux QLoRA)
├── data/                             # [M5B Planned] data/sft/*.jsonl (500 Pydantic-verified instruction rows)
├── scripts/                          # run_eval_harness.py + [M5B] train_causal_tcn.py, build_sft_dataset.py, eval_finetuned_copilot.py
├── artifacts/                        # [M4B/M5B Planned] eval_scorecard.json, causal_tcn_benchmark.json
└── tests/                            # test_ingestion.py, test_causal_engine.py, test_rag_and_workflow.py, test_api.py (+ M4B/M5B suites)
```

---

## 2. Parallel Agent Coordination & File Ownership Matrix

A **Backend Agent (`M4B` / `M5B`)** and a **Frontend Agent (`M5`)** may work simultaneously in separate sessions using this strict boundary:

| Agent Track | Exclusive Owned Paths | Prohibited Edits | Required Skills |
| :--- | :--- | :--- | :--- |
| **Backend Agent (`M4B` + `M5B`)** | `backend/`, `scripts/`, `tests/`, `notebooks/`, `data/`, `artifacts/`, `Dockerfile`, `pyproject.toml`, `docs/SUBMISSION_DECK_GUIDE.md` | Do NOT create or modify files under `frontend/` | `ponytail`, `ml-engineer`, `python-testing-patterns`, `ml-hardware-preflight`, `trl-training`, `ai-eval-and-schema-harness`, `verification-before-completion`, `claude-code-review`, `requesting-code-review` |
| **Frontend Agent (`M5`)** | `frontend/` only | Do NOT modify files under `backend/`, `scripts/`, `tests/`, `Dockerfile` | `hallmark`, `frontend-design`, `react-best-practices`, `modern-web-guidance`, `verification-before-completion` |

- **API Contract Protocol:** Both agents treat [docs/API_REFERENCE.md](docs/API_REFERENCE.md) as the frozen contract. If any request or response field needs adjustment, update `docs/API_REFERENCE.md` first and preserve backwards compatibility with all existing `M0–M4` endpoints.

---

## 3. Standard Commands (Always Run Inside `CausalTwin/`)

Use the workspace-local `.venv` (`CausalTwin/.venv/Scripts/python.exe` on Windows):

```powershell
# 1. Run full backend test suite
.\.venv\Scripts\python.exe -m pytest -v

# 2. Run evaluation scorecard & schema parity suite
.\.venv\Scripts\python.exe -m scripts.run_eval_harness

# 3. Start local FastAPI backend (single worker required for TTLCache)
.\.venv\Scripts\uvicorn.exe backend.main:app --host 0.0.0.0 --port 8000 --workers 1

# 4. Frontend checks (inside frontend/ once scaffolded in M5)
npm run build
npx tsc --noEmit
```

### Environment Variables
- **RAG & Cache:**
  - `CAUSALTWIN_RAG_MODE`: `auto` (uses `FastEmbed` ONNX when cached or `huggingface.co:443` reachable; falls back to `BM25Okapi + TF-IDF`) or `bm25_tfidf` (fast deterministic offline lexical retrieval used in unit tests).
  - `FASTEMBED_CACHE_PATH`: ONNX model cache directory (defaults to `<tempdir>/causaltwin_fastembed_cache`; pre-baked at `/app/.fastembed_cache` in `Dockerfile` during `M4B.1`).
- **Official Meta Llama API & Optional Local GGUF Server (`[M4B]`):**
  - `LLAMA_API_KEY`: Meta Model API secret key. **NEVER** log, print in stdout/chat, or commit `.env` secrets.
  - `LLAMA_API_BASE_URL`: Defaults to `https://api.llama.com/compat/v1/`.
  - `CAUSALTWIN_COPILOT_MODEL`: Defaults to `Llama-3.3-8B-Instruct` (overrideable e.g. `Cerebras-Llama-4-Scout-17B-16E-Instruct`).
  - `CAUSALTWIN_VISION_MODEL`: Defaults to `Llama-4-Maverick-17B-128E-Instruct-FP8`.
  - `CAUSALTWIN_JUDGE_MODEL`: Defaults to `Llama-3.3-70B-Instruct`.
  - `CAUSALTWIN_LOCAL_LLM_BASE_URL`: Optional OpenAI-compatible URL for air-gapped local `Q4_K_M` GGUF serving via `Ollama` / `llama-server` (e.g. `http://127.0.0.1:11434/v1`; empty string disables local HTTP endpoint).
  - `CAUSALTWIN_LOCAL_LLM_MODEL`: Model name on the local OpenAI-compatible server (defaults to `causaltwin-copilot`).

---

## 4. Hard Architectural Invariants (Do Not Break)

1. **Per-Judge Session & RAG Isolation (`backend/main.py`):**
   - Isolate state via `X-Session-ID` backed by `SESSION_STORE` (`TTLCache`, maxsize 32, ttl 900s) and `ctx.rag_engine = get_rag_engine().fork_for_session()`.
   - In `[M4B.1]`, `GET /api/stream/{factory_id}` also honors `?session_id=<uuid>` query parameter fallback for browser `EventSource` compatibility, and LangGraph `CachePolicy` MUST key on `(session_id, factory_id, data_fingerprint, tick_index, window_size)`. Keep `--workers 1`.
2. **Exact Client-Server SCM Numerical Parity (`backend/causal/scm_engine.py` & `docs/API_REFERENCE.md`):**
   - Keep `<2 KB` `ScmSnapshot` export matching TypeScript `evaluateScmSnapshot()` within `< 1e-4` (measured Python parity `<= 4e-07`).
3. **Physical Safety Bounds & Healthy Control Restraint (`backend/causal/recourse_optimizer.py` & `scm_engine.py`):**
   - Maintain `_safe_actuator_bounds()` (`2%` span margin inward from `danger_above`/`danger_below`) and emit zero interventions when `baseline_risk < 0.15`.
4. **Honest Correlation Foil (`backend/causal/correlation_foil.py`):**
   - Select top foil strictly by `XGBoost` native C++ TreeSHAP (`pred_contribs=True`, tie-broken by `|Pearson r|`) with zero peeking at `manifest.pipes` or `ground_truth.json`. No `shap`/`numba` dependencies.
5. **Security & CSV Upload Caps (`backend/main.py` & `backend/ingestion/factory_loader.py`):**
   - Preserve `_SAFE_ID_RE`, upload limits (`15 MB` CSV/SOP, `1 MB` JSON, `10 MB` P&ID image), and `[M4B]` CSV dimension limits (`MAX_CSV_ROWS = 50_000`, `MAX_CSV_COLS = 64`).
6. **Deterministic Math & Prose Firewall (`backend/llm/`):**
   - LLMs (`Meta Llama API` or distilled `Q4_K_M` GGUF) NEVER invent causal edges, modify `SLSQP` setpoints, or invent `(doc_name, page_number)` SOP citations. Always overwrite or strip unverified outputs (`firewall_corrected`) and guarantee deterministic fallback when offline.
7. **No Three.js / WebGL in M5 (`frontend/`):**
   - Build the UI strictly as a **Hallmark `Rim: night` 2D Interactive P&ID Causal Schematic** (SVG + HTML + client-side `dagre` layout across `/`, `/app`, `/about`). Zero `three`, `@react-three/fiber`, or GLB dependencies.
8. **Zero Fabricated Metrics (`docs/EVALUATION_SPEC.md`, `docs/SUBMISSION_DECK_GUIDE.md`):**
   - Never guess, copy, or extrapolate unrun M4B/M5/M5B numbers; cite only outputs directly observed from test/harness runs.
