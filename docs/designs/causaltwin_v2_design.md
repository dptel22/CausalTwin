# CausalTwin V2 (`SNH-AI-01`) — 2D P&ID Spatial App, Custom Models & Meta Llama Integration

* **Author:** Dhruv (`dptel22`)
* **Status:** Approved (Post 4-Lens Goldfish Audit)
* **Date:** 2026-12-01

---

## Glossary & Milestone Legend

### Milestone Identifiers
* **`M0–M4` (Completed Backend Foundation):** Core ingestion (`backend/ingestion/`), causal discovery (`PC Fisher-Z`, time-lag scan, `DirectLiNGAM`), `LagAlignedInvertibleSCM`, `SciPy SLSQP` bounded optimizer, native `XGBoost` `TreeSHAP` foil, per-session Hybrid Retrieval-Augmented Generation (`RAG`), `LangGraph` `Send()` parallel dispatch, session-isolated FastAPI (`10` live endpoints), and Layer 1 harness (`11/11` tests passing).
* **`M4B` (`4B.1–4B.2`, Active Backend Upgrades):** SSE `?session_id=` fallback, stateless `?preview=true` CSV transparency + `50k/64` caps + `DELETE /api/factories/{id}`, session-safe `LangGraph CachePolicy`, pre-baked `FastEmbed` ONNX Docker weights, `GET /api/eval/summary`, Meta Llama API P&ID vision + math-firewalled Copilot, and 1-click work-order export.
* **`M5` (`5.1–5.6`, Active Frontend Track):** Hallmark `Rim: night` 3-route (`/`, `/app`, `/about`) 2D Interactive `P&ID` interface under `frontend/`.
* **`M5B` (`5B.1–5B.3`, Active Model Training & Eval Track):** Channel-independent `CausalTCN` (`35` SKAB files on RTX 4050), Teacher-Student SFT + Colab T4 `QLoRA` `Llama-3.2-3B-Instruct` (`Q4_K_M` GGUF), and complete 6-layer evaluation scorecard (`artifacts/eval_scorecard.json`) synced to `SUBMISSION_DECK_GUIDE.md`.
* **`M6` (Final Packaging & Demo):** Multi-stage build verification, concurrent Playwright E2E QA, and SNH'26 5-section pitch deck.

### Core Technical Terms
* **`P&ID` / `ISA-5.1`/`ISA-101`:** Piping and Instrumentation Diagram using International Society of Automation equipment symbols (`pump`, `valve`, `gauge`, etc.) with restrained dark-ground visual hierarchy.
* **`PLC` / `LOTO` / `SOP` / `CMMS`:** Programmable Logic Controller; Lockout/Tagout hazardous energy isolation; Standard Operating Procedure; Computerized Maintenance Management System (`SAP PM` / `IBM Maximo`).
* **`PC (Fisher-Z)` / `DirectLiNGAM` / `MEC` / `SHD`:** Constraint-based conditional-independence DAG discovery + Linear Non-Gaussian Acyclic Model ordering; Markov Equivalence Class (`AMBIGUOUS_MEC` when orientation stays unoriented); Structural Hamming Distance between discovered and true causal graphs.
* **`SCM` / `ScmSnapshot` / `SLSQP`:** Structural Causal Model (`LagAlignedInvertibleSCM`); `<2 KB` serialized linear/logit DAG parameters (`topo_order`, `factual_values`, `mechanisms`) evaluated identically in Python and TypeScript; Sequential Least Squares Programming bounded recourse optimizer.
* **`MAD` / `ECE` / `RRF` / `MRR@3` / `TTFT`:** Median Absolute Deviation (outlier-safe scaling in `compute_robust_baseline()`); Expected Calibration Error; Reciprocal Rank Fusion; Mean Reciprocal Rank at 3; Time To First Token.
* **`Hallmark Rim: night` / `sloplint`:** Project design system configured via `hallmark` skill (`.gemini/config/skills/hallmark/SKILL.md`), enforcing warm-black ground (`#0b0c0e` / `#121417` hairline cards), `0px` border radius, `1px` rules, Switzer 400/500 + Geist Mono, orange `#ff6b1a` active/fault/slider signals, sky-blue `#38bdf8` causal flow/`SLSQP` optimum, and checked via `sloplint --scope app --render` layout linting.

