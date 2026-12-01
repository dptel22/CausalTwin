# CausalTwin (`SNH-AI-01`) — Official SNH'26 PPT & AI Track Checklist Guide

This document maps our **verified backend (`M0–M4`)** and **parallel active tracks (`M4B`, `M5`, `M5B`)** onto the official **SpectoV National Hackathon 2026 (`SNH'26`) PPT Format** and **10-Item AI Track Checklist**.

> **Honesty Rule:** Values already measured in this repository (`pytest -v` and `scripts/run_eval_harness.py` under `CAUSALTWIN_RAG_MODE=bm25_tfidf`) are quoted verbatim. Metrics requiring **Milestone 4B** (Neural `FastEmbed` ONNX Docker run, Meta Llama API P&ID/Copilot), **Milestone 5** (`frontend/` browser timing), or **Milestone 5B** (`CausalTCN`, Colab T4 QLoRA `Llama-3.2-3B-Instruct`, 3-way ablations) remain explicitly marked **`[Populate after M4B/M5/M5B run]`** until measured.

---

## Slide-by-Slide Official PPT Mapping

### 01 — Basic Information
- **Full Name:** `[Your Registered Participant Name]`
- **Track Name:** `AI Track`
- **Project ID:** `SNH-AI-01`
- **Project Title:** `CausalTwin — Active Causal Root-Cause Discovery, Counterfactual Recourse & Parallel Industrial Dispatch Engine`

### 02 — Problem & Context
- **Problem Statement:** Modern industrial IoT lines experience cascading faults where dozens of sensors alarm simultaneously. Correlation-based ML models highlight correlated downstream gauges (yielding `~0%` recovery), while unconstrained LLM assistants risk altering unsafe actuator setpoints or inventing SOP citations.
- **Target Users / Stakeholders:** Plant reliability engineers, `PLC`/process control engineers, mechanical maintenance technicians (requiring Lockout/Tagout `LOTO` compliance), and industrial automation teams.
- **Why This Problem Matters:** Chasing correlated symptoms prolongs unplanned downtime, violates thermal/pressure safety envelopes, and delays structured Computerized Maintenance Management System (`CMMS`) dispatch.
- **Mapped Hackathon Challenge:** `SNH-AI-01` (*CausalTwin / Causal Root-Cause Discovery & Counterfactual System Intervention*).

### 03 — Solution Overview
- **Solution Architecture / Workflow Diagram:** Include the GitDiagram overview from [README.md](../README.md) and the sequence diagram from [ARCHITECTURE.md](ARCHITECTURE.md).
- **Key Technologies / Frameworks Leveraged:**
  - *Causal & Optimization Engine:* `causal-learn` (`PC Fisher-Z`, `DirectLiNGAM`), `scikit-learn` (`Ridge`, `LogisticRegression`), `SciPy` (`SLSQP` bounded optimizer), `XGBoost` (native C++ `TreeSHAP` `pred_contribs=True`).
  - *Agentic RAG & Dispatch:* `LangGraph` (`StateGraph` + `Send()` parallel workers + session `CachePolicy`), pre-baked `FastEmbed` (`BAAI/bge-small-en-v1.5` + `Xenova/ms-marco-MiniLM-L-6-v2` Cross-Encoder), `rank-bm25`, `pypdf`.
  - *Generative & Multimodal AI (Under Deterministic Math Firewall):* Official **Meta Llama API** (`Llama-4-Maverick-17B-128E-Instruct-FP8` multimodal `P&ID` onboarding & teacher prose, `Llama-3.3-8B-Instruct` / `Cerebras-Llama-4-Scout-17B-16E-Instruct` Copilot, `Llama-3.3-70B-Instruct` Judge) + **Colab T4 QLoRA Distilled `Llama-3.2-3B-Instruct` (`Q4_K_M` GGUF)**.
  - *Temporal Anomaly Encoder (`M5B`):* Domain-agnostic, channel-independent PyTorch **`CausalTCN`** exported to ONNX (`target < 250 KB`).
  - *Serving & 2D `P&ID` Spatial UI (`M5`):* `FastAPI` (`X-Session-ID` `TTLCache`, SSE `?session_id=`, `CMMS` export, `GET /api/eval/summary`) + Hallmark `Rim: night` 3-route Vite + React + TypeScript 2D Interactive `P&ID` Causal Schematic (`dagre` SVG) + client `ScmSnapshot` evaluator.
