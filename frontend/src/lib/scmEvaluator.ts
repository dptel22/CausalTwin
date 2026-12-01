import type { FactoryManifest, ScmSnapshot } from "../api/types";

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
  interventions: Record<string, number>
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
    const entries = Object.entries(mech.weights);
    if (entries.length === 0) {
      cf[node] = fVal;
      deltas[node] = 0.0;
      continue;
    }
    const weightedSum = entries.reduce(
      (acc, [parentId, weight]) => acc + weight * (deltas[parentId] ?? 0.0),
      0.0
    );
    const lin = mech.gamma * weightedSum;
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
    const val = predictedState[asset.id];
    if (val === undefined || !Number.isFinite(val)) continue;
    const { danger_above, danger_below } = asset.bounds;
    if (danger_above !== null && val > danger_above) {
      violations.push(
        `${asset.label} (${val.toFixed(2)} ${asset.unit}) exceeds danger_above (${danger_above})`
      );
    }
    if (danger_below !== null && val < danger_below) {
      violations.push(
        `${asset.label} (${val.toFixed(2)} ${asset.unit}) drops below danger_below (${danger_below})`
      );
    }
  }
  return violations;
}
