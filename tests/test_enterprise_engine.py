"""Tests for EnterpriseManifest DAG validation, Apex datasets, SOP RAG, and cross-factory SCM propagation."""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from backend.agent import run_factory_analysis
from backend.causal import (
    compute_noisy_or_risk,
    evaluate_enterprise_counterfactual,
    evaluate_scm_snapshot,
)
from backend.ingestion import (
    LiveFactoryReplayer,
    list_bundled_enterprises,
    load_bundled_enterprise,
    load_bundled_factory,
)
from backend.models.schemas import EnterpriseManifest, InterSystemLink
from backend.rag import HybridRagEngine


def test_enterprise_manifest_rejects_cycles_and_computes_topo_order():
    valid = EnterpriseManifest(
        enterprise_id="ent_valid",
        enterprise_name="Valid Corp",
        factory_ids=["f1", "f2", "f3"],
        inter_system_links=[
            InterSystemLink(
                link_id="l1",
                label="L1",
                source_factory_id="f1",
                source_asset_id="a",
                target_factory_id="f2",
                target_asset_id="b",
                gain=0.5,
            ),
            InterSystemLink(
                link_id="l2",
                label="L2",
                source_factory_id="f2",
                source_asset_id="b",
                target_factory_id="f3",
                target_asset_id="c",
                gain=0.4,
            ),
        ],
    )
    assert valid.topo_order == ["f1", "f2", "f3"]

    with pytest.raises(ValidationError, match="cycle"):
        EnterpriseManifest(
            enterprise_id="ent_cycle",
            enterprise_name="Cyclic Corp",
            factory_ids=["f1", "f2"],
            inter_system_links=[
                InterSystemLink(
                    link_id="l1",
                    label="L1",
                    source_factory_id="f1",
                    source_asset_id="a",
                    target_factory_id="f2",
                    target_asset_id="b",
                    gain=0.5,
                ),
                InterSystemLink(
                    link_id="l2",
                    label="L2",
                    source_factory_id="f2",
                    source_asset_id="b",
                    target_factory_id="f1",
                    target_asset_id="a",
                    gain=0.5,
                ),
            ],
        )


def test_apex_industrial_corp_loads_and_retrieves_sops():
    enterprises = list_bundled_enterprises()
    assert any(e.enterprise_id == "apex_industrial_corp" for e in enterprises)

    ent = load_bundled_enterprise("apex_industrial_corp")
    assert ent.topo_order == [
        "apex_utilities",
        "skab_water_loop",
        "apex_chemical",
        "multistage_line",
        "apex_robotics_cell",
    ]
    assert len(ent.inter_system_links) == 7
    assert ent.tick_offsets.get("skab_water_loop") == 353

    rag = HybridRagEngine(preload_sops=True, force_mode="bm25_tfidf")
    util_cits = rag.query("apex_utilities", "Feedwater_Valve_Pos boiler drum level", top_k=2)
    chem_cits = rag.query("apex_chemical", "Reactor_Cooling_Valve coolant flow", top_k=2)
    rob_cits = rag.query("apex_robotics_cell", "LOTO-ROB-J3 joint 3 torque servo bus", top_k=2)
    assert util_cits and util_cits[0].doc_name == "apex_utilities_sop.md"
    assert chem_cits and chem_cits[0].doc_name == "apex_chemical_sop.md"
    assert rob_cits and rob_cits[0].doc_name == "apex_robotics_cell_sop.md"


def test_root_node_exogenous_offset_and_cross_factory_propagation():
    ent = load_bundled_enterprise("apex_industrial_corp")
    snapshots = {}
    manifests = {}
    for fid in ent.factory_ids:
        loaded = load_bundled_factory(fid)
        rep = LiveFactoryReplayer(loaded)
        t_idx = min(max(0, 350 + ent.tick_offsets.get(fid, 0)), rep.total_ticks - 1)
        tick = rep.seek(t_idx)
        win = rep.get_window(tick.tick_index, 260)
        report, scm = run_factory_analysis(loaded.manifest, win, tick.tick_index)
        snapshots[fid] = report.scm_snapshot
        manifests[fid] = loaded.manifest

        # Direct root-node exogenous offset must propagate instead of short-circuiting
        root_id = report.scm_snapshot.topo_order[0]
        cf_exo = evaluate_scm_snapshot(report.scm_snapshot, {}, exogenous_offsets={root_id: 2.5})
        assert abs(cf_exo[root_id] - (report.scm_snapshot.factual_values[root_id] + 2.5)) < 1e-4

    baseline = evaluate_enterprise_counterfactual(ent, snapshots, manifests, {}, tick_index=350)
    intervened = evaluate_enterprise_counterfactual(
        ent,
        snapshots,
        manifests,
        {"apex_utilities": {"Feedwater_Valve_Pos": 60.0}},
        tick_index=350,
    )
    assert intervened.link_deltas["link_steam_to_chem"] != 0.0
    assert intervened.predicted_states["apex_chemical"]["Reactor_Feed_Temp"] != baseline.predicted_states["apex_chemical"]["Reactor_Feed_Temp"]
    assert abs(intervened.overall_risk - compute_noisy_or_risk(intervened.predicted_risks)) < 1e-4
