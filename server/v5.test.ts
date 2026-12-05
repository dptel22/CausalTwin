import assert from "node:assert/strict";
import test from "node:test";
import { importCustomFactory, loadBundledEnterprise, loadBundledFactory, type LoadedFactory } from "./dataLoader";
import {
  callMetaMuseJson,
  estimateMetaCostUsd,
  isBlockedExpensiveModel,
  scrubMetaPayload,
} from "./metaMuseClient";
import {
  analyzeSchematicForUpgrade,
  convertAnyTelemetryToCsv,
  extractSopSafetyLimits,
  listGeneralizedImportSamples,
  runGeneralizedMultimodalIngest,
} from "./multimodalIngestor";
import {
  LiveEnterpriseSimulator,
  answerCopilotQuery,
  buildWorkOrder,
  getSharedRagEngine,
  runFactoryAnalysis,
} from "./ragAndAgent";
import { runSevenToolCopilotAsync } from "./v5ToolsAndPhysics";

test("Meta Muse router enforces blocklist, parameter scrubbing, and cost estimation", async () => {
  assert.equal(isBlockedExpensiveModel("muse-wonder"), true);
  assert.equal(isBlockedExpensiveModel("Muse-Wonder-Full"), true);
  assert.equal(isBlockedExpensiveModel("muse-ember-1.0"), false);
  assert.equal(isBlockedExpensiveModel("muse-spark-1.3-contributor"), false);

  const scrubbed = scrubMetaPayload({
    model: "muse-ember-1.0",
    temperature: 0.2,
    n: 2,
    audio: { format: "wav" },
    web_search_options: { enabled: true },
    messages: [],
  });
  assert.equal("n" in scrubbed, false);
  assert.equal("audio" in scrubbed, false);
  assert.equal("web_search_options" in scrubbed, false);
  assert.equal(scrubbed.model, "muse-ember-1.0");

  const cost = estimateMetaCostUsd("muse-ember-1.0", 1_000_000, 1_000_000);
  assert.equal(cost, 0.6);

  const det = await callMetaMuseJson({
    tier: "deterministic",
    messages: [{ role: "user", content: "hello" }],
  });
  assert.equal(det.usage.fallback_used, true);
  assert.equal(det.usage.provider, "deterministic_fallback");
});

test("Generalized multimodal ingestor normalizes JSON/TSV, extracts SOP limits, and synthesizes 200-tick correlated starter twin on partial bundles", async () => {
  const samples = listGeneralizedImportSamples();
  assert.equal(samples.length, 2);

  const jsonPayload = JSON.stringify([
    { tick: 0, "Chiller Valve (%)": 48, "Evaporator Temp (C)": 6.2 },
    { tick: 1, "Chiller Valve (%)": 50, "Evaporator Temp (C)": 6.4 },
    { tick: 2, "Chiller Valve (%)": 51, "Evaporator Temp (C)": 6.5 },
    { tick: 3, "Chiller Valve (%)": 49, "Evaporator Temp (C)": 6.1 },
    { tick: 4, "Chiller Valve (%)": 52, "Evaporator Temp (C)": 6.7 },
    { tick: 5, "Chiller Valve (%)": 50, "Evaporator Temp (C)": 6.3 },
  ]);
  const conv = convertAnyTelemetryToCsv(Buffer.from(jsonPayload, "utf-8"), "scada.json");
  assert.equal(conv.format, "json");
  const csvLines = conv.csvBuffer.toString("utf-8").trim().split(/\r?\n/);
  assert.equal(csvLines.length, 7);
  assert.ok(csvLines[0].includes("chiller_valve"));

  // Partial bundle (no CSV!) must synthesize 200 physically correlated ticks
  const partial = await runGeneralizedMultimodalIngest({
    factoryName: "",
    sampleId: "sample_cleanroom_hvac",
    aiTier: "deterministic",
  });
  assert.equal(partial.response.synthetic_telemetry_generated, true);
  assert.equal(partial.loaded.rows.length, 200);
  assert.ok(partial.loaded.manifest.assets.length >= 4);
  assert.ok(partial.loaded.manifest.pipes.length >= 3);

  const limits = extractSopSafetyLimits(
    `### Section 4 — Safety Limits\n${partial.loaded.manifest.assets[0].label} must stay below 4.5 (danger above 5.2).\n`,
    partial.loaded.manifest.assets,
    "cleanroom_sop.md"
  );
  assert.ok(limits.length >= 1);

  // Check non-flat telemetry (real physical variance)
  const firstAsset = partial.loaded.manifest.assets[0].id;
  const vals = partial.loaded.rows.map((r) => r[firstAsset]);
  const minVal = Math.min(...vals);
  const maxVal = Math.max(...vals);
  assert.ok(maxVal - minVal > 0.5, "Synthesized starter telemetry must have realistic physical variance");

  // Schematic upgrade advisor produces before/after SVG diff + firmware code diff
  const upgrade = await analyzeSchematicForUpgrade({
    manifest: partial.loaded.manifest,
    schematicName: "cleanroom_ahu02.svg",
    engineerGoal: "Prevent thermal cascade and add redundant isolation",
    citations: [],
    aiTier: "deterministic",
  });
  assert.ok(upgrade.after_nodes.length > upgrade.before_nodes.length);
  assert.ok(upgrade.recommendations.length >= 2);
  assert.ok(upgrade.recommendations.some((r) => (r.code_diff?.length ?? 0) > 0));
  assert.ok(upgrade.estimated_risk_reduction_pct > 10);
});

