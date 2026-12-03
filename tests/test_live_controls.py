"""Focused contract tests for CausalTwin v4 live-monitor configuration."""

from __future__ import annotations

from types import SimpleNamespace

from fastapi import Response

import backend.main as main_module
from backend.models.schemas import (
    ChaosFaultState,
    LiveAutonomyRequest,
    LiveEnterpriseTick,
    LiveStochasticRequest,
)


class _FakeLiveSimulator:
    """Small stateful stand-in: routes and session isolation stay under test."""

    def __init__(self) -> None:
        self.autonomy_mode = "supervised"
        self.spontaneous_shocks = False

    def _snapshot(self) -> LiveEnterpriseTick:
        return LiveEnterpriseTick(
            enterprise_id="apex_industrial_corp",
            live_tick=0,
            overall_risk=0.03,
            agent_state="MONITORING",
            systems={},
            chaos_state=ChaosFaultState(),
            autonomy_mode=self.autonomy_mode,
            spontaneous_shocks=self.spontaneous_shocks,
        )

    def set_autonomy_mode(self, mode: str) -> LiveEnterpriseTick:
        self.autonomy_mode = mode
        return self._snapshot()

    def set_spontaneous_shocks(self, enabled: bool) -> LiveEnterpriseTick:
        self.spontaneous_shocks = enabled
        return self._snapshot()


def test_live_control_routes_are_session_scoped_and_reflected_in_tick(monkeypatch):
    def _fake_ensure(ctx, enterprise_id):
        return ctx.live_simulators.setdefault(enterprise_id, _FakeLiveSimulator())

    contexts: dict[str, SimpleNamespace] = {}

    def _fake_get_or_create(session_id, response):
        return session_id, contexts.setdefault(session_id, SimpleNamespace(live_simulators={}))

    monkeypatch.setattr(main_module, "_ensure_live_simulator", _fake_ensure)
    monkeypatch.setattr(main_module, "_get_or_create_session", _fake_get_or_create)
    paths = main_module.app.openapi()["paths"]
    assert "/api/enterprises/{enterprise_id}/live/autonomy" in paths
    assert "/api/enterprises/{enterprise_id}/live/stochastic" in paths

    autonomy = main_module.set_live_enterprise_autonomy(
        "apex_industrial_corp", LiveAutonomyRequest(autonomy_mode="autopilot"), Response(), "live-controls-a"
    )
    assert autonomy.autonomy_mode == "autopilot"
    assert autonomy.spontaneous_shocks is False

    stochastic = main_module.set_live_enterprise_stochastic_mode(
        "apex_industrial_corp", LiveStochasticRequest(spontaneous_shocks=True), Response(), "live-controls-a"
    )
    assert stochastic.autonomy_mode == "autopilot"
    assert stochastic.spontaneous_shocks is True

    isolated = main_module.set_live_enterprise_stochastic_mode(
        "apex_industrial_corp", LiveStochasticRequest(spontaneous_shocks=False), Response(), "live-controls-b"
    )
    assert isolated.autonomy_mode == "supervised"
    assert isolated.spontaneous_shocks is False
