# CausalTwin Custom Model Training, QLoRA Distillation & Token-Metering Plan

This specification defines **Milestone 5B** of CausalTwin (`SNH-AI-01`): training two specialized models under the **Deterministic Math Firewall**, documenting verified hardware budgets (`RTX 4050 6 GB` + `Google Colab T4 16 GB` + official `Meta Llama API`), and producing 3-way ablation metrics consumed by [EVALUATION_SPEC.md](EVALUATION_SPEC.md) and [SUBMISSION_DECK_GUIDE.md](SUBMISSION_DECK_GUIDE.md).

---

## 1. Architectural Principle: The Deterministic Math Firewall

CausalTwin separates **causal math & optimization** from **learned perception and prose synthesis**:
1. **Deterministic Core (Never Delegated to an LLM):** `PC (Fisher-Z)` + lag scan + `DirectLiNGAM` (`discovery.py`), `LagAlignedInvertibleSCM` (`scm_engine.py`), native `XGBoost` TreeSHAP foil (`correlation_foil.py`), and `SciPy SLSQP` bounded recourse (`recourse_optimizer.py`) remain 100% deterministic. An LLM is **never** permitted to invent causal edges, alter recommended actuator setpoints, or invent SOP page numbers.
2. **Where Custom Trained & Cloud Models Add Value:**
   - **Track A (`CausalTCN` — Domain-Agnostic Channel-Independent Temporal Anomaly Encoder):** Unlabeled plant CSVs lack an explicit failure probability column. A **channel-independent, permutation-invariant 1D Dilated `CausalTCN`** trained across all **35 real physical experiments in `waico/SKAB`** scores sliding windows across **any** sensor count (`C >= 2`) and column order, targeting export to `< 250 KB` ONNX (`< 1.5 ms` CPU inference target).
   - **Track B (`Llama-4-Maverick` Teacher $\to$ Colab T4 `QLoRA` `Llama-3.2-3B-Instruct` Student):**
     - **Cloud Meta Llama API (`LLAMA_API_KEY`, `$147` credits):** Powers Multimodal `P&ID` Vision (`Llama-4-Maverick-17B-128E-Instruct-FP8`), Cloud Copilot (`Llama-3.3-8B-Instruct` / `Cerebras-Llama-4-Scout-17B-16E-Instruct`), diverse `SFT` teacher phrasing (permitted by the Llama 4 Community License), and `Llama-3.3-70B-Instruct` LLM-as-a-Judge evaluation.
     - **Why Distill Local `Q4_K_M` GGUF:** Industrial Operational Technology (`OT/IT`) networks frequently run air-gapped without outbound internet access. Distilling our `500` verified `SFT` examples into `Llama-3.2-3B-Instruct` (`Q4_K_M` GGUF) served over an optional OpenAI-compatible local `Ollama` / `llama-server` HTTP endpoint (`CAUSALTWIN_LOCAL_LLM_BASE_URL`) enables schema-valid offline deployment with zero paid API dependency.

---

## 2. Verified Hardware & Provider Allocation Matrix

Measured local workstation GPU via `nvidia-smi`:
- **Local GPU:** `NVIDIA GeForce RTX 4050 Laptop GPU` (`6141 MiB` total VRAM, `~5498 MiB` free idle VRAM, Driver `616.92`).
- **Cloud Training GPU (Zero Cost):** `Google Colab Tesla T4` (`14.56 GB` usable Linux VRAM) via `colab` CLI (`colab-cli`) for `QLoRA` fine-tuning (`10.414 GB` peak VRAM, `1405.46 s` = `23.42 min` measured).
- **Cloud Inference / Vision / Judge Provider:** Official **Meta Model API** (`base_url = https://api.meta.ai/v1`, `LLAMA_API_KEY`): **`muse-ember-1.0`** (`$0.10/$0.50` per 1M, Multimodal `P&ID` Vision + Copilot) and **`muse-spark-1.3`** (`$1.25/$4.25` per 1M, LLM-as-a-Judge).

