"""Focused tests for the Phase 1 dynamic control barrier contract."""

import networkx as nx
import pandas as pd

from backend.causal import LagAlignedInvertibleSCM
from backend.causal.recourse_optimizer import compute_cbf_margins, optimize_joint_multi_lever
from backend.models.schemas import AssetBounds, AssetSpec, DomainActionType, FactoryManifest


def test_cbf_margin_is_nonempty_with_tight_headroom() -> None:
    asset = AssetSpec(
        id="sensor",
        label="Tight sensor",
        csv_column="sensor",
        bounds=AssetBounds(min=0.0, max=1.0, danger_above=0.1),
        nominal_value=0.05,
    )

    margin = compute_cbf_margins(
        [asset], {"sensor": 0.05}, sigma_est={"sensor": 1.0},
        vmax={"sensor": 1.0}, tau_detect=1.0,
    )["sensor"]["upper"]

    assert margin["h_now"] == 0.05
    assert 0.0 < margin["m_dyn"] <= 0.45 * margin["headroom"]
    assert margin["headroom_pct"] > 0.0


def test_joint_optimizer_enforces_downstream_cbf_contraction() -> None:
    lever = AssetSpec(
        id="control", label="Control", csv_column="control",
        domain_type=DomainActionType.SOFTWARE_PLC_CONTROL,
        bounds=AssetBounds(min=0.0, max=10.0), nominal_value=0.0,
    )
    downstream = AssetSpec(
        id="pressure", label="Pressure", csv_column="pressure",
        bounds=AssetBounds(min=0.0, max=10.0, danger_above=10.0), nominal_value=8.0,
    )
    risk = AssetSpec(
        id="failure_risk", label="Risk", csv_column="failure_risk",
        domain_type=DomainActionType.TARGET_METRIC,
        bounds=AssetBounds(min=0.0, max=1.0), nominal_value=0.5,
    )
    manifest = FactoryManifest(
        factory_id="cbf_test", factory_name="CBF test", target_metric="failure_risk",
        assets=[lever, downstream, risk], pipes=[("control", "pressure"), ("pressure", "failure_risk")],
    )
    scm = LagAlignedInvertibleSCM("failure_risk")
    scm.dag = nx.DiGraph([("control", "pressure"), ("pressure", "failure_risk")])
    scm.topo_order = ["control", "pressure", "failure_risk"]
    scm.parents = {"control": [], "pressure": ["control"], "failure_risk": ["pressure"]}
    scm.weights = {"control": {}, "pressure": {"control": 1.0}, "failure_risk": {"pressure": 0.0}}
    scm.intercepts = {"control": 0.0, "pressure": 0.0, "failure_risk": 0.0}
    scm.gammas = {"control": 1.0, "pressure": 1.0, "failure_risk": 1.0}
    scm.is_logit = {"control": False, "pressure": False, "failure_risk": True}
    scm.feature_stds = {"control": 1.0, "pressure": 1.0, "failure_risk": 1.0}
    row = pd.Series({"control": 0.0, "pressure": 8.0, "failure_risk": 0.6})

    result = optimize_joint_multi_lever(
        scm, row, manifest, lever_ids=["control"], safe_threshold=0.9,
    )

    h_now = downstream.bounds.danger_above - row["pressure"]
    headroom = downstream.bounds.danger_above - downstream.bounds.min
    m_dyn = min(0.45 * headroom, 0.02 * (downstream.bounds.max - downstream.bounds.min))
    gamma = 0.2
    shifted_threshold = max(0.0, (1.0 - gamma) * h_now) + gamma * m_dyn
    h_cf = downstream.bounds.danger_above - result.predicted_state["pressure"]

    assert h_cf >= shifted_threshold - 1e-4
    assert result.cbf_certified is True
    assert result.cbf_warnings == []
