"""Real-time Generalized SHS Enterprise Telemetry Simulator, Unscripted Chaos & Atomic CAS Auto-Pilot (v4.0)."""

from __future__ import annotations

import copy
import math
import random
import threading
from collections import deque
from datetime import datetime, timezone
from typing import Any, Literal

import numpy as np
import pandas as pd

from backend.causal.enterprise_scm import compute_noisy_or_risk
from backend.causal.recourse_optimizer import compute_slew_schedule
from backend.causal.scm_engine import ACTIONABLE_DOMAINS, LagAlignedInvertibleSCM
from backend.ingestion.factory_loader import LoadedFactory, compute_robust_baseline
from backend.ml.causal_tcn_infer import predict_causal_tcn_risk
from backend.models.schemas import (
    AutonomousIncidentReport,
    BlackboardMessage,
    ChaosFaultState,
    ChaosInjectRequest,
    DispatchActionKind,
    DomainActionType,
    EnterpriseAnalysisReport,
    EnterpriseManifest,
    EpisodeRecord,
    FactoryAnalysisReport,
    FactoryManifest,
    LiveApplyFixResponse,
    LiveEnterpriseTick,
    RagCitation,
    TelemetryTick,
)

# Retained named presets for targeted demo calls alongside dynamic unscripted 1..3-factory chaos
CHAOS_SCENARIOS: list[dict[str, Any]] = [
    {
        "name": "Boiler Feedwater Trip -> Chemical & Assembly Cascade",
        "factory_id": "apex_utilities",
        "offsets": {"Feedwater_Valve_Pos": -25.0, "Turbine_Inlet_Valve": -18.0},
    },
    {
        "name": "Cooling Loop Pump Cavitation -> Thermal Cascade",
        "factory_id": "skab_water_loop",
        "offsets": {"Pressure": -0.65, "Thermocouple": 10.5},
    },
    {
        "name": "Assembly Coating Multi-Root PLC + Bearing Fault",
        "factory_id": "multistage_line",
        "offsets": {"Inlet_PID_Setpoint": 24.0, "Pump_Bearing_Wear": 1.15},
    },
    {
        "name": "Robotics Cell Servo Bus Brownout + Joint-3 Overload",
        "factory_id": "apex_robotics_cell",
        "offsets": {"Servo_Bus_Voltage": -45.0, "Cycle_Speed_Override": 26.0, "Joint3_Motor_Torque": 30.0},
    },
]

_MAX_EPISODES = 25
_MAX_INCIDENTS = 20
_MAX_HISTORY = 60


