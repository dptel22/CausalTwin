import type {
  AgentDispatchAction,
  AssetSpec,
  CounterfactualResult,
  FactoryAnalysisReport,
  FactoryManifest,
  TelemetryTick,
} from "../api/types";
import { ACTIONABLE_DOMAINS, formatDeviationStatus, formatDomainLabel } from "../lib/humanLabels";
import { evaluateSafetyViolations } from "../lib/scmEvaluator";

export interface AssetInspectorProps {
  asset: AssetSpec;
  manifest: FactoryManifest;
  tick: TelemetryTick | null;
  report: FactoryAnalysisReport | null;
  predictedState: Record<string, number>;
  interventions: Record<string, number>;
  onChangeIntervention: (assetId: string, value: number) => void;
  onCommitWhatIf: (interventions: Record<string, number>) => void;
  onResetIntervention: (assetId: string) => void;
  onSelectAsset: (assetId: string) => void;
  serverWhatIfResult?: CounterfactualResult | null;
}

function clampPct(val: number, min: number, max: number): number {
  if (max <= min) return 0;
  return Math.min(100, Math.max(0, ((val - min) / (max - min)) * 100));
}

export function AssetInspector({
  asset,
  manifest,
  tick,
  report,
  predictedState,
  interventions,
  onChangeIntervention,
  onCommitWhatIf,
  onResetIntervention,
  onSelectAsset,
  serverWhatIfResult,
}: AssetInspectorProps) {
  const factualVal =
    tick?.values[asset.id] ??
    report?.scm_snapshot.factual_values[asset.id] ??
    asset.nominal_value;
  const liveVal = interventions[asset.id] ?? predictedState[asset.id] ?? factualVal;
  const zScore = tick?.z_scores[asset.id] ?? 0;

  const isOverLimit =
    (asset.bounds.danger_above !== null && liveVal >= asset.bounds.danger_above) ||
    (asset.bounds.danger_below !== null && liveVal <= asset.bounds.danger_below);
  const dev = formatDeviationStatus(zScore, isOverLimit);

  const rootCause = report?.root_causes.find((rc) => rc.asset_id === asset.id);
  const dispatchAction: AgentDispatchAction | undefined =
    report?.dispatch_actions.find((a) => a.asset_id === asset.id);

  const isActionable = ACTIONABLE_DOMAINS.has(asset.domain_type);
  const isDownstreamAlarm = dispatchAction?.action_kind === "SUPPRESSED_SYMPTOM";

  const topRootCause = report?.root_causes[0] ?? null;
  const violations = evaluateSafetyViolations(predictedState, manifest);

  const span = Math.max(1e-6, asset.bounds.max - asset.bounds.min);
  const step = Number((span / 200).toPrecision(3));
  const belowPct =
    asset.bounds.danger_below !== null
      ? clampPct(asset.bounds.danger_below, asset.bounds.min, asset.bounds.max)
      : 0;
  const aboveLeftPct =
    asset.bounds.danger_above !== null
      ? clampPct(asset.bounds.danger_above, asset.bounds.min, asset.bounds.max)
      : 100;

  const baselineRisk = report?.factual_failure_risk ?? tick?.failure_risk ?? 0;
  const recommendedVal =
    baselineRisk >= 0.15 ? dispatchAction?.recommended_value ?? null : null;
  const operatorVal = interventions[asset.id] ?? factualVal;

  return (
    <section className="inspector" aria-label={`Details for ${asset.label}`}>
      <div className="inspector__head">
        <h3>{asset.label}</h3>
        <span className="label-muted">
          {formatDomainLabel(asset.domain_type)} | Stage: {asset.stage}
        </span>
      </div>

      <div className="inspector__stats">
        <div className="inspector__stat">
          <span className="label-muted">Current</span>
          <span className="measure">
            {liveVal.toFixed(2)} {asset.unit}
          </span>
        </div>
        <div className="inspector__stat">
          <span className="label-muted">Nominal</span>
          <span className="measure">
            {asset.nominal_value.toFixed(2)} {asset.unit}
          </span>
        </div>
        <div className="inspector__stat">
          <span className="label-muted">Status</span>
          <span className="measure">{dev.label}</span>
        </div>
      </div>

      {rootCause && (
        <div className="ruled-row__top">
          <span className="chip chip--accent">
            Fault contribution {(rootCause.attribution_share * 100).toFixed(0)}%
          </span>
          <p>{rootCause.plain_reason}</p>
        </div>
      )}

      {isActionable && (
        <div className="slider-block">
          <div className="slider-actions">
            <label htmlFor={`slider-${asset.id}`}>
              Test setpoint ({asset.bounds.min} to {asset.bounds.max} {asset.unit})
            </label>
            <span className="measure">
              {operatorVal.toFixed(2)} {asset.unit}
            </span>
          </div>

          <div className="slider-track-wrap">
            <div className="slider-rail" aria-hidden="true">
              {asset.bounds.danger_below !== null && belowPct > 0 && (
                <div
                  className="slider-danger"
                  style={{ left: "0%", width: `${belowPct}%` }}
                />
              )}
              {asset.bounds.danger_above !== null && aboveLeftPct < 100 && (
                <div
                  className="slider-danger"
                  style={{ left: `${aboveLeftPct}%`, width: `${100 - aboveLeftPct}%` }}
                />
              )}
            </div>
            {recommendedVal !== null && (
              <div
                className="slider-pin slider-pin--slsqp"
                style={{ left: `${clampPct(recommendedVal, asset.bounds.min, asset.bounds.max)}%` }}
                title={`Suggested target: ${recommendedVal.toFixed(2)} ${asset.unit}`}
              />
            )}
            <div
              className="slider-pin slider-pin--operator"
              style={{ left: `${clampPct(operatorVal, asset.bounds.min, asset.bounds.max)}%` }}
              title={`Selected: ${operatorVal.toFixed(2)} ${asset.unit}`}
            />
            <input
              id={`slider-${asset.id}`}
              className="slider-input"
              type="range"
              aria-label={`${asset.label} test setpoint`}
              min={asset.bounds.min}
              max={asset.bounds.max}
              step={step}
              value={operatorVal}
              onChange={(e) => onChangeIntervention(asset.id, Number(e.target.value))}
              onPointerUp={(e) => {
                const val = Number((e.target as HTMLInputElement).value);
                onCommitWhatIf({ ...interventions, [asset.id]: val });
              }}
              onKeyUp={(e) => {
                const val = Number((e.target as HTMLInputElement).value);
                onCommitWhatIf({ ...interventions, [asset.id]: val });
              }}
            />
          </div>

          <div className="slider-actions">
            <div className="app-topbar__group">
              {recommendedVal !== null && (
                <span className="label-muted measure">
                  Target: {recommendedVal.toFixed(1)} {asset.unit}
                </span>
              )}
              <button
                type="button"
                className="btn btn--sm"
                onClick={() => onResetIntervention(asset.id)}
                disabled={interventions[asset.id] === undefined}
              >
                Reset lever
              </button>
            </div>

            {serverWhatIfResult && (
              <span className="label-muted measure">
                Simulated risk {(serverWhatIfResult.predicted_risk * 100).toFixed(1)}%
              </span>
            )}
          </div>

          {violations.length > 0 && (
            <div className="status-banner status-banner--warn" role="alert">
              <span>Safety limit exceeded: {violations.join(" | ")}</span>
            </div>
          )}
        </div>
      )}

      {isDownstreamAlarm && report && (
        <div className="status-banner" role="status">
          <div>
            <strong>Downstream alarm</strong>
            <p className="label-muted">
              Triggered by upstream equipment. Adjusting this gauge will not clear the fault.
            </p>
          </div>
          {topRootCause && topRootCause.asset_id !== asset.id && (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => onSelectAsset(topRootCause.asset_id)}
            >
              Jump to likely cause
            </button>
          )}
        </div>
      )}

      {dispatchAction && dispatchAction.safety_warnings.length > 0 && (
        <div className="status-banner status-banner--warn">
          <span>Lockout/Tagout warning: {dispatchAction.safety_warnings.join(" ")}</span>
        </div>
      )}

      {dispatchAction && dispatchAction.citations.length > 0 && (
        <div className="form-grid">
          {dispatchAction.citations.map((cit, idx) => (
            <details key={`${cit.doc_name}-${cit.page_number}-${idx}`} className="citation-details">
              <summary>
                SOP {cit.doc_name} (page {cit.page_number}, {cit.section})
              </summary>
              <p className="citation-excerpt">{cit.excerpt}</p>
            </details>
          ))}
        </div>
      )}
    </section>
  );
}