- **What Was Built During the Hackathon:**
  - Verified Backend (`M0–M4`, `11/11` tests): raw CSV importer, `SKAB` & `multistage_line` replay, causal discovery + lag-aligned SCM + `<2 KB` `ScmSnapshot`, bounded `SLSQP` recourse, honest `XGBoost` `TreeSHAP` foil, hybrid PDF/MD RAG + `LangGraph Send()`, and deterministic eval harness.
  - Parallel Active Tracks (`M4B`, `M5`, `M5B`): Meta Llama API multimodal `P&ID` & firewalled Copilot, 1-click CMMS export, Hallmark `Rim: night` 2D `P&ID` UI (`/`, `/app`, `/about`), channel-independent `CausalTCN` (35 `SKAB` files), Colab T4 QLoRA `Llama-3.2-3B-Instruct`, and live 6-layer evaluation UI.

### 04 — Track-Specific Guidance (`AI` Track)
- **AI Approach:** Causal Discovery (`PC` + time-lag scan + `DirectLiNGAM`) + Pearl Level-3 Structural Causal Models & Counterfactuals + Constrained Numerical Optimization (`SLSQP`) + Hybrid Document RAG (`BM25 + FastEmbed + Cross-Encoder`) + `LangGraph Send()` Orchestration + Channel-Independent `CausalTCN` (ONNX) + Teacher-Student QLoRA Distillation & Multimodal `P&ID` Vision under a Deterministic Math Firewall.
- **AI-Powered Components:**
  1. Unsupervised `DAG` discovery & counterfactual attribution (`attribution_share`).
  2. Correlation Trap Foil (`XGBoost + TreeSHAP`) proving `~0%` relief on downstream gauges.
  3. Safety-bounded multi-lever `SLSQP` optimization + `CMMS` `LOTO`/`PLC` export.
  4. Hybrid `BM25 + FastEmbed + Cross-Encoder` SOP retrieval isolated per `(session_id, factory_id)`.
  5. Channel-independent, permutation-invariant `CausalTCN` (ONNX) scoring unlabeled CSVs (`C >= 2`).
  6. Meta `Llama-4-Maverick` multimodal `P&ID` $\to$ `FactoryManifest` grounded on real CSV headers + QLoRA-distilled `Llama-3.2-3B-Instruct` Copilot with live token telemetry.

### 05 — Impact & Demo Summary
- **Expected Impact / Value:**
  - **Measured Backend Recovery (`M0–M4`):** Cuts failure risk from **`96.53% -> 5.01%`** on `multistage_line` and **`100.0% -> 5.00%`** on real `skab_water_loop` physical fault data, with **`1.00` root-cause recall**, **`0` safety bound violations**, and **`0` false-positive interventions** on healthy controls.
  - **Measured Speed & Verified Formula Parity (`M0–M4`) + M5 Targets:** **`82.98 ms`** mean backend analysis latency under `bm25_tfidf` (`37.09 ms` on `SKAB`) and **`<= 4e-07`** verified Python/client `ScmSnapshot` parity (`eval_harness` parity check); browser `< 0.2 ms` (`60 FPS`) slider drag is a **`target — [Verify after M5 build]`**; real Neural `FastEmbed`, 3-way `CausalTCN`, and 3-way QLoRA ablations **`[Populate after M4B/M5B run]`**.
- **Key Differentiators / Innovation:**
  - Mathematically *proves* correlation ML failure (`correlation_foil`) side-by-side against causal recourse.
  - Enforces a Deterministic Math Firewall: LLMs never guess causal edges, alter `SLSQP` numbers, or invent SOP citations.
  - Accepts **both** zero-config raw CSVs (`"What we assumed"` preview + domain-agnostic `CausalTCN`) and **Multimodal `P&ID` diagrams** (`Llama-4-Maverick`), exporting directly to `SAP PM` / `IBM Maximo` work-order tickets.
