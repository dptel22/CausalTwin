import { describe, expect, it } from "vitest";
import type { CausalEdge, FactoryManifest } from "../api/types";
import { computePidLayout, getIsaGlyphKind, resolveDefaultFaultTick } from "./dagLayout";

const manifest: FactoryManifest = {
  factory_id: "multistage_line",
  factory_name: "Line",
  description: "",
  target_metric: "failure_risk",
  yield_metric: "Production_Yield",
  sampling_interval_sec: 1.0,
  sop_docs: [],
  is_auto_inferred: false,
  pipes: [
    ["Inlet_PID_Setpoint", "Inlet_Flow_Rate"],
    ["Inlet_Flow_Rate", "failure_risk"],
  ],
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
      id: "Pump_Bearing",
      label: "Pump",
      csv_column: "Pump_Bearing",
      asset_type: "pump",
      domain_type: "HARDWARE_MAINTENANCE",
      stage: "middle",
      unit: "mm/s",
      bounds: { min: 0.05, max: 2.5, danger_above: 1.2, danger_below: null },
      nominal_value: 0.2,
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
    {
      id: "Production_Yield",
      label: "Yield",
      csv_column: "Production_Yield",
      asset_type: "yield_meter",
      domain_type: "OBSERVABLE_ONLY",
      stage: "output",
      unit: "%",
      bounds: { min: 0, max: 100, danger_above: null, danger_below: 85 },
      nominal_value: 96,
      position_3d: [4, 0, 0],
    },
  ],
};

describe("computePidLayout", () => {
  it("computes deterministic left-to-right coordinates for all assets including disconnected ones", () => {
    const edges: CausalEdge[] = [
      {
        source: "Inlet_PID_Setpoint",
        target: "Inlet_Flow_Rate",
        weight: 0.8,
        lag: 1,
        p_value: 0.001,
        status: "VERIFIED_CAUSAL",
        plain_explanation: "PID drives flow",
      },
      {
        source: "Inlet_Flow_Rate",
        target: "failure_risk",
        weight: 0.7,
        lag: 2,
        p_value: 0.002,
        status: "AMBIGUOUS_MEC",
        plain_explanation: "Flow affects risk",
      },
    ];

    const layoutA = computePidLayout(manifest, edges);
    const layoutB = computePidLayout(manifest, edges);

    expect(layoutA.nodes).toHaveLength(manifest.assets.length);
    expect(layoutA.nodes).toEqual(layoutB.nodes);

    const byId = Object.fromEntries(layoutA.nodes.map((n) => [n.id, n]));
    expect(byId.Inlet_PID_Setpoint.x).toBeLessThan(byId.Inlet_Flow_Rate.x);
    expect(byId.Inlet_Flow_Rate.x).toBeLessThan(byId.failure_risk.x);
    expect(Number.isFinite(byId.Pump_Bearing.x)).toBe(true);
    expect(Number.isFinite(byId.Pump_Bearing.y)).toBe(true);
    expect(layoutA.edges.length).toBeGreaterThanOrEqual(2);
  });
});

describe("getIsaGlyphKind", () => {
  it("maps all bundled manifest asset_type values to ISA glyph categories", () => {
    expect(getIsaGlyphKind("plc_controller")).toBe("controller");
    expect(getIsaGlyphKind("feed_drive")).toBe("controller");
    expect(getIsaGlyphKind("pipe_flow")).toBe("valve");
    expect(getIsaGlyphKind("valve")).toBe("valve");
    expect(getIsaGlyphKind("pump")).toBe("pump");
    expect(getIsaGlyphKind("manifold")).toBe("vessel");
    expect(getIsaGlyphKind("reactor")).toBe("vessel");
    expect(getIsaGlyphKind("gauge")).toBe("gauge");
    expect(getIsaGlyphKind("risk_monitor")).toBe("kpi");
    expect(getIsaGlyphKind("yield_meter")).toBe("kpi");
    expect(getIsaGlyphKind("unknown_custom")).toBe("gauge");
  });
});

describe("resolveDefaultFaultTick", () => {
  it("returns exact fault ticks for bundled datasets and bounded 75% tick for custom ones", () => {
    expect(resolveDefaultFaultTick("multistage_line", 400)).toBe(350);
    expect(resolveDefaultFaultTick("skab_water_loop", 1147)).toBe(650);
    expect(resolveDefaultFaultTick("custom_plant", 100)).toBe(75);
    expect(resolveDefaultFaultTick("tiny", 10)).toBe(7);
  });
});
