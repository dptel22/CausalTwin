import { describe, expect, it } from "vitest";
import {
  appendDiagnosticPoint,
  clampToSafeBand,
  computeSafeBand,
  normalizeSignalPct,
  seedDiagnosticTimeline,
  type DiagnosticTimelinePoint,
} from "./analyticsHelpers";
import type { AssetSpec } from "../api/types";

const sampleActuator: AssetSpec = {
  id: "Inlet_PID_Setpoint",
  label: "Inlet Mixing PID",
  csv_column: "Inlet_PID_Setpoint",
  asset_type: "valve",
  domain_type: "SOFTWARE_PLC_CONTROL",
  stage: "Inlet",
  unit: "%",
  nominal_value: 50,
  bounds: {
    min: 0,
    max: 100,
    danger_below: 10,
    danger_above: 85,
  },
  position_3d: [0, 0, 0],
};

const sampleSymptom: AssetSpec = {
  id: "Exhaust_Temp_Gauge",
  label: "Exhaust Gauge",
  csv_column: "Exhaust_Temp_Gauge",
  asset_type: "sensor",
  domain_type: "SYMPTOM_TRAP",
  stage: "Exhaust",
  unit: "°C",
  nominal_value: 170,
  bounds: {
    min: 100,
    max: 260,
    danger_below: null,
    danger_above: 215,
  },
  position_3d: [4, 0, 0],
};

describe("analyticsHelpers safe-band & diagnostic timeline logic", () => {
  it("enforces exact 2% inward buffer from danger_below and danger_above", () => {
    const band = computeSafeBand(sampleActuator.bounds, sampleActuator.nominal_value);
    expect(band.safeMin).toBe(12);
    expect(band.safeMax).toBe(83);
    expect(band.safeStartPct).toBe(12);
    expect(band.safeWidthPct).toBe(71);
    expect(band.nominalPct).toBe(50);

    expect(band.isWithinSafeBand(50)).toBe(true);
    expect(band.isWithinSafeBand(12)).toBe(true);
    expect(band.isWithinSafeBand(83)).toBe(true);
    expect(band.isWithinSafeBand(11.5)).toBe(false);
    expect(band.isWithinSafeBand(84)).toBe(false);

    expect(band.isOverDangerLimit(85)).toBe(true);
    expect(band.isOverDangerLimit(10)).toBe(true);
    expect(band.isOverDangerLimit(84.5)).toBe(false);
  });

  it("clamps candidate setpoints safely inside the 2% buffer", () => {
    expect(clampToSafeBand(95, sampleActuator.bounds, 50)).toBe(83);
    expect(clampToSafeBand(4, sampleActuator.bounds, 50)).toBe(12);
    expect(clampToSafeBand(55.25, sampleActuator.bounds, 50)).toBe(55.25);
  });

  it("normalizes raw signals cleanly into [0, 100]", () => {
    expect(normalizeSignalPct(180, sampleSymptom)).toBe(50);
    expect(normalizeSignalPct(100, sampleSymptom)).toBe(0);
    expect(normalizeSignalPct(300, sampleSymptom)).toBe(100);
    expect(normalizeSignalPct(50, null)).toBe(0);
  });

  it("seeds deterministic bounded points with Fault Onset marker when faulted", () => {
    const pts = seedDiagnosticTimeline({
      currentTick: 120,
      riskPct: 92,
      rootAsset: sampleActuator,
      symptomAsset: sampleSymptom,
      rootVal: 86,
      symptomVal: 228,
      points: 12,
    });

    expect(pts).toHaveLength(12);
    expect(pts[pts.length - 1].label).toBe("Now");
    expect(pts[pts.length - 1].tick).toBe(120);
    expect(pts.some((p) => p.eventTag === "Fault Onset")).toBe(true);
    expect(pts[pts.length - 1].riskPct).toBeGreaterThan(pts[0].riskPct);
  });

  it("deduplicates identical ticks without event tags and caps at 60-tick ring buffer", () => {
    let history: DiagnosticTimelinePoint[] = [];
    for (let i = 0; i < 75; i++) {
      history = appendDiagnosticPoint(
        history,
        {
          tick: i,
          label: `T${i}`,
          riskPct: 10 + (i % 5),
          rootCauseSignal: 50,
          symptomSignal: 40,
          rootCauseRaw: 50,
          symptomRaw: 164,
        },
        60
      );
    }
    expect(history).toHaveLength(60);
    expect(history[0].tick).toBe(15);
    expect(history[59].tick).toBe(74);

    const deduped = appendDiagnosticPoint(history, { ...history[59] }, 60);
    expect(deduped).toBe(history);

    const tagged = appendDiagnosticPoint(
      history,
      { ...history[59], riskPct: 5, eventTag: "Safe Setpoint" },
      60
    );
    expect(tagged).toHaveLength(60);
    expect(tagged[59].eventTag).toBe("Safe Setpoint");
    expect(tagged[59].riskPct).toBe(5);
  });
});
