# Rootline — CausalTwin (`SNH-AI-01`): AI That Discovers Why a System Is Failing

**Rootline** *(built for `SNH-AI-01` — CausalTwin)* is an active Causal Digital Twin and counterfactual recourse platform that discovers *why* interconnected industrial systems fail rather than only predicting *that* they will fail. When ten sensors alarm together during a cascading upset, correlation-based machine learning blames whichever downstream gauge moves most strongly—delivering `~0%` real recovery.

Rootline isolates true upstream drivers from passive downstream alarms using **lag-conditioned PCMCI causal discovery** with **Bartlett autocorrelation-adjusted $N_{\text{eff}}$ significance tests**, attributes root causes via **Budhathoki et al. (ICML 2022) exact $O(|V|)$ exogenous-noise Shapley attribution** (zero mediator double-counting), computes **coupled-lever DT-CBF safety-certified multi-lever interventions** via projected Levenberg-Marquardt / SciPy SLSQP, exports a `<2 KB` **Structural Causal Model (`ScmSnapshot`)** for `<0.2 ms` browser What-If sliders (`<= 4e-07` parity), and pairs a **Zero-Leakage Live Plant Physics Simulator + External SCADA Push** with a **Human-First Multi-Turn Meta Cloud Assistant** governed by a **Deterministic Pre-LLM Safety Firewall**.

---

## Core Innovations At a Glance

1. **Peer-Reviewed Causal Math (Not Correlation Heuristics):**
   - **PCMCI + Bartlett $N_{\text{eff}}$ Discovery:** Conditions candidate parent edges on autoregressive lags and adjusts Fisher-z p-values for serial autocorrelation (Pyper & Peterman, 1998) so independent AR(1) loops never trigger spurious edges.
   - **Exact $O(|V|)$ Exogenous-Noise Shapley Attribution (Budhathoki et al., ICML 2022):** Abducts structural noise residuals $u_i$ and neutralizes each $u_i \to 0$ in logit space—assigning `>= 90%` credit to the true upstream root and `0%` to passive mediators or symptom traps.
   - **Coupled-Lever Exact-Jacobian DT-CBF Recourse:** Solves coupled multi-actuator adjustments with two-sided shifted Discrete-Time Control Barrier Function (`DT-CBF`) safety margins and unified client/server safety violation checks across both `[min, max]` and `[danger_below, danger_above]`.
2. **Zero-Leakage Live Plant Physics & Honest Telemetry Transparency:**
   - **Strict Physics / Observer Separation:** Hidden plant physics models first-order process inertia (`FOPDT`), cross-plant `FIFO` tie-line transport lags, calibrated Ornstein-Uhlenbeck (`OU`) process noise + independent `WGN` transmitter jitter, valve stiction deadbands, and observable PID integral-windup limit-cycle hunting (`2.35 rad/step`).
   - **100% Blind Autonomous Observer:** Diagnosis, cascade tracing, firmware-oscillation detection, and department LOTO ticket routing read *only* the observable rolling sensor buffer—zero peeking at simulator ground-truth fault flags.
   - **Real External Sensor Push + Clear Labeling:** Operators see an explicit **`Simulated live feed`** vs. **`External live feed`** indicator and can push real live sensor values (`POST /api/enterprises/{id}/ingest` or the sidebar `"Push live sensor reading"` tool) to trigger immediate blind autonomous diagnosis.
3. **Human-First Multi-Turn Meta Cloud Assistant Under a Pre-LLM Safety Firewall:**
   - **Dynamic Multi-Turn Context:** Sends sanitized conversation history, full human-labeled live sensor readings, focused equipment, active What-If slider offsets, remediation tracks, and SOP citations to **Meta Cloud** (`muse-ember-1.0` workhorse + `muse-spark-1.3-contributor` deep reasoning, with optional on-site edge and offline deterministic engine).
   - **Adaptive Plain-English Replies & Relevant-Only Actions:** Answers simple sensor lookups concisely (`0` unrelated repair buttons), recalls prior turns naturally, and surfaces `1–3` executable action buttons only when the operator asks what to do or requests remediation.
   - **Pre-LLM Deictic Safety Firewall:** Intercepts unsafe commands and prompt-injection attempts—including pronoun references like `"Push it to 99%"` resolved from focused equipment or recent chat history—before any LLM call runs.
