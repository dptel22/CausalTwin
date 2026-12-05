import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { DiagnosticTimelinePoint } from "../lib/analyticsHelpers";

export interface DiagnosticTimelineChartProps {
  points: DiagnosticTimelinePoint[];
  plantName: string;
  rootAssetLabel: string;
  rootAssetUnit: string;
  symptomAssetLabel: string;
  symptomAssetUnit: string;
}

interface CustomTooltipPayload {
  payload?: DiagnosticTimelinePoint;
}

function TimelineTooltip({
  active,
  payload,
  rootLabel,
  rootUnit,
  symptomLabel,
  symptomUnit,
}: {
  active?: boolean;
  payload?: CustomTooltipPayload[];
  rootLabel: string;
  rootUnit: string;
  symptomLabel: string;
  symptomUnit: string;
}) {
  if (!active || !payload || payload.length === 0 || !payload[0].payload) return null;
  const pt = payload[0].payload;
  return (
    <div className="timeline-tooltip">
      <div className="timeline-tooltip__head">
        <strong className="measure">{pt.label}</strong>
        {pt.eventTag && <span className="timeline-tooltip__tag">{pt.eventTag}</span>}
      </div>
      <div className="timeline-tooltip__row">
        <span>Predicted Failure Risk</span>
        <strong className="measure">{pt.riskPct.toFixed(1)}%</strong>
      </div>
      <div className="timeline-tooltip__row">
        <span>{rootLabel}</span>
        <strong className="measure">
          {pt.rootCauseRaw} {rootUnit} ({pt.rootCauseSignal}%)
        </strong>
      </div>
      <div className="timeline-tooltip__row">
        <span>{symptomLabel}</span>
        <strong className="measure">
          {pt.symptomRaw} {symptomUnit} ({pt.symptomSignal}%)
        </strong>
      </div>
    </div>
  );
}

export function DiagnosticTimelineChart({
  points,
  plantName,
  rootAssetLabel,
  rootAssetUnit,
  symptomAssetLabel,
  symptomAssetUnit,
}: DiagnosticTimelineChartProps) {
  const latest = points[points.length - 1];
  const peakRisk = points.reduce((acc, p) => Math.max(acc, p.riskPct), 0);
  const eventMarkers = points.filter((p) => Boolean(p.eventTag));

  return (
    <div className="timeline-panel" data-testid="diagnostic-timeline-chart">
      <div className="timeline-header">
        <div className="timeline-summary">
          <strong>{plantName}</strong>
          <span className="label-muted measure">
            Current risk: {latest ? `${latest.riskPct.toFixed(1)}%` : "0.0%"} | Peak:{" "}
            {peakRisk.toFixed(1)}%
          </span>
        </div>

        <div className="timeline-legend" aria-label="Chart series key">
          <span className="timeline-legend__item">
            <span className="timeline-swatch timeline-swatch--risk" aria-hidden="true" />
            Failure Risk (%)
          </span>
          <span className="timeline-legend__item">
            <span className="timeline-swatch timeline-swatch--root" aria-hidden="true" />
            Root Cause: {rootAssetLabel}
          </span>
          <span className="timeline-legend__item">
            <span className="timeline-swatch timeline-swatch--symptom" aria-hidden="true" />
            Symptom: {symptomAssetLabel}
          </span>
        </div>
      </div>

      <div className="timeline-chart-wrap" role="img" aria-label={`Root-cause diagnostic timeline for ${plantName}`}>
        <ResponsiveContainer width="100%" height={156} minHeight={120}>
          <ComposedChart data={points} margin={{ top: 10, right: 16, left: -12, bottom: 2 }}>
            <CartesianGrid
              stroke="var(--color-rule)"
              strokeDasharray="3 3"
              vertical={false}
              opacity={0.65}
            />
            <XAxis
              dataKey="label"
              interval="preserveStartEnd"
              minTickGap={22}
              tick={{ fill: "var(--color-muted)", fontSize: 11, fontFamily: "var(--font-outlier)" }}
              axisLine={{ stroke: "var(--color-rule)" }}
              tickLine={false}
            />
            <YAxis
              domain={[0, 100]}
              tickFormatter={(v) => `${v}%`}
              tick={{ fill: "var(--color-muted)", fontSize: 11, fontFamily: "var(--font-outlier)" }}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip
              content={
                <TimelineTooltip
                  rootLabel={rootAssetLabel}
                  rootUnit={rootAssetUnit}
                  symptomLabel={symptomAssetLabel}
                  symptomUnit={symptomAssetUnit}
                />
              }
            />
            <ReferenceLine
              y={15}
              stroke="var(--color-success)"
              strokeDasharray="4 4"
              strokeWidth={1.25}
              label={{
                value: "Safe 15%",
                position: "insideTopRight",
                fill: "var(--color-success)",
                fontSize: 10,
              }}
            />
            {eventMarkers.map((ev) => (
              <ReferenceLine
                key={`ev-${ev.tick}-${ev.eventTag}`}
                x={ev.label}
                stroke={ev.eventTag === "Stabilized" ? "var(--color-success)" : "var(--color-accent)"}
                strokeDasharray="3 3"
                strokeWidth={1.4}
                label={{
                  value: ev.eventTag,
                  position: "top",
                  fill: ev.eventTag === "Stabilized" ? "var(--color-success)" : "var(--color-accent)",
                  fontSize: 10,
                }}
              />
            ))}
            <Area
              type="monotone"
              dataKey="riskPct"
              name="Failure Risk (%)"
              stroke="var(--color-accent)"
              fill="var(--color-accent)"
              fillOpacity={0.16}
              strokeWidth={2}
              isAnimationActive={false}
            />
            <Line
              type="monotone"
              dataKey="rootCauseSignal"
              name={rootAssetLabel}
              stroke="var(--color-accent-2)"
              strokeWidth={2}
              dot={{ r: 2.5, fill: "var(--color-accent-2)", strokeWidth: 0 }}
              activeDot={{ r: 4.5 }}
              isAnimationActive={false}
            />
            <Line
              type="monotone"
              dataKey="symptomSignal"
              name={symptomAssetLabel}
              stroke="var(--color-error)"
              strokeWidth={1.75}
              strokeDasharray="5 4"
              dot={false}
              activeDot={{ r: 4 }}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
