# CausalTwin v4.0 — Formal Technical Design Specification

**Status:** Approved Architecture (Post-Brainstorming & 3-Lens EGM Goldfish Audit)  
**Target:** `SNH-AI-01` (CausalTwin)  
**Baseline Commit:** `0d11c7c` (`v3.2–v3.3` Enterprise Multi-Factory Twin, Live `CausalTCN` Monitor, Chaos Testbed & Live RAG Proofs)

---

## 1. Executive Summary & Locked Design Decisions

CausalTwin v4.0 upgrades the `v3.3` baseline from a single-factory linear-ramp chaos demo and passive Q&A copilot into a **generalized Stochastic Hybrid System (SHS) failure simulator, Dynamic Control Barrier Function (DT-CBF) safety-filtered multi-agent supervisor, and lazy-loaded 3D + 2D dual-mode physical twin**.

Following adversarial review across three independent Goldfish audits (`egm-design`, `egm-zoom-out`, `egm-codebase-details`) and human-in-the-loop architecture calibration, the following five decisions are locked:

1. **Deterministic Core (`<120 ms`) + 1 Grounded Async LLM Call:** Do **not** run 5–12 s iterative LLM tool-calling loops inside the `600 ms` live control path. Use plain `asyncio.gather()` over a typed **Enterprise Blackboard** (`<120 ms`) for deterministic multi-factory negotiation, followed by **one** async LLM call (`timeout=6.0s`) tasked with **cross-factory root-cause synthesis, counterfactual trade-off explanation, and unstructured operator Q&A** grounded in the Blackboard transcript, CBF margins, and Graph-RAG SOPs—preserving `AGENTS.md` Invariant #6 and distilled `QLoRA` `Llama-3.2-3B` single-turn compatibility.
2. **In-Place 5-Factory Enterprise Upgrade (`apex_industrial_corp`):** Add `apex_robotics_cell` downstream of `apex_utilities` and `multistage_line`, introducing a **distinct kinematic/torque failure mode** (servo bus undervoltage + coating-line feed surge $\to$ joint torque overload, thermal runaway, and positional repeatability drift) with dual-sided torque/position CBF margins.
3. **Zero-Inverse-Crime SHS + Dynamic Shifted DT-CBF:** Replace hardcoded `_RANDOM_CHAOS_SCENARIOS` with unscripted `1..3`-factory SHS faults (Euler-Maruyama SDE wear + nonlinear saturation + optional Poisson shocks), and enforce smooth two-sided shifted DT-CBF constraints with slack penalties inside `recourse_optimizer.py` while keeping slew-rate ramping strictly in live execution.
4. **Supervised Autonomy + Auto-Pilot Toggle + Anti-Memorization Episode Ledger:** Default to **Supervised Verify-Before-Act** (1-click approval), with an **Auto-Pilot** toggle that auto-actuates CBF-certified `SOFTWARE_PLC_CONTROL` / `PROCESS_OPTIMIZATION` fixes while keeping `HARDWARE_MAINTENANCE` LOTO-gated per factory (`AWAITING_LOTO` state prevents infinite re-trigger loops). Record every episode in an immutable **Falsification & Episode Ledger** (predicting vs. measuring actual post-fix SHS risk) to calibrate live uncertainty $\sigma_{\text{est}}$ without training on fault labels.
5. **2D ISA-101 P&ID Default + Lazy-Loaded Raw Three.js `3D Twin` (No Split View, Capped `.glb`s):** Keep the 2D ISA-101 P&ID as the instant-load default (`0 KB` WebGL on `/`, `/about`, or initial `/app`), provide a clean **`2D P&ID` | `3D Twin` | `Table`** toggle (cutting Split View to avoid double state-sync and GPU drain), and cap external `.glb` assets at **2 verified MIT/CC0 hero models** (`< 2 MB` total) paired with procedural Three.js primitives and `InstancedMesh` particles.

---

## 2. Architecture Overview

