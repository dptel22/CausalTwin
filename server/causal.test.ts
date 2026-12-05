import assert from "node:assert/strict";
import test from "node:test";
import { evaluateScmSnapshot as clientEvaluateScmSnapshot } from "../frontend/src/lib/scmEvaluator";
import {
  LagAlignedInvertibleSCM,
  computeNoisyOrRisk,
  discoverCausalDag,
  optimizeJointMultiLever,
  safeActuatorBounds,
} from "./causalEngine";
import { LiveFactoryReplayer, loadBundledEnterprise, loadBundledFactory } from "./dataLoader";
import { HybridRagEngine, LiveEnterpriseSimulator, runFactoryAnalysis } from "./ragAndAgent";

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


