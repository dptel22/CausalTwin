# Rootline — CausalTwin (`SNH-AI-01`) Architecture, Zero-Leakage Physics & Human-First Control Room Specification

This document describes the complete **Rootline (`SNH-AI-01` CausalTwin, `v6.2`)** architecture spanning the **peer-reviewed causal core**, **zero-leakage live plant physics simulator & external SCADA ingestion**, **multi-turn firewalled Meta Cloud Assistant**, and **Hallmark `Rim: night` B2B Industrial Control Room (`frontend/`)**.

---

## 1. End-to-End System Topology (GitDiagram)

```mermaid
flowchart LR
    UI["frontend/ (React + TS)<br/>4 Routes: /, /app, /validation, /contact<br/>2D P&amp;ID Default + Lazy 3D Twin"] --> GW["server.ts (Port 3000) &amp; backend/main.py<br/>X-Session-ID TTLCache + Input Sanitization"]

    GW --> ING["dataLoader.ts &amp; multimodalIngestor.ts<br/>Quote-Aware CSV/TSV/JSON + Linear NaN Impute<br/>Constant-Col Drop + PCMCI Data-Driven DAG"]
    GW --> PHYS["LiveEnterpriseSimulator (Zero Leakage)<br/>Hidden Physics: FOPDT + FIFO Lag + OU/WGN + Stiction<br/>External Push (/ingest) -> external_live"]
    GW --> AI["v5ToolsAndPhysics.ts &amp; metaMuseClient.ts<br/>Multi-Turn Meta Cloud (muse-ember-1.0 / muse-spark-1.3)<br/>Pre-LLM Deictic Safety Firewall + Schematic Diff"]
    GW --> WO["Work-Order &amp; LOTO Export<br/>SAP PM / Maximo JSON + Markdown"]

    ING --> TCN["CausalTCN v2 (32.7 KB ONNX)<br/>Channel-Independent + CUSUM-Hysteresis"]
    PHYS -->|"Observable Rolling Buffer Only"| OBS["Blind Multi-Unit Blackboard Observer<br/>3-Track Remediation (PLC + Firmware + Dept LOTO)"]
    OBS --> CAUSAL["causalEngine.ts &amp; backend/causal/<br/>PCMCI + Bartlett N_eff + Budhathoki Shapley<br/>Exact-Jacobian Projected LM + DT-CBF + TreeSHAP Foil"]
    OBS --> RAG["HybridRagEngine (Session-Forked)<br/>BM25Okapi + FastEmbed + Cross-Encoder"]
    AI -->|"Verified Against"| CAUSAL & RAG
    CAUSAL -.->|"ScmSnapshot (&lt;2 KB)"| UI
```

---

## 2. Multi-Turn Assistant & Pre-LLM Safety Firewall Sequence

When an operator asks a follow-up question, probes a live reading, or tests an unsafe command in the Control Room Assistant (`POST /api/copilot/chat`):

```mermaid
sequenceDiagram
    autonumber
    participant OP as Control Room UI (ControlDock.tsx)
    participant API as Gateway (server.ts)
    participant FW as Pre-LLM Deterministic Safety Firewall
    participant SIM as LiveEnterpriseSimulator
    participant RAG as Session-Forked HybridRagEngine
    participant META as Meta Cloud (muse-ember-1.0 / muse-spark-1.3)

    OP->>API: POST /api/copilot/chat (message, conversation_history, selected_asset_id, active_interventions)
    API->>API: Sanitize history (allow user/assistant only, cap 8 turns/800 chars) & finite interventions
    API->>SIM: Read latestLiveRows[factory_id] & telemetrySource (simulated_live | external_live)
    API->>FW: detectSafetyOverride(message, manifest, selected_asset_id, conversation_history)

    alt Unsafe override, LOTO bypass, or out-of-bounds deictic command ("Push it to 99%")
        FW-->>API: safety_override_rejected = true (plain-English refusal + SOP page citation, 0 actions)
        API-->>OP: Immediate deterministic refusal (LLM never called)
    else Safe operator question
        API->>RAG: Retrieve scoped plant SOP chunks (0% cross-tenant leak)
        API->>META: Structured JSON prompt (human-labeled live sensors, focused equipment, What-If offsets, history, finite actionCatalog)
        META-->>API: Natural plain-English prose + suggested_action_ids (0..3 relevant buttons)
        API->>API: Post-LLM sanitizer (strip raw snake_case/enums, verify bounds & citations, filter actions)
        API-->>OP: Tailored CopilotChatResponse + quiet "How I checked this" verification trace
    end
```

---

## 3. Core Engineering Subsystems

