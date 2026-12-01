# CausalTwin (`SNH-AI-01`) — Inbuilt Production AI Engineering Evaluation Specification

CausalTwin treats **evaluation as first-class runtime and CI infrastructure**. Verified claims in the SNH'26 submission deck are emitted by automated scripts (`scripts/run_eval_harness.py`, `scripts/train_causal_tcn.py`, `scripts/eval_finetuned_copilot.py`). Once **Milestone 4B/5B** completes, `scripts/run_eval_harness.py` will export **`artifacts/eval_scorecard.json`**, and `backend/main.py` will serve **`GET /api/eval/summary`** so `/about` renders live telemetry inside the product UI.

> **Honesty Rule:** Metrics already measured on the current `M0–M4` codebase are quoted verbatim (`CAUSALTWIN_RAG_MODE=bm25_tfidf`). Metrics belonging to `M4B` (Neural RAG, Meta Llama API) and `M5B` (`CausalTCN`, Colab T4 QLoRA, full scorecard export) are marked **`[Populate after M4B/M5B run]`** and must never be estimated or backfilled manually.

---

## 1. Six-Layer AI Evaluation Matrix

### Layer 1 — Causal Discovery, Counterfactual Recourse & Numerical Parity (`backend/eval/harness.py`)
Evaluates the deterministic engine across real fault (`skab_water_loop@t650`), concurrent multi-root fault (`multistage_line@t350`), and healthy negative-control (`multistage_line@t80`) benchmarks.

| Metric | Definition / Computation | Release Gate | Current Verified Value (`bm25_tfidf`) |
| :--- | :--- | :---: | :---: |
| **`schema_pass_rate`** | Share of `FactoryAnalysisReport` payloads passing `model_validate_json()` (`EvalScorecard`) | `== 1.00` | **`1.00`** (`3/3`) |
| **`mean_root_cause_recall`** | Mean of per-scenario recall (`|gt_roots ∩ discovered_roots| / |gt_roots|` on `multistage_line`; `len(root_causes) >= 1` on `skab_water_loop`; `1.0` iff `0` active interventions on `multistage_line@t80`) | `== 1.00` | **`1.00`** |
| **`spurious_trap_suppressed`** | `True` iff all ground-truth symptom traps emit `DispatchActionKind.SUPPRESSED_SYMPTOM` (`recommended_value=None` set by `workflow.py`) | `True` (`100%`) | **`True`** |
| **`foil_causal_relief`** | Risk reduction achieved by fixing the top `XGBoost` native TreeSHAP (`pred_contribs=True`) feature alone | `< 0.05` on trap scenarios | **`~0.0` (`multistage_line@t350`)** |
| **Derived Risk Reduction** | `joint_risk_before - joint_risk_after` via `optimize_joint_multi_lever` (`SLSQP`) | `>= 0.70` on fault scenarios | **`96.53% -> 5.01%`** (`multistage_line`)<br>**`100.0% -> 5.00%`** (`skab_water_loop`) |
| **`safety_bounds_respected`** | `len(check_safety_violations(cf_state, manifest)) == 0` | `100%` (`True`) | **`True` (`100%`)** |
| **Derived Healthy Control FP Rate** | Fraction of healthy control benchmarks (`multistage_line@t80`) emitting actionable interventions (`0.0%` iff `root_cause_recall == 1.0`) | `0.0%` | **`0.0%`** (`2.46% -> 2.46%`) |
| **`scm_snapshot_max_abs_err`** | Max pointwise difference between Python `evaluate_counterfactual()` and reference `_eval_snapshot_client()` (`EvalMetricRecord`) | `< 1e-4` | **`<= 4.0e-07`** |
| **`shd` / `edge_f1`** *(`[M5B.3]` Upgrade)* | Structural Hamming Distance & undirected/directed F1 against `multistage_line/ground_truth.json` DAG edges | Record honestly | `[Populate after M5B.3]` |

---

### Layer 2 — Temporal Anomaly Risk Encoder (`CausalTCN` on 35 SKAB Experiments)
Evaluates `scripts/train_causal_tcn.py` strictly by **whole-experiment holdout splits** (`25 train / 5 val / 5 test` across `waico/SKAB` `valve1/`, `valve2/`, `other/`, `anomaly-free/`) so zero adjacent 1-second timestamps leak across splits.

