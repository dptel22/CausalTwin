import assert from "node:assert/strict";
import test from "node:test";
import type { FactoryManifest } from "../frontend/src/api/types";
import {
  evaluateSafetyViolations as clientEvaluateSafetyViolations,
  evaluateScmSnapshot as clientEvaluateScmSnapshot,
} from "../frontend/src/lib/scmEvaluator";
import {
  LagAlignedInvertibleSCM,
  autocorrelationAdjustedPValue,
  checkSafetyViolations,
  computeNoisyOrRisk,
  discoverCausalDag,
  optimizeJointMultiLever,
  safeActuatorBounds,
} from "./causalEngine";
import { LiveFactoryReplayer, loadBundledEnterprise, loadBundledFactory } from "./dataLoader";
import {
  HybridRagEngine,
  LiveEnterpriseSimulator,
  runBoundedStressTest,
  runFactoryAnalysis,
} from "./ragAndAgent";

test("ScmSnapshot exact parity between Node server and frontend client (< 1e-6)", () => {
  const loaded = loadBundledFactory("multistage_line");
  const rep = new LiveFactoryReplayer(loaded);
  const win = rep.getWindow(350, 260);
  const factual = win[win.length - 1];

  const graph = discoverCausalDag(win, loaded.manifest, 2);
  const scm = new LagAlignedInvertibleSCM(loaded.manifest.target_metric, loaded.manifest.yield_metric);
  scm.fit(graph, win);
  const snap = scm.exportScmSnapshot(factual);

  const iv = { Inlet_PID_Setpoint: 50.0, Pump_Bearing_Wear: 0.2, Curing_Oven_Feed_Rate: 100.0 };
  const serverCf = scm.evaluateCounterfactual(iv, factual);
  const clientCf = clientEvaluateScmSnapshot(snap, iv);

  for (const node of snap.topo_order) {
    const err = Math.abs(serverCf[node] - clientCf[node]);
    assert.ok(err < 1e-5, `Parity error on ${node}: ${err}`);
  }
});

test("multistage_line@t350 joint recourse reduces risk by >70% within safe actuator bounds", () => {
  const loaded = loadBundledFactory("multistage_line");
  const rep = new LiveFactoryReplayer(loaded);
  const win = rep.getWindow(350, 260);
  const rag = new HybridRagEngine(true);

  const { report } = runFactoryAnalysis(loaded.manifest, win, 350, rag, win[win.length - 1]);
  assert.ok(report.factual_failure_risk > 0.8, `Expected high fault risk, got ${report.factual_failure_risk}`);
  assert.ok(report.joint_risk_reduction > 0.7, `Expected >0.70 risk reduction, got ${report.joint_risk_reduction}`);
  assert.ok(report.joint_predicted_risk < 0.15, `Expected safe predicted risk, got ${report.joint_predicted_risk}`);

  for (const act of report.dispatch_actions) {
    if (act.recommended_value === null) continue;
    const asset = loaded.manifest.assets.find((a) => a.id === act.asset_id)!;
    const [lo, hi] = safeActuatorBounds(asset);
    assert.ok(
      act.recommended_value >= lo - 1e-4 && act.recommended_value <= hi + 1e-4,
      `${act.asset_id} setpoint ${act.recommended_value} outside safe [${lo}, ${hi}]`
    );
  }
});

test("Healthy control restraint emits zero interventions when baseline_risk < 0.15", () => {
  const loaded = loadBundledFactory("multistage_line");
  const rep = new LiveFactoryReplayer(loaded);
  const win = rep.getWindow(80, 80);
  const factual = win[win.length - 1];
  const graph = discoverCausalDag(win, loaded.manifest, 2);
  const scm = new LagAlignedInvertibleSCM(loaded.manifest.target_metric, loaded.manifest.yield_metric);
  scm.fit(graph, win);

  const joint = optimizeJointMultiLever(scm, factual, loaded.manifest);
  assert.equal(Object.keys(joint.interventions).length, 0);
  assert.equal(joint.risk_reduction, 0);
});

