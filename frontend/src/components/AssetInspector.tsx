import type {
  AgentDispatchAction,
  AssetSpec,
  CounterfactualResult,
  FactoryAnalysisReport,
  FactoryManifest,
  TelemetryTick,
} from "../api/types";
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
  foilHighlightedAssetId?: string | null;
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
  foilHighlightedAssetId,
}: AssetInspectorProps) {
  const factualVal =
    tick?.values[asset.id] ??
    report?.scm_snapshot.factual_values[asset.id] ??
    asset.nominal_value;
  const liveVal = interventions[asset.id] ?? predictedState[asset.id] ?? factualVal;
  const zScore = tick?.z_scores[asset.id] ?? 0;

  const rootCause = report?.root_causes.find((rc) => rc.asset_id === asset.id);
  const dispatchAction: AgentDispatchAction | undefined =
    report?.dispatch_actions.find((a) => a.asset_id === asset.id);

  const isActionable =
    asset.domain_type === "SOFTWARE_PLC_CONTROL" ||
    asset.domain_type === "PROCESS_OPTIMIZATION" ||
    asset.domain_type === "HARDWARE_MAINTENANCE";

  const isSuppressedTrap =
    dispatchAction?.action_kind === "SUPPRESSED_SYMPTOM" ||
    report?.correlation_foil.top_correlated_asset === asset.id ||
    foilHighlightedAssetId === asset.id;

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

  const slsqpVal = dispatchAction?.recommended_value ?? null;
  const operatorVal = interventions[asset.id] ?? factualVal;

  return (
    <section className="inspector" aria-label={`Inspector for ${asset.label}`}>
      <div className="inspector__head">
        <h3>{asset.label}</h3>
        <span className="label-muted">
          {asset.asset_type} | {asset.domain_type} | Stage: {asset.stage}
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
          <span className="label-muted">Z-score</span>
          <span className="measure">{zScore.toFixed(2)}</span>
        </div>
      </div>

      {rootCause && (
        <div className="ruled-row__top">
          <span className="chip chip--accent">
            Attribution {(rootCause.attribution_share * 100).toFixed(1)}%
          </span>
          <p>{rootCause.plain_reason}</p>
        </div>
      )}

      {isActionable && (
        <div className="slider-block">
          <div className="slider-actions">
            <label htmlFor={`slider-${asset.id}`}>
              Counterfactual setpoint ({asset.bounds.min} to {asset.bounds.max} {asset.unit})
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
            {slsqpVal !== null && (
              <div
                className="slider-pin slider-pin--slsqp"
                style={{ left: `${clampPct(slsqpVal, asset.bounds.min, asset.bounds.max)}%` }}
                title={`SLSQP optimal: ${slsqpVal}`}
              />
            )}
            <div
              className="slider-pin slider-pin--operator"
              style={{ left: `${clampPct(operatorVal, asset.bounds.min, asset.bounds.max)}%` }}
              title={`Selected: ${operatorVal}`}
            />
            <input
              id={`slider-${asset.id}`}
              className="slider-input"
              type="range"
              aria-label={`${asset.label} counterfactual setpoint`}
              min={asset.bounds.min}
              max={asset.bounds.max}
              step={step}
              value={operatorVal}
              onChange={(e) => onChangeIntervention(asset.id, Number(e.target.value))}
              onMouseUp={() => onCommitWhatIf(interventions)}
              onTouchEnd={() => onCommitWhatIf(interventions)}
              onKeyUp={() => onCommitWhatIf(interventions)}
            />
          </div>

          <div className="slider-actions">
            <div className="app-topbar__group">
              {slsqpVal !== null && (
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={() => {
                    const next = { ...interventions, [asset.id]: slsqpVal };
                    onChangeIntervention(asset.id, slsqpVal);
                    onCommitWhatIf(next);
                  }}
                >
                  Apply optimal setpoint ({slsqpVal.toFixed(2)})
                </button>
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
                Server verified risk {(serverWhatIfResult.predicted_risk * 100).toFixed(2)}%
              </span>
            )}
          </div>

          {violations.length > 0 && (
            <div className="status-banner status-banner--warn" role="alert">
              <span>Safety limit violation: {violations.join(" | ")}</span>
            </div>
          )}
        </div>
      )}

      {isSuppressedTrap && report && (
        <div className="status-banner" role="status">
          <div>
            <strong>Suppressed symptom trap</strong>
            <p className="label-muted">
              TreeSHAP{" "}
              <span className="measure">{report.correlation_foil.treeshap_score.toFixed(3)}</span>,
              Pearson{" "}
              <span className="measure">
                {report.correlation_foil.pearson_correlation.toFixed(3)}
              </span>
              , causal relief{" "}
              <span className="measure">
                {(report.correlation_foil.causal_relief_delta * 100).toFixed(1)}%
              </span>
              . {report.correlation_foil.explanation}
            </p>
          </div>
          {topRootCause && topRootCause.asset_id !== asset.id && (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => onSelectAsset(topRootCause.asset_id)}
            >
              Jump to root cause
            </button>
          )}
        </div>
      )}

      {dispatchAction && dispatchAction.safety_warnings.length > 0 && (
        <div className="status-banner status-banner--warn">
          <span>LOTO warning: {dispatchAction.safety_warnings.join(" ")}</span>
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
