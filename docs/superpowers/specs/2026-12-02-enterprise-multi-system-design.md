# CausalTwin v3.2 — Enterprise Multi-System Twin & Human-First Control Room Specification

**Date:** 2026-12-02  
**Status:** Implemented & Verified  
**Scope:** Two-Track End-to-End Upgrade — **Track 1** (Human-First ISA-101 Operator Faceplate, Live Causal Ripple + Fault Sandbox, `0.15x–2.50x` Pinch-to-Zoom, Obsidian Dark Mode, Honest Foil & 6-Layer Eval Visibility) + **Track 2** (Enterprise Multi-Factory Layer: `Apex Industrial Corp` 4-Factory DAG, Antigravity-Style Left Sidebar, Multiplexed SSE, Real SOP RAG Manuals).

---

## 1. Product Identity & Intent

CausalTwin (`SNH-AI-01`) is a **generalized Causal Digital Twin & Root-Cause Logic Engine**:
1. **Monitor:** Streams real/replayed factory telemetry and detects failure risk (`CausalTCN` ONNX for unlabeled CSVs or plant risk signal).
2. **Trace True Cause:** Runs `PC (Fisher-Z)` + time-lag scan + `DirectLiNGAM` + `LagAlignedInvertibleSCM` to isolate upstream root causes from noisy downstream symptoms.
3. **Simulate & Solve:** Lets engineers move levers or **inject failures on purpose (Fault Sandbox)**, watch live `±Δ` causal ripples propagate across sensors and interconnected factories, and compute safety-bounded `SLSQP` fixes.
4. **Ground in Real Docs:** Uses Hybrid RAG (`BM25 + FastEmbed + Cross-Encoder`) + Math-Firewalled Copilot grounded in imported SOPs and P&IDs.
5. **Honest Benchmark Comparison:** Runtime `correlation_foil` (`XGBoost + TreeSHAP`) is shown side-by-side inside `/app` as the "Standard Correlation ML" baseline against CausalTwin's causal root cause; offline `rolling_xgboost` remains untouched inside `artifacts/eval_scorecard.json` and is surfaced transparently on `/about`.

---

## 2. Enterprise Multi-Factory Architecture (`Apex Industrial Corp`)

- **4-Factory Acyclic Production Chain (DAG):**
  1. `apex_utilities` (*Power & Steam Utilities — HAI Boiler + Turbine dynamics + `apex_utilities_sop.md`*)
  2. `skab_water_loop` (*Cooling & Water Loop — real Skoltech SKAB telemetry, `tick_offsets: {"skab_water_loop": 353}` + `skab_water_loop_sop.md`*)
  3. `apex_chemical` (*Chemical Processing — TEP Reactor + Condenser + Separator dynamics + `apex_chemical_sop.md`*)
  4. `multistage_line` (*Assembly & Packaging — 3-stage PLC/Pump/Oven dynamics + `multistage_line_sop.md`*)
- **5 Strict-DAG `InterSystemLink`s:**
  - `apex_utilities.Steam_Header_Temp → apex_chemical.Reactor_Feed_Temp` (`thermal`, `gain=0.45`)
  - `apex_utilities.Turbine_Power_MW → multistage_line.Inlet_PID_Setpoint` (`electrical`, `gain=0.60`)
  - `skab_water_loop.Volume Flow RateRMS → apex_chemical.Coolant_Flow_Rate` (`mass_flow`, `gain=0.80`)
  - `skab_water_loop.Temperature → multistage_line.Oven_Core_Temp` (`thermal`, `gain=0.35`)
  - `apex_chemical.Processed_Feed_Flow → multistage_line.Inlet_Flow_Rate` (`mass_flow`, `gain=0.55`)
- **Topological Propagation & Risk Rollup:** Both Python (`backend/causal/enterprise_scm.py`) and TypeScript (`frontend/src/lib/scmEvaluator.ts`) propagate interventions in `topo_order`, inject downstream boundary deltas as additive `exogenous_offsets` (including root/inlet nodes), and aggregate enterprise risk via smooth `noisy-OR` (`1 - Π(1 - r_i)`).
- **Session Isolation & Memory:** Bundled factory `DataFrame`s are cached read-only in `_BUNDLED_CACHE` while `manifest` and `ground_truth` are deep-copied per `X-Session-ID`. Multiplexed `GET /api/enterprises/{id}/stream` avoids browser 6-connection `EventSource` limits.