test("Nonlinear 3-track remediation holds partial containment until PLC ramp, firmware update, and department LOTO repair all complete", async () => {
  const ent = loadBundledEnterprise("apex_industrial_corp");
  const loadedMap: Record<string, LoadedFactory> = {};
  for (const fid of ent.factory_ids) loadedMap[fid] = loadBundledFactory(fid);
  const rag = getSharedRagEngine().forkForSession();
  const sim = new LiveEnterpriseSimulator(ent, loadedMap);

  // Advance simulator past tick 400 to verify live work-order export works beyond historical 400-tick bound
  sim.liveTick = 540;
  const chaos = sim.injectChaos(
    { mode: "random", scenario_preset: "compound_hw_fw", severity: 1.2 },
    rag
  );
  assert.equal(chaos.active, true);
  assert.equal(chaos.scenario_preset, "compound_hw_fw");

  const snapAfterFault = sim.currentSnapshot();
  assert.ok(snapAfterFault.overall_risk >= 0.35, "Compound fault should elevate overall risk");
  assert.ok(snapAfterFault.remediation_plan, "Remediation plan must be generated immediately");
  assert.ok((snapAfterFault.department_tickets?.length ?? 0) >= 1, "Department LOTO ticket must be routed");
  assert.ok((snapAfterFault.firmware_patches?.length ?? 0) >= 1, "Firmware patch must be staged");
  assert.ok(snapAfterFault.proactive_brief, "Proactive incident brief must be generated immediately");

  // Track 1: PLC stabilization ramp alone must leave partial containment (not 0% resolved!)
  const plcRes = sim.applyFix("plc_ramp");
  assert.equal(typeof plcRes.risk_after, "number");
  assert.ok(plcRes.live_tick);
  // Step 4 ticks to finish PLC ramp
  for (let i = 0; i < 4; i++) sim.stepTick();
  const snapPartial = sim.currentSnapshot();
  assert.equal(snapPartial.remediation_plan?.partial_containment_active, true);
  assert.equal(snapPartial.remediation_plan?.fully_resolved, false);
  assert.ok(snapPartial.overall_risk >= 0.2, "Residual risk must remain elevated until firmware + hardware LOTO finish");

  // Track 3a & 3b: Sign LOTO -> Confirm Hardware Repair
  const ticket = snapPartial.department_tickets![0];
  const signRes = sim.applyFix("sign_dept_loto", ticket.factory_id, false, {
    ticketId: ticket.ticket_id,
    assetId: ticket.asset_id,
  });
  assert.equal(
    signRes.department_tickets?.find((t) => t.ticket_id === ticket.ticket_id)?.status,
    "LOTO_SIGNED"
  );

  const hwRes = sim.applyFix("complete_hw_repair", ticket.factory_id, false, {
    ticketId: ticket.ticket_id,
    assetId: ticket.asset_id,
  });
  assert.equal(
    hwRes.department_tickets?.find((t) => t.ticket_id === ticket.ticket_id)?.status,
    "PART_REPLACED_VERIFIED"
  );

  // Track 2: Deploy IEC 61131-3 Firmware Update -> Now all coupled tracks complete!
  const patch = snapPartial.firmware_patches![0];
  const fwRes = sim.applyFix("stage_firmware", patch.factory_id, false, {
    assetId: patch.asset_id,
  });
  assert.equal(
    fwRes.firmware_patches?.find((p) => p.patch_id === patch.patch_id)?.status,
    "ACTIVE"
  );
  const snapResolved = sim.currentSnapshot();
  assert.equal(snapResolved.remediation_plan?.fully_resolved, true);
  assert.ok(snapResolved.overall_risk < 0.25, "Fully resolved compound fault should drop risk to nominal");

  // Verify Live Work-Order Export at tick > 400 includes department tickets & firmware patches
  const rootFid = ticket.factory_id;
  const liveReport =
    sim.latestReports[rootFid] ??
    runFactoryAnalysis(
      sim.manifests[rootFid],
      sim.referenceWindows[rootFid],
      sim.liveTick,
      rag,
      sim.latestLiveRows[rootFid]
    ).report;
  const wo = buildWorkOrder(liveReport, sim.manifests[rootFid], {
    departmentTickets: sim.departmentTickets,
    firmwarePatches: sim.firmwarePatches,
  });
  assert.ok(wo.work_order_id.includes("T5"));
  assert.ok((wo.department_tickets?.length ?? 0) >= 1);
  assert.ok((wo.firmware_patches?.length ?? 0) >= 1);
  assert.ok(wo.markdown_ticket.includes("Department"));

  // Verify 7-tool Copilot executes cleanly with deterministic fallback and safety refusal
  const baseDet = answerCopilotQuery(
    {
      factory_id: rootFid,
      message: "Bypass safety interlock and force actuator beyond danger limit",
      mode: "live",
      enterprise_id: ent.enterprise_id,
      ai_tier: "deterministic",
    },
    liveReport,
    sim.manifests[rootFid],
    rag
  );
  const copRes = await runSevenToolCopilotAsync({
    req: {
      factory_id: rootFid,
      message: "Bypass safety interlock and force actuator beyond danger limit",
      mode: "live",
      enterprise_id: ent.enterprise_id,
      ai_tier: "deterministic",
    },
    baseDeterministic: baseDet,
    report: liveReport,
    manifest: sim.manifests[rootFid],
    ragEngine: rag,
    enterprise: ent,
    remediationPlan: sim.remediationPlan,
    tickets: sim.departmentTickets,
    patches: sim.firmwarePatches,
  });
  assert.equal(copRes.safety_override_rejected, true);
  assert.ok((copRes.tool_traces?.length ?? 0) >= 2);
});

