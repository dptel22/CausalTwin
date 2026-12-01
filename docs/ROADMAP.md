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
- [ ] **4B.1 Session SSE Fallback, Preview Import, Caps & CachePolicy (`backend/main.py`, `backend/ingestion/factory_loader.py`, `backend/agent/workflow.py`, `Dockerfile`):**
  - Add `?session_id=` query fallback + terminal `event: done` frame on `GET /api/stream/{factory_id}`.
  - Add stateless `POST /api/factories/import?preview=true` returning `ImportAssumptionsReport`, `DELETE /api/factories/{factory_id}` (`200 OK`, `403` for bundled presets), `CORS` `DELETE` support, CSV structural caps (`MAX_CSV_ROWS = 50_000`, `MAX_CSV_COLS = 64` $\to$ `413`; `<25` rows/`<2` numeric cols $\to$ `422`).
  - Pass `session_id`, `data_fingerprint`, and `window_size` into `WorkflowState` and `run_factory_analysis()`, attaching LangGraph `CachePolicy` keyed strictly by `(session_id, factory_id, data_fingerprint, tick_index, window_size)` on `diagnose_factory`.
  - Pre-bake `FastEmbed` ONNX models (`BAAI/bge-small-en-v1.5`, `Xenova/ms-marco-MiniLM-L-6-v2`) into `/app/.fastembed_cache` and `COPY artifacts ./artifacts` in `Dockerfile`.
  - Add `GET /api/eval/summary` reading `artifacts/eval_scorecard.json` + live session token metrics.
- [ ] **4B.2 Meta Llama API Client, `P&ID` Vision, Firewall Copilot & CMMS Export (`backend/llm/`, `backend/export/`):**
  - Build `backend/llm/meta_client.py` (`OpenAI` SDK targeting `LLAMA_API_BASE_URL` or optional `CAUSALTWIN_LOCAL_LLM_BASE_URL`, scrubbing HTTP 400 params `n > 1`, `modalities`, `audio`, `verbosity`, `web_search_options`, `15s`/`25s` timeouts + `1` retry, recording `TokenUsageRecord`, deterministic fallback).
  - Build `backend/llm/pid_vision.py` & `POST /api/factories/import-pid`: pass CSV column headers + min/max/median stats + base64 `pid_image` to `Llama-4-Maverick-17B-128E-Instruct-FP8`, validate `FactoryManifest` + CSV header subset (`1` repair retry), key cache by `SHA-256(pid_image_bytes + sorted_csv_headers)` under `backend/datasets/pid_cache/`, and fall back to `import_custom_factory()`.
  - Build `backend/llm/copilot.py` & `POST /api/copilot/chat`: Cloud Meta API (`Llama-3.3-8B-Instruct` / `Cerebras-Llama-4-Scout`) or local `Q4_K_M` GGUF endpoint behind the **Deterministic Math & Prose Firewall** (`firewall_verified`, `firewall_corrected`, deduplicated top-8 report citations).
  - Build `backend/export/work_order.py` & `POST /api/export/work-order`: SAP PM / Maximo typed JSON (`CmmsWorkOrderItem`, `PlcChangeRequestItem`) + printable Markdown LOTO ticket.

### Milestone 5B — Custom Models, Colab T4 `QLoRA` & 6-Layer Evaluation
- [ ] **5B.1 Channel-Independent `CausalTCN` on All 35 `waico/SKAB` Experiments (`scripts/train_causal_tcn.py`, `backend/ml/causal_tcn_infer.py`):**
  - Train shared-weight 3-stage dilated 1D `CausalTCN` (`in_channels=2` `(z_t, Δz_t)`, `(C, 2, 30)` left-padded `0..28`, `[max_c, mean_c, std_c]` cross-channel pooling, validation temperature scaling clamped `[0.01, 0.99]`) on local **RTX 4050 (`< 0.8 GB` VRAM target, `est. < 2 min`)** using strict file-level splits (`25 / 5 / 5`).
  - Run 3-way SKAB holdout benchmark (**Heuristic MAD Z-Score vs. Rolling `XGBoost` vs. `CausalTCN`**), export `< 250 KB` target ONNX, wire into `factory_loader.py` for unlabeled CSVs (`C >= 2`, `len(df) >= 30`, fallback to heuristic if `<30`), and verify channel-count & permutation-invariance in `tests/test_causal_tcn.py`.
- [ ] **5B.2 Teacher-Student `SFT` Dataset & Colab T4 `QLoRA` (`scripts/build_sft_dataset.py`, `notebooks/causaltwin_qlora_t4.ipynb`, `scripts/eval_finetuned_copilot.py`):**
  - Generate `500` Pydantic-verified JSONL pairs (`data/sft/`, `400 train / 50 val / 50 test`) combining deterministic `run_factory_analysis()` outputs with `Llama-4-Maverick` prompt/prose variety (`15%` healthy controls, `15%` danger-override refusals).
  - Fine-tune `Llama-3.2-3B-Instruct` on **Google Colab T4 (16 GB Linux)** (`fp16`, `paged_adamw_8bit`, `r=16, lora_alpha=32, lr=2e-4, 3 epochs`, `train_on_responses_only`), export **`Q4_K_M` GGUF** + HF Hub LoRA adapter, and run the 3-way **Base 3B vs. Distilled 3B vs. Cloud Meta** benchmark + **`Llama-3.3-70B-Instruct` LLM-as-a-Judge** pass.