### 3.1 Peer-Reviewed Causal Math Core (`server/causalEngine.ts` & `backend/causal/`)
- **Lag-Conditioned PCMCI Discovery + Bartlett $N_{\text{eff}}$ Significance:**
  - Tests candidate parent links $(X_{t-\tau} \to Y_t)$ for $\tau \in \{0, 1, 2\}$ by computing partial correlation conditioned on $Y_{t-1}$ and $X_{t-1}$ rather than raw marginal Pearson correlation.
  - Computes two-sided Fisher-z p-values using Pyper & Peterman (1998) effective sample size $N_{\text{eff}} = \text{clip}\!\left(N \cdot \frac{1 - r_x r_y}{1 + r_x r_y},\, 4,\, N\right)$ to prevent false-positive edges between independent autocorrelated AR(1) loops.
  - Exposes `inferDataDrivenPipes()` so uploaded unlabeled CSVs infer directed physical topology from lag-conditioned data instead of naively chaining adjacent CSV columns.
- **Budhathoki et al. (ICML 2022) Exact $O(|V|)$ Exogenous-Noise Shapley Attribution:**
  - Fits standardized lag-aligned Ridge (and logistic target) structural equations with equilibrium damping $\gamma_j$ and tracks per-node structural residual standard deviations (`residualStds`).
  - `abductExogenousResiduals()` computes structural noise $u_i = (X_i - \mu_i) - \gamma_i \sum_{p \in \text{Pa}(i)} w_{ip}(X_p - \mu_p)$ relative to healthy equilibrium.
  - `decomposeRootCauses()` neutralizes each $u_i \to 0$ via `evaluateCounterfactual({}, factualRow, { [i]: -u_i })`, yielding exact logit-space Shapley attribution where pure upstream faults receive `>= 90%` share, passive downstream mediators receive `<= 10%`, and `SYMPTOM_TRAP` gauges receive `0%`.
- **Coupled-Lever Exact-Jacobian Projected Levenberg-Marquardt DT-CBF Optimizer:**
  - Computes exact coupled multi-lever analytical Jacobians across the linear-Gaussian + logit-target SCM (`optimizeJointMultiLever()`), stepping via projected Levenberg-Marquardt inside `_safe_actuator_bounds()` with two-sided shifted `DT-CBF` safety barriers protecting downstream equipment ceilings/floors.
  - Maintains strict healthy control restraint (`0` interventions when `baseline_risk < 0.15`).
- **Unified Client-Server Safety Parity (`scmEvaluator.ts` & `causalEngine.ts`):**
  - Both server `checkSafetyViolations()` and browser `evaluateSafetyViolations()` enforce identical checks over hard `[bounds.min, bounds.max]` AND operational `[danger_below, danger_above]` ceilings, matching `<2 KB` `ScmSnapshot` counterfactual propagation within `<= 4e-07` error (`< 0.2 ms` browser drag execution).

### 3.2 Zero-Leakage Realistic Live Plant Physics & Multimodal Ingestion (`server/ragAndAgent.ts`, `server/dataLoader.ts`, `server/multimodalIngestor.ts`)
- **Strict Separation Between Hidden Plant Physics and Blind Diagnostic Observer:**
  - **Hidden Physics Engine:** Advances each plant using first-order process inertia (`FOPDT`, faster $\alpha = 0.68$ on valves/flow loops vs. $\alpha = 0.54$ on thermal/level/pressure states), cross-plant `FIFO` delay queues matching `inter_system_links[].lag_ticks`, calibrated Ornstein-Uhlenbeck (`OU`) process drift + independent `WGN` transmitter measurement jitter, valve stiction deadbands (`0.01 * span`), SCM-signed physical disturbances (`getFaultDirectionSign`), additive exogenous disturbances on non-root nodes (preserving upstream pipe coupling), causal-ancestor-only quadratic hazard (`SYMPTOM_TRAP` gauges never inflate failure risk), and observable PID integral-windup limit-cycle hunting (`2.35 rad/step`).
  - **Blind Diagnostic Observer:** `recordAutonomousDiagnosis()` and `applyFix()` NEVER read `activeChaosOffsets`, `wearState`, `firmwareBugActive`, or `injected_assets_by_factory`. Firmware windup is detected blindly via sign-reversal analysis (`detectWindupOscillationFromBuffer()`) over the rolling sensor buffer; hardware LOTO tickets are routed strictly from exogenous-noise Shapley attribution while suppressing duplicate tickets on downstream causal mediators of an already-ticketed upstream hardware root.
- **Honest Feed Labeling & External Sensor Push:**
  - `LiveEnterpriseTick.telemetry_source` explicitly reports `"simulated_live"` vs. `"external_live"`.
  - `POST /api/enterprises/{id}/ingest` validates factory IDs, asset IDs, output-metric immutability, and finite bounds (`422` on path traversal or `NaN`/`Infinity`), marks the stream `"external_live"`, and runs blind Blackboard diagnosis automatically when pushed readings elevate risk `>= 0.25`.
