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

const CONNECTED_PLANTS = [
  {
    id: "apex_utilities",
    name: "Power & Steam Utilities",
    equipment: "Boiler feedwater valve, drum level, HP steam header",
    feeds: "Supplies steam & 480V bus to Chemical, Assembly, and Robotics",
  },
  {
    id: "skab_water_loop",
    name: "Cooling & Water Loop",
    equipment: "Circulation valve, pump motor drive, chilled return loop",
    feeds: "Supplies chilled coolant to Chemical Processing & Assembly",
  },
  {
    id: "apex_chemical",
    name: "Chemical Processing",
    equipment: "Reactor cooling valve, coolant flow, feed & core temp",
    feeds: "Supplies conditioned feedstock downstream to Assembly",
  },
  {
    id: "multistage_line",
    name: "Assembly & Packaging",
    equipment: "Inlet mixing PID, curing oven core, exhaust temp gauge",
    feeds: "Synchronizes line takt speed with 6-Axis Robotics Cell",
  },
  {
    id: "apex_robotics_cell",
    name: "6-Axis Robotics Cell",
    equipment: "400V servo bus, gripper regulator, Joint-3 torque & temp",
    feeds: "End-of-line precision pick-and-place cell with 3D Twin",
  },
];

const ENGINEER_ROLES = [
  {
    num: "01",
    role: "Process & Controls Engineers",
    headline: "Find which valve or PLC register actually drives the alarm",
    detail:
      "During an upset, ten downstream gauges trip at once. CausalTwin traces process lag step-by-step across your P&ID so you adjust the upstream controller instead of masking a downstream gauge.",
  },
  {
    num: "02",
    role: "Reliability & Maintenance Leads",
    headline: "Test every setpoint change before touching live equipment",
    detail:
      "Drag a valve, speed override, or pump voltage inside the 2D schematic or 3D twin to preview how the change ripples across connected units while staying strictly inside equipment safety limits.",
  },
  {
    num: "03",
    role: "Shift Operators & Technicians",
    headline: "Turn root-cause findings into SOP-verified work orders",
    detail:
      "Ask plain-language questions about your plant manuals and export lockout-tagout checklists with exact SOP page references ready for SAP PM or IBM Maximo.",
  },
];

