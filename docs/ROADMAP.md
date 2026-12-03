# CausalTwin Parallel Build Roadmap (SNH'26)

This roadmap tracks verified completed milestones (`M0–M4`) and divides all remaining deliverables (`M4B`, `M5`, `M5B`, `M6`) into **two conflict-free parallel tracks** for simultaneous execution by a **Backend Agent** and a **Frontend Agent** against the frozen contracts in [API_REFERENCE.md](API_REFERENCE.md) and [designs/causaltwin_v2_design.md](designs/causaltwin_v2_design.md).

---

## Completed & Verified Foundation (`M0–M4`)

| Milestone | Scope | Verification Gate |
| :--- | :--- | :--- |
| **M0 — Repo & Config** | Standard `.gitignore`, `pyproject.toml`, `backend/config.py` | Clean isolated repo initialized on `main` |
| **M1 — Schemas & Ingestion** | Pydantic v2 contracts, `skab_water_loop`, `multistage_line`, raw-CSV auto-importer, `LiveFactoryReplayer` | `pytest tests/test_ingestion.py` (`4/4` passed) |
| **M2 — Causal & Recourse** | `PC (Fisher-Z)` + lag scan + `DirectLiNGAM`, `LagAlignedInvertibleSCM`, `ScmSnapshot`, `SciPy SLSQP`, native `XGBoost` TreeSHAP foil | `pytest tests/test_causal_engine.py` (`3/3` passed) |
| **M3 — RAG & LangGraph** | `BM25Okapi` + `FastEmbed`/TF-IDF RRF + Cross-Encoder SOP retrieval, `Send()` parallel dispatch workers | `pytest tests/test_rag_and_workflow.py` (`2/2` passed) |
| **M4 — FastAPI & Eval** | `X-Session-ID` `TTLCache` isolation, SSE tick stream, `/api/what-if`, `run_eval_harness.py`, `Dockerfile` | `pytest -v` (`11/11` passed) + `scripts.run_eval_harness` (`1.0` schema, `1.0` recall, `82.98 ms` in `bm25_tfidf`) |

---

## Parallel Track Ownership Boundaries

| Agent Track | Exclusively Owned Directories & Files | Forbidden Edits |
| :--- | :--- | :--- |
| **Track 1 — Backend Agent (`M4B` + `M5B`)** | `backend/`, `scripts/`, `tests/`, `notebooks/`, `data/`, `artifacts/`, `Dockerfile`, `pyproject.toml`, `docs/SUBMISSION_DECK_GUIDE.md` | Never touch `frontend/` |
| **Track 2 — Frontend Agent (`M5`)** | `frontend/` (React, TypeScript, CSS, `dagre` SVG `P&ID` UI) | Never touch `backend/` |
| **Shared Contract Protocol** | Schema changes must update [API_REFERENCE.md](API_REFERENCE.md) first | Keep all `M0–M4` field names 100% backwards compatible |

---

## Track 1 — Backend Agent (`M4B` Upgrades & `M5B` Model Training / Eval)

### Milestone 4B — API Hardening, Pre-Baked RAG & Meta Llama API
- [x] **4B.1 Session SSE Fallback, Preview Import, Caps & CachePolicy (`backend/main.py`, `backend/ingestion/factory_loader.py`, `backend/agent/workflow.py`, `Dockerfile`):**
  - Added `?session_id=` query fallback + terminal `event: done` frame on `GET /api/stream/{factory_id}`.
  - Added stateless `POST /api/factories/import?preview=true` returning `ImportAssumptionsReport`, `DELETE /api/factories/{factory_id}` (`200 OK`, `403` for bundled presets), `CORS` `DELETE` support, CSV structural caps (`MAX_CSV_ROWS = 50_000`, `MAX_CSV_COLS = 64` $\to$ `413`; `<25` rows/`<2` numeric cols $\to$ `422`).
  - Passed `session_id`, `data_fingerprint`, and `window_size` into `WorkflowState` and `run_factory_analysis()`, attaching LangGraph `CachePolicy` keyed strictly by `(session_id, factory_id, data_fingerprint, tick_index, window_size)` on `diagnose_factory`.
  - Pre-baked `FastEmbed` ONNX models and `COPY artifacts ./artifacts` in `Dockerfile`.
  - Added `GET /api/eval/summary` reading `artifacts/eval_scorecard.json` + live session token metrics.
