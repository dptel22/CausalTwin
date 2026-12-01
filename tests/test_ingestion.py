"""Tests for domain contracts, bundled loaders, raw-CSV auto-import, edge cases, and live replay."""

import io
import json

import numpy as np
import pandas as pd
import pytest

from backend.ingestion import (
    LiveFactoryReplayer,
    get_factory_template,
    import_custom_factory,
    list_bundled_factories,
    load_bundled_factory,
)
from backend.models.schemas import AssetBounds, AssetSpec, DomainActionType, FactoryManifest


def test_list_and_load_bundled_factories() -> None:
    factories = list_bundled_factories()
    ids = {f["factory_id"] for f in factories}
    assert {"skab_water_loop", "multistage_line"}.issubset(ids)

    skab = load_bundled_factory("skab_water_loop")
    assert len(skab.df) == 1147
    assert skab.manifest.target_metric == "anomaly"
    assert int(skab.df["anomaly"].sum()) == 401

    multi = load_bundled_factory("multistage_line")
    assert len(multi.df) == 400
    assert multi.manifest.target_metric == "failure_risk"
    assert multi.manifest.yield_metric == "Production_Yield"
    assert multi.ground_truth is not None


def test_live_replayer_crosses_fault_onset_and_handles_bounds() -> None:
    multi = load_bundled_factory("multistage_line")
    replayer = LiveFactoryReplayer(multi)

    healthy = replayer.seek(80)
    assert healthy.is_fault_active is False
    assert healthy.failure_risk < 0.1

    fault = replayer.seek(320)
    assert fault.is_fault_active is True
    assert fault.failure_risk > 0.7
    assert "Pump_Bearing_Wear" in fault.anomalous_assets
    assert "Production_Yield" not in fault.anomalous_assets

    assert replayer.seek(99999).tick_index == 399
    assert replayer.step(5).tick_index == 399
    assert replayer.seek(-5).tick_index == 0
    assert len(replayer.get_window(window_size=0)) == 1
    replayer.seek(320)
    assert len(replayer.get_window(window_size=240)) == 240

    skab = load_bundled_factory("skab_water_loop")
    skab_replayer = LiveFactoryReplayer(skab)
    assert skab_replayer.seek(100).failure_risk == 0.0
    skab_fault = skab_replayer.seek(620)
    assert skab_fault.failure_risk == 1.0
    assert skab_fault.is_fault_active is True


def test_zero_config_raw_csv_auto_import_and_template() -> None:
    tpl = get_factory_template()
    assert "manifest_template" in tpl and "sample_csv" in tpl

    rng = np.random.default_rng(7)
    n = 150
    pid = np.concatenate([np.full(80, 50.0), np.linspace(50.0, 32.0, 70)]) + rng.normal(0, 0.3, n)
    pump = np.concatenate([np.full(80, 0.2), np.linspace(0.2, 1.5, 70)]) + rng.normal(0, 0.02, n)
    temp = 70.0 + 0.4 * (50.0 - pid) + 8.0 * (pump - 0.2) + rng.normal(0, 0.2, n)
    df = pd.DataFrame(
        {
            "timestamp": np.arange(n, dtype=float),
            "pid_setpoint": pid,
            "pump_vibration": pump,
            "reactor_temp": temp,
            "constant_sensor": np.full(n, 5.0),
        }
    )
    buf = io.StringIO()
    df.to_csv(buf, index=False)

    loaded = import_custom_factory(buf.getvalue().encode("utf-8"), factory_name="Custom Boiler Line")
    assert loaded.manifest.is_auto_inferred is True
    assert loaded.manifest.target_metric == "failure_risk"
    asset_ids = {a.id for a in loaded.manifest.assets}
    assert "timestamp" not in asset_ids
    const_asset = next(a for a in loaded.manifest.assets if a.id == "constant_sensor")
    assert const_asset.bounds.danger_above > const_asset.nominal_value

    roles = {a.id: a.domain_type for a in loaded.manifest.assets}
    assert roles["pid_setpoint"] == DomainActionType.SOFTWARE_PLC_CONTROL
    assert roles["pump_vibration"] == DomainActionType.HARDWARE_MAINTENANCE

    explicit_bytes = ("\ufeff" + json.dumps(tpl["manifest_template"])).encode("utf-8")
    csv_exp = (
        "timestamp,Inlet_Valve_Setpoint,Main_Pump_Vibration,production_yield,failure_risk\n"
        + "\n".join(
            f"2026-12-01T00:00:{i:02d}Z,{50.0 - 0.2*i},{0.25 + 0.02*i},{96.0 - 0.5*i},{min(0.95, 0.02 + 0.02*i)}"
            for i in range(30)
        )
    ).encode("utf-8")
    explicit_loaded = import_custom_factory(csv_exp, "Custom Line", manifest_bytes=explicit_bytes)
    assert explicit_loaded.manifest.is_auto_inferred is False
    assert explicit_loaded.manifest.factory_id == "my_factory_line"
    exp_replayer = LiveFactoryReplayer(explicit_loaded, initial_tick=29)
    assert len(exp_replayer.get_window(window_size=30)) == 30


def test_ingestion_edge_cases_and_validation() -> None:
    with pytest.raises(ValueError, match="min .* cannot exceed max"):
        AssetBounds(min=10.0, max=5.0)

    with pytest.raises(ValueError, match="target_metric"):
        FactoryManifest(
            factory_id="bad",
            factory_name="Bad",
            target_metric="missing",
            assets=[
                AssetSpec(id="a", label="A", csv_column="a", bounds=AssetBounds(min=0, max=1), nominal_value=0.5),
                AssetSpec(id="b", label="B", csv_column="b", bounds=AssetBounds(min=0, max=1), nominal_value=0.5),
            ],
        )

    with pytest.raises(ValueError, match="empty"):
        import_custom_factory(b"   ", "Empty")

    with pytest.raises(ValueError, match="at least 25"):
        import_custom_factory(b"a,b\n1,2\n3,4\n", "TooShort")

    rows = ["timestamp\tsensor_a\tsensor_b"]
    for i in range(40):
        a_val = "ERR" if i == 5 else ("inf" if i == 6 else str(10.0 + (i if i > 20 else 0)))
        b_val = "" if i == 8 else str(20.0 + 0.5 * i)
        rows.append(f"{i}\t{a_val}\t{b_val}")
    tsv_loaded = import_custom_factory("\n".join(rows).encode("utf-8"), "TSV Dirty Plant")
    assert not tsv_loaded.df[["sensor_a", "sensor_b", "failure_risk"]].isna().any().any()
    assert np.isfinite(tsv_loaded.df[["sensor_a", "sensor_b", "failure_risk"]].to_numpy()).all()
