import { describe, expect, it } from "vitest";
import type { EnterpriseManifest, FactoryManifest, ScmSnapshot } from "../api/types";
import {
  evaluateEnterpriseSnapshots,
  evaluateSafetyViolations,
  evaluateScmSnapshot,
} from "./scmEvaluator";

const sampleSnapshot: ScmSnapshot = {
  topo_order: [
    "Inlet_PID_Setpoint",
    "Inlet_Flow_Rate",
    "Exhaust_Temp_Gauge",
    "failure_risk",
  ],
  factual_values: {
    Inlet_PID_Setpoint: 72.0,
    Inlet_Flow_Rate: 14.0,
    Exhaust_Temp_Gauge: 210.0,
    failure_risk: 0.96,
  },
  mechanisms: {
    Inlet_PID_Setpoint: { gamma: 1.0, is_logit: false, weights: {} },
    Inlet_Flow_Rate: {
      gamma: 1.0,
      is_logit: false,
      weights: { Inlet_PID_Setpoint: -0.5 },
    },
    Exhaust_Temp_Gauge: {
      gamma: 1.0,
      is_logit: false,
      weights: { Inlet_Flow_Rate: -1.5 },
    },
    failure_risk: {
      gamma: 1.0,
      is_logit: true,
      weights: { Inlet_Flow_Rate: -0.6 },
    },
  },
};

const sampleManifest: FactoryManifest = {
  factory_id: "multistage_line",
  factory_name: "Test Line",
  description: "",
  target_metric: "failure_risk",
  yield_metric: null,
  sampling_interval_sec: 1.0,
  pipes: [],
  sop_docs: [],
  is_auto_inferred: false,
  assets: [
    {
      id: "Inlet_PID_Setpoint",
      label: "Inlet PID",
      csv_column: "Inlet_PID_Setpoint",
      asset_type: "plc_controller",
      domain_type: "SOFTWARE_PLC_CONTROL",
      stage: "start",
      unit: "%",
      bounds: { min: 20, max: 80, danger_above: 72, danger_below: null },
      nominal_value: 50,
      position_3d: [0, 0, 0],
    },
    {
      id: "Inlet_Flow_Rate",
      label: "Inlet Flow",
      csv_column: "Inlet_Flow_Rate",
      asset_type: "pipe_flow",
      domain_type: "OBSERVABLE_ONLY",
      stage: "start",
      unit: "L/min",
      bounds: { min: 10, max: 35, danger_above: null, danger_below: 16 },
      nominal_value: 25,
      position_3d: [1, 0, 0],
    },
    {
      id: "Exhaust_Temp_Gauge",
      label: "Exhaust Gauge",
      csv_column: "Exhaust_Temp_Gauge",
      asset_type: "gauge",
      domain_type: "OBSERVABLE_ONLY",
      stage: "end",
      unit: "C",
      bounds: { min: 120, max: 240, danger_above: 195, danger_below: null },
      nominal_value: 140,
      position_3d: [2, 0, 0],
    },
    {
      id: "failure_risk",
      label: "Failure Risk",
      csv_column: "failure_risk",
      asset_type: "risk_monitor",
      domain_type: "TARGET_METRIC",
      stage: "output",
      unit: "prob",
      bounds: { min: 0, max: 1, danger_above: 0.2, danger_below: null },
      nominal_value: 0.02,
      position_3d: [3, 0, 0],
    },
  ],
};

describe("evaluateScmSnapshot", () => {
  it("preserves factual values when no interventions are provided", () => {
    const out = evaluateScmSnapshot(sampleSnapshot, {});
    expect(out.Inlet_PID_Setpoint).toBeCloseTo(72.0, 6);
    expect(out.Inlet_Flow_Rate).toBeCloseTo(14.0, 6);
    expect(out.failure_risk).toBeCloseTo(0.96, 6);
  });

  it("propagates upstream interventions through linear and logit mechanisms", () => {
    const out = evaluateScmSnapshot(sampleSnapshot, { Inlet_PID_Setpoint: 50.0 });
    // delta(Inlet_PID_Setpoint) = -22 -> delta(Inlet_Flow_Rate) = +11 -> cf = 25.0
    expect(out.Inlet_Flow_Rate).toBeCloseTo(25.0, 6);
    // logit(0.96) + (-0.6 * 11) = 3.1780538 - 6.6 = -3.421946 -> sigmoid = 0.0316166
    const expectedLogit = Math.log(0.96 / 0.04) - 6.6;
    const expectedRisk = 1 / (1 + Math.exp(-expectedLogit));
    expect(Math.abs(out.failure_risk - expectedRisk)).toBeLessThan(1e-6);
  });

  it("produces zero relief on failure_risk when intervening on downstream leaf trap", () => {
    const out = evaluateScmSnapshot(sampleSnapshot, { Exhaust_Temp_Gauge: 140.0 });
    expect(out.Exhaust_Temp_Gauge).toBe(140.0);
    expect(out.failure_risk).toBeCloseTo(sampleSnapshot.factual_values.failure_risk, 6);
  });

  it("runs 100 counterfactual evaluations comfortably under 5 ms", () => {
    const t0 = performance.now();
    for (let i = 0; i < 100; i++) {
      evaluateScmSnapshot(sampleSnapshot, { Inlet_PID_Setpoint: 45 + (i % 20) });
    }
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeLessThan(5);
  });
});

