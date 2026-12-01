# CausalTwin Build Roadmap (SNH'26)

This roadmap tracks verified completed milestones (`M0–M4`) and the exact remaining build items (`M5–M6`).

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

## Next Up: Milestone 6 — Full-Stack Packaging, Verification & Demo

- [ ] **6.1 Static Asset Serving / Multi-Stage Container**
  - Build `frontend/dist` and either serve via reverse proxy / Vite container or mount static build cleanly alongside `uvicorn --workers 1`, verifying total container RAM stays comfortably within cloud limits.
- [ ] **6.2 End-to-End Multi-Session Verification**
  - Verify live fault playback, `/api/analyze`, `<0.2 ms` slider parity with `/api/what-if`, custom CSV + SOP upload isolation across two browser tabs, and `scripts.run_eval_harness` passing after final edits.
- [ ] **6.3 3-Minute Demo Recording**
  - Show `multistage_line` concurrent fault cascade -> `XGBoost + TreeSHAP` trap failing -> `CausalTwin` joint `SLSQP` + parallel `LangGraph` + cited `LOTO` SOP drop risk from `96.5%` to `5.0%` -> switch to real `skab_water_loop` physical telemetry -> live raw CSV import.