```mermaid
flowchart TB
    subgraph SIM["1. Generalized SHS & Multi-Factory Physics (live_signal.py)"]
        SHS["Standardized z-Space OU + Wear SDE + Nonlinear Saturation"]
        CHAOS["Unscripted 1..3-Factory Chaos Generator (Zero Preset Table)"]
        RAMP["Closed-Loop Slew-Rate Ramp Executor"]
    end

    subgraph OPT["2. Dynamic Shifted DT-CBF + Causal Core (recourse_optimizer.py)"]
        DISC["PC Fisher-Z + Lag Scan + DirectLiNGAM"]
        SCM["LagAlignedInvertibleSCM + ScmSnapshot (<2 KB)"]
        CBF["Two-Sided Shifted DT-CBF + Soft Slack SLSQP + Falsification"]
    end

    subgraph SUP["3. Async Blackboard Multi-Agent Supervisor (enterprise_supervisor.py)"]
        W1["Wave 1 Upstream Sub-Agents (asyncio.gather)"]
        BB["Typed Enterprise Blackboard (PROPOSE_TIE_DELTA / CONFLICT / ACK)"]
        W2["Wave 2 Downstream Sub-Agents (Conditioned Counterfactuals)"]
        LLM["Single Async LLM Synthesis + Math & Prose Firewall + Graph-RAG"]
    end

    subgraph UI["4. Hallmark Control Room (frontend/)"]
        TABS["Factory Tab Strip + Supplied By / Supplements Into Ribbons"]
        PID["2D ISA-101 P&ID (Instant Default) + CBF Margin Badges"]
        THREE["Lazy-Loaded Raw Three.js 3D Twin (<=2 Hero GLBs + InstancedMesh + Cyan Ghosts)"]
        LEDGER["Blackboard Trace + Falsification Episode Ledger + Supervised/Auto-Pilot"]
    end

    SHS -->|"Live Windows"| DISC --> SCM --> CBF
    CHAOS --> SHS
    W1 --> BB --> W2 --> BB --> LLM
    CBF --> W1 & W2
    BB --> RAMP --> SHS
    UI <-->|"REST + SSE (?session_id=)"| SUP
    SCM -.->|"ScmSnapshot + cbf_margins"| PID & THREE
```

---

## 3. Detailed Subsystem Specifications

### 3.1 Phase 0 — Concurrency & Read-Safety Fixes (Prerequisites)
Before adding v4.0 load on `--workers 1` FastAPI:
1. **`asyncio.CancelledError` Deadlock Fix (`backend/main.py`):** Replace `except Exception:` in `_run_autonomous_enterprise_diagnosis()` with `try ... finally:` so SSE disconnects/tab switches always clear `sim.diagnosis_in_flight = False` and restore `agent_state` if cancelled mid-diagnosis.
2. **Non-Blocking Simulator Init (`backend/main.py`):** Offload `_ensure_live_simulator(ctx, enterprise_id)` onto a worker thread via `await asyncio.to_thread(_ensure_live_simulator, ctx, enterprise_id)` inside `async def` endpoints so initial 5-factory DAG/SCM/TCN warmup never stalls the asyncio event loop.
3. **Pure Read Snapshot (`backend/ingestion/live_signal.py`):** Parameterize `_build_tick_payload(mutate_state: bool = True)` so `current_snapshot()` and supervisor inspection tools pass `mutate_state=False` and never mutate `_tcn_streak` or `agent_state`.
4. **Atomic Epoch & Lock Reads (`backend/main.py`):** Read `chaos_epoch` and execute `sim.step_tick()` atomically inside a single `with sim.lock:` scope.

---

### 3.2 Generalized Stochastic Hybrid System (SHS) & Unscripted Multi-Factory Chaos (`backend/ingestion/live_signal.py`)
Grounded in *Du, Xing & Zeng (ESREL 2026)* and *MDPI Mathematics DRT (2025)*:
- **Standardized $z$-Space Evolution:** Every non-metric asset $i$ evolves in dimensionless normalized coordinates $z_i = (x_i - \mu_i) / \sigma_i$ to remain scale-invariant across `0.015 g` accelerometers and `3000 kPa` condensers:
  $$z_i(t + \Delta t) = (1 - \theta_i \Delta t) z_i(t) + \sigma_{w,i}\sqrt{\Delta t}\,\epsilon_t + \text{wear}_i(t) + \text{chaos\_offset}_i(t)$$