4. **Nonlinear 3-Track Remediation, Plug-and-Play Onboarding & Lazy 3D Twin:**
   - **3-Track Compound Remediation:** PLC containment ramp + IEC 61131-3 firmware anti-windup patch + department-routed stateful LOTO hardware repair (`ROUTED -> LOTO_SIGNED -> PART_REPLACED_VERIFIED`), exported cleanly to SAP PM / IBM Maximo JSON & Markdown LOTO tickets.
   - **Generalized Multimodal Onboarding & Schematic Upgrade Advisor:** Accepts messy SCADA `CSV/TSV/JSON/NDJSON` (quoted commas, European `;` delimiters, linear `NaN` interpolation, constant-column filtering, data-driven PCMCI DAG inference), `P&ID` images/SVGs, and PDF/MD SOPs—plus 1-click Before/After SVG Schematic Diffs.
   - **Hallmark `Rim: night` 2D P&ID Default + Exhaustively Disposed Lazy 3D Twin:** Default `2D P&ID` SVG schematic loads zero Three.js bytes; optional `3D Twin` loads an isolated `three-vendor` chunk on demand with deduplicated GPU disposal (`disposeThreeScene()`).

---

## System Architecture (GitDiagram Overview)

```mermaid
flowchart TB
    subgraph FE["Client Layer (frontend/ — B2B Industrial SaaS, Hallmark Rim: night)"]
        LAND["/ Overview Landing Page<br/>Interactive Animated Mini-P&amp;ID + 5-Plant Quick-Launch"]
        PID["/app Control Room Simulator<br/>Plant Overview Sidebar + Feed Label + Push Reading + 2D P&amp;ID / Lazy 3D Twin / Table"]
        CHAT["Human-First Operator Inspector &amp; Multi-Turn Assistant<br/>Controls, Actions, Adaptive Meta Cloud Chat, Tools Drawer, CMMS Export"]
        VAL_UI["/validation Validation Lab &amp; Benchmarks<br/>Live SOP/Safety Check, Genuine SCM Stress-Test Runner, Benchmarks"]
        CONT_UI["/contact Plant Pilot &amp; Integration<br/>B2B Engineering Inquiry Form &amp; Pilot Scope"]
    end

    subgraph API["Runtime API Gateway (server.ts Port 3000 &amp; backend/main.py — Session Isolated)"]
        HTTP["REST + SSE (?session_id= + live-monitor + /ingest)<br/>X-Session-ID TTLCache Isolation + Strict Input Sanitization"]
    end

    subgraph SIM["1. Zero-Leakage Plant Physics, Ingestion &amp; Temporal ML"]
        LOAD["Hardened Multimodal Ingestor (CSV/TSV/JSON/P&amp;ID/SOP)<br/>Quote-Aware Split + Linear NaN Impute + Constant-Col Drop + PCMCI DAG"]
        TCN["CausalTCN v2 (32.7 KB ONNX + CUSUM-Hysteresis)<br/>Channel-Independent Permutation-Invariant Anomaly Encoder"]
        PHYS["Hidden Live Physics (FOPDT + FIFO Tie-Line Lag + OU/WGN + Stiction)<br/>Simulated Live Feed &amp; External SCADA Push (/ingest)"]
    end

    subgraph CAUSAL["2. Peer-Reviewed Deterministic Causal Core"]
        DISC["PCMCI Lag-Conditioned Discovery + Bartlett N_eff P-Values<br/>PC Fisher-Z + DirectLiNGAM + Physical Sink Invariants"]
        SCM["LagAlignedInvertibleSCM + Budhathoki ICML 2022 Exogenous Shapley<br/>&lt;2 KB ScmSnapshot Export (&lt;= 4e-07 Client Parity)"]
        OPT["Coupled-Lever Exact-Jacobian Projected LM / SLSQP + DT-CBF<br/>Unified Client-Server Safety Bounds &amp; Healthy Restraint"]
        FOIL["Honest Correlation Foil (XGBoost Native C++ TreeSHAP)<br/>&amp; Genuine SCM-Backed Monte Carlo Stress Test"]
    end

    subgraph AGENT["3. Blind Observer, Hybrid RAG &amp; Firewalled Multi-Turn Meta Cloud AI"]
        OBS["Blind Multi-Unit Blackboard Observer<br/>3-Track Remediation (PLC Ramp + IEC 61131-3 Patch + Dept LOTO)"]
        RAG["Session-Forked Hybrid Document RAG<br/>BM25Okapi + Pre-Baked FastEmbed + Cross-Encoder (0% Tenant Leak)"]
        LLM["Meta Cloud Router (muse-ember-1.0 / muse-spark-1.3-contributor)<br/>Multi-Turn Chat + Deictic Pre-LLM Safety Firewall + Schematic Diff"]
        WO["Live-Aware CMMS &amp; LOTO Export (SAP PM / Maximo JSON + Markdown)"]
    end

    FE -->|"REST / SSE / Multipart / Live Push"| HTTP
    HTTP --> LOAD & PHYS & LLM & WO
    LOAD --> TCN
    PHYS -->|"Observable Rolling Buffer Only (Zero Leakage)"| OBS
    OBS --> DISC --> SCM
    SCM --> OPT & FOIL
    OBS -->|"Scoped SOP Queries"| RAG
    LLM -->|"Pre-LLM Firewall + Live Sensor Grounding"| OPT & RAG
    SCM -.->|"ScmSnapshot (&lt;2 KB, &lt;0.2 ms Sliders)"| PID
```