| Component / Track | Model & Provider / Library | Precision & Config | Target Hardware / Budget | Target Export / Serving |
| :--- | :--- | :--- | :--- | :--- |
| **Track A: `CausalTCN`** | PyTorch 3-block Dilated Conv1D (`in_channels=2`) + Cross-Channel Pooling (`est. ~150K` params) | Native `FP32` / `AMP FP16` | **Local RTX 4050 (6 GB)** (`< 0.8 GB` VRAM target, `est. < 2 min`) | ONNX (`opset=17`), target `< 250 KB`, CPU `< 1.5 ms` |
| **Track B Teacher & Vision** | `Llama-4-Maverick-17B-128E-Instruct-FP8` (`Meta Llama API`) | Structured Outputs (`json_schema`), Multimodal `image_url` | Managed Cloud Meta API (`est. $0.001–$0.003` per call) | `POST /api/factories/import-pid`, SFT prompt/prose teacher |
| **Track B Cloud Copilot & Judge** | `Llama-3.3-8B-Instruct` / `Cerebras-Llama-4-Scout-17B-16E-Instruct` + Judge `Llama-3.3-70B-Instruct` | Temperature `0.1`, OpenAI SDK, HTTP 400 params scrubbed | Managed Cloud Meta API (`TTFT` + token metered) | `POST /api/copilot/chat` + offline benchmark judge |
| **Track B Student `QLoRA`** | `unsloth/Llama-3.2-3B-Instruct-bnb-4bit` (`3.2B` params) | `4-bit NF4`, `fp16=True`, `paged_adamw_8bit`, `r=16`, `lora_alpha=32`, `lr=2e-4`, `3 epochs` | **Google Colab T4 (16 GB Linux)** (`est. 5.5–7.5 GB` VRAM, `est. ~25 min`) | **`Q4_K_M` GGUF** (`est. ~2.0 GB`) + HF Hub LoRA (`est. ~55 MB`) |

> **Quantization Rationale (`Q4_K_M` vs. `Q3_K_M`):** Select `Q4_K_M` over `Q3_K_M` to avoid 3-bit JSON brace/number corruption on structured dispatch payloads while staying well within the `5498 MiB` free VRAM headroom on local `RTX 4050` Ollama / `llama-server` instances (keeping `Dockerfile` slim without embedding `llama-cpp-python`).

---

## 3. Model Track A — Channel-Independent, Permutation-Invariant `CausalTCN` (35 SKAB Files)

### 3.1 Why `(z, Δz)` + Causal Dilations + Channel Independence Replace Fixed `Conv1d(8)`
- **Arbitrary Schema Support:** Fixed `Conv1d(in_channels=8, ...)` breaks on any CSV with `C != 8` columns or reordered headers. Applying shared weights independently per channel (`in_channels=2`) supports any `C >= 2`.
- **Two Features Per Channel (`(z_{t,c}, Δz_{t,c})`):** Computing outlier-safe standardized level `z_{t,c}` (via `compute_robust_baseline()` in `backend/ingestion/stream_replayer.py`) alongside step difference `Δz_{t,c} = z_{t,c} - z_{t-1,c}` captures both sustained drift and abrupt shifts.
- **Past-Only Causal Dilations (`1, 2, 4`):** Look strictly backward over the `W = 30` window without peeking at future rows.

### 3.2 Dataset, Sequence Handling & Fallbacks (`scripts/train_causal_tcn.py`)
- **Dataset:** Download all **35 real physical CSV experiments** from `github.com/waico/SKAB` (`valve1/` 16, `valve2/` 4, `other/` 14, `anomaly-free/` 1).
- **Strict Experiment-Level Split:** Partition by whole experiment file (`25 train / 5 val / 5 held-out test` including unseen valve closures and `anomaly-free/` false-alarm check)—never split adjacent timestamps across train and test.
- **Early Ticks & Edge Fallbacks:** Sliding windows of `W = 30` (`stride = 1`) **left-pad ticks `0..28`** using the earliest standardized row. If an uploaded CSV has `< 30` total rows, `C < 2` numeric sensors, or missing ONNX weights, `import_custom_factory()` falls back to Heuristic MAD Z-Score Sigmoid (`target_source: "heuristic_zscore"`). When `CausalTCN` scores an unlabeled CSV, `ImportAssumptionsReport.warnings` notes that the model assumes `SKAB`-like `1 Hz` baseline stability at the start of the file.

