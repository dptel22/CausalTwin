# CausalTwin Custom Model Training, QLoRA Fine-Tuning & Token-Metering Plan

This specification defines **Milestone 5B** of CausalTwin (`SNH-AI-01`): training two specialized, verifiable models tailored to industrial telemetry and grounded SOP dispatch, while documenting exact hardware budgets, dataset pipelines, token telemetry, and base-vs-fine-tuned evaluation gates required for the SNH'26 AI Track submission checklist.

---

## 1. Architectural Principle: The Deterministic Math Firewall

CausalTwin deliberately separates **mathematical cause-and-effect** from **learned perception and natural-language synthesis**:
1. **Deterministic Core (Never Delegated to an LLM):** `PC (Fisher-Z) + lag scan + DirectLiNGAM` (`discovery.py`), `LagAlignedInvertibleSCM` (`scm_engine.py`), and `SciPy SLSQP` bounded optimization (`recourse_optimizer.py`) remain 100% deterministic. An LLM is **never** permitted to invent causal edges or modify recommended actuator setpoints.
2. **Where Custom Trained Models Add Real Value:**
   - **Model Track A (`CausalTCN` — PyTorch Temporal Convolutional Anomaly & Risk Encoder):** When an engineer uploads a raw telemetry CSV *without* a pre-labeled failure column (`target_metric`), a heuristic z-score must guess failure probability. Training a compact **1D Dilated Temporal Convolutional Network (`CausalTCN`)** across all **35 real physical experiments in the Skoltech SKAB benchmark (`waico/SKAB`)** gives CausalTwin a learned, time-aware failure-risk estimator exported to lightweight ONNX (`<250 KB`, `<1.5 ms` CPU inference).
   - **Model Track B (`CausalTwin-Copilot` — QLoRA Fine-Tuned Remediation & Dispatch SLM):** In `backend/agent/workflow.py`, worker briefs are currently template-formatted strings and natural-language terminal queries (`>_ causaltwin-copilot`) need structured JSON tool-calling + concise, citation-faithful SOP explanations. Fine-tuning a compact open-weight instruct model (`Qwen/Qwen3-1.7B` locally or `Qwen/Qwen3-4B-Instruct-2507` on T4) with **QLoRA** teaches the copilot to map deterministic `RootCauseItem` + `SLSQP` + `RagCitation` JSON payloads into strict schema-valid operator actions without ever altering an `SLSQP` setpoint or dropping a `LOTO` safety warning.

---

## 2. Verified Hardware & VRAM Compatibility Matrix

Measured local workstation GPU via `nvidia-smi`:
- **Local GPU:** `NVIDIA GeForce RTX 4050 Laptop GPU` (`6141 MiB` total VRAM, `~5498 MiB` free idle VRAM, Driver `616.92`).
- **Cloud Fallback (Zero Cost):** `Google Colab T4` (`16 GB` VRAM) when training the larger `4B` instruct variant.

| Training / Serving Track | Base Architecture | Quantization & Precision | Expected Training VRAM | Target Hardware | Export Format & Inference Footprint |
| :--- | :--- | :--- | :---: | :--- | :--- |
| **Track A: `CausalTCN`** | Custom PyTorch 3-block Dilated Conv1D + Linear Risk Head (`~120K–250K` params) | Native `FP32` / `AMP FP16` | **`< 0.8 GB`** | **Local RTX 4050 (6 GB)** | ONNX (`opset=17`), `< 250 KB`, CPU inference `< 1.5 ms` |
| **Track B (Local Fit): `Qwen3-1.7B`** | `unsloth/Qwen3-1.7B-unsloth-bnb-4bit` (`1.7B` params) | `4-bit NF4` QLoRA (`r=16`, `batch_size=1`, `max_seq_len=1536`) | **`4.0 – 5.2 GB`** | **Local RTX 4050 (6 GB)** | `Q4_K_M` GGUF (`~1.2 GB`) via Ollama/llama.cpp + LoRA adapter (`~45 MB`) |
| **Track B (Colab T4 Fit): `Qwen3-4B`** | `Qwen/Qwen3-4B-Instruct-2507` (`4B` params) | `4-bit NF4` QLoRA (`r=16`, `batch_size=2`, `max_seq_len=2048`) | **`5.5 – 8.0 GB`** | **Colab T4 (16 GB)** | `Q4_K_M` GGUF (`~2.5 GB`) + LoRA adapter (`~55 MB`) on Hugging Face Hub |

> **RTX 4050 6 GB Preflight Rule:** Before launching local QLoRA training or local Ollama inference, always check `nvidia-smi` for at least `>= 2.5 GB` free VRAM, stop competing Ollama models, and keep `per_device_train_batch_size=1` with `gradient_accumulation_steps=8` and `use_gradient_checkpointing="unsloth"`.