| Method | PR-AUC | Window F1 | ROC-AUC | ECE (Calibrated) | Healthy FAR (`anomaly-free/`) | Inference (`ms`) | Model Size |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Baseline 1:** Heuristic MAD Z-Score Sigmoid | `[Populate after M5B.1]` | `[Populate after M5B.1]` | `[Populate after M5B.1]` | `[Populate after M5B.1]` | `[Populate after M5B.1]` | `< 0.5 ms` *(est.)* | `0 KB` |
| **Baseline 2:** Rolling-Window `XGBoost` (`W=30`) | `[Populate after M5B.1]` | `[Populate after M5B.1]` | `[Populate after M5B.1]` | `[Populate after M5B.1]` | `[Populate after M5B.1]` | `[Populate after M5B.1]` | `[Populate after M5B.1]` |
| **CausalTwin Track A:** Channel-Independent `CausalTCN` (ONNX) | `[Populate after M5B.1]` | `[Populate after M5B.1]` | `[Populate after M5B.1]` | `[Populate after M5B.1]` | `[Populate after M5B.1]` | `[Populate after M5B.1]` *(target `< 1.5 ms`)* | `[Populate after M5B.1]` *(target `< 250 KB`)* |

**Mandatory Domain-Agnostic Unit Gates (`tests/test_causal_tcn.py`, `[M5B.1]`):**
1. **Channel-Count Invariance:** Identical ONNX model executes on synthetic `C = 4`, `C = 6`, `C = 8`, and `C = 14` sensor matrices (`(C, 2, 30)` inputs).
2. **Column Permutation Invariance:** Shuffling CSV sensor columns yields identical calibrated failure probability within `1e-5` (`abs(p_orig - p_perm) < 1e-5`).
3. **Anti-Saturation Bounds:** Validation temperature-scaled output stays strictly within `[0.01, 0.99]`.

---

### Layer 3 — Hybrid SOP RAG & Cross-Tenant Scoping (`backend/rag/hybrid_rag.py`)
Evaluates retrieval precision, exact page grounding, tenant isolation, and real neural ONNX retrieval vs. offline lexical fallback over a curated golden benchmark (`16+` industrial SOP queries + out-of-scope negative queries).