- **Latent Regime & Wear State:** Track per-asset discrete mode $q_i(t) \in \{\text{NOMINAL}, \text{DEGRADING}, \text{SHOCKED}\}$ and normalized wear $w_i(t) \in [0, 1]$.
  - **Nominal Default (`spontaneous_shocks=False`):** Mean-reverting Ornstein-Uhlenbeck noise keeps 5-factory baseline `overall_risk < 0.20` (preserving `test_zero_false_alarms_over_40_healthy_live_ticks` even with noisy-OR across 5 factories: $1 - 0.97^5 = 0.1413 < 0.20$).
  - **Opt-In Stochastic Mode (`spontaneous_shocks=True`):** Enables inhomogeneous Poisson shock arrivals and continuous SDE wear drift.
- **Nonlinear Ground-Truth Hazard (Avoiding Inverse Crime):** When chaos or wear pushes assets toward `danger_above`/`danger_below`, live `failure_risk` combines the SCM logit with quadratic proximity amplification $\sum \alpha_j \max(0, \text{proximity}_j)^2$ (*MDPI DRT 2025*) so the real plant diverges mildly from the linear SCM, giving the **Falsification Ledger** a non-trivial residual to measure.
- **Unscripted Random Multi-Factory Chaos (`mode="random"`):**
  - Retires the static `_RANDOM_CHAOS_SCENARIOS` lookup table for random mode.
  - Dynamically samples `k ∈ {1, 2, 3}` factories from `enterprise.factory_ids`, selects `1..2` actionable upstream drivers per selected factory from `self.fault_targets[fid]`, randomizes fault mechanism (`gradual_wear_sde`, `abrupt_shock`, `bias_drift`), and keeps `injected_factory_id` / `injected_asset_ids` hidden until diagnosed.
- **Exact Domain Reset Semantics:**
  - `SOFTWARE_PLC_CONTROL` / `PROCESS_OPTIMIZATION` fixes update target setpoints via the slew-rate ramp without wiping mechanical wear.
  - `HARDWARE_MAINTENANCE` (LOTO-approved) or `"causal"` full reset clears $w_i \to 0$ and $q_i \to \text{NOMINAL}$.
  - External `POST /ingest` overrides stay exact (`_external_overrides` bypass SDE noise).

---

### 3.3 Smooth Two-Sided Shifted DT-CBF Safety Filter (`backend/causal/recourse_optimizer.py`)
Grounded in *DCR-CBF (arXiv:2607.15961)*, *BFTC (Springer IJDC 2026)*, and *Practical DT-CBF (arXiv:2404.12329)*:
- **Smooth One-Sided Linear Barriers (No Non-Smooth `min()`):**
  - Upper barrier (when `danger_above` is set): $h^+_i(x) = \text{danger\_above}_i - x_i$
  - Lower barrier (when `danger_below` is set): $h^-_i(x) = x_i - \text{danger\_below}_i$
- **Bounded Dynamic Margin $m_{\text{dyn}}(i)$:**
  $$m_{\text{dyn}}(i) = \min\!\Big(0.45 \cdot \text{headroom}_i,\;\; z_\alpha\,\sigma_{\text{est},i} + v_{\max,i}\,\tau_{\text{detect}} + 0.02\,\text{span}_i\Big)$$
  where $\sigma_{\text{est},i}$ is widened by recent falsification residuals (the *Evolve* step of PAVE) and the `0.45 * headroom` cap guarantees tight sensors (like `SKAB` `Accelerometer1RMS`) never produce an empty safe set.
- **Exact Shifted Contraction Condition with Soft Slacks on Downstream Descendants:**
  - For intervened actuators in `levers`: enforce hard shifted safety $h^\pm_i(x_{\text{cf}}) \ge m_{\text{dyn}}(i)$ via `_safe_actuator_bounds()`.
  - For **DAG-descendant downstream sensors** $j \notin \text{levers}$: enforce slack-relaxed DT-CBF inside `_solve_slsqp_recourse()`:
    $$h^\pm_j(x_{\text{cf}}) + s_j \ge \max\!\big(0,\; (1 - \gamma)\,h^\pm_j(x_{\text{now}})\big) + \gamma\,m_{\text{dyn}}(j), \quad s_j \ge 0$$
    with quadratic penalty $W_{\text{cbf}} \sum s_j^2$ ($W_{\text{cbf}} = 2000$) in the objective, returning `cbf_certified: bool = (max_slack <= 1e-4)`, `min_cbf_margin: float`, and `cbf_warnings: list[str]`.
