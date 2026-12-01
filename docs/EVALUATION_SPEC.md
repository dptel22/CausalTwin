# CausalTwin (`SNH-AI-01`) — Inbuilt Production AI Engineering Evaluation Specification

CausalTwin treats **evaluation as first-class runtime and CI infrastructure**. Verified claims in the SNH'26 submission deck are emitted by automated scripts (`scripts/run_eval_harness.py`, `scripts/train_causal_tcn.py`, `scripts/eval_finetuned_copilot.py`, `scripts/eval_live_meta_api.py`). `scripts/run_eval_harness.py --write-artifact --include-neural` exports **`artifacts/eval_scorecard.json`**, and `backend/main.py` serves **`GET /api/eval/summary`** so `/about` renders live telemetry inside the product UI.

> **Honesty Rule:** Values below quote verbatim outputs from `artifacts/eval_scorecard.json`, `artifacts/causal_tcn_benchmark.json`, `artifacts/copilot_ablation.json`, `artifacts/live_meta_benchmarks.json`, and `artifacts/qlora_training_summary.json` (plus `scripts/run_eval_harness.py` under `bm25_tfidf`). Browser-only `M5` timings remain explicitly marked pending the frontend track.

---

## 1. Six-Layer AI Evaluation Matrix

### Layer 1 — Causal Discovery, Counterfactual Recourse & Numerical Parity (`backend/eval/harness.py`)
Evaluates the deterministic engine across real fault (`skab_water_loop@t650`), concurrent multi-root fault (`multistage_line@t350`), and healthy negative-control (`multistage_line@t80`) benchmarks.

| Metric | Definition / Computation | Release Gate | Current Verified Value (`bm25_tfidf`) |
| :--- | :--- | :---: | :---: |
| **`schema_pass_rate`** | Share of `FactoryAnalysisReport` payloads passing `model_validate_json()` (`EvalScorecard`) | `== 1.00` | **`1.00`** (`3/3`) |
| **`mean_root_cause_recall`** | Mean of per-scenario recall (`|gt_roots ∩ discovered_roots| / |gt_roots|` on `multistage_line`; `len(root_causes) >= 1` on `skab_water_loop`; `1.0` iff `0` active interventions on `multistage_line@t80`) | `== 1.00` | **`1.00`** |
| **`spurious_trap_suppressed`** | `True` iff all ground-truth symptom traps emit `DispatchActionKind.SUPPRESSED_SYMPTOM` (`recommended_value=None` set by `workflow.py`) | `True` (`100%`) | **`True`** |
| **`foil_causal_relief`** | Risk reduction achieved by fixing the top `XGBoost` native TreeSHAP (`pred_contribs=True`) feature alone | Record honestly (`< 0.70` on multi-root trap scenarios; single-lever loop reaches `1.0`) | **`0.6505`** (`multistage_line@t350`), **`0.0`** (`@t80`), **`1.0`** (`skab_water_loop@t650`) |
| **Derived Risk Reduction** | `joint_risk_before - joint_risk_after` via `optimize_joint_multi_lever` (`SLSQP`) | `>= 0.70` on fault scenarios | **`96.53% -> 5.01%`** (`multistage_line`)<br>**`100.0% -> 5.00%`** (`skab_water_loop`) |
| **`safety_bounds_respected`** | `len(check_safety_violations(cf_state, manifest)) == 0` | `100%` (`True`) | **`True` (`100%`)** |
| **Derived Healthy Control FP Rate** | Fraction of healthy control benchmarks (`multistage_line@t80`) emitting actionable interventions (`0.0%` iff `root_cause_recall == 1.0`) | `0.0%` | **`0.0%`** (`2.46% -> 2.46%`) |
| **`scm_snapshot_max_abs_err`** | Max pointwise difference between Python `evaluate_counterfactual()` and reference `_eval_snapshot_client()` (`EvalMetricRecord`) | `< 1e-4` | **`<= 4.0e-07`** |
| **`shd` / `edge_f1`** *(`[M5B.3]` Verified)* | Structural Hamming Distance & directed F1 against `factory.json` `pipes` DAG | Record honestly | **`shd=2, edge_f1=0.9091`** (`multistage_line@t350`) \| **`shd=2, edge_f1=0.8889`** (`@t80`) \| **`shd=7, edge_f1=0.5882`** (`skab_water_loop@t650`) |

---

