# AGENTS.md — AI Coding Agent Guide for CausalTwin (`SNH-AI-01`)

Read this file before modifying code or adding features in `CausalTwin`. It defines workspace commands, **parallel Backend vs. Frontend file ownership**, hard architectural invariants, and environment configuration.

---

## 1. Repository Map (Implemented `M0–M6` & `v3.2–v6.1`)

```text
CausalTwin/
├── AGENTS.md                         # You are here
├── README.md                         # Overview, GitDiagram, verified v6.1 scorecard & doc index
├── server.ts                         # Express + Vite runtime server (port 3000) mirroring FastAPI routes
├── server/                           # causalEngine.ts, dataLoader.ts, ragAndAgent.ts, metaMuseClient.ts, multimodalIngestor.ts, v5ToolsAndPhysics.ts, causal.test.ts + v5.test.ts (14/14 node:test)
├── Dockerfile                        # Non-root Python 3.12-slim single-worker image (pre-baked FastEmbed + artifacts)
├── pyproject.toml                    # Dependencies & pytest config (testpaths=["tests"], pythonpath=["."])
├── docs/
│   ├── ARCHITECTURE.md               # v6.1 causal math, zero-leakage physics, multi-turn Meta Cloud AI & 2D/3D UI spec
│   ├── API_REFERENCE.md              # Frozen REST/SSE contracts (M0–v6.1) & TypeScript ScmSnapshot client spec
│   ├── EVALUATION_SPEC.md            # 6-layer automated AI evaluation metrics, ablations & release gates
│   ├── MODEL_TRAINING_PLAN.md        # Track A CausalTCN (ONNX) + Track B Meta API -> Colab QLoRA Llama-3.2-3B
│   ├── ROADMAP.md                    # Completed M0-M6 / v3.2-v6.1 release ledger
│   ├── SKILLS_AND_MCPS_PLAYBOOK.md   # Best skill + MCP routing per task & excluded-tool guardrails
│   ├── SUBMISSION_DECK_GUIDE.md      # Presentation-ready SNH'26 PPT guide, 3-min demo script & 10-item AI Track checklist
│   ├── verification/                 # Reusable domain verification playbooks (README.md + subsystem guides)
│   └── designs/
│       ├── causaltwin_v2_concepts_brief.md       # EGM brainstorm brief (authoritative)
│       ├── causaltwin_v2_design.md               # Formal EGM technical design doc (approved)
│       └── import-your-factory_concepts_brief.md # Legacy brainstorm brief (superseded)
├── backend/
│   ├── config.py                     # Settings: TTLCache, lag/alpha, FastEmbed, Meta Llama API & CSV caps
│   ├── main.py                       # FastAPI gateway (M0-M4, M4B, Enterprise v3.2-v4.0 & Live Monitor routes)
│   ├── models/schemas.py             # Pydantic v2 domain contracts
│   ├── ingestion/                    # factory_loader.py, enterprise_loader.py, stream_replayer.py, live_signal.py
│   ├── causal/                       # discovery.py, scm_engine.py, enterprise_scm.py, recourse_optimizer.py, correlation_foil.py
│   ├── rag/hybrid_rag.py             # PyPDF/MD + BM25Okapi + FastEmbed/TF-IDF RRF + Cross-Encoder
│   ├── agent/                        # workflow.py (LangGraph Send() + CachePolicy) & enterprise_supervisor.py
│   ├── llm/                          # meta_client.py, pid_vision.py, copilot.py
│   ├── ml/                           # causal_tcn_infer.py + exported ONNX weights
│   ├── export/                       # work_order.py (CMMS JSON + Markdown LOTO)
│   ├── eval/harness.py               # 6-layer suite -> artifacts/eval_scorecard.json
│   └── datasets/                     # multistage_line/, skab_water_loop/, apex_utilities/, apex_chemical/, apex_robotics_cell/, enterprises/, sops/, pid_cache/
├── frontend/                         # Vite + React + TS 4-route SaaS UI (/, /app, /validation, /contact)
│   └── src/
│       ├── pages/                    # LandingPage.tsx, TwinWorkspacePage.tsx, AboutEvalPage.tsx, ContactPage.tsx
│       ├── components/               # TopNav, EnterpriseSidebar, EnterpriseTopologyCanvas, PidCausalSchematic, FactoryTwin3D, ControlDock, AssetInspector, LiveDemoStageBar, StressTestModal, ImportFactoryModal, WorkOrderModal
│       └── lib/                      # scmEvaluator.ts, dagLayout.ts, humanLabels.ts, threeDispose.ts, uiHelpers.test.ts
├── notebooks/                        # causaltwin_qlora_t4.ipynb (Colab T4 Linux QLoRA)
├── data/                             # data/sft/*.jsonl (500 Pydantic-verified instruction rows)
├── scripts/                          # verify_all.mjs, verify_python_parity.py, run_eval_harness.py, train_causal_tcn.py, build_sft_dataset.py, eval_finetuned_copilot.py
├── artifacts/                        # eval_scorecard.json, causal_tcn_benchmark.json
└── tests/                            # test_*.py (45 passing Python unit & integration tests across 10 files)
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

# 3. Start local FastAPI backend (single worker required for TTLCache; open http://localhost:8000/docs on Windows)
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 0.0.0.0 --port 8000 --workers 1

# 4. Master full-stack verification harness (Node + Vitest + Python static parity + Build + Live API)
npm run verify          # Offline Gates 1-6
npm run verify:live     # Gates 1-7 against http://localhost:3000

# 5. Frontend build, lint, and Vitest component suite
npm run build
npm run lint
npx vitest run --root frontend --config vite.config.ts
```

