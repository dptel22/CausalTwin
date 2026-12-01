# CausalTwin Build Roadmap (SNH'26)

This roadmap tracks verified completed milestones (`M0–M4`) and the exact remaining build items (`M5`, `M5B`, `M6`).

---

## Completed & Verified Backend (`M0–M4`)

| Milestone | Scope | Verification Gate |
| :--- | :--- | :--- |
| **M0 — Repo & Config** | Standard `.gitignore`, `pyproject.toml`, `backend/config.py` | Clean isolated repo initialized on `main` |
| **M1 — Schemas & Ingestion** | Pydantic v2 contracts, `skab_water_loop`, `multistage_line`, raw-CSV auto-importer, `LiveFactoryReplayer` | `pytest tests/test_ingestion.py` (4/4 passed) |
| **M2 — Causal & Recourse** | `PC (Fisher-Z)` + lag scan + `DirectLiNGAM`, `LagAlignedInvertibleSCM`, `ScmSnapshot`, `SciPy SLSQP`, native `XGBoost` TreeSHAP foil | `pytest tests/test_causal_engine.py` (3/3 passed) |
| **M3 — RAG & LangGraph** | `BM25Okapi` + `FastEmbed`/TF-IDF RRF + Cross-Encoder SOP retrieval, `Send()` parallel dispatch workers | `pytest tests/test_rag_and_workflow.py` (2/2 passed) |
| **M4 — FastAPI & Eval** | `X-Session-ID` `TTLCache` isolation, SSE tick stream, `/api/what-if`, `run_eval_harness.py`, `Dockerfile` | `pytest -v` (11/11 passed) + `scripts.run_eval_harness` (`1.0` schema pass, `1.0` recall, `82.98 ms` avg latency) |

---

## Next Up: Milestone 5 — Interactive 3D Isometric Frontend & Recovery Terminal (`frontend/`)

Build a decoupled React + TypeScript application under `frontend/` that talks directly to `backend/main.py` without changing backend schemas:

- [ ] **5.1 Frontend Scaffold & Session-Aware API Client (`frontend/src/api/client.ts`)**
  - Initialize Vite + React + TypeScript project (`frontend/`).
  - Persist a per-tab `X-Session-ID` in `sessionStorage` and attach it to every `fetch` and `EventSource`/stream call (`GET /api/factories`, `manifest`, `tick`, `stream`, `POST /api/analyze`, `what-if`, `import`, `docs/upload`).
- [ ] **5.2 Client-Side 60-FPS Counterfactual Engine (`frontend/src/lib/scmEvaluator.ts`)**
  - Implement `evaluateScmSnapshot()` from [docs/API_REFERENCE.md](API_REFERENCE.md) so slider drags update risk, yield, and downstream machine values in `<0.2 ms`, with a debounced `POST /api/what-if` confirmation call on release.
- [ ] **5.3 30-Degree Isometric Spatial Factory Canvas (`frontend/src/components/IsometricFloor.tsx`)**
  - Render baseplate grid tiles, depth-sorted (`gx + gy`) 3-face extruded machines placed at `manifest.assets[].position_3d`, and animated conduits for `causal_graph` / `manifest.pipes`.
  - Color states by health, fault status, causal driver role, and suppressed false-alarm trap status; add click/hover hit-testing with pan/zoom support.
- [ ] **5.4 Floating Spatial Inspector HUD (`frontend/src/components/AssetInspectorHud.tsx`)**
  - Anchor compact inspector panel to the clicked machine showing live sensor value, z-score, upstream causes, and:
    - **Actionable levers:** interactive slider with hatched red `danger_above`/`danger_below` safety ceiling zones, clickable **SLSQP Optimal Pin**, and 1-click `[Apply Fix]` button.
    - **Suppressed traps:** `correlation_foil` (`0.0%` causal relief) proof badge + `[Jump to Root Cause]`.
    - **Hardware assets:** LOTO warnings and page-cited SOP requirements.
