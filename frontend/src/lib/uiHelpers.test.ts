import { describe, expect, it } from "vitest";
import type { FactoryAnalysisReport, FactoryManifest } from "../api/types";
import { appendDiagnosticPoint, type DiagnosticTimelinePoint } from "./analyticsHelpers";
import {
  humanizeAssetName,
  humanizeEngineeringCopy,
  humanizeFactoryName,
  humanizeFixSummary,
  humanizeIncidentSummary,
  humanizeLotoAssetList,
} from "./humanLabels";
import { disposeThreeScene } from "./threeDispose";
import { clampWorkspaceSizes, WORKSPACE_LIMITS } from "./useWorkspaceResize";
import {
  auditByzantineSensorSpoof,
  buildThreeAgentWarRoomDebate,
  computeParetoFrontierAndEconomics,
  verifySymbolicPlcPatch,
} from "./v6AutonomousCore";

describe("threeDispose & humanLabels unit verification", () => {
  it("disposes Mesh, InstancedMesh, LineSegments/GridHelper, textures, envTarget, controls, and renderer once without double-dispose", () => {
    const counts = {
      sharedGeo: 0,
      lineGeo: 0,
      instGeo: 0,
      sharedMat: 0,
      lineMat: 0,
      instMat: 0,
      mapTex: 0,
      envTex: 0,
      instMesh: 0,
      envTarget: 0,
      controls: 0,
      renderLists: 0,
      renderer: 0,
      sceneClear: 0,
    };

    const sharedGeo = { dispose: () => { counts.sharedGeo += 1; } };
    const lineGeo = { dispose: () => { counts.lineGeo += 1; } };
    const instGeo = { dispose: () => { counts.instGeo += 1; } };
    const mapTex = { isTexture: true, dispose: () => { counts.mapTex += 1; } };
    const envTex = { isTexture: true, dispose: () => { counts.envTex += 1; } };

    const sharedMat = {
      map: mapTex,
      dispose: () => { counts.sharedMat += 1; },
    };
    const lineMat = { dispose: () => { counts.lineMat += 1; } };
    const instMat = { dispose: () => { counts.instMat += 1; } };

    const objects = [
      { geometry: sharedGeo, material: sharedMat },
      { geometry: sharedGeo, material: [sharedMat, lineMat] },
      { geometry: lineGeo, material: lineMat },
      {
        geometry: instGeo,
        material: instMat,
        isInstancedMesh: true,
        dispose: () => { counts.instMesh += 1; },
      },
    ];

    const scene = {
      environment: envTex,
      background: null,
      traverse: (cb: (obj: (typeof objects)[number]) => void) => {
        for (const obj of objects) cb(obj);
      },
      clear: () => { counts.sceneClear += 1; },
    };

    const envTarget = {
      texture: envTex,
      dispose: () => { counts.envTarget += 1; },
    };

    const controls = { dispose: () => { counts.controls += 1; } };
    const renderer = {
      renderLists: { dispose: () => { counts.renderLists += 1; } },
      dispose: () => { counts.renderer += 1; },
    };

    const stats = disposeThreeScene({ scene, renderer, envTarget, controls });

    expect(counts.sharedGeo).toBe(1);
    expect(counts.lineGeo).toBe(1);
    expect(counts.instGeo).toBe(1);
    expect(counts.sharedMat).toBe(1);
    expect(counts.lineMat).toBe(1);
    expect(counts.instMat).toBe(1);
    expect(counts.mapTex).toBe(1);
    expect(counts.envTex).toBe(1);
    expect(counts.instMesh).toBe(1);
    expect(counts.envTarget).toBe(1);
    expect(counts.controls).toBe(1);
    expect(counts.renderLists).toBe(1);
    expect(counts.renderer).toBe(1);
    expect(counts.sceneClear).toBe(1);
    expect(scene.environment).toBeNull();
    expect(stats).toEqual({
      geometries: 3,
      materials: 3,
      textures: 2,
      instancedMeshes: 1,
      renderTargets: 1,
    });
  });

  it("translates raw IDs and academic jargon into plain industrial engineering language", () => {
    expect(humanizeFactoryName("apex_chemical")).toBe("Chemical Processing");
    expect(humanizeFactoryName("skab_water_loop")).toBe("Cooling & Water Loop");
    expect(humanizeAssetName("Reactor_Feed_Temp")).toBe("Reactor Feed Temp");

    const cleaned = humanizeEngineeringCopy(
      "DT-CBF certified SLSQP recourse for apex_chemical using causal_tcn_onnx (SHS shock)"
    );
    expect(cleaned).not.toContain("DT-CBF");
    expect(cleaned).not.toContain("SLSQP");
    expect(cleaned).not.toContain("apex_chemical");
    expect(cleaned).toContain("Chemical Processing");

    const lotoItems = humanizeLotoAssetList({
      apex_robotics_cell: ["Joint3_Motor_Torque"],
    });
    expect(lotoItems).toHaveLength(1);
    expect(lotoItems[0]).toContain("6-Axis Robotics Cell");
    expect(lotoItems[0]).toContain("Joint3 Motor Torque");

    const fixMsg = humanizeFixSummary("Applied DT-CBF SLSQP fix on apex_utilities.");
    expect(fixMsg).toContain("Power & Steam Utilities");
    expect(fixMsg).not.toContain("DT-CBF");

    const incSummary = humanizeIncidentSummary({
      incident_id: "INC-101",
      status: "DIAGNOSED",
      detected_at_tick: 12,
      triggered_by: "causal_tcn_onnx",
      baseline_risk: 0.72,
      overall_risk: 0.72,
      diagnosed_root_factory_id: "apex_chemical",
      diagnosed_root_asset_id: "Reactor_Feed_Temp",
      diagnosed_root_label: "Reactor Feed Temperature",
      foil_asset_label: "Reactor Core Temperature",
      foil_relief_pct: 4,
      causal_relief_pct: 68,
      detection_latency_ticks: 1,
      chaos_ground_truth_hit: true,
      chaos_expected_factory_id: "apex_chemical",
      chaos_expected_asset_ids: ["Reactor_Feed_Temp"],
      summary: "test",
      citations: [],
      timestamp: "2026-12-03T00:00:00Z",
    });
    expect(incSummary.headline).toContain("Reactor Feed Temperature");
    expect(incSummary.headline).toContain("Chemical Processing");
    expect(incSummary.explanation).not.toContain("apex_chemical");
  });
});