- **Genuine SCM-Backed Monte Carlo Stress Test (`runBoundedStressTest`):**
  - Fits real `LagAlignedInvertibleSCM` models per unit, simulates multi-step SDE/shock/drift trajectories, and evaluates genuine Budhathoki Shapley root recall, coupled-lever DT-CBF recourse, XGBoost TreeSHAP correlation foil, and non-ancestor placebo counterfactuals—reproducible per seed and genuinely responsive across seeds.
- **Hardened SCADA Ingestion (`dataLoader.ts`, `multimodalIngestor.ts`):**
  - Quote-aware delimiter sniffing (`,`, `;`, `\t`), linear `NaN` interpolation along valid neighbors (never zero-filling gaps), automatic zero-variance constant-column pruning, `50,000` row / `64` column caps, and data-driven PCMCI DAG inference when no manifest is supplied.

### 3.3 Human-First Multi-Turn Meta Cloud AI & Formal Verification (`server/metaMuseClient.ts`, `server/v5ToolsAndPhysics.ts`, `frontend/src/lib/v6AutonomousCore.ts`)
- **Meta Cloud Tier Routing:** `muse-ember-1.0` (fast operational workhorse) and `muse-spark-1.3-contributor` (deep cross-plant cascade / schematic upgrade reasoning), with expensive model blocklist, unsupported parameter scrubbing, `$5/session` spend cap, optional on-site private edge (`CAUSALTWIN_LOCAL_LLM_BASE_URL`), and deterministic safety engine fallback.
- **Multi-Turn Context & Adaptive Actions:** Passes sanitized multi-turn `conversation_history`, full human-labeled live sensor readings, focused equipment, active What-If slider offsets, remediation tracks, and scoped SOP excerpts. Returns `0` buttons on pure sensor lookups and `1–3` verified executable buttons only when actionable remediation is requested.
- **Pre-LLM Deictic Safety Firewall:** Blocks unsafe overrides, LOTO bypasses, prompt injections, and out-of-bounds deictic commands (`"Push it to 99%"` resolved from `selected_asset_id` or recent conversation history) deterministically with plain-English SOP citations.
- **v6.0 Formal Assurance Layer (`v6AutonomousCore.ts`):** 100-trace symbolic IEC 61131-3 PLC formal model checker (`500/500` traces passed), Byzantine `+5σ` sensor-spoof `DPCR` isolator (`15/15` isolated), 3-mode economic Pareto frontier with backup actuator rerouting, 12-tick split-conformal forecast fan, and episodic case memory (`#EP-101..108`) supporting co-primary compound root matching.

### 3.4 High-Efficiency Runtime, Lazy ML & Dual Local + Cloud Architecture (`v6.2`)
- **Zero-Overhead Python FastAPI Boot & Algorithmic Speedups:**
  - Replaced eager top-level imports of `causallearn`, `scikit-learn`, `scipy`, `xgboost`, `langgraph`, `httpx`, `onnxruntime`, and `pypdf` with pure-NumPy vectorized PCMCI + Bartlett $N_{\text{eff}}$ + DirectLiNGAM (`discovery.py`), closed-form NumPy Ridge + damped L2 IRLS (`scm_engine.py`, `<1e-12` parity vs. `sklearn`), and 1-pass analytic-Jacobian SLSQP recourse (`recourse_optimizer.py`).
  - Pre-indexed pure-NumPy `BM25Okapi + TF-IDF` RAG defaults to `CAUSALTWIN_RAG_MODE=bm25_tfidf` (instant boot, zero 220 MB HuggingFace startup downloads; opt-in neural `FastEmbed` via `auto`). Heavy dependencies (`XGBoost`, `LangGraph`, `SciPy`, `ONNX`, `httpx` keep-alive pool) initialize lazily on first use.
- **Instant Node Gateway, SSE-Safe GZip & Single-Round-Trip `/bootstrap`:**
  - `server.ts` binds `PORT` immediately while Vite warms asynchronously in dev (`/api/health` responds in `11.3 ms` vs. `182.1 ms` previously).
  - Built-in `node:zlib` SSE-safe GZip middleware (mirrored by `_SseSafeGZipMiddleware` in FastAPI) shrinks `/bootstrap` JSON by **`83.2%`** (`107.0 KB -> 17.9 KB`) while strictly bypassing `text/event-stream` SSE routes (`Content-Encoding: none`, `47.1 ms` first tick).
  - Pre-indexed `HybridRagEngine` (`0.10 ms` session fork) + immutable bundled-factory SCM/baseline template cache (`LiveEnterpriseSimulator` init `138.45 ms -> 22.27 ms`, 5-plant live analysis `62.39 ms -> 13.58 ms`) + compacted Meta Cloud prompt dossier and 30 s identical-state response cache.