- **Steady-State vs. Slew-Rate Separation:** `optimize_joint_multi_lever()` continues solving for the optimal equilibrium setpoint (`multistage_line@t350`: `96.53% -> 5.01%`), while `slew_max` is applied **only** to `SOFTWARE_PLC_CONTROL` / `PROCESS_OPTIMIZATION` levers during live tick-by-tick execution in `LiveEnterpriseSimulator` (and reported in `plc_payload["steps_to_target"]`).

---

### 3.4 5th Enterprise Factory: `apex_robotics_cell` (`backend/datasets/apex_robotics_cell/`)
Placed **downstream** in `apex_industrial_corp.json` (`topo_order = ["apex_utilities", "skab_water_loop", "apex_chemical", "multistage_line", "apex_robotics_cell"]`, `400` rows matching existing alignment) so `t=350` upstream root remains `apex_utilities`:
- **Distinct Downstream Failure Mode:** Connects from `apex_utilities:Turbine_Power_MW` $\to$ `Servo_Bus_Voltage` (`electrical`, gain `0.55`) and `multistage_line:Production_Yield` $\to$ `Cycle_Speed_Override` (`control_signal`, gain `0.40`).
- **Monotonic Health & Control Variables (Linear-SCM & CausalTCN Compatible):**
  - `Servo_Bus_Voltage` (`PROCESS_OPTIMIZATION`, V, `danger_below=365`)
  - `Gripper_Air_Pressure` (`SOFTWARE_PLC_CONTROL`, bar, `danger_below=4.8`)
  - `Cycle_Speed_Override` (`SOFTWARE_PLC_CONTROL`, %, `danger_above=105`)
  - `Joint3_Motor_Torque` (`HARDWARE_MAINTENANCE`, Nm, `danger_above=85`)
  - `Joint3_Temp` (`OBSERVABLE_ONLY`, °C, `danger_above=78`)
  - `Positional_Repeatability_Error` (`OBSERVABLE_ONLY`, mm, `danger_above=0.18`)
  - `Cycle_Vibration_Gauge` (`SYMPTOM_TRAP`, mm/s, `danger_above=4.5`)
  - `failure_risk` (`TARGET_METRIC`, prob, `danger_above=0.25`)
- Paired with `backend/datasets/sops/apex_robotics_cell_sop.md` (covering ISO 10218-1 joint torque limits, LOTO zero-energy verification, and servo bus recovery).

---

### 3.5 Async Blackboard Multi-Agent PAVE Supervisor & Episode Ledger (`backend/agent/enterprise_supervisor.py`)
Grounded in *PAVE (ACM 2026)*, *OperAItor (arXiv:2611.05179)*, *CausalPulse (AAAI 2026)*, and *Cornish et al. (JMLR 2026)*:
1. **Topological Wave Negotiation (`<120 ms` via `asyncio.gather`):**
   - **Wave 1 (Upstream Sub-Agents):** Factories with in-degree `0` in the enterprise DAG run `Perceive -> Anticipate -> DT-CBF SLSQP` in parallel and post `BlackboardMessage(msg_type="PROPOSE_TIE_DELTA", ...)` for every outgoing `InterSystemLink`.
   - **Wave 2 (Downstream Sub-Agents):** Downstream factories read upstream Blackboard deltas, project conditioned tie-line inputs, solve their own DT-CBF SLSQP, and post either `ACK_SAFE` or `CONFLICT_BARRIER_BREACH(required_upstream_delta)`—triggering at most 1 coordinated Supervisor re-solve.
2. **Per-Factory Autonomy & Partial-LOTO Safety:**
   - `autonomy_mode: Literal["supervised", "autopilot"]` (default `"supervised"`).
   - Tracks `agent_states[fid]` and `awaiting_loto_assets[fid]` **per factory**. In `autopilot`, CBF-certified `SOFTWARE_PLC_CONTROL` / `PROCESS_OPTIMIZATION` levers execute automatically via the slew ramp; if `HARDWARE_MAINTENANCE` remains faulted, that factory transitions to `AWAITING_LOTO` (halting re-trigger loops while leaving sibling factories active).
   - Atomic CAS check under `sim.lock`: `epoch == epoch_at_start and self.autonomy_mode == "autopilot"`.