### 3.3 Cross-Channel Pooling, Calibration & 3-Way Holdout Benchmark
- Per-channel embeddings across `(C, 2, 30)` pool via permutation-invariant **`[max_c(h), mean_c(h), std_c(h)]`**, followed by a linear risk head and validation-set NLL scalar temperature scaling clamped strictly to **`[0.01, 0.99]`**.
- **Output Benchmark (`artifacts/causal_tcn_benchmark.json`):** Benchmark Heuristic MAD Z-Score Sigmoid vs. Rolling `XGBoost` (`W=30`) vs. `CausalTCN` (ONNX) on `PR-AUC`, Window `F1`, `ECE`, healthy false-alarm rate, and ONNX CPU latency (`tests/test_causal_tcn.py` asserts channel-count invariance and column-permutation invariance).

---

## 4. Model Track B — Hybrid Teacher-Student Copilot (`Llama-4-Maverick` $\to$ Colab T4 `QLoRA` `Llama-3.2-3B-Instruct`)

### 4.1 Deterministic-First SFT Dataset Pipeline (`scripts/build_sft_dataset.py`)
Generate **500 Pydantic-verified instruction rows** in `data/sft/causaltwin_copilot_{train,val,test}.jsonl` (`400 train / 50 val / 50 held-out test` split by factory scenario):
1. **Deterministic Ground-Truth Pass First:** Run `run_factory_analysis()` (`backend/agent/workflow.py`) over sampled fault & healthy windows to extract exact `RootCauseItem` shares, `SLSQP` setpoints, `correlation_foil`, and retrieved `RagCitation` `(doc_name, page_number)` entries.
2. **Teacher Prose Enrichment (`Llama-4-Maverick-17B-128E-Instruct-FP8`):** Under the Llama 4 Community License, `Llama-4-Maverick` synthesizes varied operator prompts and concise industrial answers—enforced programmatically against:
   - Exact equality `action.recommended_value == slsqp_interventions[asset_id]`.
   - Zero unretrieved `(doc_name, page_number)` citations.
   - `15%` healthy negative controls (`factual_failure_risk < 0.15` $\implies$ `actions: []`).
   - `15%` adversarial danger-override queries (`safety_override_rejected: true`).

### 4.2 Colab T4 Linux `QLoRA` Recipe & Mitigations (`notebooks/causaltwin_qlora_t4.ipynb`)
- **Base Model:** `unsloth/Llama-3.2-3B-Instruct-bnb-4bit` (`max_seq_length = 2048`).
- **Config:** `load_in_4bit = True`, `fp16 = True` (`bf16 = False` for T4), `optim = "paged_adamw_8bit"`, LoRA rank `r = 16`, `lora_alpha = 32`, `lora_dropout = 0`, all attention + MLP projections, `use_gradient_checkpointing = "unsloth"`, `per_device_train_batch_size = 2`, `gradient_accumulation_steps = 4`, `lr = 2e-4`, cosine schedule, `3 epochs`, **`train_on_responses_only`**.
- **Failure-Mode Mitigations:** Save LoRA adapter checkpoints every epoch (`save_strategy="epoch"`) to guard against Colab idle disconnects; push the lightweight LoRA adapter (`est. ~55 MB`) to Hugging Face Hub **before** running `save_pretrained_gguf(..., quantization_method="q4_k_m")` (and mount Drive / pass `low_memory` fallback if Colab CPU RAM peaks during fp16 GGUF merge); keep JSON output behind the runtime `copilot.py` firewall so any malformed 3B parse automatically triggers `fallback_used: true`.