- [x] **4B.2 Meta Llama API Client, `P&ID` Vision, Firewall Copilot & CMMS Export (`backend/llm/`, `backend/export/`):**
  - Built `backend/llm/meta_client.py`, `backend/llm/pid_vision.py`, `backend/llm/copilot.py`, and `backend/export/work_order.py`.

### Milestone 5B — Custom Models, Colab T4 `QLoRA` & 6-Layer Evaluation
- [x] **5B.1 Channel-Independent `CausalTCN` on All 35 `waico/SKAB` Experiments (`scripts/train_causal_tcn.py`, `backend/ml/causal_tcn_infer.py`):** Verified in `tests/test_causal_tcn.py` + `score_latest_window()` in `backend/ml/causal_tcn_infer.py`.
- [ ] **5B.2 Teacher-Student `SFT` Dataset & Colab T4 `QLoRA` (`scripts/build_sft_dataset.py`, `notebooks/causaltwin_qlora_t4.ipynb`, `scripts/eval_finetuned_copilot.py`):** *(Dataset builder & notebook committed; optional Colab T4 `Q4_K_M` benchmark run remains optional).*
- [x] **5B.3 Complete Evaluation Scorecard & Deck Sync (`scripts/run_eval_harness.py`):** 6-layer evaluation artifact verified (`tests/test_m5b_eval.py`).

---

## Track 2 — Frontend Agent (`M5` — Hallmark `Rim: night` 2D `P&ID` UI under `frontend/`)

- [x] **5.1–5.6 Complete (`frontend/`):** Vite + React + TypeScript 3-route app (`/`, `/app`, `/about`), Hallmark `Rim: night` Obsidian Dark Mode (`tokens.css`, `rim-night.css`), client `evaluateScmSnapshot()`, `dagre` 2D SVG P&ID schematic (`PidCausalSchematic.tsx`), `ControlDock.tsx`, `ImportFactoryModal.tsx`, `WorkOrderModal.tsx`, `LandingPage.tsx`, `AboutEvalPage.tsx` (`25/25` Vitest tests + clean `vite build`).

---

## Completed Post-M5 Upgrades (`v3.2` & `v3.3`)

- [x] **v3.2 — Enterprise Multi-Factory Twin (`apex_industrial_corp`):**
  - Interconnected 4-factory enterprise DAG (`apex_utilities` $\to$ `multistage_line` $\to$ `skab_water_loop` $\to$ `apex_chemical`) in `backend/causal/enterprise_scm.py`, `backend/ingestion/enterprise_loader.py`, and `backend/datasets/enterprises/`.
  - Antigravity-style 3-pane Control Room (`TwinWorkspacePage.tsx`, `EnterpriseSidebar.tsx`, `EnterpriseTopologyCanvas.tsx` with pinch-to-zoom `0.15x–2.50x`).
- [x] **v3.3 — Live Autonomous Monitor, Random Chaos Testbed & Live RAG Proofs:**
  - `LiveEnterpriseSimulator` (`backend/ingestion/live_signal.py`) + sliding-window ONNX `CausalTCN` scoring (`score_latest_window`) + `GET /api/enterprises/{id}/live-monitor` SSE emitting real-time `event: tick` and auto-diagnosed `event: incident` payloads.
  - Hidden-ground-truth chaos injection (`POST /chaos/inject`, `POST /chaos/clear`), side-by-side `"foil"` vs. `"causal"` live fixes (`POST /live/apply-fix`), external sensor push (`POST /ingest`), and `LiveDemoStageBar.tsx`.
  - Live question-aware `HybridRagEngine` querying, enterprise safety-override detection, firewall proof chips, and `Run Live RAG & Safety Test` checklist inside `ControlDock.tsx` (`tests/test_live_monitor_and_chaos.py`, `45/45` backend pytest passing).