- [ ] **5.5 Docked Recovery Terminal (`frontend/src/components/RecoveryTerminal.tsx`)**
  - Render color-coded parallel LangGraph dispatch actions (`SOFTWARE_PATCH`, `PROCESS_ADJUSTMENT`, `HARDWARE_WORK_ORDER`, `SUPPRESSED_SYMPTOM`), interactive clickable PDF/Markdown citation previews, and 1-click commands (`/analyze`, `/test-foil`, `/apply-joint-fix`, `/sop-manual`, `/reset`).
- [ ] **5.6 Live Playback & Import-Your-Own-Factory Modal (`frontend/src/components/ImportFactoryModal.tsx`)**
  - Preset switcher (`multistage_line` vs. `skab_water_loop`), SSE live tick scrubber (`Play/Pause` + `Jump to Fault`), and upload dialog wired to `GET /api/factories/template`, `POST /api/factories/import`, and `POST /api/docs/upload`.

---

## Next Up: Milestone 5B — Custom Model Training, QLoRA Fine-Tuning & Token-Metered Copilot

Full design specification in [docs/MODEL_TRAINING_PLAN.md](MODEL_TRAINING_PLAN.md):

- [ ] **5B.1 Full SKAB Corpus Ingestion & PyTorch `CausalTCN` Training (`scripts/train_causal_tcn.py`)**
  - Download all 35 real experiment CSVs from `waico/SKAB` (`valve1/`, `valve2/`, `other/`, `anomaly-free/`), split strictly at experiment boundaries, train the 3-stage dilated 1D `CausalTCN` risk encoder on the local RTX 4050 GPU (`< 0.8 GB` VRAM, `< 2 min`), record held-out F1/PR-AUC, and export `< 250 KB` ONNX weights for unlabeled CSV ingestion.
- [ ] **5B.2 Grounded SFT Dataset Generation (`scripts/build_sft_dataset.py`)**
  - Build and Pydantic-validate 500 JSONL instruction pairs (`400 train / 50 val / 50 test`) combining CausalTwin DAG/`SLSQP` JSON + top-3 `HybridRagEngine` chunks, healthy negative controls, and danger-limit refusal prompts.
- [ ] **5B.3 Unsloth/TRL QLoRA Fine-Tuning & Base-vs-FT Evaluation (`scripts/train_copilot_qlora.py`, `scripts/eval_finetuned_copilot.py`)**
  - Fine-tune `Qwen3-1.7B` locally on RTX 4050 6 GB (or `Qwen3-4B-Instruct-2507` on Colab T4 16 GB) using 4-bit NF4 QLoRA (`r=16`, response-only loss masking), export `Q4_K_M` GGUF + HF LoRA adapter, and log real base-vs-fine-tuned JSON validity, numerical faithfulness, LOTO recall, citation accuracy, training time, and VRAM peak.
- [ ] **5B.4 Token-Metered Copilot Integration (`backend/eval/harness.py`, `backend/main.py`)**
  - Add `/api/copilot/chat` wired to the fine-tuned local/GGUF model under the deterministic math firewall, record exact `prompt_tokens` / `completion_tokens` / `ttft_ms` across the 3 benchmark scenarios in `run_eval_harness.py`, and finalize [docs/SUBMISSION_DECK_GUIDE.md](SUBMISSION_DECK_GUIDE.md).

---

## Next Up: Milestone 6 — Full-Stack Packaging, Verification & Demo

- [ ] **6.1 Static Asset Serving / Multi-Stage Container**
  - Build `frontend/dist` and either serve via reverse proxy / Vite container or mount static build cleanly alongside `uvicorn --workers 1`, verifying total container RAM stays comfortably within cloud limits.
- [ ] **6.2 End-to-End Multi-Session Verification**
  - Verify live fault playback, `/api/analyze`, `<0.2 ms` slider parity with `/api/what-if`, custom CSV + SOP upload isolation across two browser tabs, and `scripts.run_eval_harness` passing after final edits.
- [ ] **6.3 3-Minute Demo & SNH'26 Deck Recording**
  - Follow the 5-section deck + 10-item AI checklist in [docs/SUBMISSION_DECK_GUIDE.md](SUBMISSION_DECK_GUIDE.md) and demonstrate `multistage_line` (`96.5% -> 5.0%`), `XGBoost + TreeSHAP` foil failure, real `skab_water_loop` telemetry, custom CSV upload, and live `60 FPS` danger-zone sliders.