class LiveEnterpriseSimulator:
    """Thread-safe Generalized SHS multi-factory simulator with deadbanded nonlinear hazard and CAS Auto-Pilot."""

    def __init__(
        self,
        enterprise: EnterpriseManifest,
        loaded_factories: dict[str, LoadedFactory],
        seed: int = 2026,
    ) -> None:
        self.lock = threading.RLock()
        self.enterprise = enterprise
        self.loaded_factories = loaded_factories
        self.manifests: dict[str, FactoryManifest] = {fid: lf.manifest for fid, lf in loaded_factories.items()}
        self.rng = random.Random(seed)

        self.live_tick = 0
        self.active_stream_id = 0
        self.chaos_epoch = 0
        self.agent_state: Literal[
            "MONITORING", "ANOMALY_DETECTED", "DIAGNOSING", "ACTION_READY", "AWAITING_LOTO", "RESOLVED"
        ] = "MONITORING"
        self.agent_states: dict[str, str] = {fid: "MONITORING" for fid in enterprise.factory_ids}
        self.awaiting_loto_assets: dict[str, list[str]] = {fid: [] for fid in enterprise.factory_ids}
        self.autonomy_mode: Literal["supervised", "autopilot"] = "supervised"
        self.spontaneous_shocks: bool = False
        self.diagnosis_in_flight = False
        self._last_diagnosis_tick = -999
        self._incident_seq = 0
        self._episode_seq = 0

        self.baselines: dict[str, dict[str, tuple[float, float]]] = {}
        self.reference_windows: dict[str, pd.DataFrame] = {}
        self.history: dict[str, dict[str, deque[float]]] = {}
        self.scms: dict[str, LagAlignedInvertibleSCM] = {}
        self._nominal_rows: dict[str, pd.Series] = {}

        # Generalized SHS latent state: z-space OU state, wear w_i in [0,1], discrete mode q_i, calibrated sigma_est
        self._z_state: dict[str, dict[str, float]] = {}
        self._wear_state: dict[str, dict[str, float]] = {}
        self._regime_modes: dict[str, str] = {fid: "NOMINAL" for fid in enterprise.factory_ids}
        self._sigma_est_scale: dict[str, float] = {fid: 1.0 for fid in enterprise.factory_ids}

        # Active multi-tick PLC/process slew ramps: fid -> asset_id -> {target, slew_max, steps_left, total_steps}
        self._active_ramps: dict[str, dict[str, dict[str, float]]] = {fid: {} for fid in enterprise.factory_ids}
        self._active_ramp_progress: dict[str, float] = {}

        self._active_chaos_offsets: dict[str, dict[str, float]] = {fid: {} for fid in enterprise.factory_ids}
        self._active_bias_drift: dict[str, dict[str, float]] = {fid: {} for fid in enterprise.factory_ids}
        self._external_overrides: dict[str, dict[str, float]] = {fid: {} for fid in enterprise.factory_ids}
        self._chaos_state = ChaosFaultState()
        self._scenario_cursor = 0

        self.latest_live_rows: dict[str, pd.Series] = {}
        self.latest_reports: dict[str, FactoryAnalysisReport] = {}
        self.latest_enterprise_report: EnterpriseAnalysisReport | None = None
        self.latest_incident: AutonomousIncidentReport | None = None
        self.incident_log: list[AutonomousIncidentReport] = []
        self.episode_ledger: deque[EpisodeRecord] = deque(maxlen=_MAX_EPISODES)

        self._bootstrap_models()

    def _bootstrap_models(self) -> None:
        from backend.causal.discovery import discover_causal_dag

        for fid in self.enterprise.factory_ids:
            lf = self.loaded_factories[fid]
            man = lf.manifest
            df = lf.df
            self.reference_windows[fid] = df.iloc[: min(len(df), 380)].copy()

            if man.target_metric in df.columns and int((df[man.target_metric] < 0.2).sum()) >= 15:
                base_df = df[df[man.target_metric] < 0.2]
            else:
                base_df = df.iloc[: min(100, max(20, len(df) // 4))]

            self.baselines[fid] = {}
            self.history[fid] = {}
            self._z_state[fid] = {}
            self._wear_state[fid] = {}
            nom_vals: dict[str, float] = {}

            for asset in man.assets:
                med, scale = compute_robust_baseline(base_df[asset.id])
                safe_scale = max(scale, 0.02 * max(asset.bounds.max - asset.bounds.min, 1e-4), 1e-4)
                self.baselines[fid][asset.id] = (med, safe_scale)
                nom_vals[asset.id] = med if asset.id != man.target_metric else min(0.025, max(0.015, med))
                self.history[fid][asset.id] = deque([nom_vals[asset.id]] * 12, maxlen=_MAX_HISTORY)
                self._z_state[fid][asset.id] = 0.0
                self._wear_state[fid][asset.id] = 0.0

            self._nominal_rows[fid] = pd.Series(nom_vals)
            dag, _, eff_lags = discover_causal_dag(self.reference_windows[fid], man, max_lag=2)
            scm = LagAlignedInvertibleSCM(man.target_metric, man.yield_metric)
            scm.fit(dag, self.reference_windows[fid], effective_lags=eff_lags)
            self.scms[fid] = scm
            self.latest_live_rows[fid] = self._nominal_rows[fid].copy()

    def _next_incident_id(self) -> str:
        self._incident_seq += 1
        return f"INC-{self.live_tick:04d}-{self._incident_seq:02d}"

    def _next_episode_id(self) -> str:
        self._episode_seq += 1
        return f"EP-{self.live_tick:04d}-{self._episode_seq:03d}"

    def _compute_tick_rows(self, advance_dynamics: bool = True) -> dict[str, pd.Series]:
        """Advance standardized z-space SHS dynamics + wear + multi-tick ramps + cross-factory cascades."""
        dt = 0.25
        theta = 0.45
        sigma_w = 0.22
        rows: dict[str, pd.Series] = {}
        boundary_offsets: dict[str, dict[str, float]] = {fid: {} for fid in self.enterprise.factory_ids}

        # Optional spontaneous SHS shocks when enabled by user
        if advance_dynamics and self.spontaneous_shocks and not self._chaos_state.active and self.rng.random() < 0.045:
            cand_fid = self.rng.choice(self.enterprise.factory_ids)
            man = self.manifests[cand_fid]
            drivers = [a for a in man.assets if a.domain_type in ACTIONABLE_DOMAINS]
            if drivers:
                drv = self.rng.choice(drivers)
                span = max(drv.bounds.max - drv.bounds.min, 1e-4)
                sign = -1.0 if (drv.bounds.danger_below is not None and drv.bounds.danger_above is None) else 1.0
                self._wear_state[cand_fid][drv.id] = min(1.0, self._wear_state[cand_fid].get(drv.id, 0.0) + 0.35)
                self._active_chaos_offsets[cand_fid][drv.id] = (
                    self._active_chaos_offsets[cand_fid].get(drv.id, 0.0) + sign * 0.26 * span
                )
                self._regime_modes[cand_fid] = "DEGRADING"

        # Step active multi-tick PLC/process slew ramps
        if advance_dynamics:
            for fid in self.enterprise.factory_ids:
                ramps = self._active_ramps.get(fid, {})
                done_keys: list[str] = []
                total_prog = 0.0
                ramp_count = 0
                for aid, rinfo in ramps.items():
                    cur_off = self._active_chaos_offsets[fid].get(aid, 0.0)
                    slew = float(rinfo["slew_max"])
                    if abs(cur_off) <= slew + 1e-5:
                        self._active_chaos_offsets[fid].pop(aid, None)
                        self._active_bias_drift[fid].pop(aid, None)
                        rinfo["steps_left"] = 0.0
                        done_keys.append(aid)
                        total_prog += 1.0
                    else:
                        step_dir = -1.0 if cur_off > 0 else 1.0
                        self._active_chaos_offsets[fid][aid] = cur_off + step_dir * slew
                        rinfo["steps_left"] = max(0.0, float(rinfo["steps_left"]) - 1.0)
                        tot = max(1.0, float(rinfo["total_steps"]))
                        total_prog += max(0.0, min(1.0, 1.0 - rinfo["steps_left"] / tot))
                    ramp_count += 1
                for k in done_keys:
                    ramps.pop(k, None)
                if ramp_count > 0:
                    self._active_ramp_progress[fid] = round(total_prog / ramp_count, 3)
                else:
                    self._active_ramp_progress.pop(fid, None)

        for fid in self.enterprise.topo_order:
            man = self.manifests[fid]
            scm = self.scms[fid]
            nom = self._nominal_rows[fid]
            interventions: dict[str, float] = {}
            max_z_abs = 0.0
            max_wear = 0.0
            quad_hazard = 0.0

            for asset in man.assets:
                if asset.id in (man.target_metric, man.yield_metric):
                    continue
                med, scale = self.baselines[fid][asset.id]
                z_prev = self._z_state[fid].get(asset.id, 0.0)
                w_val = self._wear_state[fid].get(asset.id, 0.0)

                if advance_dynamics:
                    drift_inc = self._active_bias_drift[fid].get(asset.id, 0.0)
                    if abs(drift_inc) > 1e-6:
                        self._active_chaos_offsets[fid][asset.id] = (
                            self._active_chaos_offsets[fid].get(asset.id, 0.0) + drift_inc
                        )
                    if w_val > 0.02 and self._regime_modes.get(fid) != "NOMINAL":
                        w_val = min(1.0, w_val + 0.015)
                        self._wear_state[fid][asset.id] = w_val
                    eps = self.rng.gauss(0.0, 1.0)
                    z_next = (1.0 - theta * dt) * z_prev + sigma_w * math.sqrt(dt) * eps
                    z_next = float(np.clip(z_next, -1.1, 1.1))
                    self._z_state[fid][asset.id] = z_next
                else:
                    z_next = z_prev

                chaos_off = self._active_chaos_offsets[fid].get(asset.id, 0.0)
                span = max(asset.bounds.max - asset.bounds.min, 1e-4)
                wear_sign = -1.0 if (asset.bounds.danger_below is not None and asset.bounds.danger_above is None) else 1.0
                wear_shift = wear_sign * w_val * 0.34 * span if w_val > 0.01 else 0.0

                if asset.id in self._external_overrides[fid]:
                    target_val = self._external_overrides[fid][asset.id]
                    interventions[asset.id] = float(np.clip(target_val, asset.bounds.min, asset.bounds.max))
                elif abs(chaos_off) > 1e-6 or abs(wear_shift) > 1e-6:
                    target_val = float(nom[asset.id]) + chaos_off + wear_shift + 0.35 * z_next * scale
                    interventions[asset.id] = float(np.clip(target_val, asset.bounds.min, asset.bounds.max))
                elif scm.dag is not None and scm.dag.in_degree(asset.id) == 0:
                    target_val = float(nom[asset.id]) + 0.35 * z_next * scale
                    interventions[asset.id] = float(np.clip(target_val, asset.bounds.min, asset.bounds.max))

                max_wear = max(max_wear, w_val)

            cf = scm.evaluate_counterfactual(
                interventions,
                nom,
                exogenous_offsets=boundary_offsets[fid] if boundary_offsets[fid] else None,
            )

            # Apply deadbanded (|z| >= 1.25) nonlinear quadratic proximity hazard to eliminate inverse crime
            # while keeping healthy 5-factory noisy-OR strictly < 0.20 (0 false alarms over 40 ticks).
            for asset in man.assets:
                if asset.id in (man.target_metric, man.yield_metric):
                    continue
                val = float(np.clip(cf.get(asset.id, float(nom[asset.id])), asset.bounds.min, asset.bounds.max))
                cf[asset.id] = val
                med, scale = self.baselines[fid][asset.id]
                z_val = abs(val - med) / max(scale, 1e-4)
                max_z_abs = max(max_z_abs, z_val)
                if z_val >= 1.25:
                    prox = z_val - 1.25
                    quad_hazard += 0.085 * (prox ** 2)
                if asset.bounds.danger_above is not None and val > asset.bounds.danger_above:
                    overshoot = (val - asset.bounds.danger_above) / max(asset.bounds.max - asset.bounds.danger_above, 1e-3)
                    quad_hazard += 0.45 * (overshoot ** 2) + 0.18
                if asset.bounds.danger_below is not None and val < asset.bounds.danger_below:
                    undershoot = (asset.bounds.danger_below - val) / max(asset.bounds.danger_below - asset.bounds.min, 1e-3)
                    quad_hazard += 0.45 * (undershoot ** 2) + 0.18

            scm_risk = float(np.clip(cf.get(man.target_metric, 0.025), 0.015, 0.995))
            if quad_hazard > 0.0 or max_wear > 0.15:
                shs_risk = 1.0 - math.exp(-(quad_hazard + 0.55 * (max_wear ** 2)))
                combined_risk = float(np.clip(max(scm_risk, shs_risk), 0.02, 0.995))
            else:
                # Calm healthy floor (~0.024 -> 5-factory noisy-OR ~11.4% < 20%, zero false alarms)
                combined_risk = float(np.clip(min(scm_risk, 0.028), 0.018, 0.032))
            cf[man.target_metric] = combined_risk

            if max_wear >= 0.35 or combined_risk >= 0.55:
                self._regime_modes[fid] = "SHOCKED" if combined_risk >= 0.65 else "DEGRADING"
            elif combined_risk < 0.15 and max_wear < 0.05:
                self._regime_modes[fid] = "NOMINAL"

            rows[fid] = pd.Series(cf)

            # Propagate deviations downstream along enterprise tie-lines
            for lnk in self.enterprise.inter_system_links:
                if lnk.source_factory_id != fid:
                    continue
                src_dev = float(cf.get(lnk.source_asset_id, float(nom[lnk.source_asset_id]))) - float(
                    nom[lnk.source_asset_id]
                )
                if abs(src_dev) > 1e-4:
                    dst_map = boundary_offsets.setdefault(lnk.target_factory_id, {})
                    dst_map[lnk.target_asset_id] = dst_map.get(lnk.target_asset_id, 0.0) + src_dev * float(lnk.gain)

        return rows

    def _build_tick_payload(self, rows: dict[str, pd.Series], mutate_state: bool = True) -> tuple[LiveEnterpriseTick, bool]:
        systems: dict[str, TelemetryTick] = {}
        tcn_scores: dict[str, float] = {}
        risks: dict[str, float] = {}
        now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

        for fid in self.enterprise.factory_ids:
            man = self.manifests[fid]
            row = rows[fid]
            vals: dict[str, float] = {}
            z_scores: dict[str, float] = {}
            anomalous: list[str] = []
            recent_vals: dict[str, list[float]] = {}

            for asset in man.assets:
                v = float(row[asset.id])
                vals[asset.id] = round(v, 4)
                med, scale = self.baselines[fid][asset.id]
                z = (v - med) / max(scale, 1e-4)
                z_scores[asset.id] = round(float(z), 3)
                if mutate_state:
                    self.history[fid][asset.id].append(v)
                recent_vals[asset.id] = [round(x, 4) for x in list(self.history[fid][asset.id])[-15:]]
                if asset.id not in (man.target_metric, man.yield_metric) and abs(z) >= 2.2:
                    anomalous.append(asset.id)

            risk = float(np.clip(row[man.target_metric], 0.0, 1.0))
            risks[fid] = risk
            hist_df = pd.DataFrame({aid: list(self.history[fid][aid]) for aid in self.history[fid]})
            try:
                tcn_r = float(predict_causal_tcn_risk(hist_df, man))
            except Exception:
                tcn_r = risk
            tcn_scores[fid] = round(float(np.clip(tcn_r, 0.0, 1.0)), 4)

            systems[fid] = TelemetryTick(
                factory_id=fid,
                tick_index=self.live_tick,
                total_ticks=max(self.live_tick + 1, 240),
                timestamp=now_iso,
                values=vals,
                z_scores=z_scores,
                anomalous_assets=anomalous,
                is_fault_active=(risk >= 0.25 or len(anomalous) >= 2),
                failure_risk=round(risk, 4),
                recent_values=recent_vals,
            )

        overall_risk = compute_noisy_or_risk(risks)
        should_trigger = False

        if mutate_state:
            any_loto_waiting = any(len(v) > 0 for v in self.awaiting_loto_assets.values())
            any_ramp_active = any(len(v) > 0 for v in self._active_ramps.values())
            has_unhandled_fault = any(
                risks[fid] >= 0.30 and self.agent_states.get(fid) not in ("AWAITING_LOTO", "DIAGNOSING")
                for fid in self.enterprise.factory_ids
            )
            if (
                has_unhandled_fault
                and not self.diagnosis_in_flight
                and not any_ramp_active
                and (self.live_tick - self._last_diagnosis_tick) >= 4
                and self.agent_state not in ("ACTION_READY", "DIAGNOSING", "AWAITING_LOTO")
            ):
                self.agent_state = "ANOMALY_DETECTED"
                should_trigger = True
            elif overall_risk < 0.18 and not any_loto_waiting and self.agent_state not in ("DIAGNOSING",):
                if self.agent_state in ("RESOLVED", "ACTION_READY", "ANOMALY_DETECTED"):
                    self.agent_state = "MONITORING"
                for fid in self.enterprise.factory_ids:
                    if self.agent_states.get(fid) != "AWAITING_LOTO":
                        self.agent_states[fid] = "MONITORING"

        tick_obj = LiveEnterpriseTick(
            enterprise_id=self.enterprise.enterprise_id,
            live_tick=self.live_tick,
            overall_risk=overall_risk,
            agent_state=self.agent_state,
            tcn_scores=tcn_scores,
            systems=systems,
            chaos_state=self._chaos_state.model_copy(deep=True),
            latest_incident=self.latest_incident.model_copy(deep=True) if self.latest_incident else None,
            incident_log=[inc.model_copy(deep=True) for inc in self.incident_log[-8:]],
            autonomy_mode=self.autonomy_mode,
            spontaneous_shocks=self.spontaneous_shocks,
            agent_states=dict(self.agent_states),
            awaiting_loto_assets={k: list(v) for k, v in self.awaiting_loto_assets.items() if v},
            wear_levels={
                fid: {aid: round(w, 3) for aid, w in wmap.items() if w > 0.01}
                for fid, wmap in self._wear_state.items()
            },
            regime_modes=dict(self._regime_modes),
            episode_ledger=[ep.model_copy(deep=True) for ep in list(self.episode_ledger)[-12:]],
            active_ramp_progress=dict(self._active_ramp_progress),
        )
        return tick_obj, should_trigger

    def step_tick(self) -> tuple[LiveEnterpriseTick, dict[str, pd.Series], bool]:
        """Advance live simulator by 1 SHS tick and return (tick_payload, live_rows, should_trigger)."""
        with self.lock:
            self.live_tick += 1
            rows = self._compute_tick_rows(advance_dynamics=True)
            self.latest_live_rows = {fid: r.copy() for fid, r in rows.items()}
            tick_obj, should_trigger = self._build_tick_payload(rows, mutate_state=True)
            return tick_obj, {fid: r.copy() for fid, r in rows.items()}, should_trigger

    def current_snapshot(self) -> LiveEnterpriseTick:
        """Read current live state snapshot without advancing physics or mutating state."""
        with self.lock:
            rows = {fid: r.copy() for fid, r in self.latest_live_rows.items()}
            tick_obj, _ = self._build_tick_payload(rows, mutate_state=False)
            return tick_obj

    def set_autonomy_mode(self, mode: Literal["supervised", "autopilot"]) -> LiveEnterpriseTick:
        """Update session autonomy mode (supervised vs. atomic CAS autopilot with LOTO gating)."""
        with self.lock:
            self.autonomy_mode = mode
            return self.current_snapshot()

    def set_spontaneous_shocks(self, enabled: bool) -> LiveEnterpriseTick:
        """Enable or disable real spontaneous SHS wear/shock transitions for this session."""
        with self.lock:
            self.spontaneous_shocks = bool(enabled)
            return self.current_snapshot()

    def inject_chaos(self, req: ChaosInjectRequest) -> ChaosFaultState:
        """Inject either unscripted 1..3-factory SHS chaos or a targeted fault."""
        with self.lock:
            self.chaos_epoch += 1
            self.diagnosis_in_flight = False
            self._last_diagnosis_tick = -999
            self.agent_state = "MONITORING"
            for fid in self.enterprise.factory_ids:
                self._active_chaos_offsets[fid] = {}
                self._active_bias_drift[fid] = {}
                self._active_ramps[fid] = {}
                self._wear_state[fid] = {aid: 0.0 for aid in self._wear_state[fid]}
                self.awaiting_loto_assets[fid] = []
                self.agent_states[fid] = "MONITORING"
                self._regime_modes[fid] = "NOMINAL"
            self._active_ramp_progress.clear()

            severity = float(req.severity)
            injected_fids: list[str] = []
            injected_by_factory: dict[str, list[str]] = {}
            mech = "abrupt_shock"
            scenario_name = ""

            if req.mode == "targeted":
                fid = req.factory_id or self.enterprise.factory_ids[0]
                if fid not in self.manifests:
                    raise ValueError(f"Unknown factory_id '{fid}' in enterprise '{self.enterprise.enterprise_id}'.")
                man = self.manifests[fid]
                asset = next((a for a in man.assets if a.id == req.asset_id), None) if req.asset_id else None
                if req.asset_id and asset is None:
                    raise ValueError(f"Unknown asset_id '{req.asset_id}' in factory '{fid}'.")
                if asset is None:
                    asset = next((a for a in man.assets if a.domain_type in ACTIONABLE_DOMAINS), man.assets[0])
                span = max(asset.bounds.max - asset.bounds.min, 1e-4)
                sign = -1.0 if (asset.bounds.danger_below is not None and asset.bounds.danger_above is None) else 1.0
                self._active_chaos_offsets[fid][asset.id] = sign * 0.34 * span * severity
                if asset.domain_type == DomainActionType.HARDWARE_MAINTENANCE:
                    self._wear_state[fid][asset.id] = min(1.0, 0.72 * severity)
                injected_fids = [fid]
                injected_by_factory[fid] = [asset.id]
                scenario_name = f"Targeted Fault: {man.factory_name} ({asset.label})"
            else:
                # Dynamic unscripted 1..3-factory chaos across all factories including apex_robotics_cell
                mech = self.rng.choice(["gradual_wear_sde", "abrupt_shock", "bias_drift"])
                k = self.rng.choice([1, 2, min(3, len(self.enterprise.factory_ids))])
                injected_fids = self.rng.sample(list(self.enterprise.factory_ids), k=k)
                names: list[str] = []
                for fid in injected_fids:
                    man = self.manifests[fid]
                    drivers = [a for a in man.assets if a.domain_type in ACTIONABLE_DOMAINS]
                    if not drivers:
                        continue
                    n_drv = min(len(drivers), self.rng.choice([1, 2]))
                    picked = self.rng.sample(drivers, k=n_drv)
                    injected_by_factory[fid] = [a.id for a in picked]
                    for drv in picked:
                        span = max(drv.bounds.max - drv.bounds.min, 1e-4)
                        sign = -1.0 if (drv.bounds.danger_below is not None and drv.bounds.danger_above is None) else 1.0
                        if mech == "gradual_wear_sde":
                            self._wear_state[fid][drv.id] = min(1.0, 0.65 * severity)
                            self._active_chaos_offsets[fid][drv.id] = sign * 0.24 * span * severity
                        elif mech == "bias_drift":
                            self._active_chaos_offsets[fid][drv.id] = sign * 0.22 * span * severity
                            self._active_bias_drift[fid][drv.id] = sign * 0.03 * span * severity
                        else:
                            self._active_chaos_offsets[fid][drv.id] = sign * 0.35 * span * severity
                            if drv.domain_type == DomainActionType.HARDWARE_MAINTENANCE:
                                self._wear_state[fid][drv.id] = min(1.0, 0.70 * severity)
                    self._regime_modes[fid] = "DEGRADING" if mech == "gradual_wear_sde" else "SHOCKED"
                    names.append(man.factory_name)
                scenario_name = f"Unscripted {mech} ({len(injected_fids)} plant{'s' if len(injected_fids) > 1 else ''}: {', '.join(names[:2])})"

            primary_fid = injected_fids[0]
            all_assets = [aid for aids in injected_by_factory.values() for aid in aids]
            self._chaos_state = ChaosFaultState(
                active=True,
                scenario_name=scenario_name,
                injected_factory_id=primary_fid,
                injected_asset_ids=all_assets,
                injected_factory_ids=injected_fids,
                injected_assets_by_factory=injected_by_factory,
                fault_mechanism=mech,
                injected_at_tick=self.live_tick,
                revealed=False,
            )

            rows = self._compute_tick_rows(advance_dynamics=False)
            self.latest_live_rows = {fid: r.copy() for fid, r in rows.items()}
            return self._chaos_state.model_copy(deep=True)

    def clear_chaos(self) -> LiveEnterpriseTick:
        """Reset all chaos offsets, wear, ramps, LOTO waits, and overrides back to healthy nominal state."""
        with self.lock:
            self.chaos_epoch += 1
            self.diagnosis_in_flight = False
            self.agent_state = "MONITORING"
            self._chaos_state = ChaosFaultState()
            for fid in self.enterprise.factory_ids:
                self._active_chaos_offsets[fid] = {}
                self._active_bias_drift[fid] = {}
                self._active_ramps[fid] = {}
                self._external_overrides[fid] = {}
                self._wear_state[fid] = {aid: 0.0 for aid in self._wear_state[fid]}
                self.awaiting_loto_assets[fid] = []
                self.agent_states[fid] = "MONITORING"
                self._regime_modes[fid] = "NOMINAL"
            self._active_ramp_progress.clear()
            rows = self._compute_tick_rows(advance_dynamics=False)
            self.latest_live_rows = {fid: r.copy() for fid, r in rows.items()}
            tick_obj, _ = self._build_tick_payload(rows, mutate_state=False)
            return tick_obj

    def ingest_external_values(self, factory_id: str, values: dict[str, float]) -> LiveEnterpriseTick:
        """Validate finite numeric sensor pushes against manifest and inject immediately."""
        with self.lock:
            if factory_id not in self.manifests:
                raise ValueError(f"Unknown factory_id '{factory_id}'.")
            man = self.manifests[factory_id]
            valid_ids = {a.id for a in man.assets if a.id not in (man.target_metric, man.yield_metric)}
            for k, v in values.items():
                if k not in valid_ids:
                    raise ValueError(f"Unknown or non-writable asset_id '{k}' in factory '{factory_id}'.")
                if not isinstance(v, (int, float)) or not math.isfinite(float(v)):
                    raise ValueError(f"Non-finite sensor reading for '{k}'.")
                self._external_overrides[factory_id][k] = float(v)
            rows = self._compute_tick_rows(advance_dynamics=False)
            self.latest_live_rows = {fid: r.copy() for fid, r in rows.items()}
            tick_obj, _ = self._build_tick_payload(rows, mutate_state=False)
            return tick_obj

    def record_autonomous_diagnosis(
        self,
        epoch_at_start: int,
        detected_tick: int,
        triggered_by: str,
        ent_report: EnterpriseAnalysisReport,
        blackboard_trace: list[BlackboardMessage] | None = None,
        cbf_certified: bool = True,
        min_cbf_margin: float | None = None,
        llm_synthesis: str = "",
        graph_citations: list[RagCitation] | None = None,
    ) -> AutonomousIncidentReport | None:
        """Commit Blackboard diagnosis atomically only if chaos_epoch did not advance."""
        with self.lock:
            if epoch_at_start != self.chaos_epoch:
                return None

            self.latest_enterprise_report = ent_report
            self.latest_reports = dict(ent_report.system_reports)
            self._last_diagnosis_tick = self.live_tick

            primary_fid = ent_report.primary_root_factory_id or self.enterprise.factory_ids[0]
            primary_aid = ent_report.primary_root_asset_id
            primary_rep = ent_report.system_reports.get(primary_fid)
            primary_man = self.manifests[primary_fid]
            primary_asset = next((a for a in primary_man.assets if a.id == primary_aid), None) if primary_aid else None

            foil_label = primary_rep.correlation_foil.top_correlated_label if primary_rep else "Correlated Sensor"
            foil_relief = round(primary_rep.correlation_foil.causal_relief_delta * 100.0, 2) if primary_rep else 0.0
            causal_relief = round(primary_rep.joint_risk_reduction * 100.0, 2) if primary_rep else 0.0

            gt_hit: bool | None = None
            expected_fid = self._chaos_state.injected_factory_id
            expected_fids = self._chaos_state.injected_factory_ids or ([expected_fid] if expected_fid else [])
            expected_assets = list(self._chaos_state.injected_asset_ids)
            if self._chaos_state.active:
                self._chaos_state.revealed = True
                gt_hit = (primary_fid in expected_fids) or (primary_aid in expected_assets if primary_aid else False)

            cites = list(graph_citations or [])
            if not cites and primary_rep:
                for act in primary_rep.dispatch_actions:
                    for c in act.citations:
                        if c not in cites:
                            cites.append(c)

            latency_ticks = max(0, detected_tick - self._chaos_state.injected_at_tick) if self._chaos_state.active else 0
            inc = AutonomousIncidentReport(
                incident_id=self._next_incident_id(),
                status="DIAGNOSED",
                detected_at_tick=detected_tick,
                detection_latency_ticks=latency_ticks,
                triggered_by="causal_tcn_onnx" if triggered_by == "causal_tcn_onnx" else "failure_risk",
                diagnosed_root_factory_id=primary_fid,
                diagnosed_root_asset_id=primary_aid,
                diagnosed_root_label=primary_asset.label if primary_asset else primary_aid,
                chaos_ground_truth_hit=gt_hit,
                chaos_expected_factory_id=expected_fid,
                chaos_expected_asset_ids=expected_assets,
                baseline_risk=primary_rep.factual_failure_risk if primary_rep else ent_report.overall_risk,
                overall_risk=ent_report.overall_risk,
                foil_asset_label=foil_label,
                foil_relief_pct=foil_relief,
                causal_relief_pct=causal_relief,
                summary=llm_synthesis or (primary_rep.executive_summary if primary_rep else "Autonomous diagnosis ready."),
                citations=cites[:3],
                timestamp=datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                blackboard_trace=list(blackboard_trace or [])[:16],
                cbf_certified=cbf_certified,
                min_cbf_margin=min_cbf_margin,
                llm_synthesis=llm_synthesis,
            )

            self.latest_incident = inc
            self.incident_log.append(inc)
            if len(self.incident_log) > _MAX_INCIDENTS:
                self.incident_log = self.incident_log[-_MAX_INCIDENTS:]
            self.agent_state = "ACTION_READY"
            for fid in self.enterprise.factory_ids:
                rep = ent_report.system_reports.get(fid)
                if rep and rep.factual_failure_risk >= 0.25:
                    self.agent_states[fid] = "ACTION_READY"
            return inc.model_copy(deep=True)

    def try_autopilot_cas(self, epoch_at_start: int, incident: AutonomousIncidentReport) -> LiveApplyFixResponse | None:
        """Atomic CAS Auto-Pilot execution: auto-ramps PLC/process levers and gates hardware LOTO."""
        with self.lock:
            if self.chaos_epoch != epoch_at_start or self.autonomy_mode != "autopilot":
                return None
            return self.apply_fix(
                strategy="causal",
                factory_id=incident.diagnosed_root_factory_id,
                _from_autopilot=True,
            )

    def _record_episode(
        self,
        fid: str,
        strategy: Literal["foil", "causal", "loto_approve", "autopilot"],
        predicted_after: float,
        observed_after: float,
        cbf_certified: bool,
        summary: str,
    ) -> EpisodeRecord:
        err = round(abs(observed_after - predicted_after), 4)
        # Clamped Evolve step: widen sigma_est when observed SHS exceeds prediction, tighten gently when accurate
        cur_scale = self._sigma_est_scale.get(fid, 1.0)
        if err > 0.08:
            cur_scale = min(3.0, cur_scale + 0.15)
        elif err < 0.03:
            cur_scale = max(0.5, cur_scale - 0.05)
        self._sigma_est_scale[fid] = round(cur_scale, 3)

        ep = EpisodeRecord(
            episode_id=self._next_episode_id(),
            incident_id=self.latest_incident.incident_id if self.latest_incident else "MANUAL",
            tick_index=self.live_tick,
            factory_id=fid,
            strategy=strategy,
            predicted_risk_after=round(float(np.clip(predicted_after, 0.0, 1.0)), 4),
            observed_risk_after=round(float(np.clip(observed_after, 0.0, 1.0)), 4),
            falsification_error=err,
            sigma_est_scale=self._sigma_est_scale[fid],
            cbf_certified=cbf_certified,
            summary=summary,
            timestamp=datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        )
        self.episode_ledger.append(ep)
        if self.latest_incident is not None:
            self.latest_incident.episode_record = ep
        return ep

    def apply_fix(
        self,
        strategy: Literal["foil", "causal", "loto_approve"],
        factory_id: str | None = None,
        _from_autopilot: bool = False,
    ) -> LiveApplyFixResponse:
        """Apply Foil, CausalTwin DT-CBF multi-tick slew ramp, or human LOTO hardware approval."""
        with self.lock:
            target_fid = factory_id or (
                self.latest_incident.diagnosed_root_factory_id if self.latest_incident else None
            ) or self.enterprise.factory_ids[0]
            if target_fid not in self.manifests:
                raise ValueError(f"Unknown factory_id '{target_fid}'.")

            man = self.manifests[target_fid]
            rep = self.latest_reports.get(target_fid)
            risk_before = float(self.latest_live_rows[target_fid][man.target_metric])

            if strategy == "foil":
                foil_asset = rep.correlation_foil.top_correlated_asset if rep else man.assets[-2].id
                foil_label = rep.correlation_foil.top_correlated_label if rep else foil_asset
                risk_after = risk_before
                overall_after = compute_noisy_or_risk(
                    {f: float(self.latest_live_rows[f][self.manifests[f].target_metric]) for f in self.enterprise.factory_ids}
                )
                summary = (
                    f"Standard AI (Foil) targeted symptom sensor '{foil_label}' — non-actuatable downstream readout; "
                    f"root cause remains active ({risk_before * 100:.1f}% -> {risk_after * 100:.1f}%)."
                )
                if self.latest_incident:
                    self.latest_incident.status = "FOIL_TESTED"
                ep = self._record_episode(target_fid, "foil", max(0.05, risk_before * 0.2), risk_after, False, summary)
                return LiveApplyFixResponse(
                    strategy="foil",
                    factory_id=target_fid,
                    applied_interventions={},
                    physically_actuatable=False,
                    risk_before=round(risk_before, 4),
                    risk_after=round(risk_after, 4),
                    overall_risk_after=overall_after,
                    summary=summary,
                    ramp_steps=0,
                    awaiting_loto_assets=list(self.awaiting_loto_assets.get(target_fid, [])),
                    episode_record=ep,
                )

            # Determine affected factories (all faulted plants in multi-factory chaos, or target_fid)
            fids_to_fix = list(
                dict.fromkeys(
                    [target_fid]
                    + [
                        f
                        for f in self.enterprise.factory_ids
                        if self._active_chaos_offsets.get(f)
                        or any(w > 0.05 for w in self._wear_state.get(f, {}).values())
                    ]
                )
            )

            applied: dict[str, float] = {}
            loto_blocked: list[str] = []
            max_ramp_steps = 0

            for fid in fids_to_fix:
                f_man = self.manifests[fid]
                f_asset_map = {a.id: a for a in f_man.assets}
                f_rep = self.latest_reports.get(fid)
                candidate_aids = list(
                    dict.fromkeys(
                        list(self._active_chaos_offsets.get(fid, {}).keys())
                        + [aid for aid, w in self._wear_state.get(fid, {}).items() if w > 0.05]
                        + (
                            [
                                act.asset_id
                                for act in f_rep.dispatch_actions
                                if act.action_kind != DispatchActionKind.SUPPRESSED_SYMPTOM
                            ]
                            if f_rep
                            else []
                        )
                    )
                )

                for aid in candidate_aids:
                    asset = f_asset_map.get(aid)
                    if asset is None:
                        continue
                    cur_val = float(self.latest_live_rows[fid][aid])
                    nom_val = float(self._nominal_rows[fid][aid])

                    if asset.domain_type == DomainActionType.HARDWARE_MAINTENANCE:
                        if _from_autopilot and strategy != "loto_approve":
                            # Auto-Pilot MUST NEVER actuate physical hardware without human LOTO approval
                            if aid not in self.awaiting_loto_assets[fid]:
                                self.awaiting_loto_assets[fid].append(aid)
                            loto_blocked.append(f"{fid}:{aid}")
                            self.agent_states[fid] = "AWAITING_LOTO"
                            continue
                        # Human Supervised or explicit loto_approve clears physical wear & restores nominal
                        self._wear_state[fid][aid] = 0.0
                        self._active_chaos_offsets[fid].pop(aid, None)
                        self._active_bias_drift[fid].pop(aid, None)
                        self._external_overrides[fid].pop(aid, None)
                        if aid in self.awaiting_loto_assets[fid]:
                            self.awaiting_loto_assets[fid].remove(aid)
                        applied[f"{fid}:{aid}" if fid != target_fid else aid] = round(nom_val, 4)
                    elif asset.domain_type in (
                        DomainActionType.SOFTWARE_PLC_CONTROL,
                        DomainActionType.PROCESS_OPTIMIZATION,
                    ):
                        slew_max, steps = compute_slew_schedule(asset, cur_val, nom_val, slew_fraction=0.22)
                        applied[f"{fid}:{aid}" if fid != target_fid else aid] = round(nom_val, 4)
                        self._active_bias_drift[fid].pop(aid, None)
                        self._external_overrides[fid].pop(aid, None)
                        self._wear_state[fid][aid] = 0.0
                        if _from_autopilot and steps > 1:
                            # Schedule smooth multi-tick PLC slew ramp
                            self._active_ramps[fid][aid] = {
                                "target": nom_val,
                                "slew_max": max(slew_max, abs(self._active_chaos_offsets[fid].get(aid, 0.0)) / min(steps, 4)),
                                "steps_left": float(min(steps, 4)),
                                "total_steps": float(min(steps, 4)),
                            }
                            max_ramp_steps = max(max_ramp_steps, min(steps, 4))
                        else:
                            # Immediate execution step + clear offset cleanly for operator approval / tests
                            self._active_chaos_offsets[fid].pop(aid, None)
                            self._active_ramps[fid].pop(aid, None)
                            max_ramp_steps = max(max_ramp_steps, max(1, steps))

                if not self.awaiting_loto_assets[fid]:
                    self._regime_modes[fid] = "NOMINAL"
                    self.agent_states[fid] = "RESOLVED"

            rows = self._compute_tick_rows(advance_dynamics=False)
            self.latest_live_rows = {fid: r.copy() for fid, r in rows.items()}
            risk_after = float(rows[target_fid][man.target_metric])
            overall_after = compute_noisy_or_risk(
                {f: float(rows[f][self.manifests[f].target_metric]) for f in self.enterprise.factory_ids}
            )

            any_loto = any(len(v) > 0 for v in self.awaiting_loto_assets.values())
            if any_loto:
                self.agent_state = "AWAITING_LOTO"
                if self.latest_incident:
                    self.latest_incident.status = "AWAITING_LOTO"
                summary = (
                    f"Auto-Pilot applied bounded PLC/process DT-CBF ramp ({len(applied)} levers) and parked "
                    f"hardware maintenance ({', '.join(loto_blocked)}) in AWAITING_LOTO for human approval."
                )
            else:
                self._chaos_state.active = False
                self.agent_state = "RESOLVED"
                if self.latest_incident:
                    self.latest_incident.status = "REMEDIATED"
                action_label = "LOTO Hardware Maintenance" if strategy == "loto_approve" else (
                    "Auto-Pilot DT-CBF" if _from_autopilot else "CausalTwin DT-CBF"
                )
                summary = (
                    f"{action_label} restored {len(applied)} root lever(s) across {len(fids_to_fix)} plant(s) "
                    f"(ramp {max_ramp_steps} ticks): risk {risk_before * 100:.1f}% -> {risk_after * 100:.1f}%."
                )

            pred_after = rep.joint_predicted_risk if rep else 0.05
            cbf_ok = rep.cbf_certified if rep else True
            ep_strat: Literal["foil", "causal", "loto_approve", "autopilot"] = (
                "autopilot" if _from_autopilot else strategy
            )
            ep = self._record_episode(target_fid, ep_strat, pred_after, risk_after, cbf_ok, summary)

            return LiveApplyFixResponse(
                strategy=strategy,
                factory_id=target_fid,
                applied_interventions=applied,
                physically_actuatable=True,
                risk_before=round(risk_before, 4),
                risk_after=round(risk_after, 4),
                overall_risk_after=overall_after,
                summary=summary,
                ramp_steps=max_ramp_steps,
                awaiting_loto_assets=list(self.awaiting_loto_assets.get(target_fid, [])),
                episode_record=ep,
            )