3. **1-Call Grounded LLM Synthesis (`copilot.py` + `hybrid_rag.py`):**
   - `HybridRagEngine.query_plant_graph(enterprise, factory_id, query_text, top_k)` expands queries across 1-hop enterprise/DAG neighbors *only when explicitly requested* (preserving `0.0%` cross-tenant leak on standard `query()`).
   - One async LLM call (`timeout=6.0s`) synthesizes the Blackboard negotiation transcript, counterfactual trade-offs, CBF margin headroom, and Graph-RAG SOP citations under the Prose Firewall (allowlisting rounded CBF/residual telemetry).
4. **Immutable Episode & Falsification Ledger:**
   - Logs each episode's `incident_id`, `blackboard_trace`, `predicted_risk_after`, `observed_risk_after`, `falsification_error = |observed - predicted|`, `cbf_certified`, and `foil_vs_causal_delta` (no ground-truth fault labels stored or trained on).
   - *Evolve step:* Widens $\sigma_{\text{est}}$ in $m_{\text{dyn}}$ proportionally to rolling falsification error.
5. **Bounded Live Falsification Stress-Test (`POST /api/enterprises/{id}/stress-test`):**
   - Capped at `n_trials <= 25`, `horizon_ticks <= 40`, guarded by a per-session `asyncio.Semaphore(1)`, running nonlinear SHS rollouts + placebo symptom-trap refutation against cached fitted SCMs in `< 1.5 s`. Full discovery falsification runs offline in `scripts/run_eval_harness.py`.

---

### 3.6 Frontend: Factory Tab Strip, Supply Ribbons & Lazy-Loaded Raw Three.js 3D Twin
1. **Factory Tab Strip & Supply Expansion (`TwinWorkspacePage.tsx`):**
   - Horizontal **Factory Tab Strip** in Factory view showing each factory's role, live Risk %, `TCN %`, and worst `CBF Margin %`.
   - Collapsible **`<- Supplied By`** and **`-> Supplements Into`** tie-line chips linking directly to upstream/downstream factories and assets.
2. **Blackboard & Episode Ledger Views (`ControlDock.tsx` / `LiveDemoStageBar.tsx`):**
   - `Supervised` vs. `Auto-Pilot` toggle + `Approve & Execute Plan` button when in `ACTION_READY` / `AWAITING_LOTO`.
   - Live **Multi-Agent Blackboard Trace** and **Falsification Episode Ledger** cards.
3. **Lazy-Loaded Raw Three.js `3D Twin` (`frontend/src/components/PhysicalTwin3DCanvas.tsx`):**
   - **View Switcher:** `2D P&ID` (instant default) | `3D Twin` (lazy-loaded via `React.lazy`) | `Table`. *(No Split View.)*
   - **Verified Hero `.glb` Assets (`frontend/public/models/` + `LICENSE_ASSETS.md`, `< 2 MB` total):**
     - `apex6_robot.glb` (MIT, `github.com/junwatu/apex6-runtime` — 6-DOF robot arm with 10 named `CTRL_*` joint pivots driven live by `Cycle_Speed_Override`, `Joint3_Motor_Torque`, and fault state).
     - `water-tank.glb` (CC0, `3dassets.dev`, `50 KB`) / `reactor-vessel.glb` (CC0, `innerscene.com`, `960 KB`, optional/or Draco-compressed `< 1.5 MB` combined).
   - **Procedural Three.js Elements & Performance Guards:**
     - Clean procedural Three.js industrial primitives (pumps, valves, manifolds, pipes) for remaining/custom CSV assets, single-draw-call `InstancedMesh` pipe flow particles, translucent **CBF safety-margin halos**, and **cyan wireframe Ghost Counterfactual previews**.
     - Imperative `useRef` `requestAnimationFrame` loop (`0` React re-renders at 60 FPS), `Math.min(window.devicePixelRatio, 2)`, offscreen pause, full `.dispose()` on unmount, and automatic fallback banner if WebGL context is unavailable.

---

## 4. References

