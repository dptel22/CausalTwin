import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { TopNav } from "../components/TopNav";

function computeHeroRisk(pidSetpoint: number): {
  riskPct: number;
  ovenTemp: number;
  exhaustTemp: number;
} {
  // Deterministic preview curve matching multistage_line fault at 72% -> 96.5% risk and 50% -> 5.0% risk
  const delta = pidSetpoint - 50;
  const ovenTemp = 185 + delta * 1.68;
  const exhaustTemp = 140 + delta * 2.95;
  const logit = (pidSetpoint - 61.5) * 0.315;
  const risk = 1 / (1 + Math.exp(-logit));
  return {
    riskPct: Math.min(99.5, Math.max(1.2, risk * 100)),
    ovenTemp,
    exhaustTemp,
  };
}

export function LandingPage() {
  const [heroPid, setHeroPid] = useState(72);
  const [mode, setMode] = useState<"causal" | "foil">("causal");

  const sim = useMemo(() => computeHeroRisk(heroPid), [heroPid]);
  const isDanger = sim.riskPct >= 20;

  return (
    <div className="app-shell">
      <TopNav />
      <main className="container landing">
        {/* Counter Hero (Hallmark draw 3d3d99: hero Counter, job try) */}
        <section className="counter-hero" aria-label="CausalTwin interactive preview">
          <div className="counter-hero__copy">
            <h1>Fix the cause, not the loudest alarm.</h1>
            <p className="counter-hero__lede">
              Import your factory telemetry, separate upstream PLC faults from downstream sensor
              traps, and test setpoint fixes before touching a live line.
            </p>
            <div className="counter-hero__actions">
              <Link to="/app" className="btn btn--primary btn--lg">
                Open simulator
              </Link>
              <Link to="/about" className="btn btn--lg">
                How it works
              </Link>
            </div>
          </div>

          <div className="counter-plate ticks" aria-label="Live counterfactual hero counter">
            <div className="counter-plate__top">
              <span className="label-muted">3-Stage Coating Line | Fault tick 350</span>
              <span
                className={
                  isDanger
                    ? "counter-badge counter-badge--fault"
                    : "counter-badge counter-badge--safe"
                }
              >
                {isDanger ? "Fault active" : "Safe envelope"}
              </span>
            </div>

            <div className="counter-plate__readout">
              <div>
                <span className="label-muted">Predicted line failure risk</span>
                <div
                  className="counter-plate__big measure"
                  data-danger={isDanger ? "true" : "false"}
                >
                  {sim.riskPct.toFixed(1)}%
                </div>
              </div>
              <div className="counter-plate__sensors">
                <div className="counter-stat">
                  <span className="label-muted">Oven core</span>
                  <span className="measure">{sim.ovenTemp.toFixed(0)} C</span>
                </div>
                <div className="counter-stat">
                  <span className="label-muted">Exhaust gauge</span>
                  <span className="measure">{sim.exhaustTemp.toFixed(0)} C</span>
                </div>
              </div>
            </div>

            <div className="counter-plate__slider">
              <div className="counter-plate__slider-head">
                <label htmlFor="hero-pid-slider">Inlet Mixing PID setpoint</label>
                <span className="measure">{heroPid.toFixed(0)}%</span>
              </div>
              <input
                id="hero-pid-slider"
                type="range"
                min={40}
                max={78}
                step={1}
                value={heroPid}
                aria-label="Try Inlet Mixing PID setpoint"
                onChange={(e) => setHeroPid(Number(e.target.value))}
              />
              <div className="counter-plate__slider-foot">
                <span className="label-muted">Safe limit: 72% max</span>
                {heroPid !== 50 && (
                  <button
                    type="button"
                    className="btn btn--sm"
                    onClick={() => setHeroPid(50)}
                  >
                    Apply 50% fix
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Asymmetric Bento Grid (Hallmark shape: Bento Grid) */}
        <section className="bento-grid" aria-label="CausalTwin capabilities">
          {/* 2x2 Moment in screen + Before & After */}
          <article className="bento-tile bento-tile--2x2 ticks">
            <div className="bento-tile__head">
              <div>
                <h2>Before and after: root cause vs. symptom trap</h2>
                <p className="label-muted">
                  Measured on 3-Stage Precision Coating Line at tick 350 (96.53% baseline failure risk)
                </p>
              </div>
              <div className="segmented" role="group" aria-label="Comparison method">
                <button
                  type="button"
                  className="segmented__btn"
                  data-tone="causal"
                  aria-pressed={mode === "causal"}
                  onClick={() => setMode("causal")}
                >
                  Upstream cause
                </button>
                <button
                  type="button"
                  className="segmented__btn"
                  data-tone="foil"
                  aria-pressed={mode === "foil"}
                  onClick={() => setMode("foil")}
                >
                  Downstream alarm
                </button>
              </div>
            </div>

            <svg
              viewBox="0 0 460 156"
              role="img"
              aria-label="Causal path vs correlation trap diagram"
              className="bento-schematic"
            >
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
                y2="104"
                stroke="var(--color-muted)"
                strokeDasharray="4 4"
                strokeWidth="1.5"
              />

              <rect
                x="14"
                y="18"
                width="112"
                height="52"
                fill="var(--color-paper-2)"
                stroke={mode === "causal" ? "var(--color-accent)" : "var(--color-rule)"}
                strokeWidth={mode === "causal" ? "2" : "1"}
              />
              <text x="24" y="39" fill="var(--color-ink)" fontSize="12" fontWeight="500">
                Inlet PID
              </text>
              <text x="24" y="56" fill="var(--color-ink-2)" fontSize="11">
                {mode === "causal" ? "72% -> 50%" : "Untouched"}
              </text>

              <rect
                x="178"
                y="18"
                width="108"
                height="52"
                fill="var(--color-paper-2)"
                stroke="var(--color-rule)"
              />
              <text x="188" y="39" fill="var(--color-ink)" fontSize="12" fontWeight="500">
                Oven Core
              </text>
              <text x="188" y="56" fill="var(--color-ink-2)" fontSize="11">
                {mode === "causal" ? "222 C -> 185 C" : "222 C (Hot)"}
              </text>

              <rect
                x="338"
                y="18"
                width="108"
                height="52"
                fill="var(--color-paper-2)"
                stroke={mode === "causal" ? "var(--color-accent-2)" : "var(--color-accent)"}
              />
              <text x="348" y="39" fill="var(--color-ink)" fontSize="12" fontWeight="500">
                Failure Risk
              </text>
              <text x="348" y="56" fill="var(--color-ink)" fontSize="12" fontWeight="600">
                {mode === "causal" ? "5.01%" : "96.53%"}
              </text>

              <rect
                x="156"
                y="104"
                width="152"
                height="44"
                fill="var(--color-paper-3)"
                stroke={mode === "foil" ? "var(--color-accent)" : "var(--color-rule)"}
                strokeDasharray={mode === "causal" ? "4 3" : undefined}
              />
              <text x="166" y="123" fill="var(--color-ink)" fontSize="11" fontWeight="500">
                Exhaust Gauge
              </text>
              <text x="166" y="139" fill="var(--color-ink-2)" fontSize="10">
                {mode === "foil" ? "Alarm target (0% fault reduction)" : "Downstream alarm"}
              </text>
            </svg>

            <p className="bento-tile__note">
              {mode === "causal"
                ? "Tracing the process upstream fixes all causal drivers together, dropping failure risk from 96.53% to 5.01% (91.5% relief vs. 65.1% for single-feature XGBoost TreeSHAP)."
                : "Chasing the loudest downstream gauge (Exhaust Temp) leaves the upstream heat fault active with 0% fault reduction."}
            </p>
          </article>

          {/* 1x1 Direct Tinkering */}
          <article className="bento-tile">
            <h2>Control levers inside the schematic</h2>
            <p>
              Zoom and pan across your 2D P&amp;ID diagram and adjust PLC setpoints, valves, and
              drive voltages directly on each machine card.
            </p>
            <Link to="/app" className="bento-link">
              Try live levers
            </Link>
          </article>

          {/* 1x1 Safety Bounds */}
          <article className="bento-tile">
            <h2>Bounded inside physical limits</h2>
            <p>
              Suggested targets always stay inside a 2% margin of danger thresholds and stay silent
              whenever baseline risk is below 15%.
            </p>
            <Link to="/about" className="bento-link">
              Read safety rules
            </Link>
          </article>

          {/* 2x1 What It Needs (Easy Import) */}
          <article className="bento-tile bento-tile--2x1">
            <div>
              <h2>What it needs: one telemetry CSV</h2>
              <p>
                Drop in a historian CSV (up to 50,000 rows and 64 columns), plus optional SOP
                markdown/PDFs or a P&amp;ID image. CausalTwin infers asset roles, safe bounds, and
                causal pipes automatically.
              </p>
            </div>
            <div className="bento-tile__facts">
              <div className="counter-stat">
                <span className="label-muted">Required input</span>
                <span className="measure">CSV telemetry</span>
              </div>
              <div className="counter-stat">
                <span className="label-muted">Optional context</span>
                <span className="measure">SOP PDF/MD + P&amp;ID</span>
              </div>
            </div>
          </article>

          {/* 1x1 LOTO Work Orders */}
          <article className="bento-tile">
            <h2>LOTO-ready work orders</h2>
            <p>
              Export CMMS JSON for SAP PM or IBM Maximo alongside Markdown lockout-tagout checklists
              grounded in exact SOP page citations.
            </p>
            <Link to="/app?factory=skab_water_loop" className="bento-link">
              Inspect SKAB water loop
            </Link>
          </article>
        </section>

        {/* Close on try/open action beside last screen */}
        <section className="landing-close" aria-label="Open CausalTwin simulator">
          <div className="landing-close__copy">
            <h2>Ready to test your own line?</h2>
            <p>
              Start with the 3-Stage Coating Line or SKAB Water Loop, or upload your own CSV and SOPs
              inside the simulator.
            </p>
          </div>
          <div className="landing-close__actions">
            <Link to="/app" className="btn btn--primary btn--lg">
              Open simulator
            </Link>
            <Link to="/about" className="btn btn--lg">
              Engineer guide
            </Link>
          </div>
        </section>

        {/* Index columns footer */}
        <footer className="site-footer" aria-label="Site index">
          <div className="site-footer__col">
            <h3>Simulator</h3>
            <Link to="/app">5-Plant Enterprise Control Room</Link>
            <Link to="/app?factory=apex_robotics_cell">6-Axis Robotics Cell</Link>
            <Link to="/app?factory=skab_water_loop">SKAB Water Loop</Link>
          </div>
          <div className="site-footer__col">
            <h3>Workflow</h3>
            <Link to="/about">How CausalTwin works</Link>
            <Link to="/app">Import factory CSV</Link>
          </div>
          <div className="site-footer__col">
            <h3>Safety</h3>
            <Link to="/about">Bounded SLSQP rules</Link>
            <Link to="/about">SOP citation firewall</Link>
          </div>
        </footer>
      </main>
    </div>
  );
}