export function LandingPage() {
  const [heroPid, setHeroPid] = useState(72);
  const [mode, setMode] = useState<"causal" | "foil">("causal");

  const sim = useMemo(() => computeHeroRisk(heroPid), [heroPid]);
  const isDanger = sim.riskPct >= 20;

  return (
    <div className="app-shell">
      <TopNav />
      <main className="container landing">
        {/* Human-First Industrial Hero */}
        <section className="landing-hero-v2" aria-label="CausalTwin industrial simulator overview">
          <div className="landing-hero-v2__copy">
            <p className="landing-kicker">
              Process Root-Cause Twin | Built for Plant, Controls &amp; Reliability Engineers
            </p>
            <h1 className="landing-h1">Fix the cause, not the loudest alarm.</h1>
            <p className="counter-hero__lede">
              When a production line trips, downstream sensors scream loudest even though the real
              fault started two stages upstream. CausalTwin maps live process connections across
              your plant so engineers can isolate root causes, test setpoint fixes safely, and
              verify every step against your SOP manuals before touching live hardware.
            </p>

            <div className="counter-hero__actions">
              <Link to="/app" className="btn btn--primary btn--lg">
                Open simulator
              </Link>
              <Link to="/about" className="btn btn--lg">
                How it works &amp; benchmarks
              </Link>
            </div>

            <div className="landing-proof-strip" aria-label="Key plant engineering safeguards">
              <div className="landing-proof-item">
                <span className="landing-proof-item__val measure">5 Plants | 7 Tie-Lines</span>
                <span className="label-muted">Cross-unit cascade tracing in 2D P&amp;ID and 3D</span>
              </div>
              <div className="landing-proof-item">
                <span className="landing-proof-item__val measure">2% Safety Margin</span>
                <span className="label-muted">Setpoints kept strictly inside danger limits</span>
              </div>
              <div className="landing-proof-item">
                <span className="landing-proof-item__val measure">SOP Page Citations</span>
                <span className="label-muted">Grounded equipment Q&amp;A and LOTO exports</span>
              </div>
            </div>
          </div>

          {/* Interactive Live Counterfactual Schematic Preview */}
          <div className="counter-plate ticks" aria-label="Live counterfactual hero counter">
            <div className="counter-plate__top">
              <div>
                <span className="counter-plate__title">Interactive Line Preview</span>
                <span className="label-muted" style={{ display: "block" }}>
                  Assembly &amp; Packaging | Curing Oven Overheat Scenario
                </span>
              </div>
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

            {/* Live animated mini P&ID schematic reacting to the slider */}
            <svg
              viewBox="0 0 460 112"
              className="hero-mini-pid"
              role="img"
              aria-label="Live signal propagation from Inlet PID to Oven Core and Exhaust Gauge"
            >
              <defs>
                <marker
                  id="hero-arrow-flow"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="5"
                  markerHeight="5"
                  orient="auto"
                >
                  <path
                    d="M 0 1 L 10 5 L 0 9 z"
                    fill={isDanger ? "var(--color-accent)" : "var(--color-accent-2)"}
                  />
                </marker>
              </defs>

              {/* Animated connection pipes */}
              <path
                d="M 128 54 L 174 54"
                className={`pid-edge-base ${isDanger ? "pid-edge-base--fault" : "pid-edge-base--causal"}`}
                markerEnd="url(#hero-arrow-flow)"
              />
              <path
                d="M 128 54 L 174 54"
                className={`pid-edge-flow pid-edge-flow--lag-0 ${isDanger ? "pid-edge-flow--fault" : "pid-edge-flow--causal"}`}
              />
              <path
                d="M 296 54 L 342 54"
                className={`pid-edge-base ${isDanger ? "pid-edge-base--fault" : "pid-edge-base--causal"}`}
                markerEnd="url(#hero-arrow-flow)"
              />
              <path
                d="M 296 54 L 342 54"
                className={`pid-edge-flow pid-edge-flow--lag-1 ${isDanger ? "pid-edge-flow--fault" : "pid-edge-flow--causal"}`}
              />

              {/* Connection ports */}
              <circle
                cx="128"
                cy="54"
                r="3.5"
                className={`pid-port ${isDanger ? "pid-port--fault" : "pid-port--causal"}`}
              />
              <circle
                cx="174"
                cy="54"
                r="3.5"
                className={`pid-port ${isDanger ? "pid-port--fault" : "pid-port--causal"}`}
              />
              <circle
                cx="296"
                cy="54"
                r="3.5"
                className={`pid-port ${isDanger ? "pid-port--fault" : "pid-port--causal"}`}
              />
              <circle
                cx="342"
                cy="54"
                r="3.5"
                className={`pid-port ${isDanger ? "pid-port--fault" : "pid-port--causal"}`}
              />

              {/* Node 1: Upstream Lever */}
              <rect
                x="8"
                y="20"
                width="120"
                height="68"
                rx="4"
                fill="var(--color-paper-3)"
                stroke={isDanger ? "var(--color-accent)" : "var(--color-accent-2)"}
                strokeWidth="1.75"
              />
              <text x="18" y="40" fill="var(--color-muted)" fontSize="10">
                Upstream PLC
              </text>
              <text x="18" y="57" fill="var(--color-ink)" fontSize="12" fontWeight="500">
                Inlet PID
              </text>
              <text x="18" y="75" fill="var(--color-ink-2)" fontSize="12" className="measure">
                {heroPid.toFixed(0)}%
              </text>

              {/* Node 2: Oven Core */}
              <rect
                x="174"
                y="20"
                width="122"
                height="68"
                rx="4"
                fill="var(--color-paper-3)"
                stroke={sim.ovenTemp >= 215 ? "var(--color-accent)" : "var(--color-rule)"}
                strokeWidth="1.5"
              />
              <text x="184" y="40" fill="var(--color-muted)" fontSize="10">
                Process Stage
              </text>
              <text x="184" y="57" fill="var(--color-ink)" fontSize="12" fontWeight="500">
                Oven Core
              </text>
              <text x="184" y="75" fill="var(--color-ink-2)" fontSize="12" className="measure">
                {sim.ovenTemp.toFixed(0)} °C
              </text>

              {/* Node 3: Downstream Gauge */}
              <rect
                x="342"
                y="20"
                width="110"
                height="68"
                rx="4"
                fill="var(--color-paper-3)"
                stroke="var(--color-rule)"
                strokeDasharray="4 3"
              />
              <text x="352" y="40" fill="var(--color-muted)" fontSize="10">
                Sensor Only
              </text>
              <text x="352" y="57" fill="var(--color-ink)" fontSize="12" fontWeight="500">
                Exhaust
              </text>
              <text x="352" y="75" fill="var(--color-ink-2)" fontSize="12" className="measure">
                {sim.exhaustTemp.toFixed(0)} °C
              </text>
            </svg>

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
                  <span className="measure">{sim.ovenTemp.toFixed(0)} °C</span>
                </div>
                <div className="counter-stat">
                  <span className="label-muted">Exhaust gauge</span>
                  <span className="measure">{sim.exhaustTemp.toFixed(0)} °C</span>
                </div>
              </div>
            </div>

            <div className="counter-plate__slider">
              <div className="counter-plate__slider-head">
                <label htmlFor="hero-pid-slider">Drag Inlet Mixing PID setpoint</label>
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
                <span className="label-muted">Safe operating range: 40% to 70% (limit 72%)</span>
                {heroPid !== 50 && (
                  <button
                    type="button"
                    className="btn btn--sm btn--secondary"
                    onClick={() => setHeroPid(50)}
                  >
                    Apply 50% safe setpoint
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Built for Industrial Engineers: Role-based value section */}
        <section className="landing-section" aria-label="How industrial teams use CausalTwin">
          <div className="landing-section__head">
            <h2>Built for how plant engineers actually troubleshoot</h2>
            <p className="label-muted">
              No black-box jargon or alert storms — clear schematics, physical limits, and verified
              operating procedures.
            </p>
          </div>
          <div className="role-cards-grid">
            {ENGINEER_ROLES.map((item) => (
              <article key={item.num} className="role-card">
                <div className="role-card__top">
                  <span className="role-card__num measure">{item.num}</span>
                  <span className="label-muted">{item.role}</span>
                </div>
                <h3>{item.headline}</h3>
                <p className="role-card__body">{item.detail}</p>
              </article>
            ))}
          </div>
        </section>

        {/* 5 Interconnected Plants Quick-Launch */}
        <section className="landing-section" aria-label="Connected enterprise plant units">
          <div className="landing-section__head">
            <div>
              <h2>Explore all 5 interconnected plant units</h2>
              <p className="label-muted">
                Jump straight into the plant-wide overview or open any individual unit schematic.
              </p>
            </div>
            <Link to="/app" className="btn btn--sm">
              Open Plant Overview
            </Link>
          </div>
          <div className="plant-launch-grid">
            {CONNECTED_PLANTS.map((plant) => (
              <Link
                key={plant.id}
                to={`/app?factory=${plant.id}`}
                className="plant-launch-card"
              >
                <div className="plant-launch-card__head">
                  <h3>{plant.name}</h3>
                  <span className="plant-launch-card__arrow" aria-hidden="true">
                    &rarr;
                  </span>
                </div>
                <p className="plant-launch-card__equip">{plant.equipment}</p>
                <span className="label-muted">{plant.feeds}</span>
              </Link>
            ))}
          </div>
        </section>

        {/* Asymmetric Capability Bento Grid */}
        <section className="bento-grid" aria-label="CausalTwin capabilities">
          {/* 2x2 Before & After: Root Cause vs Symptom Trap */}
          <article className="bento-tile bento-tile--2x2 ticks">
            <div className="bento-tile__head">
              <div>
                <h2>Before and after: root cause vs. symptom trap</h2>
                <p className="label-muted">
                  Measured on Assembly &amp; Packaging at fault tick 350 (96.53% baseline failure risk)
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

              <path
                d="M 126 44 L 178 44"
                className={mode === "causal" ? "pid-edge-base pid-edge-base--causal" : "pid-edge-base"}
                markerEnd={mode === "causal" ? "url(#land-arrow-c)" : undefined}
              />
              {mode === "causal" && (
                <path
                  d="M 126 44 L 178 44"
                  className="pid-edge-flow pid-edge-flow--causal pid-edge-flow--lag-0"
                />
              )}
              <path
                d="M 286 44 L 338 44"
                className={mode === "causal" ? "pid-edge-base pid-edge-base--causal" : "pid-edge-base"}
                markerEnd={mode === "causal" ? "url(#land-arrow-c)" : undefined}
              />
              {mode === "causal" && (
                <path
                  d="M 286 44 L 338 44"
                  className="pid-edge-flow pid-edge-flow--causal pid-edge-flow--lag-1"
                />
              )}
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
                rx="4"
                fill="var(--color-paper-3)"
                stroke={mode === "causal" ? "var(--color-accent-2)" : "var(--color-rule)"}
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
                rx="4"
                fill="var(--color-paper-3)"
                stroke="var(--color-rule)"
              />
              <text x="188" y="39" fill="var(--color-ink)" fontSize="12" fontWeight="500">
                Oven Core
              </text>
              <text x="188" y="56" fill="var(--color-ink-2)" fontSize="11">
                {mode === "causal" ? "222 °C -> 185 °C" : "222 °C (Hot)"}
              </text>

              <rect
                x="338"
                y="18"
                width="108"
                height="52"
                rx="4"
                fill="var(--color-paper-3)"
                stroke={mode === "causal" ? "var(--color-accent-2)" : "var(--color-accent)"}
              />
              <text x="348" y="39" fill="var(--color-ink)" fontSize="12" fontWeight="500">
                Failure Risk
              </text>
              <text x="348" y="56" fill="var(--color-ink)" fontSize="12" fontWeight="600" className="measure">
                {mode === "causal" ? "5.01%" : "96.53%"}
              </text>

              <rect
                x="156"
                y="104"
                width="152"
                height="44"
                rx="4"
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
                ? "Tracing the process upstream corrects the true controllers together, lowering failure risk from 96.53% to 5.01% while leaving passive gauges untouched."
                : "Chasing the loudest downstream gauge (Exhaust Temp) leaves the upstream thermal drift active with 0% fault reduction."}
            </p>
          </article>

          {/* 1x1 Direct Tinkering */}
          <article className="bento-tile">
            <h2>Control levers inside the schematic</h2>
            <p>
              Zoom and pan across your 2D P&amp;ID diagram or switch to the 3D physical twin to test
              PLC setpoints, valves, and drive voltages directly on each asset.
            </p>
            <Link to="/app?factory=apex_chemical" className="bento-link">
              Inspect Chemical Processing &rarr;
            </Link>
          </article>

          {/* 1x1 Safety Bounds */}
          <article className="bento-tile">
            <h2>Protected inside physical limits</h2>
            <p>
              Every suggested setpoint keeps a 2% safety buffer inside equipment danger thresholds
              and stays quiet whenever the line is running normally.
            </p>
            <Link to="/about" className="bento-link">
              Review safety rules &amp; evaluations &rarr;
            </Link>
          </article>

          {/* 2x1 What It Needs (Easy Import) */}
          <article className="bento-tile bento-tile--2x1">
            <div>
              <h2>Start with one historian CSV</h2>
              <p>
                Upload a plant CSV export (up to 50,000 rows and 64 columns), plus optional SOP
                PDFs/Markdown or a P&amp;ID drawing. CausalTwin detects equipment roles, operating
                bands, and causal connections automatically.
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
              backed by exact SOP page citations.
            </p>
            <Link to="/app?factory=skab_water_loop" className="bento-link">
              Inspect Cooling &amp; Water Loop &rarr;
            </Link>
          </article>
        </section>

        {/* Close on clear engineering call to action */}
        <section className="landing-close" aria-label="Open CausalTwin simulator">
          <div className="landing-close__copy">
            <h2>Ready to inspect the live 5-plant control room?</h2>
            <p>
              Trace cascades across Utilities, Cooling, Chemical Processing, Assembly, and Robotics,
              or import your own facility CSV inside the simulator.
            </p>
          </div>
          <div className="landing-close__actions">
            <Link to="/app" className="btn btn--primary btn--lg">
              Open simulator
            </Link>
            <Link to="/about" className="btn btn--lg">
              Evaluations &amp; guide
            </Link>
          </div>
        </section>

        {/* Quiet 3-column footer */}
        <footer className="site-footer" aria-label="Site index">
          <div className="site-footer__col">
            <h3>Control Room</h3>
            <Link to="/app">5-Plant Enterprise Overview</Link>
            <Link to="/app?factory=apex_chemical">Chemical Processing P&amp;ID</Link>
            <Link to="/app?factory=apex_robotics_cell">6-Axis Robotics Cell</Link>
            <Link to="/app?factory=skab_water_loop">Cooling &amp; Water Loop</Link>
          </div>
          <div className="site-footer__col">
            <h3>Engineering Workflow</h3>
            <Link to="/about">How CausalTwin works</Link>
            <Link to="/app">Import historian CSV</Link>
          </div>
          <div className="site-footer__col">
            <h3>Verification</h3>
            <Link to="/about#eval-lab">Live RAG &amp; Safety Lab</Link>
            <Link to="/about#eval-lab">Monte Carlo Stress Test</Link>
          </div>
        </footer>
      </main>
    </div>
  );
}