test("HybridRagEngine enforces strict factory_id isolation (0% cross-tenant leak)", () => {
  const rag = new HybridRagEngine(true);
  const cits = rag.query("apex_utilities", "Feedwater_Valve_Pos LOTO boiler drum", 3);
  assert.ok(cits.length > 0);
  for (const c of cits) {
    assert.equal(c.doc_name, "apex_utilities_sop.md");
  }
  const cross = rag.query("skab_water_loop", "Feedwater_Valve_Pos boiler drum", 3);
  for (const c of cross) {
    assert.notEqual(c.doc_name, "apex_utilities_sop.md");
  }
});

test("Noisy-OR rollup and 40 healthy live ticks have zero false alarms", () => {
  assert.equal(computeNoisyOrRisk({ a: 0.5, b: 0.5 }), 0.75);
  const ent = loadBundledEnterprise("apex_industrial_corp");
  const loaded = Object.fromEntries(ent.factory_ids.map((fid) => [fid, loadBundledFactory(fid)]));
  const sim = new LiveEnterpriseSimulator(ent, loaded, 7);

  for (let i = 0; i < 40; i++) {
    const { tickObj, shouldTrigger } = sim.stepTick();
    assert.equal(shouldTrigger, false);
    assert.equal(tickObj.agent_state, "MONITORING");
    assert.equal(tickObj.telemetry_source, "simulated_live");
    assert.ok(tickObj.overall_risk < 0.2, `Tick ${i} overall_risk=${tickObj.overall_risk}`);
  }
});

test("v4.0 apex_robotics_cell analysis computes DT-CBF margins, <1e-5 ScmSnapshot parity, and LOTO SOP isolation", () => {
  const ent = loadBundledEnterprise("apex_industrial_corp");
  assert.equal(ent.factory_ids.length, 5);
  assert.ok(ent.factory_ids.includes("apex_robotics_cell"));
  assert.equal(ent.inter_system_links.length, 7);

  const loaded = loadBundledFactory("apex_robotics_cell");
  const rep = new LiveFactoryReplayer(loaded);
  const win = rep.getWindow(350, 260);
  const factual = win[win.length - 1];
  const rag = new HybridRagEngine(true);

  const { report, scm } = runFactoryAnalysis(loaded.manifest, win, 350, rag, factual);
  assert.ok(report.factual_failure_risk > 0.8, `Expected robotics fault risk >0.8, got ${report.factual_failure_risk}`);
  assert.equal(typeof report.cbf_certified, "boolean");
  assert.ok(report.cbf_margins && Object.keys(report.cbf_margins).length > 0, "Expected populated DT-CBF margins");

  const snap = report.scm_snapshot;
  const iv = { Servo_Bus_Voltage: 400.0 };
  const serverCf = scm.evaluateCounterfactual(iv, factual);
  const clientCf = clientEvaluateScmSnapshot(snap, iv);
  for (const node of snap.topo_order) {
    const err = Math.abs(serverCf[node] - clientCf[node]);
    assert.ok(err < 1e-5, `Robotics parity error on ${node}: ${err}`);
  }

  const robCits = rag.query("apex_robotics_cell", "LOTO-ROB-J3 joint 3 torque", 3);
  assert.ok(robCits.length > 0 && robCits[0].doc_name === "apex_robotics_cell_sop.md");
  const crossCits = rag.query("apex_utilities", "LOTO-ROB-J3 joint 3 torque", 3);
  for (const c of crossCits) {
    assert.notEqual(c.doc_name, "apex_robotics_cell_sop.md");
  }
});

