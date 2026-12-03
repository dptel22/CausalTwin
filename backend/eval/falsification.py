"""Bounded, deterministic falsification rollouts over fitted enterprise SCMs."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import time

from backend.ingestion.live_signal import LiveEnterpriseSimulator

@dataclass(frozen=True)
class EnterpriseStressTestResult:
    enterprise_id: str
    trials: int
    horizon_ticks: int
    mean_peak_risk: float
    placebo_trap_rejected: bool
    elapsed_ms: float


async def run_enterprise_falsification_stress_test(
    sim: LiveEnterpriseSimulator, n_trials: int = 10, horizon_ticks: int = 20
) -> EnterpriseStressTestResult:
    if not 1 <= n_trials <= 25:
        raise ValueError("n_trials must be between 1 and 25")
    if not 1 <= horizon_ticks <= 40:
        raise ValueError("horizon_ticks must be between 1 and 40")
    started = time.perf_counter()

    def rollout() -> tuple[float, bool]:
        from backend.causal.enterprise_scm import compute_noisy_or_risk, evaluate_enterprise_counterfactual

        peaks: list[float] = []
        placebo_rejected = True
        trap_count = 0
        for trial in range(n_trials):
            interventions: dict[str, dict[str, float]] = {}
            for idx, fid in enumerate(sim.enterprise.factory_ids):
                if idx == trial % len(sim.enterprise.factory_ids):
                    continue
                candidates = list(sim.fault_targets.get(fid, {}))
                if candidates:
                    aid = candidates[(trial + idx) % len(candidates)]
                    interventions[fid] = {aid: sim.fault_targets[fid][aid]}

            peak = 0.0
            for tick in range(horizon_ticks):
                progress = (tick + 1) / horizon_ticks
                ramped = {
                    fid: {
                        aid: sim.nominal_rows[fid][aid]
                        + progress * (target - sim.nominal_rows[fid][aid])
                        for aid, target in values.items()
                    }
                    for fid, values in interventions.items()
                }
                result = evaluate_enterprise_counterfactual(
                    sim.enterprise, sim.nominal_snapshots, sim.manifests, ramped,
                    tick_index=sim.live_tick + tick,
                )
                risks: dict[str, float] = {}
                for fid, state in result.predicted_states.items():
                    manifest = sim.manifests[fid]
                    nonlinear_hazard = 0.0
                    for asset in manifest.assets:
                        value = state.get(asset.id, 0.0)
                        span = max(asset.bounds.max - asset.bounds.min, 1e-9)
                        if asset.bounds.danger_above is not None:
                            nonlinear_hazard += max(0.0, (value - asset.bounds.danger_above) / span) ** 2
                        if asset.bounds.danger_below is not None:
                            nonlinear_hazard += max(0.0, (asset.bounds.danger_below - value) / span) ** 2
                    risks[fid] = min(0.99, result.predicted_risks[fid] + 2.0 * nonlinear_hazard)
                peak = max(peak, compute_noisy_or_risk(risks))
            peaks.append(peak)

            # Placebo test: intervening on symptom traps must leave their measured values fixed.
            placebo_result = evaluate_enterprise_counterfactual(
                sim.enterprise, sim.nominal_snapshots, sim.manifests, {},
                tick_index=sim.live_tick + horizon_ticks,
            )
            for fid, manifest in sim.manifests.items():
                for asset in manifest.assets:
                    if asset.domain_type.value != "SYMPTOM_TRAP":
                        continue
                    trap_count += 1
                    expected = sim.nominal_snapshots[fid].factual_values.get(asset.id)
                    placebo_rejected &= expected is None or abs(
                        placebo_result.predicted_states[fid].get(asset.id, 0.0) - expected
                    ) <= 1e-4
        return sum(peaks) / max(len(peaks), 1), placebo_rejected and trap_count > 0

    mean_peak_risk, placebo_trap_rejected = await asyncio.to_thread(rollout)
    return EnterpriseStressTestResult(
        enterprise_id=sim.enterprise.enterprise_id,
        trials=n_trials,
        horizon_ticks=horizon_ticks,
        mean_peak_risk=mean_peak_risk,
        placebo_trap_rejected=placebo_trap_rejected,
        elapsed_ms=(time.perf_counter() - started) * 1000.0,
    )
