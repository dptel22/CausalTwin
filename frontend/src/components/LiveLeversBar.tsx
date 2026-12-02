import { useMemo } from "react";
import type {
  AssetSpec,
  FactoryAnalysisReport,
  FactoryManifest,
  TelemetryTick,
} from "../api/types";

export interface LiveLeversBarProps {
  manifest: FactoryManifest;
  tick: TelemetryTick | null;
  report: FactoryAnalysisReport | null;
  interventions: Record<string, number>;
  predictedState: Record<string, number>;
  onChangeIntervention: (assetId: string, value: number) => void;
  onCommitWhatIf: (interventions: Record<string, number>) => void;
  onResetIntervention: (assetId: string) => void;
}

const ACTIONABLE_DOMAINS = new Set([
  "SOFTWARE_PLC_CONTROL",
  "PROCESS_OPTIMIZATION",
  "HARDWARE_MAINTENANCE",
]);

function clampPct(val: number, min: number, max: number): number {
  if (max <= min) return 0;
  return Math.min(100, Math.max(0, ((val - min) / (max - min)) * 100));
}

export function LiveLeversBar({
  manifest,
  tick,
  report,
  interventions,
  predictedState,
  onChangeIntervention,
  onCommitWhatIf,
  onResetIntervention,
}: LiveLeversBarProps) {
  const actionableAssets = useMemo(
    () => manifest.assets.filter((a) => ACTIONABLE_DOMAINS.has(a.domain_type)),
    [manifest.assets]
  );

  const sensorAssets = useMemo(
    () =>
      manifest.assets
        .filter((a) => !ACTIONABLE_DOMAINS.has(a.domain_type))
        .slice(0, 4),
    [manifest.assets]
  );

  const getFactual = (asset: AssetSpec) =>
    tick?.values[asset.id] ??
    report?.scm_snapshot.factual_values[asset.id] ??
    asset.nominal_value;

  const getLive = (asset: AssetSpec) =>
    interventions[asset.id] ?? predictedState[asset.id] ?? getFactual(asset);

  const riskVal =
    predictedState[manifest.target_metric] ??
    tick?.failure_risk ??
    report?.factual_failure_risk ??
    0;

  return (
    <section className="levers-deck" aria-label="Live levers and sensors">
      <div className="levers-deck__group">
        <div className="levers-deck__head">
          <h2>Controllable levers</h2>
          <span className="label-muted">Drag any slider to simulate downstream impact</span>
        </div>

        {actionableAssets.length === 0 ? (
          <p className="label-muted">No controllable levers defined in this manifest.</p>
        ) : (
          <div className="levers-grid">
            {actionableAssets.map((asset) => {
              const factual = getFactual(asset);
              const live = getLive(asset);
              const isTweaked = interventions[asset.id] !== undefined;
              const span = Math.max(1e-6, asset.bounds.max - asset.bounds.min);
              const step = Number((span / 200).toPrecision(3));
              const recommended =
                report?.dispatch_actions.find((a) => a.asset_id === asset.id)?.recommended_value ??
                null;
              const dangerAbovePct =
                asset.bounds.danger_above !== null
                  ? clampPct(asset.bounds.danger_above, asset.bounds.min, asset.bounds.max)
                  : 100;

              return (
                <div
                  key={asset.id}
                  className={isTweaked ? "lever-card lever-card--active" : "lever-card"}
                >
                  <div className="lever-card__top">
                    <span className="lever-card__label">{asset.label}</span>
                    <span className="measure lever-card__val">
                      {live.toFixed(1)} {asset.unit}
                    </span>
                  </div>

                  <div className="lever-card__track">
                    {asset.bounds.danger_above !== null && (
                      <div
                        className="lever-card__danger"
                        style={{ left: `${dangerAbovePct}%`, right: 0 }}
                        aria-hidden="true"
                      />
                    )}
                    <input
                      type="range"
                      min={asset.bounds.min}
                      max={asset.bounds.max}
                      step={step}
                      value={live}
                      aria-label={`${asset.label} lever`}
                      onChange={(e) => {
                        const next = Number(e.target.value);
                        onChangeIntervention(asset.id, next);
                      }}
                      onPointerUp={() => onCommitWhatIf(interventions)}
                      onKeyUp={() => onCommitWhatIf(interventions)}
                    />
                  </div>

                  <div className="lever-card__foot">
                    <span className="label-muted">
                      Live: {factual.toFixed(1)}
                      {recommended !== null ? ` | Target: ${recommended.toFixed(1)}` : ""}
                    </span>
                    {isTweaked && (
                      <button
                        type="button"
                        className="btn btn--sm"
                        onClick={() => onResetIntervention(asset.id)}
                      >
                        Reset
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="levers-deck__sensors" aria-label="Live sensor readouts">
        <div className="sensor-pill sensor-pill--risk" data-danger={riskVal >= 0.2 ? "true" : "false"}>
          <span className="label-muted">Failure risk</span>
          <span className="measure">{(riskVal * 100).toFixed(1)}%</span>
        </div>
        {sensorAssets
          .filter((a) => a.id !== manifest.target_metric)
          .map((sensor) => {
            const val = getLive(sensor);
            const isOver =
              (sensor.bounds.danger_above !== null && val >= sensor.bounds.danger_above) ||
              (sensor.bounds.danger_below !== null && val <= sensor.bounds.danger_below);
            return (
              <div
                key={sensor.id}
                className="sensor-pill"
                data-danger={isOver ? "true" : "false"}
              >
                <span className="label-muted">{sensor.label}</span>
                <span className="measure">
                  {val.toFixed(1)} {sensor.unit}
                </span>
              </div>
            );
          })}
      </div>
    </section>
  );
}