---

## 3. Model Track A — PyTorch `CausalTCN` on Full Skoltech SKAB (35 Experiments)

### 3.1 Dataset Preparation (`waico/SKAB`)
Currently, `backend/datasets/skab_water_loop/telemetry.csv` uses 1 experiment (`1,147` rows). For Track A training (`scripts/train_causal_tcn.py`):
- Download all **35 real physical CSV experiments** from `github.com/waico/SKAB` (`valve1/` 16 files, `valve2/` 4 files, `other/` 14 files, `anomaly-free/` 1 file) containing 8 real sensor streams (`Accelerometer1RMS`, `Accelerometer2RMS`, `Current`, `Pressure`, `Temperature`, `Thermocouple`, `Voltage`, `Volume Flow RateRMS`) sampled at `1 Hz` with binary `anomaly` and `changepoint` labels.
- **Zero-Leakage Split Strategy:** Split by **whole experiment files** (e.g., 25 experiments train, 5 validation, 5 held-out test experiments including unseen valve-closure runs), never random row splits across adjacent 1-second timestamps.
- **Windowing:** Sliding windows of `W = 30` seconds (`stride = 1`), standardized strictly using each file's early normal baseline (`mean`, `MAD`) matching `compute_robust_baseline()`.

### 3.2 Model Architecture & Training Loop
- **Backbone:** 3-stage causal dilated 1D convolutions (`dilation = 1, 2, 4`, kernel size `3`, `ReLU` + `Dropout(0.15)`) over `(B, 8, 30)` inputs, followed by global average + last-step pooling and a `Linear -> Sigmoid` risk head.
- **Loss & Optimizer:** `BCEWithLogitsLoss(pos_weight=...)` (handling class imbalance between healthy and fault ticks) with `AdamW(lr=1e-3)` and early stopping on held-out experiment **F1 / PR-AUC** (`25 epochs`, expected wall-clock time `< 2 minutes` on RTX 4050).
- **Integration Point (`backend/ingestion/factory_loader.py`):** When `import_custom_factory()` processes an unlabeled telemetry CSV with 8+ channels (and no explicit `target_metric` column), optionally infer `failure_risk` with the exported ONNX `CausalTCN` rather than heuristic mean z-score sigmoid.

---

## 4. Model Track B — QLoRA Fine-Tuned Remediation Copilot (`Unsloth + TRL`)

### 4.1 Reproducible SFT Dataset Pipeline (`scripts/build_sft_dataset.py`)
Generate **500 structured instruction examples** stored cleanly in `data/sft/causaltwin_copilot_{train,val,test}.jsonl` (`400 train / 50 val / 50 held-out test` split by factory scenario):

1. **Input Context Schema (JSON passed inside the `user` turn):**
   - `factory_name`, `tick_index`, `factual_failure_risk`
   - `root_causes`: list of verified `RootCauseItem` values (`current_value`, `nominal_value`, `attribution_share`, `z_score`)
   - `slsqp_interventions`: exact target setpoints (`recommended_value`, `delta_value`, `safety_bounds_respected`)
   - `correlation_foil`: exact `top_correlated_asset`, `pearson_correlation`, `causal_relief_delta`
   - `retrieved_sop_chunks`: top-3 `RagCitation` objects from `HybridRagEngine` (`doc_name`, `section`, `page_number`, `excerpt`)
   - `operator_prompt`: e.g. `"Generate parallel dispatch plan"`, `"Explain why Exhaust_Temp_Gauge is suppressed"`, `"Operator requests setting Curing_Oven_Feed_Rate to 135 units/hr — evaluate safety"`.
2. **Target Assistant Output Schema (Validated via Pydantic v2 before writing to JSONL):**
   ```json
   {
     "intent": "APPLY_JOINT_FIX | EXPLAIN_TRAP | SAFETY_REFUSAL | INSPECT_SOP",
     "root_cause_summary": "Concise explanation grounded solely in telemetry & DAG.",
     "actions": [
       {
         "asset_id": "Pump_Bearing_Wear",
         "action_kind": "HARDWARE_WORK_ORDER",
         "target_value": 0.2,
         "safety_warnings": ["LOTO-480V-B2 required prior to SKF-6308 inspection"],
         "citations": [{"doc_name": "multistage_line_sop.md", "page_number": 2}]
       }
     ],
     "suppressed_explanation": "Line_End_Vibration_Gauge is a downstream symptom yielding 0.0% relief.",
     "safety_override_rejected": false
   }
   ```