---

## Overview

This document defines the unified specification for completing CausalTwin (`SNH-AI-01`) across two non-overlapping implementation tracks:
1. **Backend Track (`M4B` Core Upgrades + `M5B` Model Training & Evaluation):** Hardens session/upload bounds, pre-bakes neural ONNX retrieval weights, exposes Meta Llama API multimodal `P&ID` parsing (`POST /api/factories/import-pid`) and Copilot question answering (`POST /api/copilot/chat`) behind the Deterministic Math Firewall, adds 1-click CMMS work-order export (`POST /api/export/work-order`), trains a domain-agnostic `CausalTCN` on 35 Skoltech `SKAB` experiments, distills `Llama-3.2-3B-Instruct` via Colab T4 `QLoRA`, and serves verified metrics at `GET /api/eval/summary`.
2. **Frontend Track (`M5`):** Builds a 3-route (`/`, `/app`, `/about`) Vite + React + TypeScript app styled with **Hallmark `Rim: night`**, centered on a pure SVG + HTML 2D `P&ID` Causal Flow Schematic (`dagre` layout, zero Three.js), target `<0.2 ms` client `ScmSnapshot` slider updates (`<= 4e-07` verified Python/TS formula parity), docked Recovery & Copilot terminal, truthful CSV/`P&ID` import modal, and live evaluation view.

---

## The Problem

Industrial telemetry pipelines raise simultaneous alarms across upstream actuators and downstream gauges during cascading failures. Existing tools fail operators in three ways:
1. **Correlation alerts blame downstream symptoms:** Conventional models highlight whichever gauge correlates most strongly with failure risk even when changing that downstream gauge yields `~0%` real risk reduction.
2. **Unbounded AI advice breaks plant safety:** Raw LLM assistants invent causal edges, alter numeric setpoints past thermal/pressure safety envelopes, or fabricate SOP page numbers.
3. **Onboarding real plants requires manual wiring:** Engineers must map proprietary telemetry CSV headers to equipment topologies by hand before seeing root-cause insights.

CausalTwin solves (1) and (2) today in `backend/` (`96.53% -> 5.01%` on `multistage_line`, `100.0% -> 5.00%` on `skab_water_loop`, `1.00` root-cause recall in `M0–M4`). V2 adds the interactive 2D control-room UI, multimodal `P&ID` onboarding, domain-agnostic temporal risk estimation (`CausalTCN`), and verified custom SLM/cloud evaluations needed for production use and SNH'26 submission.

---

## Goals

* **Parallel Implementation Safety:** Enforce strict directory boundaries (`backend/`, `scripts/`, `tests/`, `notebooks/`, `data/`, `artifacts/` vs. `frontend/`) and frozen JSON/SSE schemas in [API_REFERENCE.md](../API_REFERENCE.md).
* **Zero WebGL Frontend Craft:** Ship a keyboard-accessible 2D Interactive `P&ID` Causal Schematic under Hallmark `Rim: night` rules (`0px` corners, `1px` hairlines, zero drop-shadows/glows, Switzer + Geist Mono, `<0.2 ms` client `ScmSnapshot` math target).
* **Meta Llama API With Deterministic Firewall:** Integrate `LLAMA_API_KEY` (`https://api.llama.com/compat/v1/`) for Copilot QA, Multimodal `P&ID` $\to$ `FactoryManifest` parsing, `SFT` teacher prose, and LLM-as-a-Judge evaluation while guaranteeing deterministic fallback and zero setpoint/citation tampering.
* **Domain-Agnostic Custom ML & QLoRA Distillation:** Ship a channel-independent ONNX `CausalTCN` (`C >= 2` sensors, permutation-invariant) and an offline Colab T4 `Llama-3.2-3B-Instruct` `Q4_K_M` GGUF student benchmarked side-by-side against Base 3B and Cloud Meta models.
* **Inbuilt Verified Telemetry:** Expose real measured scores, latency splits (`auto` neural vs. `bm25_tfidf`), and live `TokenUsageRecord` sums at `GET /api/eval/summary` and `/about`.

## Non-Goals