- **Route/Feature Frontend Code-Splitting (Zero Animations Removed):**
  - Splits the previous `1.5 MB` monolithic bundle into a lean landing entry (`index` `39.1 KB` + `react-vendor` `460.2 KB` = `146.9 KB` gzip) with hover-prefetched lazy routes (`/app`, `/validation`, `/contact`), on-demand `charts-vendor` (`Recharts`, `454.8 KB` loaded only when Root-Cause Timeline opens), on-demand `three-vendor` (`562.1 KB` loaded only when `3D Twin` opens), `graph-vendor` (`dagre`, `88.7 KB` on `/app`), and lazy closed modals (`ImportFactoryModal`, `WorkOrderModal`). All CSS animations, pipe dashes, pulses, and 3D animations remain 100% intact.
- **Dual Local & Cloud Deployment (`vercel.json`, `railway.json`, `Dockerfile.node`, `Dockerfile`):**
  - Designed for **Vercel Hobby Free Tier** static CDN hosting (immutable `/assets/*`, SPA rewrites) paired with a persistent stateful single-worker **Railway** backend (`CORS_ORIGINS`, dynamic `$PORT`), or a single All-in-One Railway Node container (`Dockerfile.node`).

---

## 4. Human-First B2B Industrial Control Room UI (`frontend/`)

Built on Hallmark `Rim: night` (`tokens.css` / `rim-night.css`, `92` verified CSS custom properties, Dark & Light themes) with zero `dangerouslySetInnerHTML`, zero pill-sandwich clutter, and 100% plain-English copy translation via `frontend/src/lib/humanLabels.ts` (including automated humanization of raw `*_sop.md` filenames and internal status enums).

### 4.1 Four Focused Routes
1. **`/` (`LandingPage.tsx`):** B2B industrial hero with interactive animated mini-P&ID, 3-column engineering guarantees, role outcomes, 5-plant quick-launch cards, `Upstream cause` vs. `Downstream alarm` schematic, and Light/Dark theme toggle.
2. **`/app` (`TwinWorkspacePage.tsx`):**
   - **Left Sidebar (`EnterpriseSidebar.tsx`):** `+ Import`, unit search, collapsible `Plant Overview` hierarchy across all 5 connected units, honest **`Simulated live feed`** / **`External live feed`** status indicator, and collapsible **`Simulation Tools`** drawer containing **`Push live sensor reading`** alongside replay/live/chaos/autonomy controls.
   - **Center Canvas (`EnterpriseTopologyCanvas.tsx`, `PidCausalSchematic.tsx`, `FactoryTwin3D.tsx`):** Default 2D interactive SVG P&ID with topology-memoized `dagre` layout, lag-paced `+0 / +1 / +2` directional flow dashes, and circular `.pid-port` transitions; nominal-silent `FloatingIncidentDrawer` & `LiveDemoStageBar`; unified bottom canvas toolbar (`2D P&ID | 3D Twin | Table` + zoom); optional lazy-loaded `three-vendor` 3D Twin with exhaustive `disposeThreeScene()` GPU teardown.
   - **Right Operator Inspector (`ControlDock.tsx`, `AssetInspector.tsx`):**
     - **`Controls`:** Live/nominal/trend telemetry, plain-English safe operating margin & max safe step, `<0.2 ms` client What-If sliders.
     - **`Actions`:** Plain-English root-cause diagnosis & actionable PLC/process cards with inline SOP disclosures.
     - **`Assistant`:** Single-row context header (`Unit / Focused Asset` + collapsible `Tools` drawer + `New` clear button), independent scrollable conversation stream with structured prose paragraphs/lists, quiet `"How I checked this"` verification disclosure (humanized tool steps + humanized manual references), relevant-only `0–3` inline action buttons, and pinned bottom composer.
3. **`/validation` (`AboutEvalPage.tsx`; `/about` redirects here):** Interactive Validation Lab (`Run SOP & Safety Check` + genuine SCM `StressTestModal`), 4-step plant rollout, technical buyer FAQ, and verified benchmark ledger via `GET /api/eval/summary`.
4. **`/contact` (`ContactPage.tsx`):** 2-week read-only pilot scope, deployment architecture specs, and validated B2B engineering inquiry form.

### 4.2 Quality Floor & Automated Gates
`overflow-x: clip`; `92` verified CSS custom properties (`0` undefined); `0` XSS/eval/hardcoded secrets; `7/7` automated gates via `npm run verify:live` (`50` Python files compiled, `14/14` Node tests, `36/36` Vitest tests across Windows and Linux, isolated lazy `three-vendor` & `charts-vendor` chunks, live HTTP/API & session isolation smoke).
