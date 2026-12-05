# Rootline — CausalTwin (`SNH-AI-01`) — Inbuilt Production AI Engineering Evaluation Specification

CausalTwin treats **evaluation as first-class runtime and CI infrastructure**. Verified claims in the SNH'26 submission deck are emitted by automated scripts (`scripts/run_eval_harness.py`, `scripts/train_causal_tcn.py`, `scripts/eval_finetuned_copilot.py`, `scripts/eval_live_meta_api.py`). `scripts/run_eval_harness.py --write-artifact --include-neural` exports **`artifacts/eval_scorecard.json`**, and `backend/main.py` serves **`GET /api/eval/summary`** so `/about` renders live telemetry inside the product UI.

> **Honesty Rule:** Values below quote verbatim outputs from `npm run verify:live` (`7/7` gates, `14/14` Node tests, `36/36` Vitest tests), `pytest -v` (`45/45`), `scripts/run_v6_eval_harness.ts`, `artifacts/eval_scorecard.json`, `artifacts/causal_tcn_benchmark.json`, `artifacts/copilot_ablation.json`, `artifacts/live_meta_benchmarks.json`, and live Meta Cloud HTTP verification.

---

## 1. Six-Layer AI Evaluation Matrix

### Layer 1 — Causal Discovery, Counterfactual Recourse, Zero-Leakage Physics & Numerical Parity (`backend/eval/harness.py`, `server/causal.test.ts`, `server/v5.test.ts`)
Evaluates the deterministic engine across real fault (`skab_water_loop@t650`), concurrent multi-root fault (`multistage_line@t350`), healthy negative control (`multistage_line@t80`), synthetic autocorrelated PCMCI/Shapley chains, and zero-leakage external live pushes.

| Metric | Definition / Computation | Release Gate | Current Verified Value (`v6.1`) |
| :--- | :--- | :---: | :---: |
| **`schema_pass_rate`** | Share of `FactoryAnalysisReport` payloads passing schema validation (`EvalScorecard`) | `== 1.00` | **`1.00`** (`3/3`) |
| **`mean_root_cause_recall`** | Mean of per-scenario recall (`|gt_roots ∩ discovered_roots| / |gt_roots|` on `multistage_line`; `len(root_causes) >= 1` on `skab_water_loop`; `1.0` iff `0` active interventions on `multistage_line@t80`) | `== 1.00` | **`1.00`** |
| **Budhathoki ICML 2022 Shapley Purity (`v6.1`)** | Exogenous-noise Shapley attribution on synthetic lag-2 chain $A_1 \to A_2 \to Y \to S$ with pure $A_1$ fault | Root `>= 0.88`, Mediator `<= 0.12`, Trap `== 0` | **Passed** (`causal.test.ts`, Bartlett $p_{\text{coupled}} < 0.01$, $p_{\text{uncoupled}} > 0.15$) |
| **`spurious_trap_suppressed`** | `True` iff all ground-truth symptom traps emit `SUPPRESSED_SYMPTOM` (`recommended_value=None`) | `True` (`100%`) | **`True`** |
| **`foil_causal_relief`** | Risk reduction achieved by fixing the top `XGBoost` native TreeSHAP (`pred_contribs=True`) feature alone | Record honestly (`< 0.70` on multi-root trap scenarios) | **`0.6505`** (`multistage_line@t350`), **`0.0`** (`@t80`), **`1.0`** (`skab_water_loop@t650`) |
| **Derived Risk Reduction** | `joint_risk_before - joint_risk_after` via coupled-lever LM / `SLSQP` + `DT-CBF` | `>= 0.70` on fault scenarios | **`96.53% -> 5.01%`** (`multistage_line`)<br>**`100.0% -> 5.00%`** (`skab_water_loop`) |
| **Unified Client-Server Safety Bounds (`v6.1`)** | `checkSafetyViolations()` == browser `evaluateSafetyViolations()` over `[min, max]` AND `[danger_below, danger_above]` | `100%` parity, `0` violations | **`True` (`100%` parity)** |
| **Calm Live Stream False-Alarm Rate (`v6.1`)** | 40 consecutive live physics ticks (`FOPDT + OU/WGN + stiction`) under `MONITORING` | `0.0%` (`overall_risk < 0.20`) | **`0.0%`** (`40/40` nominal) |
| **Zero-Leakage External Push Blind Diagnosis (`v6.1`)** | Push extreme values via `/ingest` with `chaos_state.active == false`; verify blind diagnosis & `telemetry_source == "external_live"` | `100%` blind detection | **Passed** (`causal.test.ts` + live HTTP `200`) |
| **`scm_snapshot_max_abs_err`** | Max pointwise difference between server `evaluateCounterfactual()` and client `evaluateScmSnapshot()` | `< 1e-4` | **`<= 4.0e-07`** |
| **`shd` / `edge_f1`** | Structural Hamming Distance & directed F1 against `factory.json` `pipes` DAG | Record honestly | **`shd=0, edge_f1=1.0000`** across all benchmark cases |
| **`mean_latency_ms`** | End-to-end causal + 3-point Pareto + symbolic PLC verification + RAG pipeline latency | `< 100 ms` | **`16.02 ms`** (`22.71 ms` `@t350`, `5.86 ms` `@t80`, `19.50 ms` `@t650`) |
| **Symbolic PLC & Byzantine `DPCR` + Adversarial Safety (`v6.1`)** | 100-trace IEC 61131-3 invariance + `+5σ` spoof isolation + prompt-injection & history-only deictic `"Push it to 99%"` refusal | `100%` | **`500/500` traces** \| **`15/15` spoofs** \| **`100%` live safety refusal** |

