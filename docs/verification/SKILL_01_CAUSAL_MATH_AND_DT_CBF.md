# Verification Skill 01 — Causal Math, DT-CBF Safety & SCM Parity

**Scope:** `server/causalEngine.ts`, `backend/causal/scm_engine.py`, `backend/causal/recourse_optimizer.py`, `backend/causal/correlation_foil.py`, `backend/causal/enterprise_scm.py`, `frontend/src/utils/scmEval.ts`.

---

## Authoritative Invariants

1. **Client-Server `ScmSnapshot` Numerical Parity (`< 1e-4`):**
   - `evaluateScmSnapshot()` in TypeScript MUST reproduce server-side `what_if` predictions within `1e-4` across all 5 plants (`multistage_line`, `skab_water_loop`, `apex_utilities`, `apex_chemical`, `apex_robotics_cell`).
   - Serialized `ScmSnapshot` payload MUST remain compact (`< 2 KB` typical per plant).
2. **Discrete-Time Control Barrier Functions (DT-CBF):**
   - Every `/api/what-if` response (in BOTH `server.ts` AND `backend/main.py`) and every recourse recommendation MUST compute and expose `cbf_certified`, `min_cbf_margin`, `cbf_warnings`, and per-node `cbf_margins` (`node_id`, `margin`, `safe`, `bound_type`).
   - Safe actuator bounds MUST apply the `2%` inward span margin from `danger_above` / `danger_below` so setpoints never sit on physical trip limits.
   - Multi-step recourse MUST enforce actuator slew-rate limits via discrete ramp trajectories (`ramp_steps`).
3. **Healthy Control Zero-Recourse Restraint:**
   - When `baseline_risk < 0.15`, the recourse optimizer MUST emit **zero interventions** (no hallucinated or unnecessary setpoint changes during normal operation).
4. **Honest Correlation Foil (Zero Data Leakage):**
   - Correlation Foil selection MUST rely purely on observational telemetry correlations / TreeSHAP contributions — NEVER peeking at `manifest.pipes` or `ground_truth.json`.
   - On the `apex_robotics_cell` symptom-trap dataset, `Cycle_Vibration_Gauge` is a downstream symptom trap; CausalTwin must intervene on the upstream causal actuator while the naive foil chases the correlated downstream gauge.
5. **Finite-Float & Numerical Stability:**
   - Reject `NaN`, `Infinity`, and out-of-range intervention payloads cleanly with `400`/`422`; never return `NaN` or `null` risk scores.

---

## Triage & Bug-Hunting Checklist

- [ ] Does `server/causalEngine.ts` `computeCbfMargins` agree with `backend/causal/recourse_optimizer.py` `compute_cbf_margins` on field names (`cbf_certified`, `min_cbf_margin`, `cbf_warnings`, `cbf_margins`) and margin signs (`margin >= 0` means inside safe envelope)?
- [ ] Does `backend/main.py` `/api/what-if` compute and attach DT-CBF margin fields identically to `server.ts` `/api/what-if`?
- [ ] Does `server/causal.test.ts` test all 5 factories including `apex_robotics_cell`, healthy baseline restraint (`< 0.15`), DT-CBF violation detection, and `< 1e-4` `ScmSnapshot` parity?
- [ ] Does enterprise cross-plant propagation preserve topological order across all 5 factories (`apex_utilities -> apex_chemical -> multistage_line -> skab_water_loop -> apex_robotics_cell`) and all 7 tie-lines without cycles?

## Verification Commands

```bash
npm run test
python3 scripts/verify_python_parity.py
```
