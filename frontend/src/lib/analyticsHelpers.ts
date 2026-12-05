import type { AssetBounds, AssetSpec } from "../api/types";

export interface SafeBandMetrics {
  min: number;
  max: number;
  safeMin: number;
  safeMax: number;
  safeStartPct: number;
  safeWidthPct: number;
  nominalPct: number;
  isWithinSafeBand: (value: number) => boolean;
  isOverDangerLimit: (value: number) => boolean;
}

/**
 * Computes exact safe actuator bounds matching the backend 2% inward buffer invariant.
 */
export function computeSafeBand(bounds: AssetBounds, nominalValue: number): SafeBandMetrics {
  const min = bounds.min;
  const max = Math.max(bounds.min + 1e-6, bounds.max);
  const span = max - min;
  const margin = span * 0.02;

  const lowLimit = bounds.danger_below !== null ? Math.max(min, bounds.danger_below) : min;
  const highLimit = bounds.danger_above !== null ? Math.min(max, bounds.danger_above) : max;

  const safeMin = Math.min(max, Math.max(min, lowLimit + (bounds.danger_below !== null ? margin : 0)));
  const safeMax = Math.max(safeMin, Math.min(max, highLimit - (bounds.danger_above !== null ? margin : 0)));

  const safeStartPct = Math.max(0, Math.min(100, ((safeMin - min) / span) * 100));
  const safeEndPct = Math.max(safeStartPct, Math.min(100, ((safeMax - min) / span) * 100));
  const nominalPct = Math.max(0, Math.min(100, ((nominalValue - min) / span) * 100));

  return {
    min,
    max,
    safeMin: Number(safeMin.toFixed(4)),
    safeMax: Number(safeMax.toFixed(4)),
    safeStartPct: Number(safeStartPct.toFixed(2)),
    safeWidthPct: Number((safeEndPct - safeStartPct).toFixed(2)),
    nominalPct: Number(nominalPct.toFixed(2)),
    isWithinSafeBand: (v: number) => v >= safeMin - 1e-6 && v <= safeMax + 1e-6,
    isOverDangerLimit: (v: number) =>
      (bounds.danger_above !== null && v >= bounds.danger_above) ||
      (bounds.danger_below !== null && v <= bounds.danger_below),
  };
}

/**
 * Clamps a candidate setpoint safely inside the 2% inward danger buffer.
 */
export function clampToSafeBand(value: number, bounds: AssetBounds, nominalValue: number): number {
  const band = computeSafeBand(bounds, nominalValue);
  return Number(Math.min(band.safeMax, Math.max(band.safeMin, value)).toFixed(4));
}

export interface DiagnosticTimelinePoint {
  tick: number;
  label: string;
  riskPct: number;
  rootCauseSignal: number;
  symptomSignal: number;
  rootCauseRaw: number;
  symptomRaw: number;
  eventTag?: "Fault Onset" | "Safe Setpoint" | "Stabilized";
}

/**
 * Converts a raw sensor reading into a 0..100 normalized deviation/span score for comparative plotting.
 */
export function normalizeSignalPct(value: number, asset: AssetSpec | null): number {
  if (!asset) return 0;
  const span = Math.max(1e-6, asset.bounds.max - asset.bounds.min);
  const pct = ((value - asset.bounds.min) / span) * 100;
  return Number(Math.max(0, Math.min(100, pct)).toFixed(1));
}

/**
 * Seeds a realistic, deterministic baseline history window so the Recharts timeline
 * is immediately informative when opened and smoothly reflects live telemetry changes.
 */
export function seedDiagnosticTimeline(opts: {
  currentTick: number;
  riskPct: number;
  rootAsset: AssetSpec | null;
  symptomAsset: AssetSpec | null;
  rootVal: number;
  symptomVal: number;
  points?: number;
}): DiagnosticTimelinePoint[] {
  const count = Math.max(6, Math.min(24, opts.points ?? 12));
  const out: DiagnosticTimelinePoint[] = [];
  const rootNom = opts.rootAsset?.nominal_value ?? opts.rootVal;
  const sympNom = opts.symptomAsset?.nominal_value ?? opts.symptomVal;
  const isFaulted = opts.riskPct >= 20;

  for (let i = count - 1; i >= 0; i--) {
    const t = Math.max(0, opts.currentTick - i);
    const progress = (count - 1 - i) / Math.max(1, count - 1);
    const ramp = isFaulted ? Math.pow(progress, 1.8) : 0;
    const ripple = Math.sin(t * 0.7) * 0.6;

    const rPct = isFaulted
      ? Number(Math.max(2, Math.min(100, 4 + (opts.riskPct - 4) * ramp + ripple)).toFixed(1))
      : Number(Math.max(1, Math.min(100, opts.riskPct + ripple * 0.5)).toFixed(1));

    const rVal = rootNom + (opts.rootVal - rootNom) * (isFaulted ? ramp : 1);
    const sVal = sympNom + (opts.symptomVal - sympNom) * (isFaulted ? Math.max(0, ramp - 0.12) / 0.88 : 1);

    let eventTag: DiagnosticTimelinePoint["eventTag"];
    if (isFaulted && i === Math.floor(count / 2)) {
      eventTag = "Fault Onset";
    }

    out.push({
      tick: t,
      label: i === 0 ? "Now" : `T-${i}`,
      riskPct: rPct,
      rootCauseSignal: normalizeSignalPct(rVal, opts.rootAsset),
      symptomSignal: normalizeSignalPct(sVal, opts.symptomAsset),
      rootCauseRaw: Number(rVal.toFixed(2)),
      symptomRaw: Number(sVal.toFixed(2)),
      eventTag,
    });
  }
  return out;
}

/**
 * Appends or updates a diagnostic point in a bounded ring buffer (maxPoints = 60).
 * Same-tick updates mutate the tail point in-place so the X-axis stays strictly monotonic
 * without repeating identical tick numbers during live fluctuations or slider drags.
 */
export function appendDiagnosticPoint(
  history: DiagnosticTimelinePoint[],
  next: DiagnosticTimelinePoint,
  maxPoints = 60
): DiagnosticTimelinePoint[] {
  const prev = history[history.length - 1];
  if (prev && prev.tick === next.tick) {
    const mergedTag = next.eventTag ?? prev.eventTag;
    const sameValues =
      Math.abs(prev.riskPct - next.riskPct) < 0.1 &&
      Math.abs(prev.rootCauseSignal - next.rootCauseSignal) < 0.1 &&
      Math.abs(prev.symptomSignal - next.symptomSignal) < 0.1 &&
      prev.eventTag === mergedTag;
    if (sameValues) {
      return history;
    }
    const updatedTail: DiagnosticTimelinePoint = {
      ...next,
      eventTag: mergedTag,
    };
    return [...history.slice(0, -1), updatedTail];
  }
  const merged = [...history, next];
  if (merged.length > maxPoints) {
    return merged.slice(merged.length - maxPoints);
  }
  return merged;
}