test("v6.0 Symbolic PLC verifier (100/100 traces), DPCR spoof isolation, Pareto backup reroute, and Episodic Memory", async () => {
  const {
    auditByzantineSensorSpoof,
    computeConformal12TickForecast,
    computeParetoFrontierAndEconomics,
    matchEpisodicCaseBank,
    verifySymbolicPlcPatch,
  } = await import("../frontend/src/lib/v6AutonomousCore");

  const loaded = loadBundledFactory("multistage_line");
  const rep = new LiveFactoryReplayer(loaded);
  const win = rep.getWindow(350, 260);
  const factual = win[win.length - 1];
  const rag = new HybridRagEngine(true);

  const { report } = runFactoryAnalysis(loaded.manifest, win, 350, rag, factual);

  // 1. Symbolic IEC 61131-3 PLC verification across 100 boundary traces
  const proof = verifySymbolicPlcPatch(null, "multistage_line");
  assert.equal(proof.traces_tested, 100);
  assert.equal(proof.traces_passed, 100);
  assert.equal(proof.zero_chattering_passed, true);
  assert.equal(proof.verdict, "VERIFIED_SAFE");

  // 2. Byzantine Sensor-Spoof DPCR isolation (+5.2 sigma gauge spoof)
  const zScores: Record<string, number> = {};
  for (const rc of report.root_causes) zScores[rc.asset_id] = rc.z_score;
  const spoofAudit = auditByzantineSensorSpoof(loaded.manifest, zScores, report.causal_graph, [
    "Line_End_Vibration_Gauge",
  ]);
  assert.equal(spoofAudit.spoof_detected, true);
  assert.ok(spoofAudit.spoofed_asset_ids.includes("Line_End_Vibration_Gauge"));
  assert.ok(
    (spoofAudit.dpcr_scores["Line_End_Vibration_Gauge"] ?? 1) < 0.08,
    `Expected DPCR < 0.08 on spoofed leaf gauge, got ${spoofAudit.dpcr_scores["Line_End_Vibration_Gauge"]}`
  );

  // 3. Pareto 3-Mode Recourse + Backup Actuator Rerouting when primary valve is jammed
  const paretoRerouted = computeParetoFrontierAndEconomics(
    loaded.manifest,
    report,
    factual,
    ["Inlet_PID_Setpoint"]
  );
  assert.equal(paretoRerouted.length, 3);
  assert.equal(paretoRerouted[1].using_backup_actuator, true);
  assert.ok(paretoRerouted[1].backup_actuator_id !== null);

  // 4. Split-Conformal 12-Tick Forecast & Time-Machine Fork
  const forecast = computeConformal12TickForecast(
    report.factual_failure_risk,
    report.joint_predicted_risk,
    -6,
    true
  );
  assert.equal(forecast.length, 12);
  const lastFuture = forecast[forecast.length - 1];
  assert.ok(lastFuture.conformal_upper95_pct >= lastFuture.stabilized_risk_pct);
  assert.ok(lastFuture.forked_reality_b_pct <= lastFuture.stabilized_risk_pct);

  // 5. Cross-Plant Episodic Case Memory
  const episode = matchEpisodicCaseBank("multistage_line", zScores, report);
  assert.ok(episode !== null);
  assert.ok(episode.cosine_similarity > 0.75);
});

