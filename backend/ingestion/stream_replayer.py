"""Live tick-by-tick factory telemetry replayer with robust MAD anomaly scoring."""

from __future__ import annotations

import numpy as np
import pandas as pd

from backend.ingestion.factory_loader import LoadedFactory, compute_robust_baseline
from backend.models.schemas import TelemetryTick


class LiveFactoryReplayer:
    """Replays real or imported factory telemetry tick-by-tick and tracks active anomalies."""

    def __init__(self, loaded: LoadedFactory, initial_tick: int = 0) -> None:
        if len(loaded.df) == 0:
            raise ValueError("Cannot initialize LiveFactoryReplayer on an empty telemetry DataFrame.")
        self.loaded = loaded
        self.manifest = loaded.manifest
        self.df = loaded.df
        self.ts_col = loaded.timestamp_col
        self.total_ticks = len(self.df)
        self.tick_index = max(0, min(initial_tick, self.total_ticks - 1))

        self._asset_by_id = {a.id: a for a in self.manifest.assets}
        self._target_id = self.manifest.target_metric
        self._target_col = self._asset_by_id[self._target_id].csv_column
        self._yield_id = self.manifest.yield_metric

        healthy_mask = self.df[self._target_col].astype(float) < 0.2
        if int(healthy_mask.sum()) >= 15:
            base = self.df[healthy_mask]
        else:
            baseline_len = min(100, max(25, self.total_ticks // 5))
            base = self.df.iloc[:baseline_len]

        self._medians: dict[str, float] = {}
        self._scales: dict[str, float] = {}
        for asset in self.manifest.assets:
            med, scale = compute_robust_baseline(base[asset.csv_column])
            self._medians[asset.id] = med
            self._scales[asset.id] = scale

    def seek(self, tick_index: int) -> TelemetryTick:
        """Jump to a specific tick index and return the telemetry snapshot."""
        self.tick_index = max(0, min(tick_index, self.total_ticks - 1))
        return self.current_tick()

    def step(self, n_ticks: int = 1) -> TelemetryTick:
        """Advance replay by n_ticks (clamped at end of recording)."""
        self.tick_index = min(self.total_ticks - 1, self.tick_index + max(1, n_ticks))
        return self.current_tick()

    def current_tick(self) -> TelemetryTick:
        """Compute current sensor values, robust MAD z-scores, and fault status."""
        row = self.df.iloc[self.tick_index]
        values: dict[str, float] = {}
        z_scores: dict[str, float] = {}
        anomalous: list[str] = []

        for asset in self.manifest.assets:
            val = float(row[asset.csv_column])
            values[asset.id] = val
            z = (val - self._medians[asset.id]) / self._scales[asset.id]
            z_scores[asset.id] = round(float(z), 3)
            if asset.id not in (self._target_id, self._yield_id) and abs(z) >= 2.2:
                anomalous.append(asset.id)

        raw_risk = float(row[self._target_col])
        failure_risk = float(np.clip(raw_risk, 0.0, 1.0))
        is_fault = failure_risk >= 0.25 or len(anomalous) >= 2

        return TelemetryTick(
            factory_id=self.manifest.factory_id,
            tick_index=self.tick_index,
            total_ticks=self.total_ticks,
            timestamp=str(row[self.ts_col]),
            values=values,
            z_scores=z_scores,
            anomalous_assets=anomalous,
            is_fault_active=is_fault,
            failure_risk=round(failure_risk, 4),
        )

    def get_window(self, end_tick: int | None = None, window_size: int = 240) -> pd.DataFrame:
        """Return a trailing window DataFrame mapped to canonical asset IDs."""
        win = max(1, window_size)
        end = self.tick_index if end_tick is None else max(0, min(end_tick, self.total_ticks - 1))
        start = max(0, end - win + 1)
        sub = self.df.iloc[start : end + 1].copy()
        rename_map = {a.csv_column: a.id for a in self.manifest.assets if a.csv_column != a.id}
        if rename_map:
            sub = sub.rename(columns=rename_map)
        cols = [a.id for a in self.manifest.assets]
        return sub[cols].reset_index(drop=True)

    def get_recent_values(self, end_tick: int | None = None, window: int = 15) -> dict[str, list[float]]:
        """Return trailing physical values per asset ID for compact inspector sparklines."""
        win = max(1, window)
        end = self.tick_index if end_tick is None else max(0, min(end_tick, self.total_ticks - 1))
        start = max(0, end - win + 1)
        sub = self.df.iloc[start : end + 1]
        return {
            asset.id: [round(float(v), 4) for v in sub[asset.csv_column].to_numpy(dtype=float)]
            for asset in self.manifest.assets
        }