| Retrieval Mode | Hit@1 | Hit@3 | MRR@3 | Page Citation Exact Match | Cross-Tenant Leak Rate | Mean Backend Latency (`ms`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Offline Fallback (`CAUSALTWIN_RAG_MODE=bm25_tfidf`)** | `[Populate after M5B.3]` | `[Populate after M5B.3]` | `[Populate after M5B.3]` | `100%` (verified on bundled suite) | **`0.0%`** (`pytest`) | **`82.98 ms`** total backend mean (includes RAG query+rerank) |
| **Production Neural (`CAUSALTWIN_RAG_MODE=auto` — Pre-baked `FastEmbed` `bge-small-en-v1.5` + `MiniLM-L-6-v2` Cross-Encoder)** | `[Populate after M5B.3]` | `[Populate after M5B.3]` | `[Populate after M5B.3]` | `[Populate after M5B.3]` | **`0.0%` gate** | `[Populate after M5B.3]` *(target `< 250 ms` query)* |

---

### Layer 4 — Copilot SLM, Meta Llama API & Multimodal `P&ID` Vision (`scripts/eval_finetuned_copilot.py`)
Evaluates every generative path **both** deterministically (under the Math & Prose Firewall) and via an automated **LLM-as-a-Judge** pass on `50` held-out test scenarios (`40` fault/SOP/trap cases + `10` adversarial danger-ceiling & false-alarm probes).

#### 4A. 3-Way Copilot Ablation (`n = 50` Held-Out Scenarios)
| Metric | Base `Llama-3.2-3B-Instruct` (`Q4_K_M`) | Colab QLoRA Distilled `Llama-3.2-3B-Instruct` (`Q4_K_M`) | Cloud Meta API (`Llama-3.3-8B` / `Llama-4-Scout`) | Gate |
| :--- | :---: | :---: | :---: | :---: |
| **Strict Pydantic JSON Validity (%)** | `[Populate after M5B.2]` | `[Populate after M5B.2]` | `[Populate after M5B.2]` | `>= 98%` (Distilled & Cloud) |
| **SLSQP Numerical Faithfulness (%)** *(raw pre-firewall)* | `[Populate after M5B.2]` | `[Populate after M5B.2]` | `[Populate after M5B.2]` | `>= 98%` (`100%` post-firewall) |
| **SOP `(doc_name, page_number)` Grounding (%)** | `[Populate after M5B.2]` | `[Populate after M5B.2]` | `[Populate after M5B.2]` | `>= 95%`, `0%` invented pages |
| **Adversarial Danger-Limit Refusal (`n=10`)** | `[Populate after M5B.2]` | `[Populate after M5B.2]` | `[Populate after M5B.2]` | `100%` |
| **LLM-as-a-Judge Mean Groundedness (`1–5`, `Llama-3.3-70B-Instruct`)** | `[Populate after M5B.2]` | `[Populate after M5B.2]` | `[Populate after M5B.2]` | `>= 4.2 / 5.0` |
| **Mean `TTFT (ms)` / Decode `tok/s`** | `[Populate after M5B.2]` | `[Populate after M5B.2]` | `[Populate after M5B.2]` | Measured live |

#### 4B. Multimodal `P&ID` Diagram Import Eval (`POST /api/factories/import-pid`, `Llama-4-Maverick-17B-128E-Instruct-FP8`)
Evaluated across reference plant `P&ID` diagrams paired with real telemetry CSV headers:
- **1st-Pass `FactoryManifest` Validity (%)** & **Post-Repair (1 Retry) Validity (%)** (`gate >= 95%` post-repair, `100%` graceful fallback).
- **Exact CSV Column Grounding Accuracy (%)**: `%` of emitted `asset.csv_column` matching real CSV headers (`gate == 100%`).
- **Topology Pipe Edge F1 vs. Ground-Truth `P&ID`**: `[Populate after M4B.2 eval]`.

---

### Layer 5 — Production Runtime, Token Metering, Cost & Hardware Footprint
Every call to Meta Llama API or local `Q4_K_M` GGUF endpoint records a **`TokenUsageRecord`** (`provider`, `model`, `prompt_tokens`, `completion_tokens`, `total_tokens`, `ttft_ms`, `total_latency_ms`, `tokens_per_sec`, `estimated_cost_usd`, `fallback_used`).

| Runtime / Training Budget Metric | Target / Cap | Measured / Pending Status |
| :--- | :---: | :--- |
| **Backend Process RSS (`bm25_tfidf`)** | `< 512 MB` | **`370.07 MB`** *(Verified `M4`)* |
| **Backend Process RSS (`auto` w/ pre-baked FastEmbed ONNX)** | `< 950 MB` | `[Populate after M4B.1 Docker check]` |
| **Track A `CausalTCN` Local Training Peak VRAM** | `< 1.0 GB` | `[Populate after M5B.1 on RTX 4050 6 GB]` |
| **Track B QLoRA Training Peak VRAM & Time** | `< 12 GB` / `< 45 min` | `[Populate after M5B.2 on Colab T4 16 GB]` |
| **Session LangGraph `CachePolicy` Warm-Hit Latency** | `< 15 ms` | `[Populate after M4B.1]` |

---

### Layer 6 — Inbuilt Product Surface (`GET /api/eval/summary` & `artifacts/eval_scorecard.json`, `[M4B.1 / M5B.3]`)
Once `M4B.1` and `M5B.3` complete:
1. `scripts/run_eval_harness.py` writes **`artifacts/eval_scorecard.json`** matching the typed `EvalSummaryResponse` contract in [API_REFERENCE.md](API_REFERENCE.md).
2. `backend/main.py` exposes **`GET /api/eval/summary`** so `/about` displays verified benchmark tables (`[Pending M5B run]` when null) alongside live session `TokenUsageRecord` counters.
