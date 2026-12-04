import test from "node:test";
import assert from "node:assert/strict";
import {
  appendDiagnosticPoint,
  clampToSafeBand,
  computeSafeBand,
  normalizeSignalPct,
  seedDiagnosticTimeline,
  type DiagnosticTimelinePoint,
} from "../frontend/src/lib/analyticsHelpers";
import type { AssetSpec } from "../frontend/src/api/types";

const sampleActuator: AssetSpec = {
  id: "Inlet_PID_Setpoint",
  label: "Inlet Mixing PID",
  csv_column: "Inlet_PID_Setpoint",
  asset_type: "valve",
  domain_type: "SOFTWARE_PLC_CONTROL",
  stage: "Inlet",
  unit: "%",
  nominal_value: 50,
  bounds: { min: 0, max: 100, danger_below: 10, danger_above: 85 },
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
  bounds: { min: 100, max: 260, danger_below: null, danger_above: 215 },
  position_3d: [4, 0, 0],
};

test("node:test computeSafeBand & clampToSafeBand preserve 2% safety buffer", () => {
  const band = computeSafeBand(sampleActuator.bounds, sampleActuator.nominal_value);
  assert.equal(band.safeMin, 12);
  assert.equal(band.safeMax, 83);
  assert.equal(clampToSafeBand(95, sampleActuator.bounds, 50), 83);
  assert.equal(clampToSafeBand(4, sampleActuator.bounds, 50), 12);
  assert.equal(normalizeSignalPct(180, sampleSymptom), 50);
});

test("node:test diagnostic timeline seeding and 60-tick ring buffer", () => {
  const seeded = seedDiagnosticTimeline({
    currentTick: 120,
    riskPct: 92,
    rootAsset: sampleActuator,
    symptomAsset: sampleSymptom,
    rootVal: 86,
    symptomVal: 228,
    points: 12,
  });
  assert.equal(seeded.length, 12);
  assert.ok(seeded.some((p) => p.eventTag === "Fault Onset"));

  let buf: DiagnosticTimelinePoint[] = [];
  for (let i = 0; i < 65; i++) {
    buf = appendDiagnosticPoint(
      buf,
      {
        tick: i,
        label: `T${i}`,
        riskPct: 12,
        rootCauseSignal: 45,
        symptomSignal: 35,
        rootCauseRaw: 45,
        symptomRaw: 156,
      },
      60
    );
  }
  assert.equal(buf.length, 60);
  assert.equal(buf[0].tick, 5);
  assert.equal(buf[59].tick, 64);
});