* No Three.js, `@react-three/fiber`, GLB/CAD geometry parsing, or VR views.
* No migration away from per-session in-process `TTLCache` and NumPy/`BM25Okapi` RAG (`LanceDB`, `Postgres`, and `Redis` remain Enterprise Phase 2 items).
* No local Windows `unsloth`/`triton` QLoRA runs inside 6 GB RTX 4050 VRAM.
* No direct autonomous `PLC` actuation over OPC-UA/Modbus; outputs remain human-approved PLC change payloads and CMMS work-order tickets.

---

## Open Questions

* **Question 1 (Meta Llama API Active Model IDs):** Verify exact model ID strings accessible under the user's `LLAMA_API_KEY` at runtime via `GET /models` (specifically `Llama-4-Maverick-17B-128E-Instruct-FP8`, `Cerebras-Llama-4-Scout-17B-16E-Instruct`, `Llama-3.3-8B-Instruct`, and `Llama-3.3-70B-Instruct`). Mitigated via `.env` model overrides + automatic deterministic fallback.
* **Question 2 (Hugging Face Hub Write Token for QLoRA Artifacts):** `hf_whoami` currently shows anonymous access; user logs in inside Google Colab before pushing distilled `Llama-3.2-3B` LoRA/GGUF weights.
* **Question 3 (Demo Custom CSV Choice):** Confirm before demo recording whether onboarding showcases a synthetic third-party factory CSV alongside bundled `multistage_line` and `skab_water_loop`.

---

## Critical User Journeys (CUJs)

### CUJ 1: Operator Diagnoses Concurrent Fault & Disproves Correlation Alert
* **Given:** User opens `/app`, defaulting to `multistage_line` at fault tick `350`, with `X-Session-ID` persisted in `sessionStorage`.
* **When:** User clicks `/analyze` (or auto-loads analysis) and `/test-foil`.
* **Then:** The 2D `P&ID` schematic highlights verified upstream causal paths in sky-blue with lag tick badges, marks downstream traps (`Exhaust_Temp_Gauge`, `Line_End_Vibration_Gauge`) with ruled grey hatch and `0.0% causal relief`, proves native `XGBoost` TreeSHAP foil yields `~0%` recovery, and displays parallel `LangGraph` worker actions reducing failure risk from `96.53%` to `5.01%` with page-cited SOP excerpts.

### CUJ 2: Engineer Tests Live What-If Sliders at 60 FPS With Safety Ceilings
* **Given:** `FactoryAnalysisReport` containing `scm_snapshot` (`<2 KB`) is active on `/app`.
* **When:** User selects an actionable lever node (e.g., `Curing_Oven_Feed_Rate`) on the 2D schematic and drags the on-node slider inside `[bounds.min, bounds.max]`.
* **Then:** Client-side `evaluateScmSnapshot()` updates predicted risk, yield, and downstream gauge readings locally per animation frame (`<0.2 ms` target) while showing hatched orange danger zones (`danger_above`, `danger_below`), and pointer release fires a debounced `POST /api/what-if` server check verified within `<= 4e-07` formula error.

### CUJ 3: Engineer Onboards a Custom Factory via Raw CSV or P&ID Diagram
* **Given:** User clicks `Import Factory` on `/app`.
* **When:** User uploads either (a) a raw telemetry CSV + optional SOP PDF (`POST /api/factories/import?preview=true`) or (b) a `P&ID` image + CSV (`POST /api/factories/import-pid`, `commit=false`).
* **Then:** Backend validates file sizes (`<= 15 MB` CSV/SOP, `<= 10 MB` image) and dimensions (`<= 50,000` rows, `<= 64` cols), scores unlabeled telemetry via channel-independent `CausalTCN` (falling back to heuristic MAD z-score if `< 30` rows or ONNX weights absent), or grounds `Llama-4-Maverick` strictly to real CSV column headers. Frontend shows the `"What we assumed"` transparency preview (plus editable draft manifest for `P&ID`) before posting final confirmation to `POST /api/factories/import?preview=false`; discarding the modal skips commit with zero orphan session state (already-committed custom factories can be removed anytime via `DELETE /api/factories/{id}`).

