# Verification Skill 02 — Multi-Agent Blackboard, SHS Live Monitor & RAG Isolation

**Scope:** `backend/agent/enterprise_supervisor.py`, `backend/agent/workflow.py`, `backend/ingestion/live_signal.py`, `backend/rag/hybrid_rag.py`, `server/ragAndAgent.ts`, `server.ts`.

---

## Authoritative Invariants

1. **5-Plant Enterprise Topology & 7 Tie-Lines:**
   - `apex_industrial_corp.json` MUST contain all 5 plants (`apex_utilities`, `apex_chemical`, `multistage_line`, `skab_water_loop`, `apex_robotics_cell`) and 7 directed tie-lines (including `apex_utilities -> apex_robotics_cell` gain `0.55` and `multistage_line -> apex_robotics_cell` gain `0.40`).
   - `apex_robotics_cell` dataset MUST ship with `factory.json`, `telemetry.csv` (400 rows, peak anomaly near tick 350), and 3-page `apex_robotics_cell_sop.md` containing `LOTO-ROB-J3`.
2. **Multi-Agent Blackboard Trace (Wave 1 / 2 / 3):**
   - Enterprise incident diagnosis MUST produce structured blackboard entries covering:
     - **Wave 1 (Parallel Plant Specialists):** Independent per-plant causal & telemetry assessments.
     - **Wave 2 (Cross-Plant Arbiter):** Tie-line cascade resolution and upstream root-cause localization.
     - **Wave 3 (Safety / LOTO & Compliance Verifier):** DT-CBF margin check + SOP citation & LOTO clearance check.
3. **Stochastic Hybrid System (SHS) Live Monitor & LOTO Safety Gate:**
   - `POST .../live/autonomy` accepts `{ autonomy_mode: "supervised" | "autopilot" }`.
   - `POST .../live/stochastic` accepts `{ spontaneous_shocks: boolean }`.
   - In `autopilot` mode, when an intervention requires Lockout-Tagout (e.g., `LOTO-ROB-J3` or high-severity actuator dispatch), state MUST pause at `AWAITING_LOTO` and NEVER silently bypass human sign-off.
   - `POST .../live/apply-fix` MUST accept `"loto_approve"` (alongside `"causal"` and `"foil"`) to clear `AWAITING_LOTO` and execute the ramped DT-CBF fix.
   - Episode & Falsification Ledger MUST track episodes with online uncertainty scaling (`sigma_est_scale`) and resolution outcome.
4. **Monte Carlo Stress-Test Bounds & Concurrency Guard:**
   - `POST .../stress-test` MUST validate `n_trials` (`3..25`) and `horizon_ticks` (`10..40`), rejecting out-of-range values with `400`/`422`.
   - Concurrent stress-test requests on the same session MUST return HTTP `429` rather than starving the event loop.
   - Response MUST compare DT-CBF CausalTwin against Correlation Foil and Placebo baselines across trials.
5. **Per-Session Isolation & Zero Cross-Tenant RAG Leak (`0.0%`):**
   - Every session keyed by `X-Session-ID` (or `?session_id=` for SSE `EventSource`) MUST receive an isolated RAG fork and live monitor state.
   - Uploading a private SOP in Session A MUST NEVER appear in `query()` results for Session B.
   - SSE stream framing MUST emit valid `event: tick`, `event: incident`, and `event: done` frames and honor bounded client retries (max 3 exponential backoff attempts).

---

## Triage & Bug-Hunting Checklist

- [ ] Are request payload keys identical across `frontend/src/api/client.ts`, `server.ts`, and `backend/models/schemas.py` (`autonomy_mode`, `spontaneous_shocks`, `n_trials`, `horizon_ticks`, `action`)?
- [ ] Does `AWAITING_LOTO` transition cleanly on `"loto_approve"` and reduce active risk?
- [ ] Does uploading a session SOP in Session A stay invisible to Session B?
- [ ] Are Python tests (`tests/test_enterprise_api.py`, `tests/test_enterprise_engine.py`, `tests/test_live_controls.py`) updated for all 5 plants and 7 tie-lines?

## Verification Commands

```bash
npm run test
npm run verify:live
```