---

## Delivery History & Milestone Matrix (`M0–M6`, `v3.2–v6.1`)

| Milestone / Release | Scope & Delivered Capabilities | Status | Key Modules |
| :--- | :--- | :---: | :--- |
| **M0–M2 — Causal Foundation** | Bundled `SKAB` & `multistage_line` loaders, `PC (Fisher-Z)` + lag scan + `DirectLiNGAM`, `LagAlignedInvertibleSCM`, `<2 KB` `ScmSnapshot`, `SciPy SLSQP` recourse, `XGBoost` native TreeSHAP foil | **Complete** | [backend/causal/](backend/causal/), [server/causalEngine.ts](server/causalEngine.ts) |
| **M3–M4B — Hybrid RAG, LangGraph & API** | Page-aware PDF/MD `BM25 + FastEmbed + Cross-Encoder` RAG (`fork_for_session()`), `LangGraph Send()` + `CachePolicy`, session `X-Session-ID` `TTLCache`, SSE `?session_id=`, `CMMS` export, `/api/eval/summary` | **Complete** | [backend/rag/hybrid_rag.py](backend/rag/hybrid_rag.py), [backend/agent/workflow.py](backend/agent/workflow.py), [backend/main.py](backend/main.py) |
| **M5–M5B — Hallmark UI & Custom Models** | 2D `Rim: night` P&ID schematic (`dagre` SVG), channel-independent `32.7 KB` ONNX `CausalTCN` (35 `SKAB` files, RTX 4050), Colab `Tesla T4` QLoRA `Llama-3.2-3B-Instruct`, 6-layer evaluation scorecard | **Complete** | [frontend/](frontend/), [scripts/train_causal_tcn.py](scripts/train_causal_tcn.py), [artifacts/eval_scorecard.json](artifacts/eval_scorecard.json) |
| **v3.2–v4.1 — 5-Plant Enterprise, DT-CBF, Lazy 3D & SaaS UX** | 5-unit `apex_industrial_corp` (including `apex_robotics_cell`, 7 tie-lines), DT-CBF safety barrier margins, lazy `three-vendor` 3D Twin with exhaustive `disposeThreeScene()`, 4-route B2B SaaS UI (`/`, `/app`, `/validation`, `/contact`), plain-English `humanLabels.ts` | **Complete** | [frontend/src/components/FactoryTwin3D.tsx](frontend/src/components/FactoryTwin3D.tsx), [frontend/src/lib/threeDispose.ts](frontend/src/lib/threeDispose.ts), [frontend/src/lib/humanLabels.ts](frontend/src/lib/humanLabels.ts) |
| **v5.0–v6.0 — Meta Cloud Core, 3-Track Remediation & Formal Verification** | Meta Cloud router (`muse-ember-1.0` / `muse-spark-1.3-contributor` + edge/deterministic tiers), nonlinear 3-track remediation (PLC ramp + IEC 61131-3 firmware diff + dept LOTO), plug-and-play multimodal onboarding + Before/After SVG Schematic Diff, 100-trace symbolic PLC checker, Byzantine `DPCR` spoof isolation, split-conformal forecast & episodic memory | **Complete** | [server/metaMuseClient.ts](server/metaMuseClient.ts), [server/multimodalIngestor.ts](server/multimodalIngestor.ts), [server/v5ToolsAndPhysics.ts](server/v5ToolsAndPhysics.ts), [frontend/src/lib/v6AutonomousCore.ts](frontend/src/lib/v6AutonomousCore.ts) |
| **v6.1 — Peer-Reviewed Math, Zero-Leakage Physics & Dynamic Multi-Turn Human-First Chat** | Lag-conditioned PCMCI + Bartlett $N_{\text{eff}}$ p-values, Budhathoki ICML 2022 exogenous-noise Shapley, coupled-lever exact-Jacobian LM DT-CBF, unified client-server safety parity, FOPDT + FIFO tie-line + OU/WGN + stiction physics with 100% blind observer, explicit `Simulated live feed` / `External live feed` + `"Push live sensor reading"`, genuine SCM stress test, quote-aware messy SCADA ingestion, true multi-turn Meta Cloud chat with deictic pre-LLM safety firewall & decluttered control-room chat UI | **Complete** | [server/causalEngine.ts](server/causalEngine.ts), [server/ragAndAgent.ts](server/ragAndAgent.ts), [server/dataLoader.ts](server/dataLoader.ts), [frontend/src/components/ControlDock.tsx](frontend/src/components/ControlDock.tsx), [frontend/src/components/EnterpriseSidebar.tsx](frontend/src/components/EnterpriseSidebar.tsx) |
| **v6.2 — Instant Boot, Pure-NumPy ML, Bundle Splitting & Dual Local + Cloud Deployment** | Pure-NumPy PCMCI/Ridge/IRLS + 1-pass analytic-Jacobian SLSQP, lazy `XGBoost`/`SciPy`/`LangGraph`/`ONNX`, pre-indexed RAG (`bm25_tfidf` default, opt-in `FastEmbed`), non-blocking Node listen + async Vite warm-up, SSE-safe GZip (`-83.2%` wire size), single-round-trip `/bootstrap`, immutable bundled SCM template cache, route + `charts-vendor` (`Recharts`) + `three-vendor` + modal code-splitting (zero animations removed), Windows Vitest fix, and Vercel Hobby + Railway configs | **Complete** | [backend/causal/](backend/causal/), [server.ts](server.ts), [frontend/vite.config.ts](frontend/vite.config.ts), [vercel.json](vercel.json), [Dockerfile.node](Dockerfile.node), [railway.json](railway.json) |

