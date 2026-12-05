import type { EnterpriseManifest, FactoryManifest, ScmSnapshot } from "../api/types";

function logit(p: number): number {
  const c = Math.min(Math.max(p, 1e-4), 1.0 - 1e-4);
  return Math.log(c / (1.0 - c));
}

function sigmoid(z: number): number {
  const zc = Math.min(Math.max(z, -30.0), 30.0);
  return 1.0 / (1.0 + Math.exp(-zc));
}

export function evaluateScmSnapshot(
  snapshot: ScmSnapshot,
  interventions: Record<string, number>,
  exogenousOffsets?: Record<string, number>
): Record<string, number> {
  const deltas: Record<string, number> = {};
  const cf: Record<string, number> = {};

  for (const node of snapshot.topo_order) {
    const fVal = snapshot.factual_values[node] ?? 0.0;
    const mech = snapshot.mechanisms[node];
    if (!mech) {
      cf[node] = fVal;
      deltas[node] = 0.0;
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(interventions, node)) {
      const nVal = interventions[node];
      cf[node] = nVal;
      deltas[node] = mech.is_logit ? logit(nVal) - logit(fVal) : nVal - fVal;
      continue;
    }
    const exo = exogenousOffsets?.[node] ?? 0.0;
    const entries = Object.entries(mech.weights);
    const parentShift =
      entries.length === 0
        ? 0.0
        : mech.gamma *
          entries.reduce((acc, [parentId, weight]) => acc + weight * (deltas[parentId] ?? 0.0), 0.0);

    const lin = parentShift + exo;
    if (lin === 0.0) {
      cf[node] = fVal;
      deltas[node] = 0.0;
      continue;
    }
    deltas[node] = lin;
    cf[node] = mech.is_logit ? sigmoid(logit(fVal) + lin) : fVal + lin;
  }

  return cf;
}

export function evaluateSafetyViolations(
  predictedState: Record<string, number>,
  manifest: FactoryManifest
): string[] {
  const violations: string[] = [];
  for (const asset of manifest.assets) {
    if (asset.id === manifest.target_metric || asset.id === manifest.yield_metric) {
      continue;
    }
    const val = predictedState[asset.id];
    if (val === undefined || !Number.isFinite(val)) continue;
    const { min, max, danger_above, danger_below } = asset.bounds;
    const unit = asset.unit ? ` ${asset.unit}` : "";
    if (val < min - 1e-6 || val > max + 1e-6) {
      violations.push(
        `${asset.label} (${val.toFixed(2)}${unit}) is outside safe range [${min}, ${max}]${unit}`
      );
      continue;
    }
    if (danger_above !== null && val > danger_above + 1e-6) {
      violations.push(
        `${asset.label} (${val.toFixed(2)}${unit}) is above high limit (${danger_above}${unit})`
      );
    }
    if (danger_below !== null && val < danger_below - 1e-6) {
      violations.push(
        `${asset.label} (${val.toFixed(2)}${unit}) is below low limit (${danger_below}${unit})`
      );
    }
  }
  return violations;
}

export interface ClientEnterpriseEval {
  overallRisk: number;
  predictedStates: Record<string, Record<string, number>>;
  predictedRisks: Record<string, number>;
  linkDeltas: Record<string, number>;
  safetyViolations: Record<string, string[]>;
}

export function computeNoisyOrRisk(risks: Record<string, number>): number {
  const vals = Object.values(risks);
  if (vals.length === 0) return 0;
  let survival = 1.0;
  for (const r of vals) {
    const c = Math.min(1.0, Math.max(0.0, r));
    survival *= 1.0 - c;
  }
  return Number(Math.min(1.0, Math.max(0.0, 1.0 - survival)).toFixed(4));
}

export function evaluateEnterpriseSnapshots(
  enterprise: EnterpriseManifest,
  snapshots: Record<string, ScmSnapshot>,
  manifests: Record<string, FactoryManifest>,
  interventions: Record<string, Record<string, number>>
): ClientEnterpriseEval {
  const boundaryOffsets: Record<string, Record<string, number>> = {};
  const predictedStates: Record<string, Record<string, number>> = {};
  const predictedRisks: Record<string, number> = {};
  const linkDeltas: Record<string, number> = {};
  const safetyViolations: Record<string, string[]> = {};

  for (const fid of enterprise.topo_order) {
    const snap = snapshots[fid];
    const man = manifests[fid];
    if (!snap || !man) continue;

    const cf = evaluateScmSnapshot(snap, interventions[fid] ?? {}, boundaryOffsets[fid]);
    predictedStates[fid] = cf;
    const rawRisk = cf[man.target_metric] ?? 0.0;
    predictedRisks[fid] = Number(Math.min(1.0, Math.max(0.0, rawRisk)).toFixed(4));
    safetyViolations[fid] = evaluateSafetyViolations(cf, man);

    for (const link of enterprise.inter_system_links) {
      if (link.source_factory_id !== fid) continue;
      const srcFactual = snap.factual_values[link.source_asset_id] ?? 0.0;
      const srcCf = cf[link.source_asset_id] ?? srcFactual;
      const deltaDst = link.gain * (srcCf - srcFactual);
      linkDeltas[link.link_id] = Number(deltaDst.toFixed(4));
      if (deltaDst !== 0.0) {
        if (!boundaryOffsets[link.target_factory_id]) {
          boundaryOffsets[link.target_factory_id] = {};
        }
        boundaryOffsets[link.target_factory_id][link.target_asset_id] =
          (boundaryOffsets[link.target_factory_id][link.target_asset_id] ?? 0.0) + deltaDst;
      }
    }
  }

  return {
    overallRisk: computeNoisyOrRisk(predictedRisks),
    predictedStates,
    predictedRisks,
    linkDeltas,
    safetyViolations,
  };
}
