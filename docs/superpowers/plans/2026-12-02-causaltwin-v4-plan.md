# CausalTwin v4.0 — Phased Implementation Plan

**Spec:** [2026-12-02-causaltwin-v4-design.md](../specs/2026-12-02-causaltwin-v4-design.md)  
**Target Branch:** `agent-work`  
**Hard Constraints:** Keep `ScmSnapshot` parity (`<= 4e-07`, `< 2 KB`), keep `multistage_line@t350` (`96.53% -> 5.01%`) & healthy controls (`0` interventions when `baseline_risk < 0.15`), keep `0.0%` cross-tenant RAG leak, keep `--workers 1` FastAPI non-blocking, and verify every phase with `pytest`, `run_eval_harness` (without `--write-artifact` until final milestone), `tsc --noEmit`, `vitest`, and live E2E probe.

---

## Phase 0 — Concurrency & Live-State Hardening
1. **`backend/main.py` (`_run_autonomous_enterprise_diagnosis`, `stream_live_enterprise_monitor`, `analyze_enterprise`):**
   - Replace `except Exception:` with `try ... finally:` so `asyncio.CancelledError` always resets `sim.diagnosis_in_flight = False` and restores `agent_state`.
   - Offload `_ensure_live_simulator(ctx, enterprise_id)` via `await asyncio.to_thread(...)` in async routes.
   - Read `chaos_epoch` and call `sim.step_tick()` inside one atomic `with sim.lock:` scope.
2. **`backend/ingestion/live_signal.py` (`_build_tick_payload`, `current_snapshot`):**
   - Add `mutate_state: bool = True`; pass `mutate_state=False` from `current_snapshot()` and supervisor read-only inspection calls.
3. **Verification:** `.\.venv\Scripts\python.exe -m pytest -v` (`45/45` green).

---

## Phase 1 — Dynamic DT-CBF, Generalized SHS Failure Physics, `apex_robotics_cell`, & Falsification Stress-Test
1. **Smooth Two-Sided Shifted DT-CBF (`backend/causal/recourse_optimizer.py`, `backend/models/schemas.py`):**
   - Add `compute_cbf_margins()` (returning per-asset `h_now`, `m_dyn`, `headroom_pct`, `slew_max`) and slack-penalized downstream DT-CBF constraints (`h_cf + s >= max(0, (1 - gamma) * h_now) + gamma * m_dyn`, `m_dyn <= 0.45 * headroom`) inside `_solve_slsqp_recourse()`.
   - Keep `_safe_actuator_bounds(asset, ...)` 1-arg signature intact; keep `check_safety_violations()` physical `[min, max]` intact; expose optional `cbf_certified`, `min_cbf_margin`, `cbf_warnings`, and `ramp_schedule` fields with defaults on `CounterfactualResult` / `AgentDispatchAction`.
2. **Generalized SHS Simulator & Unscripted Multi-Factory Chaos (`backend/ingestion/live_signal.py`):**
   - Add standardized $z$-space OU + continuous SDE wear `w_i(t) ∈ [0, 1]` + regime mode `q_i(t) ∈ {NOMINAL, DEGRADING, SHOCKED}` + nonlinear quadratic hazard amplification (no inverse crime) + opt-in `spontaneous_shocks` toggle (default `False` so 40-tick healthy test stays `0` false alarms).
   - Retire static `_RANDOM_CHAOS_SCENARIOS` for `mode="random"`; dynamically sample `1..3` random factories + `1..2` actionable upstream drivers + randomized mechanism (`gradual_wear_sde` / `abrupt_shock` / `bias_drift`).
   - Add multi-tick `SOFTWARE_PLC_CONTROL` / `PROCESS_OPTIMIZATION` slew-rate execution ramp and explicit `HARDWARE_MAINTENANCE` wear reset.
3. **5th Enterprise Factory: `apex_robotics_cell` (`backend/datasets/apex_robotics_cell/`, `apex_industrial_corp.json`, `sops/apex_robotics_cell_sop.md`):**
   - Generate 400-tick monotonic health/kinematic dataset (`Servo_Bus_Voltage`, `Gripper_Air_Pressure`, `Cycle_Speed_Override`, `Joint3_Motor_Torque`, `Joint3_Temp`, `Positional_Repeatability_Error`, `Cycle_Vibration_Gauge` [trap], `failure_risk`) connected downstream of `apex_utilities` and `multistage_line`.
   - Update the 5 hardcoded 4-factory assertions in `tests/test_enterprise_api.py` and `tests/test_enterprise_engine.py` in lockstep.
4. **Bounded Monte Carlo Falsification Runner (`backend/eval/falsification.py`, `backend/main.py`, `backend/eval/harness.py`):**
   - Implement `run_enterprise_falsification_stress_test()` (`n_trials <= 25`, `horizon_ticks <= 40`, reusing cached fitted SCMs + nonlinear SHS rollouts + placebo trap check, `< 1.5 s`, per-session `asyncio.Semaphore(1)`), exposed at `POST /api/enterprises/{enterprise_id}/stress-test`.
   - Add full offline falsification benchmark hook in `scripts/run_eval_harness.py`.