describe("evaluateSafetyViolations", () => {
  it("detects high and low limit breaches using clean human labels", () => {
    const violations = evaluateSafetyViolations(
      {
        Inlet_PID_Setpoint: 75.0,
        Inlet_Flow_Rate: 12.0,
        Exhaust_Temp_Gauge: 150.0,
        failure_risk: 0.1,
      },
      sampleManifest
    );
    expect(violations).toHaveLength(2);
    expect(violations[0]).toContain("Inlet PID");
    expect(violations[0]).toContain("above high limit");
    expect(violations[0]).not.toContain("danger_above");
    expect(violations[1]).toContain("Inlet Flow");
    expect(violations[1]).toContain("below low limit");
    expect(violations[1]).not.toContain("danger_below");
  });
});

describe("evaluateEnterpriseSnapshots", () => {
  it("propagates root-node exogenous offsets across connected factories", () => {
    const upSnap: ScmSnapshot = {
      topo_order: ["Src_Out", "failure_risk"],
      factual_values: { Src_Out: 100.0, failure_risk: 0.8 },
      mechanisms: {
        Src_Out: { gamma: 1.0, is_logit: false, weights: {} },
        failure_risk: { gamma: 1.0, is_logit: true, weights: { Src_Out: -0.2 } },
      },
    };
    const downMan: FactoryManifest = {
      ...sampleManifest,
      factory_id: "downstream_plant",
    };
    const upMan: FactoryManifest = {
      factory_id: "upstream_plant",
      factory_name: "Upstream",
      description: "",
      target_metric: "failure_risk",
      yield_metric: null,
      sampling_interval_sec: 1.0,
      pipes: [],
      sop_docs: [],
      is_auto_inferred: false,
      assets: [
        {
          id: "Src_Out",
          label: "Source Output",
          csv_column: "Src_Out",
          asset_type: "pipe_flow",
          domain_type: "SOFTWARE_PLC_CONTROL",
          stage: "start",
          unit: "C",
          bounds: { min: 50, max: 150, danger_above: 140, danger_below: null },
          nominal_value: 110,
          position_3d: [0, 0, 0],
        },
        sampleManifest.assets[3],
      ],
    };
    const ent: EnterpriseManifest = {
      enterprise_id: "ent_test",
      enterprise_name: "Test Corp",
      industry: "Demo",
      description: "",
      factory_ids: ["upstream_plant", "downstream_plant"],
      factory_roles: {},
      tick_offsets: {},
      topo_order: ["upstream_plant", "downstream_plant"],
      inter_system_links: [
        {
          link_id: "l_1",
          label: "Feed Link",
          source_factory_id: "upstream_plant",
          source_asset_id: "Src_Out",
          target_factory_id: "downstream_plant",
          target_asset_id: "Inlet_PID_Setpoint",
          coupling_type: "thermal",
          gain: -0.5,
          lag_ticks: 1,
        },
      ],
    };

    const res = evaluateEnterpriseSnapshots(
      ent,
      { upstream_plant: upSnap, downstream_plant: sampleSnapshot },
      { upstream_plant: upMan, downstream_plant: downMan },
      { upstream_plant: { Src_Out: 110.0 } }
    );
    expect(res.linkDeltas.l_1).toBeCloseTo(-5.0, 4);
    expect(res.predictedStates.downstream_plant.Inlet_PID_Setpoint).toBeCloseTo(67.0, 4);
    expect(res.predictedStates.downstream_plant.Inlet_Flow_Rate).toBeCloseTo(16.5, 4);
  });
});