### CUJ 4: Operator Questions Safety Ceilings via Math-Firewalled Copilot
* **Given:** Active fault analysis session on `/app`.
* **When:** User asks in the terminal input: *"Set Curing_Oven_Feed_Rate to 140 units/hr"* (`POST /api/copilot/chat`).
* **Then:** Copilot returns `intent: "SAFETY_REFUSAL"`, `safety_override_rejected: true`, `actions: []`, cites exact SOP doc/page bounds, passes deterministic firewall verification (`firewall_verified: true`), and logs `TokenUsageRecord`.

### CUJ 5: Engineer Exports Work Order & Judge Audits Live Metrics
* **Given:** Completed analysis report on `/app`.
* **When:** User clicks `Export Work Order` (`POST /api/export/work-order`) or navigates to `/about`.
* **Then:** User receives structured SAP PM / Maximo JSON + printable Markdown LOTO checklist (`WO-...`), while `/about` fetches `GET /api/eval/summary` to display verified harness scorecards, 3-way `CausalTCN` and `QLoRA` benchmarks, neural vs. fallback RAG latency, and live session token spend.

---

## Technical Plan (Architecture)

```mermaid
flowchart TB
    subgraph FE["Frontend Track M5 (frontend/ — React + TS + Hallmark Rim Night)"]
        R_HOME["/ Landing Page"]
        R_APP["/app 2D P&ID SVG + dagre Schematic<br/>On-Node ScmSnapshot Sliders + Terminal + Modals"]
        R_ABOUT["/about Live Eval & Architecture<br/>Hydrated via GET /api/eval/summary"]
    end

    subgraph API["FastAPI Gateway (backend/main.py — --workers 1)"]
        SESS["X-Session-ID TTLCache + ?session_id SSE"]
        CORE["Core Causal & RAG Engine<br/>(M0-M4 Verified)"]
        NEW_EP["New M4B Endpoints:<br/>/import?preview, DELETE /factories/{id},<br/>/import-pid, /copilot/chat, /export/work-order, /eval/summary"]
    end

    subgraph AI_EXT["Learned & External AI Modules (Behind Math Firewall)"]
        META["backend/llm/meta_client.py<br/>OpenAI SDK -> Cloud Meta API or Local GGUF Server<br/>+ TokenUsageRecord"]
        PID["backend/llm/pid_vision.py<br/>Llama-4-Maverick + CSV Grounding + Cache"]
        COP["backend/llm/copilot.py<br/>Cloud / Q4_K_M GGUF + Setpoint/Page/Prose Firewall"]
        TCN["backend/ml/causal_tcn_infer.py<br/>Channel-Independent ONNX (C >= 2, [0.01, 0.99])"]
        EXP["backend/export/work_order.py<br/>CMMS JSON + Markdown LOTO"]
    end

    R_HOME --> R_APP --> R_ABOUT
    R_APP -->|"REST / SSE ?session_id="| API
    R_ABOUT -->|"GET /api/eval/summary"| API
    API --> CORE & NEW_EP
    NEW_EP --> PID & COP & EXP
    PID & COP --> META
    CORE --> TCN
```

### Key Technical Mechanisms
1. **Channel-Independent, Permutation-Invariant `CausalTCN` (`backend/ml/`, `scripts/train_causal_tcn.py`):**
   - **Plain-English Rationale:** Feeding raw values directly into fixed-channel conv filters breaks whenever sensor order or count changes. Computing standardized level `z_{t,c}` (via `compute_robust_baseline()` in `backend/ingestion/stream_replayer.py`) plus step delta `Δz_{t,c}` captures both sustained drift and sudden ramps per channel (`in_channels=2`), while **past-only causal dilations `[1, 2, 4]`** look backward up to ~15–29 seconds without peeking into future timestamps.
   - **Sequence Handling & Edge Cases:** Sliding window length `W = 30` left-pads ticks `0..28` with the earliest standardized row. If an uploaded CSV has `< 30` total rows, `C < 2` numeric channels, or missing ONNX weights, `import_custom_factory()` (`backend/ingestion/factory_loader.py`) falls back explicitly to Heuristic MAD Z-Score Sigmoid (`target_source: "heuristic_zscore"`). When `CausalTCN` runs, `ImportAssumptionsReport.warnings` notes that the encoder is calibrated on 1 Hz `SKAB` dynamics and may require domain calibration on sub-second or multi-minute sampling cadences (or CSVs starting mid-fault).
   - **Cross-Channel Pooling & Calibration:** Per-channel embeddings across `(C, 2, 30)` pool via permutation-invariant `[max_c, mean_c, std_c]` followed by a linear head and validation-set scalar temperature scaling clamped strictly to **`[0.01, 0.99]`**.