### Environment Variables
- **RAG, CORS & Cache (`v6.2`):**
  - `CAUSALTWIN_RAG_MODE`: Defaults to `bm25_tfidf` (instant boot, pure-NumPy pre-indexed `BM25Okapi + TF-IDF`, zero startup HuggingFace downloads). Set `auto` or `fastembed` to opt into neural `FastEmbed` ONNX + Cross-Encoder.
  - `FASTEMBED_CACHE_PATH`: ONNX model cache directory (defaults to `<tempdir>/causaltwin_fastembed_cache`; opt-in Docker pre-bake via `--build-arg PREBAKE_FASTEMBED=1`).
  - `CORS_ORIGINS`: Comma-separated allowed browser origins (e.g., `https://<app>.vercel.app`) merged with localhost defaults (`3000`, `5173`, `8000`).
  - `CAUSALTWIN_SERVE_DIST`: Set `1` (or `NODE_ENV=production`) to serve immutable built `frontend/dist` directly from `server.ts` without Vite dev middleware.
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
7. **Human-First B2B SaaS UI, 2D P&ID Default & Exhaustively Disposed Lazy 3D Twin (`frontend/`):**
   - Keep the 4 public/app routes clean and operator-focused: `/` (Overview), `/app` (decluttered Control Room Simulator with nested `Plant Overview` sidebar + collapsible `Simulation Tools`, nominal-silent alert/LOTO strip, unified bottom canvas toolbar, and benchmark-free Inspector/Assistant), `/validation` (Validation Lab, 4-step rollout, Technical FAQ, benchmark ledger; `/about` redirects here), and `/contact` (B2B plant pilot & engineering inquiry form).
   - Translate all raw backend IDs and academic jargon via `frontend/src/lib/humanLabels.ts` before display. Never place benchmark runners, foil comparisons, or raw model telemetry inside `/app`.
   - Keep the default `/app` view strictly as the **Hallmark `Rim: night` 2D Interactive P&ID Causal Schematic** (SVG + HTML + client-side `dagre` layout with CSS data-flow dashes & circular connection ports).
   - The optional `3D Twin` (`FactoryTwin3D.tsx`) uses raw `three` split into an isolated `three-vendor` Vite chunk that MUST load lazily only when the user clicks `3D Twin` (zero Three.js bytes on `/` or 2D `/app`; zero `@react-three/fiber` or GLB dependencies), releases its capability probe via `WEBGL_lose_context`, and runs `disposeThreeScene()` (`frontend/src/lib/threeDispose.ts`) on unmount to dispose every `Mesh`, `InstancedMesh`, `LineSegments`/`GridHelper`, material texture, PMREM `envTarget`, `OrbitControls`, `renderer.renderLists`, and `renderer` exactly once.
8. **Zero Fabricated Metrics (`docs/EVALUATION_SPEC.md`, `docs/SUBMISSION_DECK_GUIDE.md`):**
   - Never guess, copy, or extrapolate unrun M4B/M5/M5B numbers; cite only outputs directly observed from test/harness runs.
9. **Reusable Verification Skills & Automated Harness (`docs/verification/`, `scripts/verify_all.mjs`):**
   - Run `npm run verify` (offline Gates 1–6) and `npm run verify:live` (with live HTTP/API smoke Gate 7) after code changes; follow the domain playbooks in `docs/verification/README.md` during future bug-fixing sessions.