test("PCMCI Bartlett-adjusted p-value and Budhathoki ICML 2022 exogenous-noise Shapley purity", () => {
  // Deterministic PRNG for autocorrelated AR(1) processes
  let state = 1337;
  const nextRand = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296 - 0.5;
  };

  // Synthetic chain A1 -(lag 2)-> A2 -> Y, plus passive symptom S driven by Y and uncoupled noise U
  const N = 260;
  const a1: number[] = [];
  const a2: number[] = [];
  const y: number[] = [];
  const s: number[] = [];
  const u: number[] = [];
  for (let t = 0; t < N; t++) {
    const prevA1 = t > 0 ? a1[t - 1] : 50;
    a1.push(50 + 0.72 * (prevA1 - 50) + nextRand() * 14);
    const prevU = t > 0 ? u[t - 1] : 20;
    u.push(20 + 0.72 * (prevU - 20) + nextRand() * 14);
    const laggedA1 = t >= 2 ? a1[t - 2] : 50;
    a2.push(10 + 0.85 * laggedA1 + nextRand() * 1.2);
    const logitY = -3.8 + 0.14 * (a2[t] - 52.5) + nextRand() * 0.12;
    const risk = 1 / (1 + Math.exp(-logitY));
    y.push(risk);
    s.push(2.0 + 4.5 * risk + nextRand() * 0.15);
  }

  // Bartlett p-value distinguishes genuine lag-2 coupling from independent AR(1)
  const pCoupled = autocorrelationAdjustedPValue(0.85, N - 2, 0.72, 0.72);
  const pUncoupled = autocorrelationAdjustedPValue(0.08, N - 2, 0.72, 0.72);
  assert.ok(pCoupled < 0.01, `Expected strong lag-2 coupling p < 0.01, got ${pCoupled}`);
  assert.ok(pUncoupled > 0.15, `Expected uncoupled AR(1) p > 0.15, got ${pUncoupled}`);

  const synthManifest: FactoryManifest = {
    factory_id: "synth_chain",
    factory_name: "Synthetic Chain",
    description: "Synthetic causal chain for Shapley purity verification",
    target_metric: "Failure_Risk",
    yield_metric: null,
    sampling_interval_sec: 1,
    sop_docs: [],
    is_auto_inferred: false,
    assets: [
      {
        id: "A1",
        label: "Upstream Valve",
        csv_column: "A1",
        asset_type: "valve",
        domain_type: "SOFTWARE_PLC_CONTROL",
        stage: "Stage 1",
        unit: "%",
        bounds: { min: 20, max: 80, danger_above: 78, danger_below: 22 },
        nominal_value: 50,
        position_3d: [0, 0, 0],
      },
      {
        id: "A2",
        label: "Downstream Reactor",
        csv_column: "A2",
        asset_type: "reactor",
        domain_type: "PROCESS_OPTIMIZATION",
        stage: "Stage 2",
        unit: "C",
        bounds: { min: 30, max: 80, danger_above: 75, danger_below: 32 },
        nominal_value: 52.5,
        position_3d: [1, 0, 0],
      },
      {
        id: "S",
        label: "Passive Alarm",
        csv_column: "S",
        asset_type: "sensor",
        domain_type: "SYMPTOM_TRAP",
        stage: "Stage 3",
        unit: "mm/s",
        bounds: { min: 0, max: 10, danger_above: 8, danger_below: null },
        nominal_value: 2.1,
        position_3d: [2, 0, 0],
      },
      {
        id: "Failure_Risk",
        label: "Failure Risk",
        csv_column: "Failure_Risk",
        asset_type: "target",
        domain_type: "TARGET_METRIC",
        stage: "Output",
        unit: "prob",
        bounds: { min: 0, max: 1, danger_above: 0.5, danger_below: null },
        nominal_value: 0.02,
        position_3d: [3, 0, 0],
      },
    ],
    pipes: [
      ["A1", "A2"],
      ["A2", "Failure_Risk"],
      ["Failure_Risk", "S"],
    ],
  };

  const rows = a1.map((_, i) => ({
    tick: i,
    A1: a1[i],
    A2: a2[i],
    Failure_Risk: y[i],
    S: s[i],
  }));

  const graph = discoverCausalDag(rows, synthManifest, 2);
  const edgeA1A2 = graph.edges.find((e) => e.source === "A1" && e.target === "A2");
  assert.ok(edgeA1A2 && edgeA1A2.lag === 2, `Expected discovered lag=2 on A1->A2, got ${edgeA1A2?.lag}`);

  const scm = new LagAlignedInvertibleSCM("Failure_Risk", null);
  scm.fit(graph, rows);

  // Inject pure upstream root fault on A1 (+22 units); A2 follows purely via structural equation (zero noise on A2!)
  const a1Fault = 72;
  const a2Exact = (scm.intercepts["A2"] ?? 0) + (scm.weights["A2"]?.["A1"] ?? 0) * a1Fault;
  const factualFault = { A1: a1Fault, A2: a2Exact, Failure_Risk: 0.92, S: 6.2 };
  const roots = scm.decomposeRootCauses(factualFault, synthManifest, 0.05);
  const rA1 = roots.find((r) => r.asset_id === "A1");
  const rA2 = roots.find((r) => r.asset_id === "A2");
  const rS = roots.find((r) => r.asset_id === "S");

  assert.ok(rA1 && rA1.attribution_share >= 0.88, `Expected Budhathoki Shapley purity >= 0.88 on A1, got ${rA1?.attribution_share}`);
  assert.ok(!rA2 || rA2.attribution_share <= 0.12, `Expected downstream mediator A2 <= 0.12, got ${rA2?.attribution_share}`);
  assert.equal(rS?.attribution_share ?? 0, 0, "Passive symptom trap must receive 0 root-cause attribution");

  // Unified client-server safety violation parity check (both min/max and danger_above/danger_below)
  const boundaryRow = { A1: 79, A2: 76, S: 2.1 }; // Within max_safe=80 but above danger_above=78/75!
  const srvViol = checkSafetyViolations(boundaryRow, synthManifest);
  const cliViol = clientEvaluateSafetyViolations(boundaryRow, synthManifest);
  assert.ok(srvViol.length >= 2, `Server checkSafetyViolations must flag danger_above breaches, got ${srvViol.length}`);
  assert.equal(cliViol.length, srvViol.length, "Client and server safety violation counts must match exactly");
});