- **Demo Flow Overview:**
  1. Open `/app` at fault tick on `multistage_line` (2D `P&ID` schematic highlights upstream causal flow vs. hatched suppressed symptoms).
  2. Click `/test-foil` (`XGBoost + TreeSHAP` targets downstream symptom gauge $\to$ `~0%` relief).
  3. Run `/apply-joint-fix` (`96.53% -> 5.01%` with `LOTO`/SOP page citations) and export a 1-click `CMMS` work order.
  4. Drag an on-node slider (`60 FPS` target) into the orange danger zone, then test an unsafe override in the Copilot (`SAFETY_REFUSAL`).
  5. Switch to real `SKAB` telemetry or upload a `P&ID` image + CSV, and inspect live 6-layer benchmarks on `/about`.

---

## Official AI Track Checklist (All 10 Required Points)

| # | Official Checklist Item | Verified Value / Planned Grounded Entry |
| :-: | :--- | :--- |
| **1** | **Models used** | • *Causal & Tabular ML (`M0–M4` Verified):* `PC (Fisher-Z)` + `DirectLiNGAM`, `Ridge` & `LogisticRegression` lag-aligned `SCM`, `XGBoost` (`max_depth=2`, native `TreeSHAP`)<br>• *Embeddings & Reranker (`M0–M4` Implemented):* `BAAI/bge-small-en-v1.5` (384-d) + `Xenova/ms-marco-MiniLM-L-6-v2` Cross-Encoder (with offline `BM25Okapi + TF-IDF` fallback)<br>• *Temporal Encoder (`M5B.1` Planned):* Channel-independent, permutation-invariant PyTorch `CausalTCN` (ONNX, `target <250 KB`)<br>• *Generative & Multimodal (`M4B/M5B.2` Planned):* Meta `Llama-4-Maverick-17B-128E-Instruct-FP8` (`P&ID` Vision & `SFT` Teacher), `Llama-3.3-8B-Instruct` / `Cerebras-Llama-4-Scout` (Cloud Copilot), `Llama-3.3-70B-Instruct` (Judge), Colab QLoRA-distilled `Llama-3.2-3B-Instruct` (`Q4_K_M` GGUF) |
| **2** | **Model / provider** | • Local CPU ONNX Runtime (`fastembed` pre-baked + `CausalTCN`)<br>• Official **Meta Llama API** (`https://api.llama.com/compat/v1/`, `LLAMA_API_KEY`, `est. <$5` from `$147` credit budget)<br>• Optional air-gapped local server: `Llama-3.2-3B-Instruct` `Q4_K_M` GGUF served via local `Ollama` / `llama-server` OpenAI-compatible HTTP endpoint |
| **3** | **Dataset(s)** | • **Skoltech Anomaly Benchmark (`waico/SKAB`):** Real physical IIoT water-circulation testbed (`skab_water_loop` `1,147` ticks bundled; full 35-experiment corpus split strictly by experiment file `25/5/5` for `CausalTCN`)<br>• **3-Stage Precision Coating & Curing Line (`multistage_line`):** `400`-tick multi-root cascade + `ground_truth.json` + Markdown/PDF SOPs<br>• **Hybrid Teacher-Student Copilot Dataset (`M5B.2`):** `500` Pydantic-verified JSONL pairs (`400 train / 50 val / 50 test`) combining `run_factory_analysis()` ground truth with `Llama-4-Maverick` prompt diversity + safety refusal probes |
| **4** | **Fine-tuning details** | *(`M5B.2` Colab T4 Linux)* `unsloth/Llama-3.2-3B-Instruct-bnb-4bit` (`4-bit NF4` QLoRA, `fp16=True`, `paged_adamw_8bit`, `use_gradient_checkpointing="unsloth"`, `r=16`, `lora_alpha=32`, attention+MLP targets, `lr=2e-4`, cosine schedule, `3 epochs`, `train_on_responses_only`, exported to `Q4_K_M` GGUF + HF Hub LoRA); *(`M5B.1` RTX 4050)* `CausalTCN` trained with `BCEWithLogitsLoss`, `AdamW`, validation temperature scaling (`[0.01, 0.99]`). *3-way `CausalTCN` & QLoRA scores (`JSON Validity`, `SLSQP Faithfulness`, `PR-AUC`, `Judge 1–5`):* `[Populate after M5B.1/M5B.2]` |
| **5** | **Training time** | • *(Not training time — runtime causal/SCM fitting on CPU, `M0–M4` verified):* `37–174 ms` per fault window<br>• *`M5B.1` `CausalTCN` (`35` `SKAB` files on RTX 4050, `est. < 2 min`) + `M5B.2` QLoRA `Llama-3.2-3B` (Colab T4, `est. ~25 min`):* `[Populate exact wall-clock minutes after M5B runs]` |
| **6** | **Token usage (3 scenarios)** | *(Populate live `prompt_tokens`, `completion_tokens`, `total_tokens`, `estimated_cost_usd` via `scripts/run_eval_harness.py` after `M4B`/`M5B`):*<br>• Scenario A (`multistage_line@t350` multi-root fault + `8` verified `M0–M4` report SOP citations): `[Populate after M5B.3]`<br>• Scenario B (`multistage_line@t80` healthy negative control — `0` actions): `[Populate after M5B.3]`<br>• Scenario C (`skab_water_loop@t650` physical `SKAB` loop + `4` verified `M0–M4` report SOP citations): `[Populate after M5B.3]` |
| **7** | **End-to-end latency** | • *Measured Backend Core (`CAUSALTWIN_RAG_MODE=bm25_tfidf`, `M0–M4` Verified):* **`82.98 ms` mean** (`173.85 ms` `multistage_line@t350`, `37.99 ms` `@t80`, `37.09 ms` `skab_water_loop@t650`)<br>• *Measured Backend Core (`CAUSALTWIN_RAG_MODE=auto` pre-baked Neural `FastEmbed` + Cross-Encoder):* `[Populate after M4B.1 / M5B.3]`<br>• *`ScmSnapshot` Formula Parity (`M0–M4` Verified):* `<= 4e-07` error \| *Browser Slider Execution (`M5`):* `target < 0.2 ms` (`60 FPS`) — `[Verify in browser after M5]`<br>• *Copilot Cloud / `Q4_K_M` Stream (`TTFT` + total):* `[Populate after M5B.2]` |
| **8** | **GPU used + VRAM / memory** | • *Local Hardware (Verified via `nvidia-smi`):* `NVIDIA GeForce RTX 4050 Laptop GPU` (`6141 MiB` total VRAM, `5498 MiB` free)<br>• *Cloud Training GPU:* Google Colab `Tesla T4` (`16 GB` Linux VRAM)<br>• *Measured Backend Process Memory (`bm25_tfidf`):* **`370.07 MB`** RSS (`psutil`); pre-baked neural ONNX RSS `[Populate after M4B.1]` |
| **9** | **Embedding / Vector DB details** | Line-preserving SOP chunker (`max_words=240`, 1-line overlap) indexing PDF (`pypdf`) and Markdown manuals with pre-baked `FastEmbed` `BAAI/bge-small-en-v1.5` (384-d) dense vectors in thread-safe per-session NumPy cosine matrices (`fork_for_session()`, `0.0%` cross-session leak), fused via `RRF` with `BM25Okapi` and reranked by `Xenova/ms-marco-MiniLM-L-6-v2` Cross-Encoder (with `TF-IDF` offline fallback). Measured `Hit@1/Hit@3/MRR@3`: `[Populate after M5B.3]` |
| **10** | **RAG / Agent pipeline details** | `LangGraph StateGraph` (`diagnose_factory` w/ session-safe `CachePolicy` $\to$ conditional `Send()` parallel fan-out across `software_plc_agent`, `hardware_dispatch_agent`, `symptom_guard_agent` $\to$ `aggregate_joint_plan` running joint `SciPy SLSQP` recourse) $\to$ **Deterministic Math & Prose Firewall** governing Meta Llama API / local GGUF Copilot (`POST /api/copilot/chat`) and `CMMS` export (`POST /api/export/work-order`) |