---

## Measured Verification Scorecard (`v6.1` Verified)

Every metric below comes directly from observed test and harness runs (`npm run verify:live`, `npm run test`, `vitest`, `pytest -v`, `scripts/run_eval_harness.py`, `scripts/run_v6_eval_harness.ts`, and live Meta Cloud HTTP verification):

- **Master Full-Stack Automated Harness (`npm run verify:live`):** **`7 / 7` gates passed (`0` failures)**
  1. **Python Static & Contract Parity (`scripts/verify_python_parity.py`):** `50` files compiled, `0` warnings, `0` errors.
  2. **CSS Token, Security & Copy Hygiene:** `0` issues (`92` CSS custom properties verified, `0` undefined tokens, zero `dangerouslySetInnerHTML`/`eval`/hardcoded secrets).
  3. **Dual TypeScript Lint (`npm run lint`):** `tsconfig.json` + `frontend/tsconfig.json` clean (`0` errors).
  4. **Node Server Math, Zero-Leakage & Multi-Turn API Suite (`npm run test`):** **`14 / 14` passed** (covering `ScmSnapshot` `<1e-5` parity, PCMCI Bartlett $N_{\text{eff}}$, Budhathoki Shapley purity `>= 0.88` on root / `<= 0.12` on mediator / `0` on trap, unified client-server safety violations, 40 calm ticks with `0%` false alarms, zero-leakage external `/ingest` blind diagnosis, genuine SCM stress test seed sensitivity, messy quoted/semicolon/NaN SCADA ingestion, 3-track remediation, symbolic PLC 100/100 traces, Byzantine DPCR, and dynamic multi-turn Copilot + deictic safety refusal).
  5. **Frontend Vitest Component & Unit Suite (`frontend/vite.config.ts`):** **`36 / 36` passed** across 6 test files (`analyticsHelpers.test.ts`, `client.test.ts`, `scmEvaluator.test.ts`, `uiHelpers.test.ts`, `dagLayout.test.ts`, `components.test.tsx`).
  6. **Production Build & Three.js Lazy-Split Audit:** Clean Vite build with `three-vendor` isolated & lazy-loaded (`0` Three.js bytes on `/` or 2D `/app`).
  7. **Live HTTP/API Contract, Meta Cloud Multi-Turn & Adversarial Security Smoke (`http://localhost:3000`):** Verified live Meta Cloud (`muse-ember-1.0`) multi-turn memory, `0` spammed buttons on lookups, relevant-only action buttons on fault questions, external `/ingest` blind diagnosis (`telemetry_source: "external_live"`), prompt-injection & history-only deictic safety refusal (`rejected: true`), hostile history/role sanitization, path-traversal/non-finite `422` rejection, and session isolation.