- [ ] **5B.3 Complete Evaluation Scorecard & Deck Sync (`scripts/run_eval_harness.py`):**
  - Upgrade harness to log `SHD`/`Edge F1`, golden RAG `Hit@1/Hit@3/MRR@3`, real Neural (`auto`) vs. offline (`bm25_tfidf`) latency, and 3-scenario `TokenUsageRecord` metrics to **`artifacts/eval_scorecard.json`**, then populate [SUBMISSION_DECK_GUIDE.md](SUBMISSION_DECK_GUIDE.md).

---

## Track 2 — Frontend Agent (`M5` — Hallmark `Rim: night` 2D `P&ID` UI under `frontend/`)

Build a decoupled React + TypeScript application under `frontend/` consuming [API_REFERENCE.md](API_REFERENCE.md) directly (**ZERO Three.js / WebGL / GLB**):

- [ ] **5.1 App Scaffold, Hallmark `Rim: night` Theme, Vite Proxy & Session Client (`frontend/src/api/client.ts`, `vite.config.ts`, `styles/rim-night.css`):**
  - Initialize Vite + React + TypeScript + React Router (`/`, `/app`, `/about`) with `server.proxy["/api"]` $\to$ `VITE_API_BASE_URL || "http://127.0.0.1:8000"`.
  - Declare Hallmark `Rim: night` CSS custom properties at `:root` (`0px` corners, `1px` hairlines, Switzer 400/500 + Geist Mono, orange `#ff6b1a`, sky-blue `#38bdf8`, line-1 stamp, zero drop-shadows/glows).
  - Persist `X-Session-ID` in `sessionStorage`, pass `?session_id=<uuid>` on `EventSource`, and close `EventSource` on `done` or `max_ticks`.
- [ ] **5.2 Client-Side Counterfactual Engine (`frontend/src/lib/scmEvaluator.ts`):**
  - Implement `evaluateScmSnapshot()` from [API_REFERENCE.md](API_REFERENCE.md) §5 (`<= 4e-07` parity, target `< 0.2 ms` drag updates + debounced `POST /api/what-if`).
- [ ] **5.3 2D Interactive `P&ID` Causal Flow Schematic (`frontend/src/components/PidCausalSchematic.tsx`):**
  - Compute auto-layout client-side via `dagre` from `report.causal_graph` + `manifest.pipes` (node positions stable across ticks).
  - Map actual manifest `asset_type` values (`plc_controller`, `feed_drive`, `pipe_flow`, `valve`, `pump`, `manifold`, `reactor`, `gauge`, `sensor`, `risk_monitor`, `yield_meter`) to pure SVG ISA equipment glyphs.
  - Render animated sky-blue causal flow (`VERIFIED_CAUSAL` solid + lag ticks, `AMBIGUOUS_MEC` dashed, `prefers-reduced-motion` static fallback), ruled-hatch grey suppressed traps, sortable Asset Table toggle, and anchored **on-node inspector** (hatched orange danger-zone slider, clickable `SLSQP` pin, `Apply fix`, `Reset`, `LOTO` warnings, `Jump to root cause`).
- [ ] **5.4 Docked Recovery & Copilot Terminal (`frontend/src/components/RecoveryTerminal.tsx`):**
  - Render parallel LangGraph dispatch cards, clickable inline PDF/MD SOP citations, slash triggers (`/analyze`, `/test-foil` highlighting foil trap, `/apply-joint-fix`, `/sop-manual` opening SOP drawer, `/export-wo`, `/reset`), Copilot input (`POST /api/copilot/chat`), and compact `TokenUsageRecord` readout.
- [ ] **5.5 Truthful Import & CMMS Export Modals (`ImportFactoryModal.tsx`, `WorkOrderModal.tsx`):**
  - Two-tab Import dialog: Raw CSV (`?preview=true` `"What we assumed"` panel; close discards with zero orphan state, Confirm re-POSTs `preview=false`) and Multimodal `P&ID` (`POST /api/factories/import-pid` draft editor committing via `/import?preview=false`).
  - 1-click CMMS Export modal (`POST /api/export/work-order`) with Copy Markdown & Download `.json`.
- [ ] **5.6 Landing Page (`/`), Live Eval Page (`/about`) & Visual QA:**
  - Hydrate `/about` strictly from `GET /api/eval/summary` (showing `[Pending M5B run]` when null; full loading/empty/error/full states); run `sloplint --scope app --render` and `playwright` visual/console verification (`0` console errors).

---

## Milestone 6 — Full-Stack Integration, Verification & SNH'26 Demo (Day 6)

- [ ] **6.1 Multi-Stage Container & Deployment Check:** Serve `frontend/dist` alongside `--workers 1` backend container (target RSS `< 950 MB` with pre-baked `FastEmbed` cache).
- [ ] **6.2 Full End-to-End Multi-Session Verification:** Verify `multistage_line` (`96.53% -> 5.01%`), `XGBoost` foil failure, slider parity (`<= 4e-07`, `<0.2 ms` drag), SSE stream isolation across two tabs, `P&ID` vision + CSV import, safety refusal via Copilot, CMMS export, and `scripts.run_eval_harness` passing after final edits.
- [ ] **6.3 5-Section SNH'26 Pitch Deck & 3-Minute Live Demo:** Finalize slides from measured values in [SUBMISSION_DECK_GUIDE.md](SUBMISSION_DECK_GUIDE.md).