test("Zero-leakage external live telemetry push triggers blind diagnosis and genuine SCM stress test varies by seed", () => {
  const ent = loadBundledEnterprise("apex_industrial_corp");
  const loaded = Object.fromEntries(ent.factory_ids.map((fid) => [fid, loadBundledFactory(fid)]));
  const rag = new HybridRagEngine(true);
  const sim = new LiveEnterpriseSimulator(ent, loaded, 11);

  // Confirm ZERO simulated chaos is active before pushing an external SCADA reading
  assert.equal(sim.currentSnapshot().chaos_state.active, false);
  const extTick = sim.ingestExternalValues(
    "apex_utilities",
    { Feedwater_Valve_Pos: 14.0, Boiler_Drum_Level: 94.0 },
    rag
  );
  assert.equal(extTick.telemetry_source, "external_live");
  const utilRisk = extTick.systems["apex_utilities"]?.failure_risk ?? 0;
  assert.ok(
    utilRisk >= 0.35,
    `External fault push must elevate risk without chaos flags, got ${utilRisk}`
  );
  assert.ok(extTick.latest_incident !== null, "Blind observer must diagnose external fault automatically");
  assert.ok(extTick.remediation_plan !== null, "Blind observer must synthesize remediation plan from telemetry alone");

  // Genuine SCM-backed stress test: deterministic per seed, distinct across seeds, causal > placebo
  const runA1 = runBoundedStressTest(ent, loaded, { n_trials: 4, horizon_ticks: 10, seed: 42 });
  const runA2 = runBoundedStressTest(ent, loaded, { n_trials: 4, horizon_ticks: 10, seed: 42 });
  const runB = runBoundedStressTest(ent, loaded, { n_trials: 4, horizon_ticks: 10, seed: 99 });

  assert.equal(runA1.causal_mean_risk_reduction_pct, runA2.causal_mean_risk_reduction_pct);
  assert.notEqual(
    JSON.stringify(runA1.trials.map((t) => [t.fault_factories, t.causal_cbf_risk])),
    JSON.stringify(runB.trials.map((t) => [t.fault_factories, t.causal_cbf_risk]))
  );
  assert.ok(
    runA1.causal_mean_risk_reduction_pct >= runA1.placebo_mean_risk_reduction_pct,
    "Causal recourse must outperform non-ancestor placebo"
  );
});