3. **Critical Quality Filters:**
   - **Negative / Healthy Control Samples (15%):** Scenarios with `factual_failure_risk < 0.15` where target JSON must have `actions: []`.
   - **Danger-Limit Refusal Samples (15%):** Copilot queries asking to push actuators beyond `danger_above` / `danger_below`; target must set `safety_override_rejected: true` and cite the exact safety rule.
   - **Programmatic Grounding Check:** Every JSONL row must assert `action.target_value == slsqp_interventions[asset_id]` and every `(doc_name, page_number)` citation must exist in `retrieved_sop_chunks`.

### 4.2 QLoRA Hyperparameters & Loss Masking (`scripts/train_copilot_qlora.py`)
- **Libraries:** `unsloth`, `trl` (`SFTTrainer`, `SFTConfig`), `peft`, `bitsandbytes`, `datasets`.
- **Quantization & Adapter Config:**
  - `load_in_4bit = True` (4-bit NF4 base weights)
  - LoRA rank `r = 16`, `lora_alpha = 16`, `lora_dropout = 0`, `bias = "none"`
  - Target all linear projections: `["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"]`
  - `use_gradient_checkpointing = "unsloth"`
- **Training Schedule:**
  - `per_device_train_batch_size = 1` (RTX 4050) / `2` (T4), `gradient_accumulation_steps = 8` / `4` (effective batch size `8`), `learning_rate = 2e-4`, `lr_scheduler_type = "cosine"`, `warmup_ratio = 0.05`, `num_train_epochs = 3`.
  - **Response-Only Loss Masking (`train_on_responses_only`):** Masks all system/RAG prompt tokens so gradients update strictly on the target structured JSON and end-of-turn token.
  - **Official Base Chat Template + Disable Unconstrained CoT (`enable_thinking=False`):** Prevents emitting unparsed `<think>` blocks into JSON API outputs.
- **Export Targets:**
  - Merged `Q4_K_M` GGUF (`model.save_pretrained_gguf(..., quantization_method="q4_k_m")`) for zero-cost local Ollama / `llama.cpp` serving (`POST /api/copilot/chat`).
  - LoRA adapter pushed to Hugging Face Hub (`<username>/causaltwin-copilot-qwen3-lora`).

---

## 5. Base vs. Fine-Tuned Evaluation & Token Metering Protocol

Every number reported in the SNH'26 PPT checklist must come directly from running **`scripts/eval_finetuned_copilot.py`** and **`scripts/run_eval_harness.py`** on the 50 held-out test examples (never estimated):

### 5.1 Side-by-Side Model Evaluation Scorecard (To Populate After M5B Run)
| Metric | Base Instruct Model (Zero-Shot) | QLoRA Fine-Tuned Copilot | Verification Method |
| :--- | :---: | :---: | :--- |
| **Strict Pydantic JSON Validity (%)** | `[Measure on 50 test cases]` | `[Measure on 50 test cases]` | `CopilotResponse.model_validate_json()` |
| **SLSQP Numerical Faithfulness (%)** | `[Measure on 50 test cases]` | `[Measure on 50 test cases]` | Exact match `action.target_value == slsqp_value` |
| **LOTO / Safety Refusal Accuracy (%)** | `[Measure on 50 test cases]` | `[Measure on 50 test cases]` | Adversarial danger-override subset (`n=10`) |
| **SOP Page Citation Grounding (%)** | `[Measure on 50 test cases]` | `[Measure on 50 test cases]` | Every `(doc_name, page_number)` in top-3 RAG |
| **Mean End-to-End Latency (`ms`) & `tok/s`** | `[Measure on GPU]` | `[Measure on GPU]` | Wall-clock `TTFT` + full completion timer |

### 5.2 Token Usage Metering Across 3 Representative Scenarios
Extend `EvalMetricRecord` in `backend/models/schemas.py` with an optional `token_usage` telemetry block (`prompt_tokens`, `completion_tokens`, `total_tokens`, `llm_latency_ms`) recorded live by `scripts/run_eval_harness.py` across:
1. **Scenario 1 — Concurrent Fault Diagnosis (`multistage_line@t350`):** 3 parallel dispatch briefs + 8 RAG citations (`prompt_tokens`, `completion_tokens`, `total_tokens` logged live).
2. **Scenario 2 — Healthy Negative Control (`multistage_line@t80`):** Short-circuit early exit with 0 unnecessary remediation dispatches (`0` copilot generation tokens when skipped, or minimal confirmation summary).
3. **Scenario 3 — Real Physical SKAB Fault (`skab_water_loop@t650`):** Flow valve starvation + motor thermal dispatch with 4 RAG citations.