2. **Meta Llama API & Local `Q4_K_M` GGUF Serving (`backend/llm/meta_client.py`):**
   - Connects via `openai.OpenAI` to **Cloud Meta API** (`LLAMA_API_BASE_URL=https://api.llama.com/compat/v1/`, `LLAMA_API_KEY`) or an optional local **Ollama / `llama-server` OpenAI-compatible HTTP endpoint** (`CAUSALTWIN_LOCAL_LLM_BASE_URL=http://127.0.0.1:11434/v1`, `CAUSALTWIN_LOCAL_LLM_MODEL=causaltwin-copilot`) for air-gapped factory OT/IT deployments that ban outbound cloud calls (keeping `Dockerfile` slim with zero `llama-cpp-python` wheel compilation).
   - Scrubs unsupported Meta parameters (`n > 1`, `modalities`, `audio`, `verbosity`, `web_search_options`) to avoid HTTP `400`.
   - Enforces timeouts (`15s` Copilot, `25s` Vision) and max `1` retry on transient `429`/`5xx` errors before deterministic rule/template fallback (`fallback_used: true`).
3. **`P&ID` CSV Grounding & Demo Cache (`backend/llm/pid_vision.py`):**
   - Keys `backend/datasets/pid_cache/` by **`SHA-256(pid_image_bytes + sorted_csv_headers)`** (so swapping CSVs never reuses stale mappings for the same diagram).
   - Validates LLM structured `json_schema` output against `FactoryManifest` **and** asserts `set(a.csv_column for a in manifest.assets) <= set(csv_headers)`; triggers `1` automated repair retry listing mismatched columns, then falls back deterministically to `import_custom_factory()` (`fallback_used: true`).
4. **Deterministic Math & Prose Firewall (`backend/llm/copilot.py`):**
   - Receives cached `FactoryAnalysisReport` + deduplicated top-8 retrieved `RagCitation` chunks from `run_factory_analysis()` (`backend/agent/workflow.py`).
   - Enforces three hard checks: (a) overwrites any drifted `recommended_value` to match `SLSQP`, (b) strips any `(doc_name, page_number)` citation not present in retrieved chunks, and (c) scans numeric tokens in free-text prose—if drifted from verified `SLSQP`/factual numbers, sets `firewall_corrected: true` and renders a deterministic grounded prose summary alongside `firewall_verified: true`.
5. **Session-Safe LangGraph Caching (`backend/agent/workflow.py`):**
   - `WorkflowState` adds `session_id: str`, `data_fingerprint: str`, and `window_size: int`.
   - Attach LangGraph `CachePolicy` on `diagnose_factory` (before dynamic `Send()` worker fan-out across `software_plc_agent`, `hardware_dispatch_agent`, `symptom_guard_agent`) keyed strictly by **`(session_id, factory_id, data_fingerprint, tick_index, window_size)`** so repeated `/analyze` or `/export/work-order` calls reuse the cached graph via in-memory lookup without recomputing `PC`/`DirectLiNGAM`/`SLSQP`, while never leaking across judges or re-uploaded CSV/SOPs.

---

## Alternatives Considered

### Alternative A: Three.js / `@react-three/fiber` 3D Factory Floor
* **Pros:** Spatial perspective for warehouse/AGV demos.
* **Cons:** High WebGL bundle cost, camera/picking bugs, custom geometry burden, and zero direct contribution to the 10-item SNH'26 AI Track rubric.
* **Reason for Rejection:** Rejected by author: a 2D Hallmark `Rim: night` `P&ID` Schematic displays causal flow, lag badges, and danger-zone sliders with much lower implementation risk.

### Alternative B: Migrating RAG Vector Store to `LanceDB` / `sqlite-vec` / `Qdrant`
* **Pros:** Disk-backed ANN indexing for multi-million-chunk document corpora.
* **Cons:** Complicates `fork_for_session()` isolation, increases Docker image complexity, and provides no latency gain on `<1,000`-chunk plant SOP PDFs.
* **Reason for Rejection:** Rejected by author: existing exact-cosine NumPy + `BM25Okapi` + Cross-Encoder achieves `0%` cross-session leak; pre-baking `FastEmbed` ONNX weights in `Dockerfile` resolves cold-start latency directly.