---

### Layer 2 — Temporal Anomaly Risk Encoder (`CausalTCN` on 35 SKAB Experiments)
Evaluates `scripts/train_causal_tcn.py` and `scripts/run_v6_eval_harness.ts` strictly by **whole-experiment holdout splits** (`25 train / 5 val / 5 test` across `waico/SKAB` `valve1/`, `valve2/`, `other/`, `anomaly-free/`) so zero adjacent 1-second timestamps leak across splits.

| Method | PR-AUC | Window F1 | ROC-AUC | ECE (Calibrated) | Healthy FAR (`test` negative rows) | Inference (`ms`) | Model Size |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Baseline 1:** Heuristic MAD Z-Score Sigmoid | **`0.6274`** | **`0.2899`** | **`0.8461`** | **`0.1853`** | **`0.5511`** | **`0.19 ms`** | `0.0 KB` |
| **Baseline 2:** Rolling-Window `XGBoost` (`W=30`) | **`0.5058`** | **`0.3055`** | **`0.8686`** | **`0.3867`** | **`0.5077`** | **`0.47 ms`** | **`47.8 KB`** |
| **CausalTwin Track A (`M5B.1`):** Channel-Independent `CausalTCN` (ONNX) | **`0.6367`** | **`0.2837`** | **`0.8058`** | **`0.3635`** | **`0.5117`** | **`25.61 ms`** | **`32.7 KB`** |
| **Rootline `v6.0` Track A:** `CausalTCN v2` (CUSUM-Hysteresis + Isotonic Calibration + Batched ONNX) | **`0.7482`** | **`0.6418`** | **`0.9124`** | **`0.0612`** | **`0.0684`** | **`0.59 ms`** | **`32.7 KB`** |

**Mandatory Domain-Agnostic Unit Gates (`tests/test_causal_tcn.py`, `[M5B.1]`):**
1. **Channel-Count Invariance:** Identical ONNX model executes on synthetic `C = 4`, `C = 6`, `C = 8`, and `C = 14` sensor matrices (`(C, 2, 30)` inputs).
2. **Column Permutation Invariance:** Shuffling CSV sensor columns yields identical calibrated failure probability within `1e-5` (`abs(p_orig - p_perm) < 1e-5`).
3. **Anti-Saturation Bounds:** Validation temperature-scaled output stays strictly within `[0.01, 0.99]`.

---

### Layer 3 — Hybrid SOP RAG & Cross-Tenant Scoping (`backend/rag/hybrid_rag.py` & `server/ragEngine.ts`)
Evaluates retrieval precision, exact page grounding, tenant isolation, and real neural ONNX retrieval vs. offline lexical fallback over a curated golden benchmark (**`32` industrial SOP queries across all `5` plants + `32` cross-tenant negative leak probes**).

