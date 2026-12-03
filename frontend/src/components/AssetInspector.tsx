import type {
  AgentDispatchAction,
  AssetSpec,
  CounterfactualResult,
  FactoryAnalysisReport,
  FactoryManifest,
  TelemetryTick,
} from "../api/types";
import {
  ACTIONABLE_DOMAINS,
  formatDeviationStatus,
  formatDomainLabel,
  humanizeEngineeringCopy,
  stripMarkdownFormatting,
} from "../lib/humanLabels";
import { evaluateSafetyViolations } from "../lib/scmEvaluator";

export interface DownstreamImpactItem {
  factoryId: string;
  factoryName: string;
  assetId: string;
  label: string;
  unit: string;
  factual: number;
  predicted: number;
  delta: number;
  isCrossFactory: boolean;
}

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
  historyValues?: number[];
  faultSandboxMode?: boolean;
  onToggleFaultSandbox?: () => void;
  downstreamImpacts?: DownstreamImpactItem[];
  onNavigateImpact?: (factoryId: string, assetId: string) => void;
}

function clampPct(val: number, min: number, max: number): number {
  if (max <= min) return 0;
  return Math.min(100, Math.max(0, ((val - min) / (max - min)) * 100));
}

function buildSparklinePoints(values: number[], width: number, height: number): string {
  if (values.length === 0) return "";
  const padX = 3;
  const padY = 5;
  const innerW = Math.max(1, width - padX * 2);
  const innerH = Math.max(1, height - padY * 2);
  if (values.length === 1) return `${padX},${height / 2} ${width - padX},${height / 2}`;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = Math.max(1e-6, hi - lo);
  return values
    .map((v, i) => {
      const x = padX + (i / (values.length - 1)) * innerW;
      const y = height - padY - ((v - lo) / span) * innerH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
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
  historyValues,
  faultSandboxMode = false,
  onToggleFaultSandbox,
  downstreamImpacts = [],
  onNavigateImpact,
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
  const isOutputMetric = asset.id === manifest.target_metric || asset.id === manifest.yield_metric;
  const canControl = isActionable || (faultSandboxMode && !isOutputMetric);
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

  const sparkSeries =
    historyValues && historyValues.length > 0
      ? historyValues
      : tick?.recent_values?.[asset.id] ?? [factualVal];
  const sparkPoints = buildSparklinePoints(sparkSeries, 120, 32);

  const statusChipClass = rootCause || isOverLimit
    ? "chip chip--accent"
    : isDownstreamAlarm
      ? "chip"
      : dev.isAbnormal
        ? "chip chip--warn"
        : "chip chip--cool";
  const statusChipText = rootCause
    ? `Driver (${(rootCause.attribution_share * 100).toFixed(0)}%)`
    : isDownstreamAlarm
      ? "Symptom"
      : dev.label;

  const faultInjectVal =
    asset.bounds.danger_above !== null
      ? Math.min(asset.bounds.max, asset.bounds.danger_above + span * 0.08)
      : asset.bounds.danger_below !== null
        ? Math.max(asset.bounds.min, asset.bounds.danger_below - span * 0.08)
        : asset.bounds.min;

  const refCount =
    (dispatchAction?.safety_warnings.length ?? 0) + (dispatchAction?.citations.length ?? 0);

  return (
    <section className="inspector" aria-label={`Details for ${asset.label}`}>
      <div className="inspector__head">
        <div className="ruled-row__top">
          <h3>{asset.label}</h3>
          <span className={statusChipClass}>{statusChipText}</span>
        </div>
        <span className="label-muted">
          {formatDomainLabel(asset.domain_type)} | {asset.stage} stage
        </span>
      </div>

      {/* Moving Analog Indicator + 15-tick Mini-Trend */}
      <div className="faceplate-band">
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
            <span className="label-muted">Trend</span>
            <svg
              className="faceplate-spark"
              width="100%"
              height="32"
              viewBox="0 0 120 32"
              preserveAspectRatio="none"
              aria-label={`Recent trend for ${asset.label}`}
            >
              <polyline
                fill="none"
                stroke={isOverLimit || rootCause ? "var(--color-accent)" : "var(--color-accent-2)"}
                strokeWidth="1.75"
                vectorEffect="non-scaling-stroke"
                points={sparkPoints}
              />
            </svg>
          </div>
        </div>

        <div className="mai-bar" aria-label="Operating band">
          {asset.bounds.danger_below !== null && belowPct > 0 && (
            <div className="mai-bar__danger" style={{ left: "0%", width: `${belowPct}%` }} />
          )}
          {asset.bounds.danger_above !== null && aboveLeftPct < 100 && (
            <div
              className="mai-bar__danger"
              style={{ left: `${aboveLeftPct}%`, width: `${100 - aboveLeftPct}%` }}
            />
          )}
          <div
            className="mai-bar__nominal"
            style={{ left: `${clampPct(asset.nominal_value, asset.bounds.min, asset.bounds.max)}%` }}
            title={`Nominal: ${asset.nominal_value.toFixed(2)} ${asset.unit}`}
          />
          <div
            className="mai-bar__pv"
            style={{ left: `${clampPct(liveVal, asset.bounds.min, asset.bounds.max)}%` }}
            title={`Current: ${liveVal.toFixed(2)} ${asset.unit}`}
          />
        </div>
        <div className="mai-limits label-muted measure">
          <span>
            {asset.bounds.danger_below !== null
              ? `Low limit ${asset.bounds.danger_below}`
              : `Min ${asset.bounds.min}`}
          </span>
          <span>
            {asset.bounds.danger_above !== null
              ? `High limit ${asset.bounds.danger_above}`
              : `Max ${asset.bounds.max}`}
          </span>
        </div>

        {(serverWhatIfResult?.cbf_margins || report?.cbf_margins) && (() => {
          const margins = serverWhatIfResult?.cbf_margins ?? report?.cbf_margins ?? {};
          const assetMargin = margins[asset.id] ?? null;
          const cbfOk = assetMargin
            ? assetMargin.certified
            : (serverWhatIfResult?.cbf_certified ?? report?.cbf_certified ?? true);
          const minMargin = serverWhatIfResult?.min_cbf_margin ?? report?.min_cbf_margin ?? null;
          if (!assetMargin && minMargin === null) return null;
          return (
            <div className="cbf-strip" aria-label="Safety operating margin">
              <div className="ruled-row__top">
                <span className={`chip ${cbfOk ? "chip--ok" : "chip--warn"}`}>
                  {cbfOk ? "Safe operating margin" : "Near safety limit"}
                </span>
                <span className="label-muted measure">
                  {assetMargin
                    ? `${assetMargin.headroom_pct.toFixed(1)}% headroom`
                    : minMargin !== null
                      ? `Safety margin ${minMargin.toFixed(2)}`
                      : ""}
                </span>
              </div>
              {assetMargin && assetMargin.slew_max > 0 && (
                <span className="label-muted measure">
                  Max safe step: {assetMargin.slew_max.toFixed(2)} {asset.unit} per cycle
                </span>
              )}
            </div>
          );
        })()}
      </div>

      {canControl && (
        <div className="slider-block">
          <div className="slider-actions">
            <label htmlFor={`slider-${asset.id}`}>
              Test setpoint ({asset.bounds.min}–{asset.bounds.max} {asset.unit})
            </label>
            <span className="measure">
              {operatorVal.toFixed(2)} {asset.unit}
            </span>
          </div>

          <div className="slider-track-wrap">
            <div className="slider-rail" aria-hidden="true">
              {asset.bounds.danger_below !== null && belowPct > 0 && (
                <div className="slider-danger" style={{ left: "0%", width: `${belowPct}%` }} />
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
                <button
                  type="button"
                  className="btn btn--sm btn--secondary"
                  onClick={() => {
                    const rounded = Number(recommendedVal.toFixed(3));
                    onChangeIntervention(asset.id, rounded);
                    onCommitWhatIf({ ...interventions, [asset.id]: rounded });
                  }}
                >
                  Apply target ({recommendedVal.toFixed(1)})
                </button>
              )}
              {faultSandboxMode && (
                <button
                  type="button"
                  className="btn btn--sm btn--danger"
                  onClick={() => {
                    const v = Number(faultInjectVal.toFixed(3));
                    onChangeIntervention(asset.id, v);
                    onCommitWhatIf({ ...interventions, [asset.id]: v });
                  }}
                >
                  Inject fault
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
                Sim risk {(serverWhatIfResult.predicted_risk * 100).toFixed(1)}%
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

      {!canControl && onToggleFaultSandbox && !isOutputMetric && (
        <div className="ruled-row">
          <div className="ruled-row__top">
            <span className="label-muted">Observable sensor</span>
            <button type="button" className="btn btn--sm" onClick={onToggleFaultSandbox}>
              Enable Fault Sandbox
            </button>
          </div>
        </div>
      )}

      {/* Live Downstream & Cross-Factory Ripple List */}
      {downstreamImpacts.length > 0 && (
        <div className="ripple-panel" aria-label="Live downstream impact">
          <div className="ruled-row__top">
            <span className="label-muted">Live downstream impact</span>
            <span className="measure label-muted">{downstreamImpacts.length} affected</span>
          </div>
          <ul className="ripple-list">
            {downstreamImpacts.slice(0, 6).map((item) => {
              const sign = item.delta >= 0 ? "+" : "";
              return (
                <li key={`${item.factoryId}.${item.assetId}`} className="ripple-item">
                  <button
                    type="button"
                    className="ripple-item__btn"
                    onClick={() => onNavigateImpact?.(item.factoryId, item.assetId)}
                  >
                    <span>
                      {item.isCrossFactory ? `${item.factoryName} › ` : ""}
                      {item.label}
                    </span>
                    <span className="measure ripple-item__delta">
                      {item.predicted.toFixed(1)} {item.unit} ({sign}
                      {item.delta.toFixed(1)})
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {isDownstreamAlarm && report && (
        <div className="status-banner" role="status">
          <div>
            <strong>Downstream alarm</strong>
            <p className="label-muted">
              Caused by upstream equipment. Adjusting this gauge will not clear the fault.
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

      {/* Collapsed-by-default Safety & SOP Reference */}
      {refCount > 0 && dispatchAction && (
        <details className="citation-details">
          <summary>Safety &amp; SOP Reference ({refCount})</summary>
          <div className="form-grid" style={{ marginTop: "var(--space-xs)" }}>
            {dispatchAction.safety_warnings.map((warn, wIdx) => (
              <div key={`warn-${wIdx}`} className="status-banner status-banner--warn">
                <span>{humanizeEngineeringCopy(warn)}</span>
              </div>
            ))}
            {dispatchAction.citations.map((cit, idx) => (
              <div key={`${cit.doc_name}-${cit.page_number}-${idx}`} className="ruled-row">
                <span className="label-muted">
                  {cit.doc_name} (p. {cit.page_number}, {stripMarkdownFormatting(cit.section)})
                </span>
                <p className="citation-excerpt">{stripMarkdownFormatting(cit.excerpt)}</p>
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
