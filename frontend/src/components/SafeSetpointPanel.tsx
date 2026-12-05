import { useMemo, useState } from "react";
import type {
  AssetSpec,
  FactoryAnalysisReport,
  FactoryManifest,
  ParetoRecourseOption,
  TelemetryTick,
} from "../api/types";
import { clampToSafeBand, computeSafeBand } from "../lib/analyticsHelpers";
import { ACTIONABLE_DOMAINS, formatDomainLabel } from "../lib/humanLabels";
import {
  computeParetoFrontierAndEconomics,
  matchEpisodicCaseBank,
} from "../lib/v6AutonomousCore";

export interface SafeSetpointPanelProps {
  manifest: FactoryManifest;
  tick: TelemetryTick | null;
  report: FactoryAnalysisReport | null;
  interventions: Record<string, number>;
  predictedState: Record<string, number>;
  baselineRisk: number;
  simulatedRisk: number;
  onChangeIntervention: (assetId: string, value: number) => void;
  onCommitWhatIf: (interventions: Record<string, number>) => void;
  onResetIntervention: (assetId: string) => void;
  onResetAll: () => void;
  onHighlightAsset: (assetId: string | null) => void;
}

export function SafeSetpointPanel({
  manifest,
  tick,
  report,
  interventions,
  predictedState,
  baselineRisk,
  simulatedRisk,
  onChangeIntervention,
  onCommitWhatIf,
  onResetIntervention,
  onResetAll,
  onHighlightAsset,
}: SafeSetpointPanelProps) {
  const [selectedParetoMode, setSelectedParetoMode] =
    useState<ParetoRecourseOption["mode"]>("balanced_yield");

  const controllableAssets = useMemo(
    () => manifest.assets.filter((a) => ACTIONABLE_DOMAINS.has(a.domain_type)),
    [manifest.assets]
  );

  const recommendedMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const act of report?.dispatch_actions ?? []) {
      if (act.recommended_value !== null && act.recommended_value !== undefined) {
        map.set(act.asset_id, act.recommended_value);
      }
    }
    return map;
  }, [report?.dispatch_actions]);

  const currentValues = useMemo(() => {
    const out: Record<string, number> = {};
    for (const a of manifest.assets) {
      out[a.id] =
        tick?.values[a.id] ??
        report?.scm_snapshot.factual_values[a.id] ??
        a.nominal_value;
    }
    return out;
  }, [manifest.assets, tick?.values, report?.scm_snapshot.factual_values]);

  const paretoOptions = useMemo(
    () =>
      report?.pareto_frontier && report.pareto_frontier.length > 0
        ? report.pareto_frontier
        : computeParetoFrontierAndEconomics(manifest, report, currentValues, []),
    [manifest, report, currentValues]
  );

  const activePareto = useMemo(
    () =>
      paretoOptions.find((p) => p.mode === selectedParetoMode) ??
      paretoOptions[1] ??
      paretoOptions[0],
    [paretoOptions, selectedParetoMode]
  );

  const episodicMatch = useMemo(
    () =>
      report?.episodic_case_match ??
      matchEpisodicCaseBank(
        manifest.factory_id,
        tick?.z_scores ?? {},
        report
      ),
    [manifest.factory_id, tick?.z_scores, report]
  );

  const downstreamResponses = useMemo(() => {
    const items: Array<{ asset: AssetSpec; factual: number; predicted: number; delta: number }> = [];
    for (const a of manifest.assets) {
      if (ACTIONABLE_DOMAINS.has(a.domain_type) || a.id === manifest.target_metric) continue;
      const factual =
        tick?.values[a.id] ?? report?.scm_snapshot.factual_values[a.id] ?? a.nominal_value;
      const predicted = predictedState[a.id] ?? factual;
      const delta = predicted - factual;
      items.push({ asset: a, factual, predicted, delta });
    }
    return items
      .sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta))
      .slice(0, 4);
  }, [manifest.assets, manifest.target_metric, tick?.values, report?.scm_snapshot.factual_values, predictedState]);

  const hasChanges = Object.keys(interventions).length > 0;
  const baselinePct = Math.round(baselineRisk * 100);
  const simulatedPct = Math.round(simulatedRisk * 100);
  const riskDeltaPct = simulatedPct - baselinePct;

  const handleApplyParetoOption = (option: ParetoRecourseOption) => {
    setSelectedParetoMode(option.mode);
    const next: Record<string, number> = { ...interventions };
    for (const asset of controllableAssets) {
      const target =
        option.interventions[asset.id] ??
        recommendedMap.get(asset.id) ??
        asset.nominal_value;
      const safeVal = clampToSafeBand(target, asset.bounds, asset.nominal_value);
      next[asset.id] = safeVal;
      onChangeIntervention(asset.id, safeVal);
    }
    onCommitWhatIf(next);
  };

  const handleApplyOptimalSafe = () => {
    if (activePareto) {
      handleApplyParetoOption(activePareto);
      return;
    }
    const next: Record<string, number> = { ...interventions };
    for (const asset of controllableAssets) {
      const target = recommendedMap.get(asset.id) ?? asset.nominal_value;
      const safeVal = clampToSafeBand(target, asset.bounds, asset.nominal_value);
      next[asset.id] = safeVal;
      onChangeIntervention(asset.id, safeVal);
    }
    onCommitWhatIf(next);
  };

  const handleApplyEpisodicRecipe = () => {
    if (!episodicMatch) return;
    const next: Record<string, number> = { ...interventions };
    for (const asset of controllableAssets) {
      const recipeVal =
        episodicMatch.proven_setpoints[asset.id] ??
        recommendedMap.get(asset.id) ??
        asset.nominal_value;
      const safeVal = clampToSafeBand(recipeVal, asset.bounds, asset.nominal_value);
      next[asset.id] = safeVal;
      onChangeIntervention(asset.id, safeVal);
    }
    onCommitWhatIf(next);
  };

  const handleStep = (asset: AssetSpec, dir: -1 | 1, currentVal: number) => {
    const span = Math.max(1e-6, asset.bounds.max - asset.bounds.min);
    const delta = Number((span / 40).toPrecision(3)) * dir;
    const nextVal = Number(
      Math.min(asset.bounds.max, Math.max(asset.bounds.min, currentVal + delta)).toFixed(4)
    );
    const nextMap = { ...interventions, [asset.id]: nextVal };
    onChangeIntervention(asset.id, nextVal);
    onCommitWhatIf(nextMap);
  };

  return (
    <div className="safe-setpoint-panel" data-testid="safe-setpoint-panel">
      <div className="safe-setpoint-controls">
        {/* Episodic Incident Memory Bank Match Banner */}
        {episodicMatch && (
          <div className="v6-episodic-banner" data-testid="v6-episodic-banner">
            <div>
              <strong>
                Episodic Memory Match #{episodicMatch.episode_id}: {episodicMatch.title}
              </strong>
              <div className="label-muted" style={{ fontSize: "0.73rem" }}>
                Cosine similarity {(episodicMatch.cosine_similarity * 100).toFixed(1)}% • Recovered in{" "}
                {episodicMatch.historical_recovery_ticks} ticks • Saved $
                {episodicMatch.hourly_loss_prevented_usd.toLocaleString()}/hr —{" "}
                {episodicMatch.lesson_summary}
              </div>
            </div>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={handleApplyEpisodicRecipe}
              data-testid="btn-apply-episodic-recipe"
            >
              Apply Proven Recipe
            </button>
          </div>
        )}

        {/* 3-Point Economic Pareto Selector & Live $/hr KPI Strip */}
        {paretoOptions.length > 0 && activePareto && (
          <div style={{ display: "grid", gap: "8px", marginBottom: "4px" }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: "6px",
              }}
            >
              <span className="label-muted" style={{ fontSize: "0.74rem", fontWeight: 600 }}>
                Multi-Objective Economic Pareto Frontier:
              </span>
              <div className="workspace-bar__group" role="group" aria-label="Pareto operating mode">
                {paretoOptions.map((opt) => (
                  <button
                    key={opt.mode}
                    type="button"
                    className={`btn btn--sm ${
                      selectedParetoMode === opt.mode ? "btn--primary" : ""
                    }`}
                    onClick={() => handleApplyParetoOption(opt)}
                    data-testid={`pareto-mode-${opt.mode}`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="v6-econ-strip" data-testid="v6-econ-strip">
              <div className="v6-econ-card">
                <span className="v6-econ-card__label">Throughput Retained</span>
                <strong className="v6-econ-card__val measure">
                  ${activePareto.hourly_yield_retained_usd.toLocaleString()}/hr (
                  {activePareto.predicted_yield_pct}%)
                </strong>
              </div>
              <div className="v6-econ-card">
                <span className="v6-econ-card__label">Saved vs. Unmitigated</span>
                <strong className="v6-econ-card__val measure safe-delta-ok">
                  +${activePareto.hourly_savings_vs_unmitigated_usd.toLocaleString()}/hr
                </strong>
              </div>
              <div className="v6-econ-card">
                <span className="v6-econ-card__label">Power &amp; Carbon Avoided</span>
                <strong className="v6-econ-card__val measure">
                  {activePareto.power_delta_kw >= 0 ? "+" : ""}
                  {activePareto.power_delta_kw} kW • {activePareto.co2_avoided_kg_hr} kg CO2/hr
                </strong>
              </div>
              <div className="v6-econ-card">
                <span className="v6-econ-card__label">Actuator Slew Wear</span>
                <strong className="v6-econ-card__val measure">
                  {activePareto.actuator_wear_pct}% wear budget
                </strong>
              </div>
            </div>
          </div>
        )}

        {controllableAssets.length === 0 ? (
          <p className="label-muted">No controllable actuators detected in this plant unit.</p>
        ) : (
          controllableAssets.map((asset) => {
            const factual =
              tick?.values[asset.id] ??
              report?.scm_snapshot.factual_values[asset.id] ??
              asset.nominal_value;
            const liveVal = interventions[asset.id] ?? predictedState[asset.id] ?? factual;
            const band = computeSafeBand(asset.bounds, asset.nominal_value);
            const inSafe = band.isWithinSafeBand(liveVal);
            const overDanger = band.isOverDangerLimit(liveVal);
            const span = Math.max(1e-6, asset.bounds.max - asset.bounds.min);
            const step = Number((span / 150).toPrecision(3));
            const recVal = recommendedMap.get(asset.id) ?? null;
            const recPct =
              recVal !== null
                ? Math.max(0, Math.min(100, ((recVal - asset.bounds.min) / span) * 100))
                : null;
            const isTweaked = interventions[asset.id] !== undefined;

            return (
              <div
                key={asset.id}
                className={`safe-row ${overDanger ? "safe-row--danger" : isTweaked ? "safe-row--tweaked" : ""}`}
                onMouseEnter={() => onHighlightAsset(asset.id)}
                onMouseLeave={() => onHighlightAsset(null)}
                onFocus={() => onHighlightAsset(asset.id)}
                onBlur={() => onHighlightAsset(null)}
              >
                <div className="safe-row__head">
                  <div className="safe-row__title">
                    <strong>{asset.label}</strong>
                    <span className="label-muted">{formatDomainLabel(asset.domain_type)}</span>
                  </div>
                  <div className="safe-row__readout">
                    <span className="measure safe-row__val">
                      {liveVal.toFixed(asset.bounds.max <= 2 ? 2 : 1)} {asset.unit}
                    </span>
                    <span
                      className={`safe-row__state ${
                        overDanger
                          ? "safe-row__state--danger"
                          : inSafe
                            ? "safe-row__state--ok"
                            : "safe-row__state--warn"
                      }`}
                    >
                      {overDanger ? "Over limit" : inSafe ? "Safe band" : "2% buffer"}
                    </span>
                  </div>
                </div>

                <div className="safe-slider-line">
                  <button
                    type="button"
                    className="btn btn--sm safe-step-btn"
                    aria-label={`Decrease ${asset.label} safe setpoint`}
                    onClick={() => handleStep(asset, -1, liveVal)}
                  >
                    -
                  </button>

                  <div className="safe-track-wrap">
                    <div className="safe-track-bg" aria-hidden="true">
                      <span
                        className="safe-track-band"
                        style={{
                          left: `${band.safeStartPct}%`,
                          width: `${band.safeWidthPct}%`,
                        }}
                      />
                      <span
                        className="safe-track-nominal"
                        style={{ left: `${band.nominalPct}%` }}
                        title={`Nominal ${asset.nominal_value.toFixed(1)} ${asset.unit}`}
                      />
                      {recPct !== null && (
                        <span
                          className="safe-track-target"
                          style={{ left: `${recPct}%` }}
                          title={`Recommended ${recVal?.toFixed(1)} ${asset.unit}`}
                        />
                      )}
                    </div>
                    <input
                      type="range"
                      className="safe-range-input"
                      aria-label={`${asset.label} safe setpoint slider`}
                      min={asset.bounds.min}
                      max={asset.bounds.max}
                      step={step}
                      value={liveVal}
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

                  <button
                    type="button"
                    className="btn btn--sm safe-step-btn"
                    aria-label={`Increase ${asset.label} safe setpoint`}
                    onClick={() => handleStep(asset, 1, liveVal)}
                  >
                    +
                  </button>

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

                <div className="safe-row__meta measure">
                  <span>
                    Safe band: {band.safeMin.toFixed(1)} to {band.safeMax.toFixed(1)} {asset.unit}
                  </span>
                  <span>
                    Nominal: {asset.nominal_value.toFixed(1)} {asset.unit}
                  </span>
                </div>
              </div>
            );
          })
        )}
      </div>

      <aside className="safe-setpoint-summary" aria-label="Simulated system response">
        <div className="safe-risk-box">
          <div className="safe-risk-col">
            <span className="label-muted">Baseline risk</span>
            <strong className="safe-risk-num measure">{baselinePct}%</strong>
          </div>
          <div className="safe-risk-col">
            <span className="label-muted">Simulated risk</span>
            <strong
              className={`safe-risk-num measure ${
                simulatedPct < 15
                  ? "safe-risk-num--ok"
                  : simulatedPct >= 40
                    ? "safe-risk-num--bad"
                    : ""
              }`}
              data-testid="safe-simulated-risk"
            >
              {simulatedPct}%
            </strong>
          </div>
          <div className="safe-risk-col">
            <span className="label-muted">Delta</span>
            <strong
              className={`safe-risk-num measure ${
                riskDeltaPct < 0 ? "safe-risk-num--ok" : riskDeltaPct > 0 ? "safe-risk-num--bad" : ""
              }`}
            >
              {riskDeltaPct > 0 ? `+${riskDeltaPct}%` : `${riskDeltaPct}%`}
            </strong>
          </div>
        </div>

        <div className="safe-responses">
          <span className="safe-responses__title">Downstream sensor response</span>
          {downstreamResponses.map(({ asset, predicted, delta }) => (
            <div key={asset.id} className="safe-response-row">
              <span className="safe-response-name">{asset.label}</span>
              <span className="measure">
                {predicted.toFixed(asset.bounds.max <= 2 ? 2 : 1)} {asset.unit}
                {Math.abs(delta) >= 0.05 && (
                  <span className={delta < 0 ? " safe-delta-ok" : " safe-delta-warn"}>
                    {` (${delta >= 0 ? "+" : ""}${delta.toFixed(1)})`}
                  </span>
                )}
              </span>
            </div>
          ))}
        </div>

        <div className="safe-summary-actions">
          <button
            type="button"
            className="btn btn--primary btn--sm"
            onClick={handleApplyOptimalSafe}
            data-testid="apply-optimal-safe-btn"
          >
            Apply Optimal Safe Setpoints
          </button>
          <button
            type="button"
            className="btn btn--sm"
            disabled={!hasChanges}
            onClick={onResetAll}
            data-testid="reset-safe-setpoints-btn"
          >
            Reset
          </button>
        </div>
      </aside>
    </div>
  );
}
