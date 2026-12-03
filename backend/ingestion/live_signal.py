"""Live enterprise telemetry simulator, CausalTCN streaming scorer, chaos injector, and incident state."""

from __future__ import annotations

from collections import deque
from datetime import datetime, timezone
import math
import random
import threading
import uuid
from typing import Any

import numpy as np
import pandas as pd

from backend.ingestion.factory_loader import LoadedFactory, compute_robust_baseline
from backend.ingestion.stream_replayer import LiveFactoryReplayer
from backend.ml.causal_tcn_infer import score_latest_window
from backend.models.schemas import (
    AutonomousIncidentReport,
    ChaosFaultState,
    ChaosInjectRequest,
    DomainActionType,
    EnterpriseAnalysisReport,
    EnterpriseManifest,
    FactoryAnalysisReport,
    FactoryManifest,
    LiveApplyFixResponse,
    LiveEnterpriseTick,
    ScmSnapshot,
    TelemetryTick,
)

_ACTIONABLE_DOMAINS = frozenset({
    DomainActionType.SOFTWARE_PLC_CONTROL,
    DomainActionType.HARDWARE_MAINTENANCE,
    DomainActionType.PROCESS_OPTIMIZATION,
})

# Multi-root & cross-factory scenarios where correlation ML genuinely struggles vs. CausalTwin
class LiveEnterpriseSimulator:
    """Stateful per-session live telemetry engine with CausalTCN scoring and chaos injection."""

    def __init__(
        self,
        enterprise: EnterpriseManifest,
        loaded_factories: dict[str, LoadedFactory],
        seed: int = 42,
    ) -> None:
        self.enterprise = enterprise
        self.loaded_factories = loaded_factories
        self.manifests: dict[str, FactoryManifest] = {
            fid: lf.manifest for fid, lf in loaded_factories.items()
        }
        self._rng = np.random.default_rng(seed)
        self._py_rng = random.Random(seed)
        self.autonomy_mode = "supervised"
        self.spontaneous_shocks = False
        self.wear_state: dict[str, dict[str, float]] = {}
        self.regime_state: dict[str, dict[str, str]] = {}
        self._z_state: dict[str, dict[str, float]] = {}
        self._chaos_mechanisms: dict[str, str] = {}
        self.lock = threading.RLock()

        self.live_tick: int = 0
        self.chaos_epoch: int = 0
        self.active_stream_id: int = 0
        self.diagnosis_in_flight: bool = False
        self.agent_state: str = "MONITORING"

        self.reference_windows: dict[str, pd.DataFrame] = {}
        self.scms: dict[str, Any] = {}
        self.nominal_snapshots: dict[str, ScmSnapshot] = {}
        self.nominal_rows: dict[str, dict[str, float]] = {}
        self.healthy_baselines: dict[str, dict[str, tuple[float, float]]] = {}
        self.sensor_cols: dict[str, list[str]] = {}
        self.fault_targets: dict[str, dict[str, float]] = {}
        self.tcn_floors: dict[str, float] = {}

        self._ar_noise: dict[str, dict[str, float]] = {}
        self._buffers: dict[str, deque[dict[str, float]]] = {}
        self._tcn_streak: dict[str, int] = {}

        self._active_chaos_offsets: dict[str, dict[str, float]] = {}
        self._applied_fixes: dict[str, dict[str, float]] = {}
        self._external_overrides: dict[str, dict[str, float]] = {}
        self._chaos_ramp_start: int = 0
        self._chaos_state = ChaosFaultState()
        self._last_scenario_name: str = ""

        self.latest_reports: dict[str, FactoryAnalysisReport] = {}
        self.latest_enterprise_report: EnterpriseAnalysisReport | None = None
        self.latest_incident: AutonomousIncidentReport | None = None
        self.incident_log: deque[AutonomousIncidentReport] = deque(maxlen=25)
        self.latest_live_rows: dict[str, pd.Series] = {}

        self._init_factories()

    def _init_factories(self) -> None:
        from backend.causal.discovery import discover_causal_dag
        from backend.causal.scm_engine import LagAlignedInvertibleSCM

        for fid in self.enterprise.factory_ids:
            loaded = self.loaded_factories[fid]
            man = loaded.manifest
            rep = LiveFactoryReplayer(loaded)
            offset = self.enterprise.tick_offsets.get(fid, 0)
            fit_end = min(350 + offset, rep.total_ticks - 1)
            ref_win = rep.get_window(end_tick=fit_end, window_size=min(260, rep.total_ticks))
            self.reference_windows[fid] = ref_win

            dag, _, eff_lags = discover_causal_dag(ref_win, man, max_lag=2)
            scm = LagAlignedInvertibleSCM(man.target_metric, man.yield_metric)
            scm.fit(dag, ref_win, effective_lags=eff_lags)
            self.scms[fid] = scm

            target_col = next(a.csv_column for a in man.assets if a.id == man.target_metric)
            healthy_mask = loaded.df[target_col].astype(float) < 0.2
            base_df = loaded.df[healthy_mask] if int(healthy_mask.sum()) >= 15 else loaded.df.iloc[: min(80, len(loaded.df))]

            baselines: dict[str, tuple[float, float]] = {}
            nom_row: dict[str, float] = {}
            for a in man.assets:
                med, scale = compute_robust_baseline(base_df[a.csv_column])
                baselines[a.id] = (med, scale)
                nom_row[a.id] = float(scm.baseline_medians.get(a.id, med))
            nom_row[man.target_metric] = 0.03
            self.healthy_baselines[fid] = baselines
            self.nominal_rows[fid] = nom_row
            self.nominal_snapshots[fid] = scm.export_scm_snapshot(nom_row)
            self.sensor_cols[fid] = [
                a.id for a in man.assets if a.id not in (man.target_metric, man.yield_metric)
            ]

            # Determine SCM-verified risk-increasing fault direction per actionable asset
            targets: dict[str, float] = {}
            base_risk = float(nom_row[man.target_metric])
            for a in man.assets:
                if a.id in (man.target_metric, man.yield_metric):
                    continue
                span = max(1e-6, a.bounds.max - a.bounds.min)
                lo_cand = max(a.bounds.min, a.bounds.danger_below - 0.05 * span if a.bounds.danger_below is not None else a.bounds.min + 0.1 * span)
                hi_cand = min(a.bounds.max, a.bounds.danger_above + 0.05 * span if a.bounds.danger_above is not None else a.bounds.max - 0.1 * span)
                r_lo = float(scm.evaluate_counterfactual({a.id: lo_cand}, nom_row)[man.target_metric])
                r_hi = float(scm.evaluate_counterfactual({a.id: hi_cand}, nom_row)[man.target_metric])
                if max(r_lo, r_hi) > base_risk + 0.08:
                    targets[a.id] = hi_cand if r_hi >= r_lo else lo_cand
            self.fault_targets[fid] = targets

            self._ar_noise[fid] = {a.id: 0.0 for a in man.assets}
            self.wear_state[fid] = {a.id: 0.0 for a in man.assets}
            self.regime_state[fid] = {a.id: "NOMINAL" for a in man.assets}
            self._z_state[fid] = {a.id: 0.0 for a in man.assets}
            self._buffers[fid] = deque(maxlen=120)
            self._tcn_streak[fid] = 0

        # Seed 35 AR(1) healthy warmup ticks so CausalTCN has full 30-tick sliding windows
        for _ in range(35):
            self._advance_physics(record_only=True)

        # Measure healthy TCN floor per factory for baseline calibration
        for fid in self.enterprise.factory_ids:
            buf_df = pd.DataFrame(list(self._buffers[fid]))
            raw_floor = score_latest_window(
                buf_df,
                self.sensor_cols[fid],
                self.healthy_baselines[fid],
            )
            self.tcn_floors[fid] = raw_floor if raw_floor is not None else 0.55

    def _compute_interventions_for_tick(self) -> dict[str, dict[str, float]]:
        out: dict[str, dict[str, float]] = {}
        ramp_progress = 1.0
        if self._chaos_state.active:
            elapsed = max(0, self.live_tick - self._chaos_ramp_start)
            ramp_progress = min(1.0, 0.30 + 0.25 * elapsed)

        for fid in self.enterprise.factory_ids:
            man = self.manifests[fid]
            nom = self.nominal_rows[fid]
            iv: dict[str, float] = {}
            ar_map = self._ar_noise[fid]
            for a in man.assets:
                if a.id in (man.target_metric, man.yield_metric):
                    continue
                _, scale = self.healthy_baselines[fid][a.id]
                # Small realistic AR(1) inertial fluctuation on healthy baseline
                eps = float(self._rng.normal(0.0, 0.16 * scale))
                ar_val = 0.7 * ar_map[a.id] + math.sqrt(1.0 - 0.49) * eps
                ar_map[a.id] = ar_val

                has_parent = bool(self.scms[fid].parents.get(a.id, []))
                if not has_parent or a.domain_type in _ACTIONABLE_DOMAINS:
                    val = nom[a.id] + ar_val
                    if a.id in self._active_chaos_offsets.get(fid, {}):
                        val = nom[a.id] + self._active_chaos_offsets[fid][a.id] * ramp_progress + ar_val * 0.4
                    if a.id in self._applied_fixes.get(fid, {}):
                        val = self._applied_fixes[fid][a.id] + ar_val * 0.25
                    if a.id in self._external_overrides.get(fid, {}):
                        val = self._external_overrides[fid][a.id]
                    iv[a.id] = float(np.clip(val, a.bounds.min, a.bounds.max))
                elif a.id in self._external_overrides.get(fid, {}):
                    iv[a.id] = float(np.clip(self._external_overrides[fid][a.id], a.bounds.min, a.bounds.max))
                elif a.id in self._active_chaos_offsets.get(fid, {}):
                    val = nom[a.id] + self._active_chaos_offsets[fid][a.id] * ramp_progress
                    iv[a.id] = float(np.clip(val, a.bounds.min, a.bounds.max))
            out[fid] = iv
        return out

    def _advance_physics(self, record_only: bool = False) -> dict[str, dict[str, float]]:
        from backend.causal.enterprise_scm import evaluate_enterprise_counterfactual

        iv_map = self._compute_interventions_for_tick()
        dt = 1.0
        for fid, man in self.manifests.items():
            for asset in man.assets:
                if asset.id in (man.target_metric, man.yield_metric):
                    continue
                aid = asset.id
                med, scale = self.healthy_baselines[fid][aid]
                old = self._z_state[fid][aid]
                z = 0.85 * old + 0.12 * math.sqrt(dt) * float(self._rng.normal())
                if self.spontaneous_shocks and self._rng.random() < 0.002:
                    self.regime_state[fid][aid] = "SHOCKED"
                mode = self.regime_state[fid][aid]
                if mode == "SHOCKED":
                    z += float(self._rng.normal(2.0, 0.2))
                    self.regime_state[fid][aid] = "DEGRADING"
                if self.spontaneous_shocks and self._rng.random() < 0.01:
                    self.wear_state[fid][aid] = min(1.0, self.wear_state[fid][aid] + 0.01)
                wear = self.wear_state[fid][aid]
                self._z_state[fid][aid] = z
                if aid not in self._external_overrides.get(fid, {}):
                    val = iv_map[fid].get(aid, med) + z * scale
                    if wear:
                        val += (asset.bounds.max - asset.bounds.min) * wear * 0.15
                    if aid in self._active_chaos_offsets.get(fid, {}):
                        val += self._active_chaos_offsets[fid][aid] * z * z * 0.01
                    iv_map[fid][aid] = float(np.clip(val, asset.bounds.min, asset.bounds.max))
        eval_res = evaluate_enterprise_counterfactual(
            self.enterprise,
            self.nominal_snapshots,
            self.manifests,
            iv_map,
            tick_index=self.live_tick,
        )
        for fid, state in eval_res.predicted_states.items():
            man = self.manifests[fid]
            # Add tiny measurement noise to observable sensors that aren't clamped
            noisy_state = dict(state)
            for a in man.assets:
                if a.id == man.target_metric:
                    noisy_state[a.id] = float(np.clip(noisy_state[a.id], 0.01, 0.99))
                elif a.id not in self._external_overrides.get(fid, {}) and self.scms[fid].parents.get(a.id):
                    _, scale = self.healthy_baselines[fid][a.id]
                    noisy_state[a.id] = float(
                        np.clip(noisy_state[a.id] + self._ar_noise[fid][a.id] * 0.35, a.bounds.min, a.bounds.max)
                    )
            # Quadratic boundary amplification keeps simulated hazard nonlinear to the fitted SCM.
            proximity = 0.0
            for asset in man.assets:
                span = max(asset.bounds.max - asset.bounds.min, 1e-9)
                value = noisy_state.get(asset.id, 0.0)
                if asset.bounds.danger_above is not None:
                    proximity += max(0.0, (value - asset.bounds.danger_above) / span) ** 2
                if asset.bounds.danger_below is not None:
                    proximity += max(0.0, (asset.bounds.danger_below - value) / span) ** 2
            if proximity:
                noisy_state[man.target_metric] = float(np.clip(noisy_state[man.target_metric] + 2.0 * proximity, 0.01, 0.99))
            self._buffers[fid].append(noisy_state)
            self.latest_live_rows[fid] = pd.Series(noisy_state)
        if not record_only:
            self.live_tick += 1
        return eval_res.predicted_states

    def _calibrated_tcn_score(self, fid: str) -> float:
        buf_df = pd.DataFrame(list(self._buffers[fid]))
        raw = score_latest_window(buf_df, self.sensor_cols[fid], self.healthy_baselines[fid])
        if raw is None:
            return 0.03
        floor = self.tcn_floors.get(fid, 0.55)
        cal = (raw - floor) / max(1.0 - floor, 0.15)
        return round(float(np.clip(cal, 0.01, 0.99)), 4)

    def _build_tick_payload(self, mutate_state: bool = True) -> tuple[LiveEnterpriseTick, bool]:
        from backend.causal.enterprise_scm import compute_noisy_or_risk

        systems: dict[str, TelemetryTick] = {}
        risks: dict[str, float] = {}
        tcn_scores: dict[str, float] = {}
        max_abs_z = 0.0
        tcn_triggered = False

        now_iso = datetime.now(timezone.utc).isoformat()
        for fid in self.enterprise.factory_ids:
            man = self.manifests[fid]
            buf = list(self._buffers[fid])
            cur = buf[-1]
            values: dict[str, float] = {}
            z_scores: dict[str, float] = {}
            anomalous: list[str] = []
            recent: dict[str, list[float]] = {a.id: [] for a in man.assets}
            for row in buf[-15:]:
                for a in man.assets:
                    recent[a.id].append(round(float(row[a.id]), 4))

            for a in man.assets:
                val = float(cur[a.id])
                values[a.id] = round(val, 4)
                med, scale = self.healthy_baselines[fid][a.id]
                z = (val - med) / scale
                z_scores[a.id] = round(float(z), 3)
                if a.id not in (man.target_metric, man.yield_metric):
                    max_abs_z = max(max_abs_z, abs(z))
                    if abs(z) >= 2.2:
                        anomalous.append(a.id)

            risk = float(np.clip(cur[man.target_metric], 0.0, 1.0))
            risks[fid] = risk
            tcn_cal = self._calibrated_tcn_score(fid)
            tcn_scores[fid] = tcn_cal
            streak = self._tcn_streak[fid]
            if mutate_state:
                if tcn_cal >= 0.55 and any(abs(z_scores[c]) >= 2.2 for c in self.sensor_cols[fid]):
                    streak += 1
                else:
                    streak = 0
                self._tcn_streak[fid] = streak
            if streak >= 2:
                tcn_triggered = True

            systems[fid] = TelemetryTick(
                factory_id=fid,
                tick_index=self.live_tick,
                total_ticks=max(1, self.live_tick + 1),
                timestamp=now_iso,
                values=values,
                z_scores=z_scores,
                anomalous_assets=anomalous,
                is_fault_active=(risk >= 0.25 or len(anomalous) >= 2),
                failure_risk=round(risk, 4),
                recent_values=recent,
            )

        overall_risk = compute_noisy_or_risk(risks)
        should_trigger = (
            self.agent_state == "MONITORING"
            and not self.diagnosis_in_flight
            and (overall_risk >= 0.35 or (tcn_triggered and max_abs_z >= 2.2))
        )
        if should_trigger and mutate_state:
            self.agent_state = "ANOMALY_DETECTED"

        # Hide ground-truth injected asset IDs until revealed by agent diagnosis
        visible_chaos = self._chaos_state.model_copy()
        if visible_chaos.active and not visible_chaos.revealed:
            visible_chaos.injected_factory_id = None
            visible_chaos.injected_asset_ids = []

        tick_obj = LiveEnterpriseTick(
            enterprise_id=self.enterprise.enterprise_id,
            live_tick=self.live_tick,
            overall_risk=overall_risk,
            agent_state=self.agent_state,  # type: ignore[arg-type]
            tcn_scores=tcn_scores,
            systems=systems,
            chaos_state=visible_chaos,
            latest_incident=self.latest_incident,
            incident_log=list(self.incident_log),
            autonomy_mode=self.autonomy_mode,
            spontaneous_shocks=self.spontaneous_shocks,
        )
        return tick_obj, should_trigger

    def step_tick(self) -> tuple[LiveEnterpriseTick, dict[str, pd.Series], bool]:
        with self.lock:
            self._advance_physics(record_only=False)
            tick_obj, should_trigger = self._build_tick_payload()
            rows_copy = {fid: ser.copy() for fid, ser in self.latest_live_rows.items()}
            return tick_obj, rows_copy, should_trigger

    def current_snapshot(self) -> LiveEnterpriseTick:
        with self.lock:
            tick_obj, _ = self._build_tick_payload(mutate_state=False)
            return tick_obj

    def set_autonomy_mode(self, autonomy_mode: str) -> LiveEnterpriseTick:
        """Update a session-local, non-actuating monitoring preference."""
        if autonomy_mode not in {"supervised", "autopilot"}:
            raise ValueError("autonomy_mode must be 'supervised' or 'autopilot'.")
        with self.lock:
            self.autonomy_mode = autonomy_mode
            return self.current_snapshot()

    def set_spontaneous_shocks(self, spontaneous_shocks: bool) -> LiveEnterpriseTick:
        """Toggle optional stochastic SHS shocks without advancing simulation time."""
        with self.lock:
            self.spontaneous_shocks = bool(spontaneous_shocks)
            return self.current_snapshot()

    def inject_chaos(self, req: ChaosInjectRequest) -> ChaosFaultState:
        with self.lock:
            self.chaos_epoch += 1
            self._active_chaos_offsets.clear()
            self._chaos_mechanisms.clear()
            for fid in self.wear_state:
                for aid in self.wear_state[fid]:
                    self.wear_state[fid][aid] = 0.0
                    self.regime_state[fid][aid] = "NOMINAL"
                    self._z_state[fid][aid] = 0.0
            self._applied_fixes.clear()
            self._external_overrides.clear()
            self.diagnosis_in_flight = False
            self.agent_state = "MONITORING"

            scenario_name = "Targeted Fault Injection"
            target_fid = req.factory_id
            asset_ids: list[str] = []

            if req.mode == "random" or not target_fid:
                selected = self._py_rng.sample(self.enterprise.factory_ids, min(len(self.enterprise.factory_ids), self._py_rng.randint(1, 3)))
                mechanisms = ("gradual_wear_sde", "abrupt_shock", "bias_drift")
                for selected_fid in selected:
                    candidates = list(self.fault_targets.get(selected_fid, {}))
                    if not candidates:
                        continue
                    selected_assets = self._py_rng.sample(candidates, min(len(candidates), self._py_rng.randint(1, 2)))
                    self._active_chaos_offsets[selected_fid] = {
                        aid: (self.fault_targets[selected_fid][aid] - self.nominal_rows[selected_fid][aid]) * req.severity
                        for aid in selected_assets
                    }
                    mechanism = self._py_rng.choice(mechanisms)
                    for aid in selected_assets:
                        self._chaos_mechanisms[f"{selected_fid}:{aid}"] = mechanism
                        self.regime_state[selected_fid][aid] = "DEGRADING" if mechanism == "gradual_wear_sde" else "SHOCKED"
                        if mechanism == "gradual_wear_sde":
                            self.wear_state[selected_fid][aid] = min(1.0, self.wear_state[selected_fid][aid] + 0.25)
                    asset_ids.extend(selected_assets)
                target_fid = selected[0]
                scenario_name = "Unscripted multi-factory SHS fault"
            else:
                if target_fid not in self.manifests:
                    raise ValueError(f"Unknown factory_id '{target_fid}' for chaos injection.")
                if req.asset_id:
                    if req.asset_id not in self.fault_targets.get(target_fid, {}):
                        raise ValueError(f"Asset '{req.asset_id}' in '{target_fid}' has no verifiable fault target.")
                    asset_ids = [req.asset_id]
                    scenario_name = f"Targeted Fault: {req.asset_id}"
                else:
                    asset_ids = list(self.fault_targets.get(target_fid, {}).keys())[:2]
                    scenario_name = f"Targeted Fault: {target_fid}"

            self._last_scenario_name = scenario_name
            offsets: dict[str, float] = {}
            nom = self.nominal_rows[target_fid]
            for aid in asset_ids:
                ft = self.fault_targets[target_fid].get(aid)
                if ft is not None:
                    offsets[aid] = (ft - nom[aid]) * req.severity
            if req.mode != "random":
                self._active_chaos_offsets[target_fid] = offsets
            self._chaos_ramp_start = self.live_tick
            self._chaos_state = ChaosFaultState(
                active=True,
                scenario_name=scenario_name,
                injected_factory_id=target_fid,
                injected_asset_ids=asset_ids,
                injected_at_tick=self.live_tick,
                revealed=False,
            )
            return self._chaos_state.model_copy()

    def clear_chaos(self) -> LiveEnterpriseTick:
        with self.lock:
            self.chaos_epoch += 1
            self._active_chaos_offsets.clear()
            self._applied_fixes.clear()
            self._external_overrides.clear()
            self.diagnosis_in_flight = False
            self.agent_state = "MONITORING"
            self._chaos_state = ChaosFaultState()
            for fid in self.enterprise.factory_ids:
                self.wear_state[fid] = {aid: 0.0 for aid in self.wear_state[fid]}
                self.regime_state[fid] = {aid: "NOMINAL" for aid in self.regime_state[fid]}
            for fid in self.enterprise.factory_ids:
                self._tcn_streak[fid] = 0
            self._advance_physics(record_only=False)
            tick_obj, _ = self._build_tick_payload()
            return tick_obj

    def ingest_external_values(self, factory_id: str, values: dict[str, float]) -> LiveEnterpriseTick:
        with self.lock:
            if factory_id not in self.manifests:
                raise ValueError(f"Unknown factory_id '{factory_id}' in enterprise '{self.enterprise.enterprise_id}'.")
            man = self.manifests[factory_id]
            asset_ids = {a.id for a in man.assets}
            forbidden = {man.target_metric, man.yield_metric}
            clean: dict[str, float] = {}
            for aid, val in values.items():
                if aid not in asset_ids:
                    raise ValueError(f"Unknown asset_id '{aid}' in factory '{factory_id}'.")
                if aid in forbidden:
                    raise ValueError(f"Cannot push directly onto output metric '{aid}'.")
                fval = float(val)
                if not math.isfinite(fval) or abs(fval) > 1e6:
                    raise ValueError(f"Invalid non-finite or out-of-range value for '{aid}'.")
                clean[aid] = fval

            self._external_overrides.setdefault(factory_id, {}).update(clean)
            if self.agent_state == "RESOLVED":
                self.agent_state = "MONITORING"
            self._advance_physics(record_only=False)
            tick_obj, _ = self._build_tick_payload()
            return tick_obj

    def record_autonomous_diagnosis(
        self,
        epoch_at_start: int,
        detected_tick: int,
        triggered_by: str,
        ent_report: EnterpriseAnalysisReport,
    ) -> AutonomousIncidentReport | None:
        with self.lock:
            if epoch_at_start != self.chaos_epoch:
                return None

            self.latest_enterprise_report = ent_report
            self.latest_reports = dict(ent_report.system_reports)
            root_fid = ent_report.primary_root_factory_id
            root_aid = ent_report.primary_root_asset_id
            root_rep = ent_report.system_reports.get(root_fid) if root_fid else None
            root_label = (
                root_rep.root_causes[0].label
                if root_rep and root_rep.root_causes
                else root_aid
            )

            expected_fid = self._chaos_state.injected_factory_id if self._chaos_state.active else None
            expected_assets = list(self._chaos_state.injected_asset_ids) if self._chaos_state.active else []
            hit: bool | None = None
            latency_ticks: int | None = None
            if self._chaos_state.active:
                self._chaos_state.revealed = True
                latency_ticks = max(0, detected_tick - self._chaos_state.injected_at_tick)
                discovered_roots = {rc.asset_id for rc in (root_rep.root_causes if root_rep else [])}
                hit = (root_fid == expected_fid) and bool(discovered_roots.intersection(expected_assets))

            foil = root_rep.correlation_foil if root_rep else None
            cits = [c for act in (root_rep.dispatch_actions if root_rep else []) for c in act.citations][:4]
            causal_relief_pct = (
                round(root_rep.joint_risk_reduction * 100.0, 1) if root_rep else 0.0
            )
            foil_relief_pct = (
                round(foil.causal_relief_delta * 100.0, 1) if foil else 0.0
            )

            inc = AutonomousIncidentReport(
                incident_id=f"INC-{uuid.uuid4().hex[:6].upper()}",
                status="DIAGNOSED",
                detected_at_tick=detected_tick,
                detection_latency_ticks=latency_ticks,
                triggered_by="causal_tcn_onnx" if triggered_by == "causal_tcn_onnx" else "failure_risk",
                diagnosed_root_factory_id=root_fid,
                diagnosed_root_asset_id=root_aid,
                diagnosed_root_label=root_label,
                chaos_ground_truth_hit=hit,
                chaos_expected_factory_id=expected_fid,
                chaos_expected_asset_ids=expected_assets,
                baseline_risk=round(ent_report.overall_risk, 4),
                overall_risk=round(ent_report.overall_risk, 4),
                foil_asset_label=foil.top_correlated_label if foil else "",
                foil_relief_pct=foil_relief_pct,
                causal_relief_pct=causal_relief_pct,
                summary=root_rep.executive_summary if root_rep else "Anomaly detected across enterprise.",
                citations=cits,
                timestamp=datetime.now(timezone.utc).isoformat(),
            )
            self.latest_incident = inc
            self.incident_log.appendleft(inc)
            self.agent_state = "ACTION_READY"
            self.diagnosis_in_flight = False
            return inc

    def apply_fix(self, strategy: str, factory_id: str | None = None) -> LiveApplyFixResponse:
        with self.lock:
            target_fid = (
                factory_id
                or (self.latest_enterprise_report.primary_root_factory_id if self.latest_enterprise_report else None)
                or self.enterprise.factory_ids[0]
            )
            rep = self.latest_reports.get(target_fid)
            if rep is None:
                raise ValueError(f"No live diagnosis available yet for '{target_fid}'. Run or wait for detection first.")

            cur_tick = self.current_snapshot()
            risk_before = cur_tick.systems[target_fid].failure_risk
            applied: dict[str, float] = {}
            physically_actuatable = True

            if strategy == "foil":
                foil_aid = rep.correlation_foil.top_correlated_asset
                man = self.manifests[target_fid]
                foil_asset = next((a for a in man.assets if a.id == foil_aid), None)
                if foil_asset is not None and foil_asset.domain_type in _ACTIONABLE_DOMAINS:
                    nom_val = self.nominal_rows[target_fid][foil_aid]
                    self._active_chaos_offsets.get(target_fid, {}).pop(foil_aid, None)
                    self._external_overrides.get(target_fid, {}).pop(foil_aid, None)
                    self._applied_fixes.setdefault(target_fid, {})[foil_aid] = nom_val
                    applied[foil_aid] = round(nom_val, 3)
                else:
                    physically_actuatable = False

                self._advance_physics(record_only=False)
                after_tick, _ = self._build_tick_payload()
                risk_after = after_tick.systems[target_fid].failure_risk
                if self.latest_incident is not None:
                    self.latest_incident.status = "FOIL_TESTED"
                    self.latest_incident.overall_risk = after_tick.overall_risk

                msg = (
                    f"Standard AI targeted {rep.correlation_foil.top_correlated_label} (sensor/symptom only — not an actuator). "
                    f"Physical risk stayed at {risk_after * 100:.1f}%."
                    if not physically_actuatable
                    else f"Standard AI adjusted {rep.correlation_foil.top_correlated_label} alone to {list(applied.values())[0]}; "
                    f"factory risk moved from {risk_before * 100:.1f}% to {risk_after * 100:.1f}%."
                )
                return LiveApplyFixResponse(
                    strategy="foil",
                    factory_id=target_fid,
                    applied_interventions=applied,
                    physically_actuatable=physically_actuatable,
                    risk_before=round(risk_before, 4),
                    risk_after=round(risk_after, 4),
                    overall_risk_after=after_tick.overall_risk,
                    summary=msg,
                )

            # A causal full reset represents completed corrective maintenance.
            self.wear_state[target_fid] = {aid: 0.0 for aid in self.wear_state[target_fid]}
            self.regime_state[target_fid] = {aid: "NOMINAL" for aid in self.regime_state[target_fid]}

            # CausalTwin SLSQP joint recourse across faulted factory (and any active root actions)
            for act in rep.dispatch_actions:
                if act.recommended_value is not None:
                    self._active_chaos_offsets.get(target_fid, {}).pop(act.asset_id, None)
                    self._external_overrides.get(target_fid, {}).pop(act.asset_id, None)
                    self._applied_fixes.setdefault(target_fid, {})[act.asset_id] = float(act.recommended_value)
                    applied[act.asset_id] = round(float(act.recommended_value), 3)

            # Clear any remaining injected fault offsets on target_fid once joint causal fix is applied
            self._active_chaos_offsets.pop(target_fid, None)
            self._chaos_state.active = False
            self._advance_physics(record_only=False)
            after_tick, _ = self._build_tick_payload()
            risk_after = after_tick.systems[target_fid].failure_risk
            self.agent_state = "RESOLVED"
            if self.latest_incident is not None:
                self.latest_incident.status = "REMEDIATED"
                self.latest_incident.overall_risk = after_tick.overall_risk

            return LiveApplyFixResponse(
                strategy="causal",
                factory_id=target_fid,
                applied_interventions=applied,
                physically_actuatable=True,
                risk_before=round(risk_before, 4),
                risk_after=round(risk_after, 4),
                overall_risk_after=after_tick.overall_risk,
                summary=(
                    f"CausalTwin applied {len(applied)} bounded SLSQP fix(es) on {target_fid}, "
                    f"cutting factory risk from {risk_before * 100:.1f}% to {risk_after * 100:.1f}% "
                    f"(enterprise risk {after_tick.overall_risk * 100:.1f}%)."
                ),
            )