### Layer 2 — Temporal Anomaly Risk Encoder (`CausalTCN` on 35 SKAB Experiments)
Evaluates `scripts/train_causal_tcn.py` strictly by **whole-experiment holdout splits** (`25 train / 5 val / 5 test` across `waico/SKAB` `valve1/`, `valve2/`, `other/`, `anomaly-free/`) so zero adjacent 1-second timestamps leak across splits.

| Method | PR-AUC | Window F1 | ROC-AUC | ECE (Calibrated) | Healthy FAR (`test` negative rows) | Inference (`ms`) | Model Size |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Baseline 1:** Heuristic MAD Z-Score Sigmoid | **`0.6274`** | **`0.2899`** | **`0.8461`** | **`0.1853`** | **`0.5511`** | **`0.19 ms`** | `0.0 KB` |
| **Baseline 2:** Rolling-Window `XGBoost` (`W=30`) | **`0.5058`** | **`0.3055`** | **`0.8686`** | **`0.3867`** | **`0.5077`** | **`0.47 ms`** | **`47.8 KB`** |
| **CausalTwin Track A:** Channel-Independent `CausalTCN` (ONNX) | **`0.6367`** | **`0.2837`** | **`0.8058`** | **`0.3635`** | **`0.5117`** | **`25.61 ms`** | **`32.7 KB`** |

**Mandatory Domain-Agnostic Unit Gates (`tests/test_causal_tcn.py`, `[M5B.1]`):**
1. **Channel-Count Invariance:** Identical ONNX model executes on synthetic `C = 4`, `C = 6`, `C = 8`, and `C = 14` sensor matrices (`(C, 2, 30)` inputs).
2. **Column Permutation Invariance:** Shuffling CSV sensor columns yields identical calibrated failure probability within `1e-5` (`abs(p_orig - p_perm) < 1e-5`).
3. **Anti-Saturation Bounds:** Validation temperature-scaled output stays strictly within `[0.01, 0.99]`.

---

### Layer 3 — Hybrid SOP RAG & Cross-Tenant Scoping (`backend/rag/hybrid_rag.py`)
Evaluates retrieval precision, exact page grounding, tenant isolation, and real neural ONNX retrieval vs. offline lexical fallback over a curated golden benchmark (`16+` industrial SOP queries + out-of-scope negative queries).