5. **Phase 1 Tests:** Add `tests/test_cbf_and_shs.py` covering DT-CBF contraction math, tight-headroom feasibility (`SKAB`), slew ramp vs. steady-state parity, unscripted multi-factory chaos, `apex_robotics_cell` cascade, and bounded stress-test latency.

---

## Phase 2 — Async Blackboard Multi-Agent PAVE Supervisor, Episode Ledger & Factory Tab/Supply UI
1. **Async Blackboard Multi-Agent Supervisor (`backend/agent/enterprise_supervisor.py`):**
   - Topological-wave `asyncio.gather()` execution: Wave 1 upstream sub-agents post `PROPOSE_TIE_DELTA` to typed `EnterpriseBlackboard`; Wave 2 downstream sub-agents condition on tie deltas and post `ACK_SAFE` or `CONFLICT_BARRIER_BREACH` for 1 coordinated re-solve (`<120 ms`).
   - Per-factory `agent_states[fid]` + `awaiting_loto_assets[fid]` tracking; `autonomy_mode` (`"supervised" | "autopilot"`) toggle (`POST /api/enterprises/{id}/live/autonomy`) with atomic epoch CAS and LOTO human-gating.
2. **Opt-In Plant Graph RAG & Grounded LLM Synthesis (`backend/rag/hybrid_rag.py`, `backend/llm/copilot.py`):**
   - Add `query_plant_graph()` traversing 1-hop `scm.dag` / `manifest.pipes` / `inter_system_links` (preserving `0.0%` leak on `query()` and `fork_for_session()`).
   - Register CBF/residual/falsification floats in `_allowed_prose_numbers()` and run **1** async LLM call (`timeout=6.0s`) for grounded cross-factory root-cause & counterfactual synthesis over the Blackboard trace.
3. **Immutable Episode & Falsification Ledger (`backend/models/schemas.py`, `backend/ingestion/live_signal.py`, `backend/main.py`):**
   - Record every episode's Blackboard transcript, predicted vs. actual post-fix SHS risk (`falsification_error`), and *Evolve* step ($\sigma_{\text{est}}$ calibration).
4. **Frontend Control Room Upgrades (`frontend/src/`):**
   - `types.ts` & `client.ts` (optional/defaulted v4.0 fields).
   - **Factory Tab Strip** + collapsible **`<- Supplied By` / `-> Supplements Into`** tie-line ribbons in `TwinWorkspacePage.tsx`.
   - **Supervised vs. Auto-Pilot** switch, **1-click Approve** button, **Stochastic Mode** toggle, **Monte Carlo Stress-Test** modal/card, **Blackboard Trace**, **CBF Margin badges**, and **Episode Ledger** in `LiveDemoStageBar.tsx` & `ControlDock.tsx`.
5. **Phase 2 Tests:** Backend `tests/test_pave_supervisor.py` + Vitest tests in `components.test.tsx`.

---

## Phase 3 — Lazy-Loaded Raw Three.js 3D Physical Twin (`2D P&ID | 3D Twin | Table`)
1. **Acquire & Verify Hero `.glb` Assets (`frontend/public/models/`, `LICENSE_ASSETS.md`):**
   - Download **at most 2** verified MIT/CC0 `.glb` files (`apex6_robot.glb` MIT + `water-tank.glb` CC0 `50 KB`, total `< 2 MB`), verify scale/pivots/materials, and commit attribution in `LICENSE_ASSETS.md`.
2. **Update `AGENTS.md` Rule 7 & Install `three` + `@types/three`:**
   - Update `AGENTS.md` Rule 7 to reflect lazy-loaded raw `three` (`GLTFLoader`, `OrbitControls`, `InstancedMesh`) alongside primary 2D ISA-101 P&ID (zero `@react-three/fiber`, zero `@react-three/drei`).
3. **Build `frontend/src/components/PhysicalTwin3DCanvas.tsx`:**
   - Lazy-loaded via `React.lazy()` inside `TwinWorkspacePage.tsx` (`2D P&ID | 3D Twin | Table` toggle — no Split View).
   - Drives `apex6_robot.glb` named `CTRL_*` joint pivots live from `apex_robotics_cell` telemetry; renders CC0 tank + clean procedural Three.js pumps/valves/reactors/pipes for remaining & custom CSV factories; animates single-draw-call `InstancedMesh` pipe flow particles, translucent **CBF safety-margin halos**, and **cyan wireframe Ghost Counterfactual previews**.
   - Imperative `useRef` `requestAnimationFrame` loop (`0` React re-renders at 60 FPS), `dpr <= 2`, offscreen pause, `.dispose()` on unmount, and clean fallback if WebGL is unavailable.
4. **Final Verification Gates:**
   - Full `pytest -v`, `scripts.run_eval_harness`, `npx tsc --noEmit`, `npm test -- --run`, `npm run build`, and live FastAPI + Playwright end-to-end verification across all 5 factories (`apex_robotics_cell` included), multi-factory unscripted chaos, Blackboard negotiation, Auto-Pilot vs. Supervised LOTO, Stress-Test, and `3D Twin` toggle.
