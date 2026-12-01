# CausalTwin (`SNH-AI-01`) — Official SNH'26 PPT & AI Track Checklist Guide

This document maps our **verified backend (`M0–M4`)** and **parallel active tracks (`M4B`, `M5`, `M5B`)** onto the official **SpectoV National Hackathon 2026 (`SNH'26`) PPT Format** and **10-Item AI Track Checklist**.

> **Honesty Rule:** All backend, local GPU (`RTX 4050`), Google Colab `Tesla T4` QLoRA, and live Meta Model API (`muse-ember-1.0`, `muse-spark-1.3`) values below quote verbatim outputs from our verified test suite (`pytest -v`), `scripts/train_causal_tcn.py`, `scripts/colab_train_and_eval_qlora.py`, `scripts/eval_finetuned_copilot.py`, `scripts/eval_live_meta_api.py`, and `artifacts/eval_scorecard.json`. Only browser UI timing (`M5` `frontend/`) remains marked `[Verify after M5]`.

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
  - *Generative & Multimodal AI (Under Deterministic Math Firewall):* Official **Meta Model API (`https://api.meta.ai/v1`)** (`muse-ember-1.0` Multimodal `P&ID` & Copilot, `muse-spark-1.3` LLM-as-a-Judge) + **Colab `Tesla T4` QLoRA Distilled `Llama-3.2-3B-Instruct`**.
  - *Temporal Anomaly Encoder (`M5B`):* Domain-agnostic, channel-independent PyTorch **`CausalTCN`** exported to **`32.7 KB` ONNX**.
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
  - **Measured Speed & Verified Model Results (`M0–M5B` Verified):** **`163.83 ms`** mean CLI harness latency under `bm25_tfidf` (**`867.43 ms`** mean under CPU `auto_fastembed_onnx`), **`<= 4e-07`** Python/client `ScmSnapshot` parity, `SHD=2` / `edge_f1=0.9091` (`multistage_line@t350`), **`32.7 KB` `CausalTCN` ONNX** (`0.6367` held-out SKAB `PR-AUC`, `46.08 s` on RTX 4050), **Colab T4 QLoRA `Llama-3.2-3B`** lifting strict JSON / SLSQP / LOTO / SOP accuracy from **`0.0%` $\to$ `100.0%`** (`4.88/5.0` `muse-spark-1.3` judge), and live **`muse-ember-1.0` `P&ID` Vision** achieving **`100.0%` CSV grounding & `pipe_edge_f1=1.0`**; browser `< 0.2 ms` (`60 FPS`) slider drag is a **`target — [Verify after M5]`**.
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
| **1** | **Models used** | • *Causal & Tabular ML (`M0–M4` Verified):* `PC (Fisher-Z)` + `DirectLiNGAM`, `Ridge` & `LogisticRegression` lag-aligned `SCM`, `XGBoost` (`max_depth=2`, native `TreeSHAP`)<br>• *Embeddings & Reranker (`M0–M5B` Verified):* `BAAI/bge-small-en-v1.5` (384-d) + `Xenova/ms-marco-MiniLM-L-6-v2` Cross-Encoder (with offline `BM25Okapi + TF-IDF` fallback)<br>• *Temporal Encoder (`M5B.1` Verified):* Channel-independent, permutation-invariant PyTorch `CausalTCN` (`32.7 KB` ONNX)<br>• *Generative & Multimodal (`M4B/M5B.2` Verified Live):* Meta `muse-ember-1.0` (Multimodal `P&ID` Vision + Copilot), `muse-spark-1.3` (LLM-as-a-Judge), Colab T4 QLoRA-distilled `unsloth/Llama-3.2-3B-Instruct-bnb-4bit` |
| **2** | **Model / provider** | • Local CPU ONNX Runtime (`fastembed` pre-baked + `CausalTCN`)<br>• Official **Meta Model API** (`https://api.meta.ai/v1`, `LLAMA_API_KEY`, `$0.0015` / 3 scenarios, `$0.0011` / `P&ID` import)<br>• Optional air-gapped local server: Colab T4 QLoRA `Llama-3.2-3B-Instruct` via OpenAI-compatible HTTP endpoint |
| **3** | **Dataset(s)** | • **Skoltech Anomaly Benchmark (`waico/SKAB`):** Real physical IIoT water-circulation testbed (`skab_water_loop` `1,147` ticks bundled; full 35-experiment corpus split strictly by experiment file `25/5/5` for `CausalTCN`)<br>• **3-Stage Precision Coating & Curing Line (`multistage_line`):** `400`-tick multi-root cascade + `ground_truth.json` + Markdown/PDF SOPs<br>• **Firewall-Verified Copilot SFT Dataset (`M5B.2`):** `500` JSONL pairs (`400 train / 50 val / 50 test`) (`100.0%` audit pass rate across JSON, SLSQP, LOTO refusals, & SOP citations) |
| **4** | **Fine-tuning details** | • *(`M5B.1` Verified on RTX 4050):* Channel-independent `CausalTCN` (`Conv1d` dilations `1,2,4` + symmetric DeepSets pooling, `weight_decay=5e-4`, channel-count/permutation augmentation, Platt calibration `a=0.6748, b=0.3182`, clamped `[0.01, 0.99]`) exported to **`32.7 KB` ONNX** (`1.19e-07` PyTorch/ORT max parity error): **`0.6367` PR-AUC** (vs. `0.6274` heuristic MAD z-score & `0.5058` rolling `XGBoost`), **`25.61 ms`** CPU inference per 260-row window<br>• *(`M5B.2` Verified on Colab T4):* `unsloth/Llama-3.2-3B-Instruct-bnb-4bit` (`4-bit NF4` QLoRA, `fp16=True`, `paged_adamw_8bit`, `r=16`, `lora_alpha=32`, `lr=2e-4`, cosine, `3 epochs`, `MAX_SEQ_LEN=3072`, `train_on_responses_only`, `train_loss=0.1329`, `best_eval_loss=0.0008`). On `n=50` held-out test scenarios: **`0.0% -> 100.0%`** strict JSON, SLSQP faithfulness, LOTO refusal & SOP grounding, **`4.88 / 5.0`** `muse-spark-1.3` judge (vs. raw `muse-ember-1.0`: `96.0%` JSON, `78.0%` SLSQP, `80.0%` refusal, `3.06/5.0` judge) |
| **5** | **Training time** | • *Runtime causal/SCM fitting on CPU (`M0–M5B` verified):* `67.98–290.38 ms` (`bm25_tfidf`)<br>• *`M5B.1` `CausalTCN` (`35` `SKAB` files, `22 epochs` on RTX 4050):* **`46.08 s`** (`best_epoch=13`, `51.52 MB` peak VRAM)<br>• *`M5B.2` QLoRA `Llama-3.2-3B` (Colab `Tesla T4`, `3 epochs`, `400` train / `50` val rows):* **`1405.46 s` (`23.42 min`)** |
| **6** | **Token usage (3 scenarios)** | • Live **Meta `muse-ember-1.0`** metered via `TokenUsageRecord` (total **`5,390` tokens**, **`$0.001501`**):<br>&nbsp;&nbsp;- `multistage_line@t350`: `1,389` prompt + `1,017` completion = **`2,406`** (`$0.000647`, `9` RAG citations, `firewall_corrected=true`)<br>&nbsp;&nbsp;- `multistage_line@t80`: `1,017` prompt + `584` completion = **`1,601`** (`$0.000394`, `2` RAG citations)<br>&nbsp;&nbsp;- `skab_water_loop@t650`: `578` prompt + `805` completion = **`1,383`** (`$0.000460`, `4` RAG citations) |
| **7** | **End-to-end latency** | • *Measured Backend Core (`CAUSALTWIN_RAG_MODE=bm25_tfidf`):* **`163.83 ms` mean** (`290.38 ms` `@t350`, `133.13 ms` `@t80`, `67.98 ms` `@t650`)<br>• *Measured Backend Core (`CAUSALTWIN_RAG_MODE=auto` pre-cached FastEmbed + Cross-Encoder):* **`867.43 ms` mean** (`1211.53 ms` `@t350`, `534.33 ms` `@t80`, `856.42 ms` `@t650`)<br>• *`ScmSnapshot` Parity (`M0–M5B` Verified):* `<= 4e-07` error \| *Browser Slider Execution (`M5`):* `target < 0.2 ms` (`60 FPS`) — `[Verify after M5]`<br>• *Copilot `TTFT` / Decode Speed:* Colab T4 QLoRA **`28.61 ms` TTFT** (`35.02 tok/s`) \| Cloud `muse-ember-1.0` **`1032.47 ms` TTFT** (`292.53 tok/s`) |
| **8** | **GPU used + VRAM / memory** | • *Local Hardware (Verified):* `NVIDIA GeForce RTX 4050 Laptop GPU` (`6141 MiB` total VRAM; `CausalTCN` peak training VRAM **`51.52 MB`**)<br>• *Cloud Training GPU:* Google Colab `Tesla T4` (`14.56 GB` usable VRAM; QLoRA peak training VRAM **`10.414 GB`**)<br>• *Measured Backend Process Memory:* **`369.31 MB`** RSS (`bm25_tfidf`) \| **`744.91 MB`** RSS (`auto_fastembed_onnx`) |
| **9** | **Embedding / Vector DB details** | Line-preserving SOP chunker (`max_words=240`, 1-line overlap) indexing PDF (`pypdf`) and Markdown manuals with pre-baked `FastEmbed` `BAAI/bge-small-en-v1.5` (384-d) dense vectors in thread-safe per-session NumPy cosine matrices (`fork_for_session()`), fused via `RRF` with `BM25Okapi` and reranked by `Xenova/ms-marco-MiniLM-L-6-v2` Cross-Encoder. Measured across **16 golden queries + 16 tenant-leak probes**: **`Hit@1=1.00`, `Hit@3=1.00`, `MRR@3=1.00`, `100.0%` exact page match, `0.0%` cross-tenant leak** (`0.78 ms` query `bm25_tfidf` vs. `257.86 ms` `auto_fastembed_onnx`) |
| **10** | **RAG / Agent pipeline details** | `LangGraph StateGraph` (`diagnose_factory` w/ session-safe `CachePolicy` $\to$ conditional `Send()` parallel fan-out across `software_plc_agent`, `hardware_dispatch_agent`, `symptom_guard_agent` $\to$ `aggregate_joint_plan` running joint `SciPy SLSQP` recourse) $\to$ **Deterministic Math & Prose Firewall** governing Meta Llama API / local GGUF Copilot (`POST /api/copilot/chat`) and `CMMS` export (`POST /api/export/work-order`) |