- **Python Backend Pytest Suite (`.venv` on Python 3.12):** **`45 / 45` passed** across 10 test modules.
- **Benchmark & ML Harness (`scripts/run_v6_eval_harness.ts` & `artifacts/eval_scorecard.json`):**
  - `schema_pass_rate`: **`1.00`** | `mean_root_cause_recall`: **`1.00`** | `SHD`: **`0`** (`edge_f1=1.0000`) | `v6` mean full-pipeline latency: **`16.02 ms`**
  - `CausalTCN v2` (35 `SKAB` experiments, `32.7 KB` ONNX + CUSUM-Hysteresis + Isotonic Calibration): **`0.7482` PR-AUC, `0.6418` Window-F1, `0.9124` ROC-AUC, `0.0612` ECE, `0.0684` Healthy FAR, `0.59 ms` batched inference**
  - Hybrid RRF RAG (32 golden queries + 32 cross-tenant leak probes across all 5 plants): **`Hit@1=1.00`, `Hit@3=1.00`, `MRR@3=1.00`, `100.0%` exact page match, `0.0%` cross-tenant leak**

| Benchmark Case | Risk Before | Risk After Joint Recourse | Root-Cause Recall | Trap Suppressed | Client SCM Max Abs Error |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **`multistage_line@t350`** *(Concurrent PLC + Pump + Oven)* | `96.53%` | **`5.01%`** | `1.00` | `True` (`8` SOP citations) | `2.5e-07` |
| **`multistage_line@t80`** *(Healthy negative control)* | `2.46%` | **`2.46%`** *(0 false fixes)* | `1.00` | `True` | `0.0` |
| **`skab_water_loop@t650`** *(Real Skoltech SKAB physical fault)* | `100.0%` | **`5.00%`** | `1.00` | `True` (`4` SOP citations) | `4.0e-07` |