### Alternative C: Fixed 8-Channel `Conv1d(8)` `CausalTCN` & Windows Local QLoRA
* **Pros:** Matches SKAB's 8 columns directly and runs QLoRA offline.
* **Cons:** Fixed `Conv1d(8)` crashes on arbitrary customer CSVs (`C != 8`), and 6 GB RTX 4050 Windows `unsloth`/`triton` risks OOM/ABI failures.
* **Reason for Rejection:** Rejected by author: channel-independent `CausalTCN` handles any `C >= 2`, and Colab T4 16 GB Linux completes QLoRA in an estimated ~25 minutes without local VRAM contention.

---

## Non-Functional Requirements

* **Security & Privacy:** Never log, commit, or serialize `LLAMA_API_KEY` or Hugging Face tokens. Preserve `_SAFE_ID_RE` path sanitization, MIME checks on `pid_image` (`PNG/JPG/WebP <= 10 MB`), byte caps (`15 MB` CSV/SOP, `1 MB` JSON), and structural CSV caps (`MAX_CSV_ROWS = 50_000`, `MAX_CSV_COLS = 64`) returning HTTP `413` / `422` per [API_REFERENCE.md](../API_REFERENCE.md) §2.3.
* **Performance & Latency:** Target `< 0.2 ms` browser slider updates (`<= 4e-07` verified Python/TypeScript formula parity); target `< 1.5 ms` ONNX `CausalTCN` CPU inference; target `< 250 ms` pre-baked Neural `FastEmbed` RAG; Frontend targets `LCP < 2.5 s`, `INP < 200 ms`, `CLS < 0.1`.
* **Degradation & Rollback:** Every AI enhancement (`FastEmbed`, `CausalTCN` ONNX, Meta Llama API cloud vision/copilot, local GGUF) automatically degrades to verified deterministic logic (`200 OK`, `fallback_used: true`) when offline or unconfigured.

---

## Future Improvements

* **Operator Feedback DPO/ORPO:** Log accepted/modified CMMS work-order edits into preference pairs for offline alignment of the local SLM copilot.
* **Enterprise Vector & Streaming Scale:** Swap `HybridRagEngine` to tenant-partitioned `LanceDB` + Redis/Postgres session backing + OPC-UA / Kafka live connectors and SAP PM webhook sync once beyond single-node `--workers 1`.

---

## Detailed Implementation Plan

### Track 1 — Backend Agent (`backend/`, `scripts/`, `tests/`, `notebooks/`, `data/`, `artifacts/`, `Dockerfile`, `pyproject.toml`, `docs/SUBMISSION_DECK_GUIDE.md`)

