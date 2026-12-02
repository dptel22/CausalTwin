export interface RiskSparklineScrubberProps {
  tickIndex: number;
  totalTicks: number;
  riskHistory: number[];
  streaming: boolean;
  onToggleStream: () => void;
  onSeekTick: (tick: number) => void;
  onJumpFault: () => void;
}

export function RiskSparklineScrubber({
  tickIndex,
  totalTicks,
  riskHistory,
  streaming,
  onToggleStream,
  onSeekTick,
  onJumpFault,
}: RiskSparklineScrubberProps) {
  const maxTick = Math.max(0, totalTicks - 1);
  const points =
    riskHistory.length >= 2
      ? riskHistory
          .map((r, i) => {
            const x = (i / (riskHistory.length - 1)) * 148;
            const y = 22 - Math.min(1, Math.max(0, r)) * 18;
            return `${x.toFixed(1)},${y.toFixed(1)}`;
          })
          .join(" ")
      : "0,18 148,18";

  return (
    <div className="spark-scrubber" aria-label="History playback">
      <button
        type="button"
        className="btn btn--sm"
        onClick={onToggleStream}
      >
        {streaming ? "Pause" : "Play"}
      </button>

      <div className="spark-scrubber__track">
        <svg className="spark-scrubber__svg" viewBox="0 0 148 24" aria-hidden="true">
          <polyline
            fill="none"
            stroke="var(--color-accent)"
            strokeWidth="1.5"
            points={points}
          />
        </svg>
        <input
          aria-label="History playback sample"
          className="spark-scrubber__input"
          type="range"
          min={0}
          max={maxTick}
          value={Math.min(tickIndex, maxTick)}
          onChange={(e) => onSeekTick(Number(e.target.value))}
        />
      </div>

      <span className="label-muted measure">Sample #{tickIndex}</span>

      <button type="button" className="btn btn--sm" onClick={onJumpFault}>
        Jump to fault
      </button>
    </div>
  );
}