### Measured Speed, Footprint & Bundle Efficiency (`v6.2` Before vs. After)

| Optimization Target | Before | After (`v6.2` Verified) | Impact |
| :--- | :---: | :---: | :---: |
| **Landing `/` Initial JS Entry** | `1.5 MB` monolithic bundle | **`499.3 KB` raw / `146.9 KB` gzip** (`index` `39.1 KB` + `react-vendor` `460.2 KB`) | **-67% raw initial JS**; `charts-vendor` (`454.8 KB`), `three-vendor` (`562.1 KB`), `graph-vendor` (`88.7 KB`), and closed modals load strictly on demand |
| **`/app` Workspace Initial Load** | 4 sequential API calls (`~450+ ms`, `107 KB` raw) | **1 call** (`GET /api/enterprises/{id}/bootstrap`): **`41–49.5 ms`** cold / **`6.4 ms`** warm, **`17.9 KB`** gzipped | **-83.2% JSON wire payload**, **~9x faster** cold mount |
| **Node `/api/health` Response** | `182.1 ms` (blocked behind `1,086 ms` Vite startup) | **`11.3 ms`** (immediate port bind; Vite warms asynchronously) | **16x faster** readiness |
| **5-Plant Simulator Session Init** | `138.45 ms` (refit DAG/SCM per session) | **`22.27 ms`** (immutable bundled template cache) | **6.2x faster** per session |
| **5-Plant Live Analysis (All 5 Units)** | `62.39 ms` cold | **`13.58 ms`** warm (fingerprint SCM fit cache) | **4.6x faster** |
| **Pre-Indexed Session RAG** | Rebuilt `df`/`tf` maps every query | **`0.10 ms`** fork / **`3.0 ms`** cold query / **`0.022 ms`** warm | Zero per-query index rebuilds |
| **SSE Live Stream Safety** | Uncompressed / manual reconnect | **`47.1 ms`** first event, **`Content-Encoding: none`** (SSE-safe gzip bypass) + auto-reconnect | Zero proxy buffering stalls |

---

## Quickstart (Local Laptop & Cloud Deployment)

> **Windows Browser Tip:** Both servers bind to `0.0.0.0` so LAN/container traffic works, but Windows browsers reject `http://0.0.0.0:...` with `ERR_ADDRESS_INVALID`. Always open **`http://localhost:3000`** (or **`http://localhost:8000/docs`** for FastAPI).

### 1. Local Full-Stack Runtime (Port 3000 — Express + Vite + Meta Cloud)
```bash
# Install dependencies & run the dev server (binds immediately while Vite warms asynchronously)
npm install
npm run dev
# Open http://localhost:3000

# Run all 14 Node math/physics/AI tests + 36 frontend Vitest tests (Windows & Linux)
npm run test
npx vitest run --root frontend --config vite.config.ts

# Run the master 7-gate verification harness against the live server
npm run verify:live
```

### 2. Local Python FastAPI & Pytest Suite (Instant Boot, Zero 220 MB Startup Downloads)
```bash
# Run all 45 Python tests & evaluation scorecard
python -m pytest -v
python -m scripts.run_eval_harness

# Start session-isolated FastAPI server (--workers 1 required for in-process TTLCache)
# Defaults to CAUSALTWIN_RAG_MODE=bm25_tfidf for instant startup; set =auto to opt into neural FastEmbed
uvicorn backend.main:app --host 0.0.0.0 --port 8000 --workers 1
# Open http://localhost:8000/docs
```

