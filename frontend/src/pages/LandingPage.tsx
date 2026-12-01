import { useState } from "react";
import { Link } from "react-router-dom";
import { TopNav } from "../components/TopNav";

export function LandingPage() {
  const [mode, setMode] = useState<"causal" | "foil">("causal");

  return (
    <div className="app-shell">
      <TopNav />
      <main className="container landing">
        <section className="landing-hero" aria-label="CausalTwin summary">
          <div className="landing-hero__copy">
            <h1>Fix the cause, not the loudest alarm.</h1>
            <p className="landing-hero__lede">
              CausalTwin separates upstream machine faults from downstream sensor traps and
              computes safety-bounded interventions with cited SOP steps.
            </p>
            <div className="landing-hero__actions">
              <Link to="/app" className="btn btn--primary btn--lg">
                Open control room
              </Link>
              <Link to="/about" className="btn btn--lg">
                Evaluation scorecard
              </Link>
            </div>
          </div>

          <div className="comparison-plate ticks" aria-label="Interactive fault recovery comparison">
            <div className="comparison-plate__head">
              <span className="label-muted">
                Measured on multistage_line at fault tick 350
              </span>
              <div className="segmented" role="group" aria-label="Comparison method">
                <button
                  type="button"
                  className="segmented__btn"
                  data-tone="causal"
                  aria-pressed={mode === "causal"}
                  onClick={() => setMode("causal")}
                >
                  CausalTwin SLSQP
                </button>
                <button
                  type="button"
                  className="segmented__btn"
                  data-tone="foil"
                  aria-pressed={mode === "foil"}
                  onClick={() => setMode("foil")}
                >
                  Correlation ML
                </button>
              </div>
            </div>

            <svg viewBox="0 0 460 148" role="img" aria-label="Causal path vs correlation trap diagram">
              <defs>
                <marker
                  id="land-arrow-c"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--color-accent-2)" />
                </marker>
              </defs>

              <line
                x1="126"
                y1="44"
                x2="178"
                y2="44"
                stroke={mode === "causal" ? "var(--color-accent-2)" : "var(--color-rule)"}
                strokeWidth="2"
                markerEnd={mode === "causal" ? "url(#land-arrow-c)" : undefined}
              />
              <line
                x1="286"
                y1="44"
                x2="338"
                y2="44"
                stroke={mode === "causal" ? "var(--color-accent-2)" : "var(--color-rule)"}
                strokeWidth="2"
                markerEnd={mode === "causal" ? "url(#land-arrow-c)" : undefined}
              />
              <line
                x1="232"
                y1="72"
                x2="232"
                y2="100"
                stroke="var(--color-muted)"
                strokeDasharray="4 4"
                strokeWidth="1.5"
              />

              <rect
                x="14"
                y="18"
                width="112"
                height="52"
                fill="var(--color-paper-3)"
                stroke={mode === "causal" ? "var(--color-accent-2)" : "var(--color-rule)"}
                strokeWidth="1.5"
              />
              <text x="24" y="40" className="pid-node__label">
                Inlet PID
              </text>
              <text x="24" y="58" className="pid-node__meta">
                {mode === "causal" ? "SLSQP target" : "Ignored"}
              </text>

              <rect
                x="180"
                y="18"
                width="106"
                height="52"
                fill="var(--color-paper-3)"
                stroke={mode === "causal" ? "var(--color-accent-2)" : "var(--color-rule)"}
                strokeWidth="1.5"
              />
              <text x="190" y="40" className="pid-node__label">
                Oven Core
              </text>
              <text x="190" y="58" className="pid-node__meta">
                +2 tick lag
              </text>

              <rect
                x="340"
                y="18"
                width="106"
                height="52"
                fill="var(--color-paper-3)"
                stroke={mode === "causal" ? "var(--color-accent-2)" : "var(--color-accent)"}
                strokeWidth="1.5"
              />
              <text x="350" y="40" className="pid-node__label">
                Failure Risk
              </text>
              <text x="350" y="58" className="pid-node__meta">
                {mode === "causal" ? "5.01%" : "96.53%"}
              </text>

              <rect
                x="156"
                y="102"
                width="152"
                height="38"
                fill="var(--color-paper-3)"
                stroke={mode === "foil" ? "var(--color-accent)" : "var(--color-muted)"}
                strokeDasharray={mode === "causal" ? "4 3" : undefined}
                strokeWidth="1.5"
              />
              <text x="168" y="125" className="pid-node__label">
                {mode === "foil" ? "Exhaust Gauge (blamed)" : "Exhaust Gauge (suppressed)"}
              </text>
            </svg>

            <div className="comparison-grid">
              <div className="comparison-cell">
                <span className="label-muted">Predicted risk after action</span>
                <span
                  className={`comparison-stat ${
                    mode === "causal" ? "comparison-stat--ok" : "comparison-stat--bad"
                  }`}
                >
                  {mode === "causal" ? "5.01%" : "96.53%"}
                </span>
              </div>
              <div className="comparison-cell">
                <span className="label-muted">Outcome</span>
                <span>
                  {mode === "causal"
                    ? "Three upstream levers adjusted inside safety limits."
                    : "0.0% causal relief from adjusting downstream gauge."}
                </span>
              </div>
            </div>
          </div>
        </section>

        <section className="landing-rows" aria-label="Core capabilities">
          <div className="landing-row">
            <h2>Causal discovery and TreeSHAP foil</h2>
            <p>
              Learns time-lagged causal edges with PC Fisher-Z and DirectLiNGAM, then pits its
              interventions directly against native XGBoost TreeSHAP correlation alerts.
            </p>
          </div>
          <div className="landing-row">
            <h2>Bounded SLSQP and instant sliders</h2>
            <p>
              Computes safe multi-lever setpoints inside equipment danger limits and exports a
              compact structural snapshot so browser sliders run counterfactuals in real time.
            </p>
          </div>
          <div className="landing-row">
            <h2>Math-firewalled AI and CSV onboarding</h2>
            <p>
              Pairs hybrid SOP document retrieval, Llama-4 P&amp;ID diagram import, and a guarded
              operator copilot that verifies every setpoint and page citation deterministically.
            </p>
          </div>
        </section>

        <section className="landing-metrics" aria-label="Measured backend baseline">
          <div className="metric-well">
            <span className="label-muted">Multistage fault recovery</span>
            <span className="metric-well__value">
              96.53% to 5.01%
            </span>
          </div>
          <div className="metric-well">
            <span className="label-muted">Mean backend analysis latency</span>
            <span className="metric-well__value">
              82.98<span className="metric-well__unit">ms</span>
            </span>
          </div>
          <div className="metric-well">
            <span className="label-muted">Client/server SCM max error</span>
            <span className="metric-well__value">
              4.0e-07
            </span>
          </div>
        </section>
      </main>
    </div>
  );
}