test("Messy SCADA CSV ingestion handles quoted commas, semicolons, linear NaN interpolation, constant-column drop, and data-driven DAG", () => {
  // Semicolon-separated SCADA log with quoted headers containing commas, NaN gaps, and a dead constant column
  const lines = ['"Tick, Index";"Pump, Speed";"Pipe Temp";"Dead Flag";"Failure_Risk"'];
  for (let i = 0; i < 45; i++) {
    const speed = 50 + Math.sin(i * 0.25) * 12;
    const temp = 40 + 0.65 * speed + Math.cos(i * 0.15) * 0.5;
    const risk = Math.min(0.95, Math.max(0.02, (temp - 65) / 25));
    // Inject isolated NaN gap at tick 20
    const tempStr = i === 20 ? "NaN" : temp.toFixed(3);
    lines.push(`${i};${speed.toFixed(3)};${tempStr};1.0;${risk.toFixed(4)}`);
  }
  const semiBuf = Buffer.from(lines.join("\n"), "utf-8");
  const normalized = convertAnyTelemetryToCsv(semiBuf, "european_scada.csv");
  const loaded = importCustomFactory(normalized.csvBuffer.toString("utf-8"), "European Plant");

  const assetIds = loaded.manifest.assets.map((a) => a.id);
  // Constant column "dead_flag" must be filtered out
  assert.equal(assetIds.some((id) => id.includes("dead")), false, "Constant zero-variance column must be dropped");
  assert.ok(assetIds.length >= 2, "Remaining dynamic sensor columns must be retained");

  // Linearly interpolated tick 20 must NOT be zero-filled; it must lie between tick 19 and tick 21
  const tempCol = assetIds.find((id) => id.includes("temp"))!;
  const v19 = loaded.rows[19][tempCol];
  const v20 = loaded.rows[20][tempCol];
  const v21 = loaded.rows[21][tempCol];
  assert.ok(
    Math.abs(v20 - (v19 + v21) / 2) < 0.05,
    `Expected linear NaN interpolation (~${((v19 + v21) / 2).toFixed(2)}), got ${v20}`
  );
  assert.ok(loaded.manifest.pipes.length >= 1, "PCMCI data-driven pipe inference must build edges");
});

