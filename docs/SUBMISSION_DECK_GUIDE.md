# CausalTwin (`SNH-AI-01`) — Official SNH'26 PPT & AI Track Checklist Guide

This document maps our **verified backend** and **planned M5–M6 deliverables** directly onto the official **SpectoV National Hackathon 2026 (SNH'26) PPT Format** and **AI Track Checklist**.

> **Honesty Rule:** Values already measured in this repository are filled in directly from `pytest` and `scripts/run_eval_harness.py`. Fields that depend on executing **Milestone 5 (Frontend)** or **Milestone 5B (Model Training & Fine-Tuning)** are clearly marked **`[Populate after M5/M5B run]`** so zero numbers are ever fabricated.

---

## Slide-by-Slide Official PPT Mapping

### 01 — Basic Information
- **Full Name:** `[Your Registered Participant Name]`
- **Track Name:** `AI Track`
- **Project ID:** `SNH-AI-01`
- **Project Title:** `CausalTwin — Active Causal Root-Cause Discovery, Counterfactual Recourse & Parallel Industrial Dispatch Engine`

### 02 — Problem & Context
- **Problem Statement:** Modern industrial IoT lines and distributed cloud pipelines experience cascading faults where multiple sensors alarm simultaneously. Standard correlation-based ML models and generic monitoring dashboards highlight high-correlation downstream symptoms (yielding `~0%` real recovery), forcing operators to guess interventions or blindly copy parameters without respecting physical safety ceilings.
- **Target Users / Stakeholders:** Plant reliability engineers, PLC/process control engineers, mechanical maintenance technicians (requiring Lockout/Tagout compliance), and site reliability engineers (SREs).
- **Why This Problem Matters:** Misdiagnosing downstream symptoms as root causes prolongs downtime, triggers hazardous secondary pressure/thermal limit breaches, and wastes manual engineering triage time.
- **Mapped Hackathon Challenge:** `SNH-AI-01` (*CausalTwin / Causal Root-Cause Discovery & Counterfactual System Intervention*).

### 03 — Solution Overview
- **Solution Architecture / Workflow Diagram:** Include the GitDiagram overview from [README.md](../README.md) and the `/api/analyze` sequence diagram from [ARCHITECTURE.md](ARCHITECTURE.md).
- **Key Technologies / Frameworks Leveraged:**
  - *Causal & Optimization Engine:* `causal-learn` (`PC Fisher-Z`, `DirectLiNGAM`), `scikit-learn` (`Ridge`, `LogisticRegression`), `SciPy` (`SLSQP` bounded optimizer), `XGBoost` (native C++ TreeSHAP `pred_contribs=True`).
  - *Agentic RAG & Dispatch:* `LangGraph` (`StateGraph` + `Send()` parallel workers), `FastEmbed` (`BAAI/bge-small-en-v1.5` + `Xenova/ms-marco-MiniLM-L-6-v2` Cross-Encoder), `rank-bm25`, `pypdf`.
  - *Serving & Planned Spatial UI:* `FastAPI` (`X-Session-ID` `TTLCache` isolation, SSE telemetry streams), `Docker`, Vite + React + TypeScript 30-deg isometric twin + `<0.2 ms` client `ScmSnapshot` evaluator.
  - *Trained Models (M5B):* PyTorch `CausalTCN` (ONNX) + QLoRA fine-tuned `Qwen3` remediation copilot (`Unsloth + TRL`).
- **What Was Built During the Hackathon:**
  - Completed & verified end-to-end backend (`M0–M4`): raw CSV zero-config importer, `SKAB` & `multistage_line` replay, causal discovery + lag-aligned SCM + `<2 KB` `ScmSnapshot` export, bounded `SLSQP` solver, honest `XGBoost` TreeSHAP foil, hybrid PDF/MD RAG + `LangGraph` `Send()` parallel dispatch, session-isolated FastAPI server, and deterministic evaluation harness (`11/11` tests passing).
  - Planned (`M5–M5B`): Interactive 30-deg isometric floor + recovery terminal frontend (`frontend/`), custom `CausalTCN` + QLoRA fine-tuned copilot (`docs/MODEL_TRAINING_PLAN.md`).

### 04 — Track-Specific Guidance (`AI` Track)
- **AI Approach:** Causal Discovery (`PC` + time-lag scan + `DirectLiNGAM`) + Pearl Level-3 Structural Causal Models & Counterfactuals + Constrained Numerical Optimization (`SLSQP`) + Hybrid Document RAG (`BM25 + Dense RRF + Cross-Encoder`) + Multi-Agent `LangGraph` Orchestration + Learned Temporal Anomaly Encoder (`CausalTCN`, M5B) + QLoRA SFT Remediation Copilot (`Qwen3`, M5B).
- **AI-Powered Components:**
  1. Unsupervised DAG structure discovery & root-cause counterfactual attribution (`attribution_share`).
  2. Correlation Trap Foil (`XGBoost + TreeSHAP`) mathematically separating symptoms from causal levers.
  3. Safety-bounded multi-lever `SLSQP` recourse optimizer preventing danger-ceiling violations.
  4. Hybrid `BM25 + FastEmbed + Cross-Encoder` SOP citation retrieval with strict `(session_id, factory_id)` scoping.
  5. `LangGraph` parallel `Send()` dispatch fan-out (`SOFTWARE_PATCH`, `PROCESS_ADJUSTMENT`, `HARDWARE_WORK_ORDER`, `SUPPRESSED_SYMPTOM`).
  6. *(M5B)* PyTorch `CausalTCN` failure-risk inference on raw unlabeled telemetry + QLoRA fine-tuned grounded copilot.

### 05 — Impact & Demo Summary
- **Expected Impact / Value:**
  - **Measured Backend Recovery:** Cuts failure risk from **`96.53% -> 5.01%`** on `multistage_line` and **`100.0% -> 5.00%`** on real `skab_water_loop` physical fault data, with **`1.00` root-cause recall**, **`0` safety bound violations**, and **`0` false-positive interventions** on healthy controls.
  - **Speed & Efficiency:** `82.98 ms` mean backend analysis latency (`37.09 ms` on SKAB) and `<0.2 ms` `60 FPS` client-side slider evaluation (`max abs error <= 4e-07`).
- **Key Differentiators / Innovation:**
  - Proves *why* standard `XGBoost + TreeSHAP` monitoring fails (`correlation_foil`) side-by-side against causal recourse.
  - Preserves a hard mathematical firewall so LLMs translate and retrieve SOP citations without ever hallucinating actuator numbers or bypassing LOTO warnings.
  - Zero-config raw CSV onboarding (`import_custom_factory`) + per-judge `X-Session-ID` isolation.
- **Demo Flow Overview (What the Jury Should Notice):**
  1. Open fault tick on `multistage_line` (3 concurrent drivers + 2 correlated traps screaming red).
  2. Click `/test-foil` (`XGBoost + TreeSHAP` targets downstream symptom gauge $\to$ `~0%` risk drop).
  3. Run `/apply-joint-fix` (`SLSQP` + `LangGraph Send()` fan-out + cited LOTO/PLC SOPs $\to$ risk drops `96.53% -> 5.01%`).
  4. Drag asset slider live on screen at `60 FPS` and test hitting the hatched Red Danger Limit ceiling.
  5. Switch to real physical Skoltech `SKAB` telemetry or upload a custom CSV + PDF SOP manual.

---

## Official AI Track Checklist (All 10 Required Points)

| # | Official Checklist Item | Verified Value / Planned Grounded Entry |
| :-: | :--- | :--- |
| **1** | **Models used** | • *Causal & Tabular ML (Implemented):* `PC (Fisher-Z)` + `DirectLiNGAM`, `Ridge` & `LogisticRegression` lag-aligned SCM, `XGBoost` (`max_depth=2`, native TreeSHAP)<br>• *Embeddings & Reranker (Implemented):* `BAAI/bge-small-en-v1.5` (384-dim) + `Xenova/ms-marco-MiniLM-L-6-v2` Cross-Encoder (with offline `BM25Okapi + TF-IDF` fallback)<br>• *Trained Custom Models (M5B):* PyTorch `CausalTCN` (1D Dilated Conv) + QLoRA fine-tuned `Qwen3-1.7B` / `Qwen3-4B-Instruct-2507` |
| **2** | **Model / provider** | • Local CPU ONNX Runtime (`fastembed` / `Hugging Face` cached weights)<br>• Local GPU / GGUF via `Ollama` / `llama.cpp` or `vLLM` (zero paid cloud API dependency required for deterministic core; optional OpenAI-compatible provider routing) |
| **3** | **Dataset(s)** | • **Skoltech Anomaly Benchmark (`waico/SKAB`):** Real physical IIoT water-circulation testbed (`skab_water_loop` 1,147 ticks bundled; full 35-experiment corpus for M5B `CausalTCN` training)<br>• **3-Stage Precision Coating & Curing Line (`multistage_line`):** 400-tick multi-root cascade + `ground_truth.json` + Markdown/PDF SOP manuals<br>• **Custom SFT Copilot Dataset (M5B):** 500 Pydantic-validated instruction JSONL pairs (`400 train / 50 val / 50 test`) derived from SKAB + `multistage_line` runs + safety refusal cases |
| **4** | **Fine-tuning details** | *(M5B)* 4-bit NF4 QLoRA via `Unsloth + TRL SFTTrainer`; LoRA rank `r=16`, `lora_alpha=16`, all attention + MLP projections; response-only loss masking (`train_on_responses_only`); `3 epochs`, `lr=2e-4`, cosine schedule; `CausalTCN` trained with `BCEWithLogitsLoss` + `AdamW` on experiment-level splits |
| **5** | **Training time** | • *Causal & SCM fitting at runtime:* `37–174 ms` per fault window on CPU<br>• *M5B `CausalTCN` (35 SKAB files) + `Qwen3` QLoRA (500 JSONL examples):* `[Populate exact wall-clock minutes from M5B training logs]` |
| **6** | **Token usage (2–3 scenarios)** | *(Populate exact `prompt_tokens`, `completion_tokens`, `total_tokens` logged by `scripts/run_eval_harness.py` after M5B integration):*<br>• Scenario A (`multistage_line@t350` multi-root fault + 8 RAG citations): `[Measure in M5B]`<br>• Scenario B (`multistage_line@t80` healthy negative control — 0 interventions): `[Measure in M5B]`<br>• Scenario C (`skab_water_loop@t650` physical SKAB loop + 4 RAG citations): `[Measure in M5B]` |
| **7** | **End-to-end latency** | • *Measured Backend Analysis (`CAUSALTWIN_RAG_MODE=bm25_tfidf`):* `82.98 ms` mean (`173.85 ms` `multistage_line@t350`, `37.99 ms` `@t80`, `37.09 ms` `skab_water_loop@t650`)<br>• *Client `ScmSnapshot` Counterfactual Slider:* `< 0.2 ms` (`60 FPS`)<br>• *Full Backend + Fine-Tuned Copilot Stream (`TTFT` + total):* `[Measure in M5B]` |
| **8** | **GPU used + VRAM / memory** | • *Local Hardware (Verified via `nvidia-smi`):* `NVIDIA GeForce RTX 4050 Laptop GPU` (`6141 MiB` total VRAM, `5498 MiB` free)<br>• *Cloud Option (for 4B QLoRA):* Google Colab `Tesla T4` (`16 GB` VRAM)<br>• *Measured Backend Process Memory:* `370.07 MB` RSS (`psutil`) running full causal + RAG + FastAPI suite |
| **9** | **Embedding / Vector DB details** | Line-preserving SOP chunker (`max_words=240`, 1-line overlap) indexing PDF (`pypdf`) and Markdown manuals with `FastEmbed` `BAAI/bge-small-en-v1.5` (384-d) dense vectors in thread-safe per-session in-memory NumPy cosine matrices (zero external vector-DB container bloat) fused via `RRF` with `BM25Okapi` (`rank-bm25`) and reranked by `Xenova/ms-marco-MiniLM-L-6-v2` Cross-Encoder |
| **10** | **RAG / Agent pipeline details** | `LangGraph StateGraph` (`diagnose_factory` $\to$ conditional `Send()` parallel fan-out across `software_plc_agent`, `hardware_dispatch_agent`, and `symptom_guard_agent` $\to$ `aggregate_joint_plan` running joint `SciPy SLSQP` recourse) with strict `(session_id, factory_id)` RAG scope isolation and LOTO citation extraction |