- [x] **v4.0 — 5-Plant Robotics Enterprise, DT-CBF Safety Barriers, Multi-Agent Blackboard, Lazy 3D Physical Twin & Reusable Verification Harness:**
  - Added 5th plant `apex_robotics_cell` (`factory.json`, 400-tick `telemetry.csv` with `Cycle_Vibration_Gauge` symptom trap, 3-page `apex_robotics_cell_sop.md` with `LOTO-ROB-J3`) and expanded `apex_industrial_corp.json` to 5 plants and 7 cross-factory tie-lines.
  - Implemented DT-CBF safety barrier margins across both Python (`backend/causal/recourse_optimizer.py`, `backend/main.py`) and Node (`server/causalEngine.ts`, `server.ts`), Multi-Agent Blackboard Wave 1/2/3 supervisor (`backend/agent/enterprise_supervisor.py`), SHS live autonomy (`Supervised`/`Auto-Pilot`/`AWAITING_LOTO` + 1-click LOTO Approve), Episode & Falsification Ledger, and bounded Monte Carlo `StressTestModal`.
  - Upgraded 2D Hallmark P&ID with lag-paced `+0 / +1 / +2 step` directional flowing arrows, collapsible tie-line ribbons, and lazy-loaded isolated `three-vendor` 3D Physical Twin (`FactoryTwin3D.tsx`) with procedural 6-axis robot arm, instanced particles, and software-WebGL pacing.
  - Added permanent verification playbooks (`docs/verification/`) and master automated harness (`npm run verify` / `npm run verify:live`, `scripts/verify_python_parity.py`).
- [x] **v4.1 — Human-First B2B SaaS UX Overhaul, 2D CSS Flow/Port Transitions & Exhaustive WebGL Disposal:**
  - Rebuilt public and app navigation into 4 clear B2B industrial SaaS routes (`/`, `/app`, `/validation` with `/about` redirect, and `/contact`) with plain-English reliability/process engineering copy via `frontend/src/lib/humanLabels.ts` (zero AI slop, raw IDs, or hackathon placeholders).
  - Decluttered `/app` into single-purpose zones: 1-row top navigation bar, nested `Plant Overview` hierarchy + collapsible `Simulation Tools` in `EnterpriseSidebar.tsx`, nominal-silent alert/LOTO strip (`LiveDemoStageBar.tsx`), collapsed tie-line ribbon, unified single-row bottom canvas toolbar (`2D P&ID | 3D Twin | Table`, legend, zoom), and clean operator Inspector/Assistant (`ControlDock.tsx`, `AssetInspector.tsx`) with all benchmark/stress-test tools relocated to `/validation`.
  - Fixed Plant Overview card overflow and tight auto-fit readability (`EnterpriseTopologyCanvas.tsx`, `dagLayout.ts`, `PidCausalSchematic.tsx`), and added CSS-animated circular `.pid-port` connection ports and high-contrast flow transitions in `rim-night.css`.
  - Hardened lazy 3D WebGL teardown via `disposeThreeScene()` (`frontend/src/lib/threeDispose.ts`) and `WEBGL_lose_context` capability probe cleanup (`FactoryTwin3D.tsx`), verified with `uiHelpers.test.ts`, `npm run verify:live` (`7/7` gates, `28/28` Vitest, `6/6` Node tests), and headless Chromium visual inspection (`0` console errors).

---

## Milestone 6 — Full-Stack Integration, Verification & SNH'26 Demo (Day 6)

- [x] **6.1 SPA Static Serving:** `backend/main.py` serves built `frontend/dist` directly on `--workers 1`.
- [x] **6.2 Live End-to-End Integration Probe:** Verified `GET /`, random chaos -> `live-monitor` SSE `INC-*` (`chaos_ground_truth_hit=True`) -> `/analyze` (`mode="live"`) -> `"foil"` vs. `"causal"` fix (`0.9708 -> 0.0486`) -> live RAG citations + unsafe override refusal.
- [ ] **6.3 5-Section SNH'26 Pitch Deck & 3-Minute Live Demo:** Finalize slides from measured values in [SUBMISSION_DECK_GUIDE.md](SUBMISSION_DECK_GUIDE.md).