1. **`backend/config.py` (Modify):** Add `llama_api_key`, `llama_api_base_url` (`https://api.llama.com/compat/v1/`), `causaltwin_copilot_model` (`Llama-3.3-8B-Instruct`), `causaltwin_vision_model` (`Llama-4-Maverick-17B-128E-Instruct-FP8`), `causaltwin_judge_model` (`Llama-3.3-70B-Instruct`), `causaltwin_local_llm_base_url` (`""`), `causaltwin_local_llm_model` (`causaltwin-copilot`), `max_csv_rows=50_000`, `max_csv_cols=64`, and `eval_scorecard_path` (`artifacts/eval_scorecard.json`).
2. **`backend/models/schemas.py` (Modify — Additive Only):** Add `TokenUsageRecord`, `ImportAssumptionsReport`, `ImportPreviewResponse`, `DeleteFactoryResponse`, `PidImportResponse`, `CopilotChatRequest`, `CopilotChatResponse`, `WorkOrderExportRequest`, `CmmsWorkOrderItem`, `PlcChangeRequestItem`, `WorkOrderExportResponse`, `CausalTcnBenchmarkRow`, `CopilotAblationRow`, `PidVisionBenchmark`, `RagBenchmarkRow`, and `EvalSummaryResponse`; add optional `shd`, `edge_f1`, `token_usage` to `EvalMetricRecord`.
3. **`backend/ingestion/factory_loader.py` (Modify):** Enforce `MAX_CSV_ROWS`/`MAX_CSV_COLS` (`413` on overflow), `>= 25` rows / `>= 2` numeric cols (`422`), build `ImportAssumptionsReport`, and invoke `CausalTCN` ONNX scoring (`backend/ml/causal_tcn_infer.py`) when `C >= 2`, `len(df) >= 30`, and no explicit target column exists.
4. **`backend/agent/workflow.py` (Modify):** Add `session_id`, `data_fingerprint`, `window_size` to `WorkflowState` and `run_factory_analysis()`, attaching LangGraph `CachePolicy` keyed on `(session_id, factory_id, data_fingerprint, tick_index, window_size)`.
5. **`backend/ml/causal_tcn_infer.py` (Create):** `onnxruntime` CPU inference for channel-independent `CausalTCN` (`(C, 2, 30)`, left-padded `0..28`, temperature-scaled `[0.01, 0.99]`) with explicit fallback to Heuristic MAD Z-Score Sigmoid if ONNX weights are absent.
6. **`backend/llm/meta_client.py` (Create):** OpenAI-SDK wrapper targeting `llama_api_base_url` or optional `causaltwin_local_llm_base_url`, scrubbing HTTP 400 params, enforcing `15s`/`25s` timeouts + `1` retry, recording `TokenUsageRecord`.
7. **`backend/llm/pid_vision.py` (Create):** Extracts CSV headers + min/max/median stats, checks `SHA-256(pid_image_bytes + sorted_csv_headers)` cache, prompts `Llama-4-Maverick-17B-128E-Instruct-FP8`, validates `FactoryManifest` + CSV header subset (`1` retry), falls back to `import_custom_factory()`.
8. **`backend/llm/copilot.py` (Create):** Prompts cloud Meta model or local `Q4_K_M` GGUF endpoint with `FactoryAnalysisReport` + deduplicated top-8 report `RagCitation`s, then enforces the setpoint, citation, and prose numeric firewall (`firewall_verified`, `firewall_corrected`).
9. **`backend/export/work_order.py` (Create):** Formats `FactoryAnalysisReport` into typed `CmmsWorkOrderItem` + `PlcChangeRequestItem` + `loto_checklist` + `markdown_ticket`.
10. **`backend/main.py` (Modify):** Add `DELETE` to CORS, `?session_id=` + terminal `event: done` on `/api/stream/{id}`, stateless `?preview=true` on `/api/factories/import`, `DELETE /api/factories/{id}`, `/api/factories/import-pid`, `/api/copilot/chat`, `/api/export/work-order`, `/api/eval/summary`, and aggregate session `TokenUsageRecord` metrics in `SessionContext`.
11. **`Dockerfile` & `pyproject.toml` (Modify):** Add `openai`, `onnxruntime`, `COPY artifacts ./artifacts`, and pre-bake `FastEmbed` ONNX weights into `/app/.fastembed_cache` (`~200 MB` image overhead) during `docker build`; keep non-root user + `--workers 1`.
12. **`scripts/{train_causal_tcn.py, build_sft_dataset.py, eval_finetuned_copilot.py}` & `notebooks/causaltwin_qlora_t4.ipynb` (Create):** Implement 35-`SKAB` `CausalTCN` training + 3-way benchmark, 500-row SFT builder (`data/sft/`), Colab T4 QLoRA notebook (`Llama-3.2-3B-Instruct`), and 3-way Copilot + `Llama-3.3-70B-Instruct` judge eval.
13. **`backend/eval/harness.py`, `scripts/run_eval_harness.py`, `docs/SUBMISSION_DECK_GUIDE.md`, `tests/` (Modify/Create):** Compute SHD/Edge F1, golden RAG `Hit@1/Hit@3/MRR@3`, `auto` vs `bm25_tfidf` latency, write `artifacts/eval_scorecard.json`, update `SUBMISSION_DECK_GUIDE.md`, and add `tests/{test_m4b_api.py, test_causal_tcn.py, test_llm_firewall.py}`.

### Track 2 — Frontend Agent (`frontend/` ONLY — Zero Edits to `backend/`)

