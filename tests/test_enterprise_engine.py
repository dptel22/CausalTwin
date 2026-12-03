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
from backend.ingestion.enterprise_loader import validate_enterprise_links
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
    assert ent.topo_order == ["apex_utilities", "skab_water_loop", "apex_chemical", "multistage_line", "apex_robotics_cell"]
    assert ent.tick_offsets.get("skab_water_loop") == 353

    rag = HybridRagEngine(preload_sops=True, force_mode="bm25_tfidf")
    util_cits = rag.query("apex_utilities", "Feedwater_Valve_Pos boiler drum level", top_k=2)
    chem_cits = rag.query("apex_chemical", "Reactor_Cooling_Valve coolant flow", top_k=2)
    robotics_cits = rag.query("apex_robotics_cell", "servo bus voltage joint torque LOTO", top_k=2)
    assert util_cits and util_cits[0].doc_name == "apex_utilities_sop.md"
    assert chem_cits and chem_cits[0].doc_name == "apex_chemical_sop.md"
    assert robotics_cits and robotics_cits[0].doc_name == "apex_robotics_cell_sop.md"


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


def test_apex_robotics_cell_dataset_and_fifth_factory_topology():
    from pathlib import Path

    root = Path(__file__).resolve().parents[1] / "backend" / "datasets"
    cell = load_bundled_factory("apex_robotics_cell", datasets_dir=root)
    csv_bytes = (root / "apex_robotics_cell" / "telemetry.csv").read_bytes()
    csv_columns = set(csv_bytes.decode("utf-8-sig").splitlines()[0].split(","))
    assert len(cell.df) == 400
    expected = {
        "Servo_Bus_Voltage",
        "Gripper_Air_Pressure",
        "Cycle_Speed_Override",
        "Joint3_Motor_Torque",
        "Joint3_Temp",
        "Positional_Repeatability_Error",
        "Cycle_Vibration_Gauge",
        "failure_risk",
    }
    assert {asset.id for asset in cell.manifest.assets} == expected
    assert csv_columns - {"timestamp"} == expected
    assert csv_bytes == (root / "apex_robotics_cell" / "telemetry.csv").read_bytes()
    assert (root / "sops" / "apex_robotics_cell_sop.md").is_file()

    enterprise = load_bundled_enterprise("apex_industrial_corp")
    assert enterprise.topo_order == [
        "apex_utilities", "skab_water_loop", "apex_chemical", "multistage_line", "apex_robotics_cell"
    ]
    links = {link.link_id: link for link in enterprise.inter_system_links}
    assert links["link_power_to_robotics"].source_asset_id == "Turbine_Power_MW"
    assert links["link_power_to_robotics"].target_asset_id == "Servo_Bus_Voltage"
    assert links["link_power_to_robotics"].gain == 0.55
    assert links["link_assembly_to_robotics"].source_asset_id == "Production_Yield"
    assert links["link_assembly_to_robotics"].target_asset_id == "Cycle_Speed_Override"
    assert links["link_assembly_to_robotics"].gain == 0.40

    utilities = load_bundled_factory("apex_utilities")
    util_replayer = LiveFactoryReplayer(utilities)
    assert util_replayer.seek(350).tick_index == 350
    assert enterprise.topo_order[0] == "apex_utilities"


def test_enterprise_link_allows_yield_source_but_not_failure_risk_source():
    enterprise = load_bundled_enterprise("apex_industrial_corp")
    manifests = {fid: load_bundled_factory(fid).manifest for fid in enterprise.factory_ids}

    # The prescribed production-yield tie line is a valid source signal.
    validate_enterprise_links(enterprise, manifests)

    invalid = enterprise.model_copy(deep=True)
    power_link = next(link for link in invalid.inter_system_links if link.link_id == "link_power_to_robotics")
    power_link.source_asset_id = "failure_risk"
    with pytest.raises(ValueError, match="cannot source from target metric"):
        validate_enterprise_links(invalid, manifests)