1. Du, S., Xing, L., & Zeng, Z. (2026). *A Stochastic Hybrid Systems Framework for Probabilistic Digital Failure Twin Modeling Considering Multiple Dependent Failure Processes*. ESREL 2026. `https://rpsonline.com.sg/proceedings/esrel2026/pdf/esrel26-p26577.pdf`
2. *Mathematical Framework for Digital Risk Twins in Safety-Critical Systems*. MDPI Mathematics, 13(19), 3222 (2025). `https://www.mdpi.com/2227-7390/13/19/3222`
3. *Dynamic Constraint Reconstruction Based Control Barrier Functions for Safety-Critical Control of High-Dimensional Manipulators*. arXiv:2607.15961 (2026). `https://arxiv.org/html/2607.15961v1`
4. *Linking Computational Budget to Certified Safety Margins for Robot Fault Tolerant Control (BFTC)*. International Journal of Dynamics and Control, Springer (2026). `https://link.springer.com/article/10.1007/s40435-026-02369-7`
5. Lyu, Y., Chang, C., & Dolan, J. M. (2026). *Causality-Based Parametric Control Barrier Function for Safe Multi-Vehicle Interaction*. arXiv:2606.25134. `https://arxiv.org/html/2606.25134v1`
6. Cornish, R., Taufiq, M. F., Doucet, A., & Holmes, C. (2026). *Causal Falsification of Digital Twins*. Journal of Machine Learning Research (JMLR), 27, 1–52. `http://jmlr.org/papers/volume27/24-1752/24-1752.pdf`
7. Mujić, E., & Wotawa, F. (2026). *Counterfactual Fault Responsibility in a Dynamic Structural Causal Model of a DC Motor*. OASIcs DX 2026. `https://drops.dagstuhl.de/entities/document/10.4230/OASIcs.DX.2026.16`
8. *Causal Analysis of Failures of Cyber-Physical Systems with Continuous Inputs*. arXiv:2610.30737 (2026). `https://arxiv.org/html/2610.30737`
9. *A Causal World Model for Out-of-Distribution Physical Parameter Shifts (CaPS)*. arXiv:2610.29088v2 (2026). `https://arxiv.org/html/2610.29088v2`
10. *Imagine Before You Act: A Self-Evolving Industrial Agent with a Physics-Grounded World Model (PAVE)*. ACM International Workshop on Industrial Physical AI (2026). `https://acm-stag.literatumonline.com/doi/10.1145/3841560.3841567`
11. Vyas, J., Gill, M. S., Markaj, A., Gehlhoff, F., & Mercangöz, M. (2026). *From Detection to Action: Using LLM Agents for Fault-Tolerant Control*. arXiv:2606.28011. `https://arxiv.org/html/2606.28011`
12. *OperAItor: An Agentic Framework for Fault-Tolerant Operation of Chemical Processes*. arXiv:2611.05179 (2026). `https://arxiv.org/pdf/2611.05179`
13. *Agentic Root Cause Analysis through Evidence-Grounded Reasoning (AgentRCA)*. arXiv:2607.22385 (2026). `https://arxiv.org/html/2607.22385`
14. Shyalika, C., Jaimini, U., Henson, C., & Sheth, A. (2026). *CausalPulse: An Industrial-Grade Neurosymbolic Multi-Agent Copilot for Causal Diagnostics in Smart Manufacturing*. AAAI Spring Symposium 2026. `https://ojs.aaai.org/index.php/AAAI-SS/article/view/42588`
15. *Cognitive Supervisory Control with LLM Reasoning Agent for Fault-Tolerant Process Systems: A Digital Twin Perspective*. MDPI Processes, 14(14), 2298 (2026). `https://www.mdpi.com/2227-9717/14/14/2298`
16. *Digital Twin-Based Virtual Simulation Method for Visualization Monitoring of Flexible Production Lines (DT-VSS)*. MDPI Sensors, 26(21), 6929 (2026). `https://www.mdpi.com/1424-8220/26/21/6929`
17. *Design and Implementation of Digital Twin Factory Synchronized in Real-Time Using MQTT*. MDPI Machines, 12(11), 759 (2024). `https://www.mdpi.com/2075-1702/12/11/759`
18. *Practical Considerations for Discrete-Time Implementations of Continuous-Time Control Barrier Function-Based Safety Filters*. arXiv:2404.12329 (2024). `https://arxiv.org/html/2404.12329v1`
19. *Tunable Real-Time Safety Filters via Set-Based Control Barrier Functions*. arXiv:2507.07805 (2025). `https://arxiv.org/html/2507.07805`
20. 3D Assets: `apex6_robot.glb` (MIT, `https://github.com/junwatu/apex6-runtime`), `water-tank.glb` (CC0, `https://3dassets.dev/assets/motorway-services-and-truck-park-water-tank-cdb725aa`).