describe("v6.1 workspace resilience, timeline monotonicity & honest safety checks", () => {
  it("updates same-tick diagnostic points in-place without duplicating X-axis tick numbers", () => {
    const initial: DiagnosticTimelinePoint[] = [
      {
        tick: 74,
        label: "#74",
        riskPct: 12.0,
        rootCauseSignal: 40.0,
        symptomSignal: 35.0,
        rootCauseRaw: 50,
        symptomRaw: 22,
      },
      {
        tick: 75,
        label: "#75",
        riskPct: 18.0,
        rootCauseSignal: 48.0,
        symptomSignal: 42.0,
        rootCauseRaw: 54,
        symptomRaw: 25,
        eventTag: "Fault Onset",
      },
    ];

    // Large slider change on the exact same tick must replace tail in-place and keep eventTag
    const afterDrag = appendDiagnosticPoint(initial, {
      tick: 75,
      label: "#75",
      riskPct: 5.5,
      rootCauseSignal: 32.0,
      symptomSignal: 30.0,
      rootCauseRaw: 45,
      symptomRaw: 20,
    });
    expect(afterDrag).toHaveLength(2);
    expect(afterDrag[1].tick).toBe(75);
    expect(afterDrag[1].riskPct).toBe(5.5);
    expect(afterDrag[1].eventTag).toBe("Fault Onset");

    // Next tick appends normally
    const afterNextTick = appendDiagnosticPoint(afterDrag, {
      tick: 76,
      label: "#76",
      riskPct: 5.0,
      rootCauseSignal: 31.5,
      symptomSignal: 29.8,
      rootCauseRaw: 44.8,
      symptomRaw: 19.9,
    });
    expect(afterNextTick).toHaveLength(3);
    expect(afterNextTick.map((p) => p.tick)).toEqual([74, 75, 76]);
  });

  it("enforces panel min/max bounds and protects 360px center canvas on 1024px viewports", () => {
    // Below minimums -> clamp up
    const tooSmall = clampWorkspaceSizes(
      { sidebarWidth: 80, dockWidth: 100, trayHeight: 40 },
      1440,
      900
    );
    expect(tooSmall.sidebarWidth).toBe(WORKSPACE_LIMITS.sidebar.min);
    expect(tooSmall.dockWidth).toBe(WORKSPACE_LIMITS.dock.min);
    expect(tooSmall.trayHeight).toBe(WORKSPACE_LIMITS.tray.min);

    // Narrow 1024px viewport with both sides maxed -> center canvas must retain >= 360px
    const narrow = clampWorkspaceSizes(
      { sidebarWidth: 420, dockWidth: 520, trayHeight: 500 },
      1024,
      800,
      "sidebar"
    );
    expect(1024 - narrow.sidebarWidth - narrow.dockWidth).toBeGreaterThanOrEqual(
      WORKSPACE_LIMITS.minCenterWidth
    );
    expect(narrow.trayHeight).toBeLessThanOrEqual(WORKSPACE_LIMITS.tray.max);
  });

  it("reports honest nominal status and checks real outgoing edges in Safety & PLC Check", () => {
    const manifest: FactoryManifest = {
      factory_id: "apex_utilities",
      factory_name: "Power & Steam Utilities",
      description: "Test unit",
      target_metric: "failure_risk",
      yield_metric: null,
      sampling_interval_sec: 1,
      is_auto_inferred: false,
      sop_docs: [],
      assets: [
        {
          id: "Turbine_Governor_Valve",
          label: "Turbine Governor Valve",
          stage: "Generation",
          asset_type: "valve",
          domain_type: "SOFTWARE_PLC_CONTROL",
          csv_column: "Turbine_Governor_Valve",
          position_3d: [0, 0, 0],
          unit: "%",
          nominal_value: 62,
          bounds: { min: 20, max: 100, danger_above: 95, danger_below: 25 },
        },
        {
          id: "Steam_Header_Pressure",
          label: "Steam Header Pressure",
          stage: "Distribution",
          asset_type: "sensor",
          domain_type: "SYMPTOM_TRAP",
          csv_column: "Steam_Header_Pressure",
          position_3d: [2, 0, 0],
          unit: "bar",
          nominal_value: 14,
          bounds: { min: 5, max: 25, danger_above: 22, danger_below: 7 },
        },
      ],
      pipes: [["Turbine_Governor_Valve", "Steam_Header_Pressure"]],
    };

    const nominalReport = {
      factory_id: "apex_utilities",
      tick_index: 10,
      factual_failure_risk: 0.01,
      factual_yield: null,
      causal_graph: [{ source: "Turbine_Governor_Valve", target: "Steam_Header_Pressure", weight: 0.7, lag: 1, p_value: 0.001 }],
      root_causes: [],
      correlation_foil: {
        top_correlated_asset: "Turbine_Governor_Valve",
        top_correlated_label: "Turbine Governor Valve",
        pearson_correlation: 0.88,
        naive_intervention_value: 55,
        counterfactual_risk_if_intervened: 0.01,
        causal_relief_delta: 0.0,
        explanation: "test",
      },
      dispatch_actions: [],
      joint_predicted_risk: 0.01,
      joint_predicted_yield: null,
      joint_risk_reduction: 0,
      scm_snapshot: {
        factual_values: { Turbine_Governor_Valve: 62, Steam_Header_Pressure: 14 },
        target_metric: "failure_risk",
        yield_metric: null,
        topo_order: ["Turbine_Governor_Valve", "Steam_Header_Pressure"],
        mechanisms: {},
      },
      node_latencies_ms: {},
      total_latency_ms: 5,
      executive_summary: "Nominal",
    } as unknown as FactoryAnalysisReport;

    const pareto = computeParetoFrontierAndEconomics(
      manifest,
      nominalReport,
      { Turbine_Governor_Valve: 62, Steam_Header_Pressure: 14 },
      []
    );
    const plc = verifySymbolicPlcPatch(null, "apex_utilities");
    const spoof = auditByzantineSensorSpoof(manifest, {}, nominalReport.causal_graph, []);
    const checks = buildThreeAgentWarRoomDebate(manifest, nominalReport, pareto, plc, spoof);

    expect(checks).toHaveLength(3);
    expect(checks[0].verdict).toBe("FORMALLY_VERIFIED");
    expect(checks[0].mathematical_proof).not.toContain("downstream sink");
    expect(checks[0].claim).toContain("normal operating limits");
    expect(checks[1].recommended_action).toContain("Hold current setpoints");
  });
});