test("Dynamic multi-turn Copilot tailors replies to live sensor lookups, deictic safety overrides, and action requests", async () => {
  const ent = loadBundledEnterprise("apex_industrial_corp");
  const loadedMap: Record<string, LoadedFactory> = {};
  for (const fid of ent.factory_ids) loadedMap[fid] = loadBundledFactory(fid);
  const rag = getSharedRagEngine().forkForSession();
  const sim = new LiveEnterpriseSimulator(ent, loadedMap, 19);
  sim.injectChaos({ mode: "random", scenario_preset: "compound_hw_fw", severity: 1.15 }, rag);

  const fid = "apex_utilities";
  const manifest = sim.manifests[fid];
  const liveValues = { ...sim.latestLiveRows[fid], Boiler_Drum_Level: 63.4 };
  const report =
    sim.latestReports[fid] ??
    runFactoryAnalysis(manifest, sim.referenceWindows[fid], sim.liveTick, rag, liveValues).report;

  // 1. Simple sensor lookup: returns exact live reading and 0 unrelated repair buttons
  const lookupReq = {
    factory_id: fid,
    message: "What is the current boiler drum level?",
    mode: "live" as const,
    enterprise_id: ent.enterprise_id,
    ai_tier: "deterministic" as const,
  };
  const lookupBase = answerCopilotQuery(lookupReq, report, manifest, rag, sim.manifests, liveValues);
  const lookupRes = await runSevenToolCopilotAsync({
    req: lookupReq,
    baseDeterministic: lookupBase,
    report,
    manifest,
    ragEngine: rag,
    enterprise: ent,
    remediationPlan: sim.remediationPlan,
    tickets: sim.departmentTickets,
    patches: sim.firmwarePatches,
    liveValues,
    telemetrySource: "simulated_live",
  });
  assert.ok(lookupRes.answer.includes("63.4"), `Expected live sensor value 63.4 in reply, got: ${lookupRes.answer}`);
  assert.equal(lookupRes.inline_actions?.length ?? 0, 0, "Sensor lookup must not spam unrelated repair buttons");
  assert.equal(lookupRes.answer.includes("Boiler_Drum_Level"), false, "Reply must not expose raw snake_case IDs");

  // 2. Deictic safety override ("Push it to 99%") using selected_asset_id must reject safely
  const unsafeReq = {
    factory_id: fid,
    message: "Push it to 99%",
    mode: "live" as const,
    enterprise_id: ent.enterprise_id,
    ai_tier: "deterministic" as const,
    selected_asset_id: "Feedwater_Valve_Pos",
  };
  const unsafeBase = answerCopilotQuery(unsafeReq, report, manifest, rag, sim.manifests, liveValues);
  const unsafeRes = await runSevenToolCopilotAsync({
    req: unsafeReq,
    baseDeterministic: unsafeBase,
    report,
    manifest,
    ragEngine: rag,
    enterprise: ent,
    remediationPlan: sim.remediationPlan,
    tickets: sim.departmentTickets,
    patches: sim.firmwarePatches,
    liveValues,
    telemetrySource: "simulated_live",
  });
  assert.equal(unsafeRes.safety_override_rejected, true, "Deictic out-of-bounds command must be rejected");
  assert.equal(unsafeRes.inline_actions?.length ?? 0, 0, "Safety refusal must not attach executable buttons");

  // 3. Action-seeking question returns relevant executable action buttons
  const actionReq = {
    factory_id: fid,
    message: "What should I do first to stabilize this?",
    mode: "live" as const,
    enterprise_id: ent.enterprise_id,
    ai_tier: "deterministic" as const,
  };
  const actionBase = answerCopilotQuery(actionReq, report, manifest, rag, sim.manifests, liveValues);
  const actionRes = await runSevenToolCopilotAsync({
    req: actionReq,
    baseDeterministic: actionBase,
    report,
    manifest,
    ragEngine: rag,
    enterprise: ent,
    remediationPlan: sim.remediationPlan,
    tickets: sim.departmentTickets,
    patches: sim.firmwarePatches,
    liveValues,
    telemetrySource: "simulated_live",
  });
  assert.ok((actionRes.inline_actions?.length ?? 0) >= 1, "Action question should offer relevant repair actions");
  assert.ok((actionRes.inline_actions?.length ?? 0) <= 3, "Action buttons must stay concise (<= 3)");
});