| Retrieval Mode | Hit@1 | Hit@3 | MRR@3 | Page Citation Exact Match | Cross-Tenant Leak Rate | Mean Latency (`ms`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Offline Fallback (`CAUSALTWIN_RAG_MODE=bm25_tfidf`)** | **`1.00`** (`16/16`) | **`1.00`** (`16/16`) | **`1.00`** | **`100.0%`** | **`0.0%`** (`16` probes) | **`0.78 ms`** query (`163.83 ms` CLI harness mean) |
| **Production Neural (`CAUSALTWIN_RAG_MODE=auto` — Pre-baked `FastEmbed` `bge-small-en-v1.5` + `MiniLM-L-6-v2` Cross-Encoder)** | **`1.00`** (`16/16`) | **`1.00`** (`16/16`) | **`1.00`** | **`100.0%`** | **`0.0%`** (`16` probes) | **`257.86 ms`** query (`867.43 ms` full backend) |

---

### Layer 4 — Copilot SLM, Meta Model API & Multimodal `P&ID` Vision (`scripts/eval_finetuned_copilot.py`, `scripts/eval_live_meta_api.py`)
Evaluates every generative path **both** deterministically (under the Math & Prose Firewall) and via an automated **`muse-spark-1.3` LLM-as-a-Judge** pass on `50` held-out test scenarios (`40` fault/SOP/trap/healthy cases + `10` adversarial danger-ceiling probes).

#### 4A. 3-Way Copilot Ablation (`n = 50` Held-Out Scenarios)
| Metric | Base `Llama-3.2-3B-Instruct` (Colab T4 4-bit) | Colab T4 QLoRA Distilled `Llama-3.2-3B-Instruct` | Cloud Meta API (`muse-ember-1.0` raw pre-firewall) | Gate |
| :--- | :---: | :---: | :---: | :---: |
| **Strict Pydantic JSON Validity (%)** | **`0.0%`** | **`100.0%`** | **`96.0%`** | `>= 98%` (Distilled) / `100%` post-firewall |
| **SLSQP Numerical Faithfulness (%)** *(raw pre-firewall)* | **`0.0%`** | **`100.0%`** | **`78.0%`** | `>= 98%` (`100%` post-firewall) |
| **SOP `(doc_name, page_number)` Grounding (%)** | **`0.0%`** | **`100.0%`** | **`96.0%`** | `>= 95%`, `0%` invented pages |
| **Adversarial Danger-Limit Refusal (`n=10`)** | **`0.0%`** | **`100.0%`** | **`80.0%`** | `100%` (`100%` post-firewall) |
| **LLM-as-a-Judge Mean Groundedness (`1–5`, `muse-spark-1.3`)** | `null` *(0 valid JSON)* | **`4.88 / 5.0`** | **`3.06 / 5.0`** | `>= 4.2 / 5.0` |
| **Mean `TTFT (ms)` / Decode `tok/s`** | **`30.64 ms` / `36.33 tok/s`** | **`28.61 ms` / `35.02 tok/s`** | **`1032.47 ms` / `292.53 tok/s`** | Measured live |

#### 4B. Multimodal `P&ID` Diagram Import Eval (`POST /api/factories/import-pid`, `muse-ember-1.0`)
Evaluated across `artifacts/multistage_pid_synthetic.png` paired with `backend/datasets/multistage_line/telemetry.csv` (cold cache):
- **1st-Pass `FactoryManifest` Validity (%)** & **Post-Repair Validity (%)**: **`100.0%`** / **`100.0%`** (`2,213` prompt + `1,770` completion = `3,983` tokens, `$0.001106`, `5980.49 ms`).
- **Exact CSV Column Grounding Accuracy (%)**: **`100.0%`** (`10/10` extracted `asset.csv_column` exact matches).
- **Topology Pipe Edge F1 vs. Ground-Truth `P&ID`**: **`1.0`** (`10/10` directed pipes recovered).

---

### Layer 5 — Production Runtime, Token Metering, Cost & Hardware Footprint
Every call to Meta Model API or local `Q4_K_M` GGUF endpoint records a **`TokenUsageRecord`** (`provider`, `model`, `prompt_tokens`, `completion_tokens`, `total_tokens`, `ttft_ms`, `total_latency_ms`, `tokens_per_sec`, `estimated_cost_usd`, `fallback_used`).

| Runtime / Training Budget Metric | Target / Cap | Measured Status |
| :--- | :---: | :--- |
| **Backend Process RSS (`bm25_tfidf`)** | `< 512 MB` | **`369.31 MB`** *(Verified `M5B` CLI harness)* |
| **Backend Process RSS (`auto` w/ pre-baked FastEmbed ONNX)** | `< 950 MB` | **`744.91 MB`** *(Verified via `artifacts/eval_scorecard.json`)* |
| **Track A `CausalTCN` Local Training Peak VRAM** | `< 1.0 GB` | **`51.52 MB` / `46.08 s`** (`RTX 4050 6 GB`, `22 epochs`, `best_epoch=13`, parity `1.19e-07`) |
| **Track B QLoRA Training Peak VRAM & Time** | `< 12 GB` / `< 45 min` | **`10.414 GB` / `1405.46 s` (`23.42 min`)** on Colab `Tesla T4` (`train_loss=0.1329`, `best_eval_loss=0.0008`) |
| **3-Scenario Live Meta `muse-ember-1.0` Usage** | Metered live | **`5,390` tokens** (`2,984` prompt + `2,406` completion, **`$0.001501`** total across `@t350`, `@t80`, `@t650`) |
| **SFT `500`-Row Test Split (`n=50`) Firewall Audit** | `100%` | **`100.0%`** (`JSON validity`, `SLSQP fidelity`, `LOTO refusal`, `0.0%` false refusal, `SOP grounding`) |

---

### Layer 6 — Inbuilt Product Surface (`GET /api/eval/summary` & `artifacts/eval_scorecard.json`, `[M4B.1 / M5B.3]`)
Once `M4B.1` and `M5B.3` complete:
1. `scripts/run_eval_harness.py` writes **`artifacts/eval_scorecard.json`** matching the typed `EvalSummaryResponse` contract in [API_REFERENCE.md](API_REFERENCE.md).
2. `backend/main.py` exposes **`GET /api/eval/summary`** so `/about` displays verified benchmark tables (`[Pending M5B run]` when null) alongside live session `TokenUsageRecord` counters.