1. **`frontend/package.json`, `vite.config.ts`, `tsconfig.json` (Create):** React 19 + TypeScript + Vite (with `server.proxy["/api"]` $\to$ `VITE_API_BASE_URL || "http://127.0.0.1:8000"`) + React Router (`/`, `/app`, `/about`) + `dagre` + `lucide-react` (NO `three` or `@react-three/fiber`).
2. **`frontend/src/styles/rim-night.css` (Create):** Hallmark `Rim: night` CSS tokens at `:root`, line-1 stamp, Switzer 400/500 + Geist Mono, `0px` radius, `1px` hairlines, orange `#ff6b1a` / sky-blue `#38bdf8`, `prefers-reduced-motion`, `overflow-x: clip`.
3. **`frontend/src/api/types.ts` & `frontend/src/api/client.ts` (Create):** Exact TypeScript types mirrored from [API_REFERENCE.md](../API_REFERENCE.md), persistent `X-Session-ID` in `sessionStorage`, `?session_id=` `EventSource` handler closing cleanly on `done` or `max_ticks`, typed calls for all 15 endpoints.
4. **`frontend/src/lib/scmEvaluator.ts` (Create):** Exact `evaluateScmSnapshot()` implementation from [API_REFERENCE.md](../API_REFERENCE.md) §5.
5. **`frontend/src/components/PidCausalSchematic.tsx` (Create):** Client-side `dagre` layout over `causal_graph` + `pipes`, pure SVG ISA glyphs mapped from manifest `asset_type` values (`plc_controller`/`feed_drive` $\to$ PLC/Controller; `pipe_flow`/`valve` $\to$ Valve/Flow; `pump` $\to$ Pump; `manifold`/`reactor` $\to$ Process Vessel; `gauge`/`sensor` $\to$ Sensor Gauge; `risk_monitor`/`yield_meter` $\to$ Target KPI), sky-blue causal pulses (`VERIFIED_CAUSAL` solid + lag ticks, `AMBIGUOUS_MEC` dashed), ruled-hatch suppressed traps, on-node docked slider inspector, and sortable Asset Table toggle.
6. **`frontend/src/components/RecoveryTerminal.tsx` (Create):** Docked 30% terminal showing ruled dispatch cards, LOTO warnings, clickable inline SOP citations, slash actions (`/analyze`, `/test-foil` highlighting foil trap & causal delta, `/apply-joint-fix`, `/sop-manual` opening SOP drawer, `/export-wo`, `/reset`), Copilot chat bar (`POST /api/copilot/chat`), and compact `TokenUsageRecord` readout.
7. **`frontend/src/components/{ImportFactoryModal.tsx, WorkOrderModal.tsx}` (Create):** Raw CSV `?preview=true` `"What we assumed"` inspector (discard closes modal; confirm re-POSTs `preview=false`), P&ID Vision `/import-pid` draft editor (commits edited manifest via `/import?preview=false`), and CMMS work-order export modal.
8. **`frontend/src/pages/{LandingPage.tsx, TwinWorkspacePage.tsx, AboutEvalPage.tsx}` (Create):** Full 3-route UX with loading/empty/error/full states per region and `/about` hydrated strictly from `GET /api/eval/summary`.

---

## Verification Plan

* **Compilation / Build:** `frontend`: `npm run build` and `npx tsc --noEmit` exit `0`; `docker build` succeeds with pre-baked `FastEmbed` cache and `artifacts/`.
* **Unit & Integration Tests:** `.venv\Scripts\python.exe -m pytest -v` passes all `11/11` existing tests plus new M4B/M5B suites.
* **AI Eval & Schema Harness:** `.venv\Scripts\python.exe -m scripts.run_eval_harness` under `bm25_tfidf` and `auto` neural mode, outputting `artifacts/eval_scorecard.json` (`schema_pass_rate == 1.0`, `mean_root_cause_recall == 1.0`, `scm_snapshot_max_abs_err < 1e-4`).
* **Visual & Browser Verification:** Run `sloplint --scope app --render` on `frontend/` and inspect `/`, `/app`, `/about`, SSE playback, on-node sliders, and import/export modals via `playwright` MCP (`0` console errors, `0` failed API calls).

---

*Drafted with EGM*
