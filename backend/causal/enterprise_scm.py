"""Cross-factory SCM propagation, noisy-OR risk rollup, and cascade attribution."""

from __future__ import annotations

import math

from backend.causal.recourse_optimizer import check_safety_violations
from backend.causal.scm_engine import evaluate_scm_snapshot
from backend.models.schemas import (
    CrossFactoryCascade,
    EnterpriseManifest,
    EnterpriseWhatIfResult,
    FactoryAnalysisReport,
    FactoryManifest,
    ScmSnapshot,
)


def compute_noisy_or_risk(risks: dict[str, float]) -> float:
    """Smooth differentiable rollup across factories: 1 - prod(1 - r_i)."""
    if not risks:
        return 0.0
    survival = math.prod(1.0 - min(max(float(r), 0.0), 1.0) for r in risks.values())
    return round(min(max(1.0 - survival, 0.0), 1.0), 4)


def evaluate_enterprise_counterfactual(
    enterprise: EnterpriseManifest,
    snapshots: dict[str, ScmSnapshot],
    manifests: dict[str, FactoryManifest],
    interventions: dict[str, dict[str, float]],
    tick_index: int = 0,
) -> EnterpriseWhatIfResult:
    """Propagate interventions across factories in topological order via InterSystemLink."""
    boundary_offsets: dict[str, dict[str, float]] = {fid: {} for fid in enterprise.factory_ids}
    predicted_states: dict[str, dict[str, float]] = {}
    predicted_risks: dict[str, float] = {}
    link_deltas: dict[str, float] = {}
    safety_violations: dict[str, list[str]] = {}

    outgoing: dict[str, list] = {fid: [] for fid in enterprise.factory_ids}
    for link in enterprise.inter_system_links:
        outgoing.setdefault(link.source_factory_id, []).append(link)

    for fid in enterprise.topo_order:
        snap = snapshots[fid]
        man = manifests[fid]
        cf = evaluate_scm_snapshot(
            snap,
            interventions.get(fid, {}),
            exogenous_offsets=boundary_offsets.get(fid),
        )
        predicted_states[fid] = {k: round(float(v), 4) for k, v in cf.items()}
        raw_risk = float(cf.get(man.target_metric, 0.0))
        predicted_risks[fid] = round(min(max(raw_risk, 0.0), 1.0), 4)
        safety_violations[fid] = check_safety_violations(cf, man)

        for link in outgoing.get(fid, []):
            src_factual = float(snap.factual_values.get(link.source_asset_id, 0.0))
            src_cf = float(cf.get(link.source_asset_id, src_factual))
            delta_dst = link.gain * (src_cf - src_factual)
            link_deltas[link.link_id] = round(float(delta_dst), 4)
            if delta_dst != 0.0:
                target_map = boundary_offsets.setdefault(link.target_factory_id, {})
                target_map[link.target_asset_id] = target_map.get(link.target_asset_id, 0.0) + delta_dst

    overall_risk = compute_noisy_or_risk(predicted_risks)
    return EnterpriseWhatIfResult(
        enterprise_id=enterprise.enterprise_id,
        tick_index=tick_index,
        overall_risk=overall_risk,
        predicted_states=predicted_states,
        predicted_risks=predicted_risks,
        link_deltas=link_deltas,
        safety_violations=safety_violations,
    )


def compute_cross_factory_cascades(
    enterprise: EnterpriseManifest,
    system_reports: dict[str, FactoryAnalysisReport],
) -> tuple[list[CrossFactoryCascade], str | None, str | None]:
    """Identify active cross-factory cascades and the earliest upstream root factory/asset."""
    active_cascades: list[CrossFactoryCascade] = []
    for link in enterprise.inter_system_links:
        src_rep = system_reports.get(link.source_factory_id)
        dst_rep = system_reports.get(link.target_factory_id)
        if src_rep is None or dst_rep is None:
            continue
        if src_rep.factual_failure_risk >= 0.15 or src_rep.root_causes:
            active_cascades.append(
                CrossFactoryCascade(
                    link_id=link.link_id,
                    label=link.label,
                    source_factory_id=link.source_factory_id,
                    source_asset_id=link.source_asset_id,
                    target_factory_id=link.target_factory_id,
                    target_asset_id=link.target_asset_id,
                    coupling_type=link.coupling_type,
                    source_risk=src_rep.factual_failure_risk,
                    target_risk=dst_rep.factual_failure_risk,
                    gain=link.gain,
                )
            )

    primary_fid: str | None = None
    primary_aid: str | None = None
    for fid in enterprise.topo_order:
        rep = system_reports.get(fid)
        if rep and (rep.factual_failure_risk >= 0.15 or rep.root_causes):
            primary_fid = fid
            if rep.root_causes:
                primary_aid = rep.root_causes[0].asset_id
            break

    return active_cascades, primary_fid, primary_aid