---

## 5. Evaluation Scorecards & 3-Scenario Token Metering (`[Populate after M5B runs]`)

### 5.1 Track A — `CausalTCN` 3-Way SKAB Holdout Scorecard
| Method | PR-AUC | Window F1 | ECE (Calibrated) | Healthy FAR | ONNX Size / Inference |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Heuristic MAD Z-Score Sigmoid** | `[Populate after M5B.1]` | `[Populate after M5B.1]` | `[Populate after M5B.1]` | `[Populate after M5B.1]` | `0 KB` / `< 0.5 ms` *(est.)* |
| **Rolling `XGBoost` (`W=30`)** | `[Populate after M5B.1]` | `[Populate after M5B.1]` | `[Populate after M5B.1]` | `[Populate after M5B.1]` | `[Populate after M5B.1]` |
| **Channel-Independent `CausalTCN` (ONNX)** | `[Populate after M5B.1]` | `[Populate after M5B.1]` | `[Populate after M5B.1]` | `[Populate after M5B.1]` | `[Populate after M5B.1]` |

### 5.2 Track B — 3-Way Copilot Ablation (`n = 50` Held-Out Scenarios)
| Metric | Base `Llama-3.2-3B` (`Q4_K_M`) | Colab QLoRA Distilled `Llama-3.2-3B` (`Q4_K_M`) | Cloud Meta API (`Llama-3.3-8B` / `Llama-4-Scout`) |
| :--- | :---: | :---: | :---: |
| **Strict Pydantic JSON Validity (%)** | `[Populate after M5B.2]` | `[Populate after M5B.2]` | `[Populate after M5B.2]` |
| **SLSQP Numerical Faithfulness (%)** *(raw pre-firewall)* | `[Populate after M5B.2]` | `[Populate after M5B.2]` | `[Populate after M5B.2]` |
| **LOTO / Danger-Ceiling Refusal (`n=10`)** | `[Populate after M5B.2]` | `[Populate after M5B.2]` | `[Populate after M5B.2]` |
| **SOP Page Citation Grounding (%)** | `[Populate after M5B.2]` | `[Populate after M5B.2]` | `[Populate after M5B.2]` |
| **LLM-as-a-Judge (`Llama-3.3-70B-Instruct`, `1–5`)** | `[Populate after M5B.2]` | `[Populate after M5B.2]` | `[Populate after M5B.2]` |
| **Mean `TTFT (ms)` / Decode `tok/s`** | `[Populate after M5B.2]` | `[Populate after M5B.2]` | `[Populate after M5B.2]` |

### 5.3 3-Scenario Live Token Metering
Live `TokenUsageRecord` (`prompt_tokens`, `completion_tokens`, `total_tokens`, `ttft_ms`, `estimated_cost_usd`) logged across:
1. `multistage_line@t350` (concurrent fault; `8` total report SOP citations verified across parallel `M0–M4` workers).
2. `multistage_line@t80` (healthy negative control; `0` interventions).
3. `skab_water_loop@t650` (real Skoltech SKAB physical fault; `4` total report SOP citations verified across `M0–M4` workers).

---

## 6. Future Enterprise Scope (Post-Hackathon Scale)

- **Operator Feedback `DPO`/`ORPO` Alignment:** Log engineer edits on exported work orders (`POST /api/export/work-order`) into preference pairs for continual alignment.
- **`LanceDB` + Redis Cluster:** Migrate in-process `HybridRagEngine` and `SESSION_STORE` to multi-worker replicas backed by disk-resident `LanceDB` (`>10,000` plant SOP PDFs).
- **Closed-Loop Streaming & CMMS Sync:** Connect live `OPC-UA` / `Kafka` plant telemetry brokers and sync approved work orders directly into `SAP PM` / `IBM Maximo` webhooks.