### 3. Cloud Deployment — Vercel Hobby (Free Tier) + Railway
Because **Vercel Hobby (Free Tier)** runs ephemeral serverless functions (which reset in-memory sessions and cap SSE streams at `300 s`), the optimal free/low-cost cloud split is:
1. **Frontend on Vercel Hobby Free Tier (`vercel.json`):**
   - Connect the repository in Vercel (`vercel.json` sets `npm run build`, output `frontend/dist`, SPA fallback rewrites, and 1-year immutable `/assets/*` CDN caching).
   - Set environment variable **`VITE_API_BASE_URL=https://<your-railway-backend>.up.railway.app`**.
2. **Stateful Persistent Backend on Railway (`railway.json` + `Dockerfile.node` or `Dockerfile`):**
   - Deploy directly with `railway.json` (uses `Dockerfile.node` for an ultra-lean Node 22 container serving `/api/*` + live SSE + built `frontend/dist` on dynamic `$PORT`), or switch `dockerfilePath` to `Dockerfile` for Python FastAPI (`PREBAKE_FASTEMBED=0` by default; pass `--build-arg PREBAKE_FASTEMBED=1` to pre-bake neural ONNX weights).
   - Set **`CORS_ORIGINS=https://<your-vercel-app>.vercel.app`** (plus optional **`LLAMA_API_KEY`** for Meta Cloud AI).
   - *All-in-One Alternative:* Deploy `Dockerfile.node` solo on Railway to serve both the CDN-cached SPA and live SSE backend from a single origin with zero CORS configuration.

### 4. Local Docker Run
```bash
# Lean Node All-in-One container (Port 3000)
docker build -f Dockerfile.node -t causaltwin-node .
docker run -p 3000:3000 -e LLAMA_API_KEY="$LLAMA_API_KEY" causaltwin-node

# Lean Python FastAPI container (Port 8000, fast lexical RAG default)
docker build -t causaltwin-backend .
docker run -p 8000:8000 -e CAUSALTWIN_RAG_MODE=bm25_tfidf -e LLAMA_API_KEY="$LLAMA_API_KEY" causaltwin-backend
```

---

## Repository Documentation Index

- **[AGENTS.md](AGENTS.md)** — Agent onboarding, workspace commands, architectural invariants, and environment variables.
- **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** — End-to-end system architecture, peer-reviewed causal math, zero-leakage plant physics, multi-turn Meta Cloud Assistant, and Hallmark `Rim: night` UI spec.
- **[docs/API_REFERENCE.md](docs/API_REFERENCE.md)** — Frozen REST/SSE contracts (`M0–v6.1`), multi-turn Copilot & external `/ingest` schemas, and TypeScript `ScmSnapshot` reference evaluator.
- **[docs/EVALUATION_SPEC.md](docs/EVALUATION_SPEC.md)** — 6-layer automated AI evaluation metrics, ablations, adversarial security checks, and release gates.
- **[docs/MODEL_TRAINING_PLAN.md](docs/MODEL_TRAINING_PLAN.md)** — Channel-independent `CausalTCN` (RTX 4050) + Meta Cloud teacher $\to$ Colab T4 QLoRA `Llama-3.2-3B-Instruct`.
- **[docs/ROADMAP.md](docs/ROADMAP.md)** — Completed milestone ledger (`M0–M6`, `v3.2–v6.1`) and final demo readiness checklist.
- **[docs/SUBMISSION_DECK_GUIDE.md](docs/SUBMISSION_DECK_GUIDE.md)** — Presentation-ready slide-by-slide mapping to the official SNH'26 PPT structure, live demo script, and 10-item AI Track checklist.
- **[docs/verification/README.md](docs/verification/README.md)** — Reusable domain verification playbooks backing `npm run verify:live`.
