import asyncio

import pytest

from backend.eval.falsification import run_enterprise_falsification_stress_test
from backend.ingestion.live_signal import LiveEnterpriseSimulator
from backend.models.schemas import ChaosInjectRequest


def make_simulator():
    from backend.ingestion.enterprise_loader import load_bundled_enterprise
    from backend.ingestion.factory_loader import load_bundled_factory

    enterprise = load_bundled_enterprise("apex_industrial_corp")
    loaded = {fid: load_bundled_factory(fid) for fid in enterprise.factory_ids}
    return LiveEnterpriseSimulator(enterprise, loaded, seed=7)


def test_simulator_tracks_bounded_wear_and_regime_with_spontaneous_shocks_opt_in():
    sim = make_simulator()
    assert sim.spontaneous_shocks is False
    sim.spontaneous_shocks = True
    sim._advance_physics()
    assert sim.wear_state
    assert all(0.0 <= wear <= 1.0 for values in sim.wear_state.values() for wear in values.values())
    assert {mode for modes in sim.regime_state.values() for mode in modes.values()} <= {
        "NOMINAL", "DEGRADING", "SHOCKED"
    }


def test_random_chaos_samples_multiple_factories_and_mechanisms():
    sim = make_simulator()
    state = sim.inject_chaos(ChaosInjectRequest(mode="random"))
    assert state.active
    assert len(sim._active_chaos_offsets) in (1, 2, 3)
    assert sim._chaos_mechanisms


def test_falsification_runner_enforces_bounds_and_returns_placebo_check():
    sim = make_simulator()
    result = asyncio.run(run_enterprise_falsification_stress_test(sim, n_trials=2, horizon_ticks=3))
    assert result.trials == 2
    assert result.horizon_ticks == 3
    assert isinstance(result.placebo_trap_rejected, bool)
    with pytest.raises(ValueError):
        asyncio.run(run_enterprise_falsification_stress_test(sim, n_trials=26, horizon_ticks=3))