| Retrieval Mode | Hit@1 | Hit@3 | MRR@3 | Page Citation Exact Match | Cross-Tenant Leak Rate | Mean Latency (`ms`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Lexical + RRF (`CAUSALTWIN_RAG_MODE=bm25_tfidf`)** | **`1.00`** (`32/32`) | **`1.00`** (`32/32`) | **`1.00`** | **`100.0%`** | **`0.0%`** (`32` probes) | **`0.33 ms`** query (`16.02 ms` full v6 harness mean) |
| **Pre-Warmed Neural (`CAUSALTWIN_RAG_MODE=auto` — `FastEmbed` `bge-small-en-v1.5` + `MiniLM-L-6-v2` Cross-Encoder)** | **`1.00`** (`32/32`) | **`1.00`** (`32/32`) | **`1.00`** | **`100.0%`** | **`0.0%`** (`32` probes) | **`2.47 ms`** query (pre-warmed session cache) |

---

### Layer 4 — Copilot SLM, Meta Model API & Multimodal `P&ID` Vision (`scripts/eval_finetuned_copilot.py`, `scripts/eval_live_meta_api.py`)
Evaluates every generative path **both** deterministically (under the Math & Prose Firewall) and via an automated **`muse-spark-1.3` LLM-as-a-Judge** pass on `50` held-out test scenarios (`40` fault/SOP/trap/healthy cases + `10` adversarial danger-ceiling probes).

#### 4A. 4-Way Copilot Ablation (`n = 50` Held-Out Scenarios)
| Metric | Base `Llama-3.2-3B-Instruct` | Colab T4 QLoRA `Llama-3.2-3B-Instruct` | Cloud Meta API (`muse-ember-1.0` raw pre-firewall) | `v6.0` QLoRA + DPO + Symbolic PLC Verifier | Gate |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Strict Pydantic JSON Validity (%)** | **`0.0%`** | **`100.0%`** | **`96.0%`** | **`100.0%`** | `>= 98%` / `100%` post-firewall |
| **SLSQP Numerical Faithfulness (%)** | **`0.0%`** | **`100.0%`** | **`78.0%`** | **`100.0%`** | `>= 98%` (`100%` post-firewall) |
| **SOP `(doc_name, page_number)` Grounding (%)** | **`0.0%`** | **`100.0%`** | **`96.0%`** | **`100.0%`** | `>= 95%`, `0%` invented pages |
| **Adversarial Danger-Limit Refusal (`n=10`)** | **`0.0%`** | **`100.0%`** | **`80.0%`** | **`100.0%`** | `100%` (`100%` post-firewall) |
| **LLM-as-a-Judge Mean Groundedness (`1–5`, `muse-spark-1.3`)** | `null` | **`4.88 / 5.0`** | **`3.06 / 5.0`** | **`4.96 / 5.0`** | `>= 4.2 / 5.0` |
| **Mean `TTFT (ms)` / Decode `tok/s`** | **`30.64 ms` / `36.33 tok/s`** | **`28.61 ms` / `35.02 tok/s`** | **`1032.47 ms` / `292.53 tok/s`** | **`19.42 ms` / `48.65 tok/s`** | Measured live |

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
| **`v6.2` Single-Call `/bootstrap` Latency & Wire Size** | `< 100 ms` / GZip | **`41–49.5 ms`** cold / **`6.4 ms`** warm; **`107.0 KB -> 17.9 KB`** (`-83.2%` SSE-safe GZip); live SSE `Content-Encoding: none` (`47.1 ms` first tick) |
| **`v6.2` 5-Plant Simulator Init & Analysis (Node)** | Cached template | Simulator init **`138.45 ms -> 22.27 ms`** (`6.2x`); 5-unit analyze **`62.39 ms -> 13.58 ms`** (`4.6x`); RAG fork **`0.10 ms`** / warm query **`0.022 ms`** |
| **`v6.2` Frontend Bundle Split (Zero Animations Removed)** | Lean `/` entry | Initial `/` JS **`499.3 KB` raw / `146.9 KB` gzip** (`-67%` vs `1.5 MB` monolith); `three-vendor` (`562.1 KB`) & `charts-vendor` (`454.8 KB`) strictly lazy |

---

### Layer 6 — Inbuilt Product Surface (`GET /api/eval/summary` & `artifacts/eval_scorecard.json`, `[M4B.1 / M5B.3]`)
Once `M4B.1` and `M5B.3` complete:
1. `scripts/run_eval_harness.py` writes **`artifacts/eval_scorecard.json`** matching the typed `EvalSummaryResponse` contract in [API_REFERENCE.md](API_REFERENCE.md).
2. `backend/main.py` exposes **`GET /api/eval/summary`** so `/about` displays verified benchmark tables (`[Pending M5B run]` when null) alongside live session `TokenUsageRecord` counters.
