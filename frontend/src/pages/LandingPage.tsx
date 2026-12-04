import { useMemo, useState } from "react";
import { Link } from "react-router-dom";

function computeHeroRisk(pidSetpoint: number): {
  riskPct: number;
  ovenTemp: number;
  exhaustTemp: number;
} {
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
    equipment: "Boiler feedwater valve, drum level, high-pressure steam header",
    feeds: "Supplies steam and 480V power to Chemical, Assembly, and Robotics",
  },
  {
    id: "skab_water_loop",
    name: "Cooling & Water Loop",
    equipment: "Circulation flow valve, pump motor drive, chilled return loop",
    feeds: "Supplies chilled coolant to Chemical Processing and Assembly",
  },
  {
    id: "apex_chemical",
    name: "Chemical Processing",
    equipment: "Reactor cooling valve, coolant flow, feed and core temperature",
    feeds: "Supplies conditioned feedstock downstream to Assembly",
  },
  {
    id: "multistage_line",
    name: "Assembly & Packaging",
    equipment: "Inlet mixing PID, curing oven core, exhaust temperature gauge",
    feeds: "Synchronizes line takt speed with the 6-Axis Robotics Cell",
  },
  {
    id: "apex_robotics_cell",
    name: "6-Axis Robotics Cell",
    equipment: "400V servo bus, gripper regulator, Joint-3 torque and temperature",
    feeds: "End-of-line precision pick-and-place cell with 3D physical twin",
  },
];

const ENGINEER_ROLES = [
  {
    num: "01",
    role: "Process & Controls Engineers",
    headline: "Isolate which upstream controller is actually driving the trip",
    detail:
      "During a line upset, ten downstream gauges alarm simultaneously. CausalTwin traces process lag step by step across connected equipment so teams tune the root controller instead of chasing downstream symptoms.",
  },
  {
    num: "02",
    role: "Reliability & Maintenance Leads",
    headline: "Preview every setpoint change before touching live equipment",
    detail:
      "Adjust a valve, drive voltage, or speed override on the 2D schematic or 3D twin to inspect downstream impact across connected plants while enforcing a strict 2% safety buffer inside equipment limits.",
  },
  {
    num: "03",
    role: "Plant Operations & Shift Teams",
    headline: "Coordinate PLC stabilization, firmware updates, and LOTO sign-off together",
    detail:
      "When faults span both controls and physical hardware, CausalTwin stages safe PLC stabilization, generates controller firmware diffs, routes LOTO permits to the right department engineer, and advises on schematic upgrades.",
  },
];

const FAQ_PREVIEW = [
  {
    q: "Does CausalTwin ever write directly to live PLCs or bypass LOTO sign-off?",
    a: "No. CausalTwin operates read-only by default, separates software PLC stabilization from controller firmware patches, and requires explicit department LOTO sign-off for physical hardware repairs.",
  },
  {
    q: "Can we deploy CausalTwin on-premise inside an air-gapped plant network?",
    a: "Yes. Choose Meta Cloud for rapid multimodal onboarding or run completely on-site with an air-gapped local model server, local SOP indexing, and deterministic safety verification with zero outbound traffic.",
  },
  {
    q: "What files are required to onboard a new plant unit?",
    a: "Upload whatever you have on hand—CSV, TSV, or JSON historian exports, a P&ID schematic, an SOP PDF, or engineering notes. Even schematic-only partial bundles automatically build a correlated starter simulation.",
  },
];

export function LandingPage() {
  const [heroPid, setHeroPid] = useState(72);
  const [mode, setMode] = useState<"causal" | "foil">("causal");

  const sim = useMemo(() => computeHeroRisk(heroPid), [heroPid]);
  const isDanger = sim.riskPct >= 20;

  return (
    <main className="container landing">
        {/* B2B Industrial SaaS Hero */}
        <section className="landing-hero-v2" aria-label="CausalTwin industrial platform overview">
          <div className="landing-hero-v2__copy">
            <h1 className="landing-h1">
              Find the upstream fault before ten downstream alarms derail the shift.
            </h1>
            <p className="counter-hero__lede">
              CausalTwin connects your plant historian exports and operating manuals (in the cloud
              or air-gapped on-premise) to isolate upstream root causes in seconds, verify safe
              setpoint changes inside equipment limits, and export lockout-tagout work orders ready
              for the floor.
            </p>

            <div className="counter-hero__actions">
              <Link to="/app" className="btn btn--primary btn--lg">
                Launch live simulator
              </Link>
              <Link to="/contact" className="btn btn--lg">
                Request a plant pilot
              </Link>
            </div>

            <div className="landing-proof-strip" aria-label="Core engineering guarantees">
              <div className="landing-proof-item">
                <span className="landing-proof-item__val">Read-Only Safe</span>
                <span className="label-muted">Zero live PLC writes without operator approval</span>
              </div>
              <div className="landing-proof-item">
                <span className="landing-proof-item__val">2% Limit Buffer</span>
                <span className="label-muted">Every target held strictly inside danger bounds</span>
              </div>
              <div className="landing-proof-item">
                <span className="landing-proof-item__val">Verified SOP Pages</span>
                <span className="label-muted">Grounded equipment Q&amp;A and LOTO checklists</span>
              </div>
            </div>
          </div>

          {/* Interactive Live Process Schematic Preview */}
          <div className="counter-plate" aria-label="Interactive process upset simulator">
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

            <svg
              viewBox="0 0 460 112"
              className="hero-mini-pid"
              role="img"
              aria-label="Live signal flow from Inlet Mixing PID to Oven Core and Exhaust Gauge"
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

              <circle
                cx="128"
                cy="54"
                r="4"
                className={`pid-port ${isDanger ? "pid-port--fault" : "pid-port--causal"}`}
              />
              <circle
                cx="174"
                cy="54"
                r="4"
                className={`pid-port ${isDanger ? "pid-port--fault" : "pid-port--causal"}`}
              />
              <circle
                cx="296"
                cy="54"
                r="4"
                className={`pid-port ${isDanger ? "pid-port--fault" : "pid-port--causal"}`}
              />
              <circle
                cx="342"
                cy="54"
                r="4"
                className={`pid-port ${isDanger ? "pid-port--fault" : "pid-port--causal"}`}
              />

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
                <span className="label-muted">Safe operating range: 40% to 70% (high limit 72%)</span>
                {heroPid !== 50 && (
                  <button
                    type="button"
                    className="btn btn--sm btn--secondary"
                    onClick={() => setHeroPid(50)}
                  >
                    Reset to 50% safe
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Built for Industrial Teams */}
        <section className="landing-section" aria-label="How engineering teams use CausalTwin">
          <div className="landing-section__head">
            <div>
              <h2>Built for how plant engineers actually troubleshoot</h2>
              <p className="label-muted">
                Practical schematics, clear equipment safety bounds, and SOP-verified procedures
                with zero alert noise.
              </p>
            </div>
            <Link to="/validation" className="btn btn--sm">
              View validation benchmarks
            </Link>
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

        {/* 5 Connected Plant Units */}
        <section className="landing-section" aria-label="Connected plant systems in live sandbox">
          <div className="landing-section__head">
            <div>
              <h2>Explore all 5 interconnected plant units</h2>
              <p className="label-muted">
                Open the plant-wide tie-line overview or jump directly into any unit P&amp;ID.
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
                  <svg className="plant-launch-card__arrow" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path d="M3.5 8H12.5M9 4.5L12.5 8L9 11.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </div>
                <p className="plant-launch-card__equip">{plant.equipment}</p>
                <span className="label-muted">{plant.feeds}</span>
              </Link>
            ))}
          </div>
        </section>

        {/* Asymmetric Capability & Proof Bento Grid */}
        <section className="bento-grid" aria-label="Platform capabilities">
          <article className="bento-tile bento-tile--2x2">
            <div className="bento-tile__head">
              <div>
                <h2>Why alarm thresholds point teams to the wrong equipment</h2>
                <p className="label-muted">
                  Assembly &amp; Packaging curing overheat case (96.53% baseline failure risk)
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
              aria-label="Upstream root cause fix versus downstream alarm trap diagram"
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
                ? "Tracing the process upstream adjusts the true controllers together, lowering line failure risk from 96.53% to 5.01% while leaving passive gauges untouched."
                : "Focusing on the loudest downstream gauge (Exhaust Temp) leaves the upstream thermal drift active with 0% fault reduction."}
            </p>
          </article>

          <article className="bento-tile">
            <h2>2D P&amp;ID and 3D twin in one workspace</h2>
            <p>
              Pan and zoom live 2D schematics with animated process flow or switch directly to the
              3D equipment view to test valves, drives, and PLC setpoints.
            </p>
            <Link to="/app?factory=apex_chemical" className="bento-link">
              <span>Inspect Chemical Processing</span>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M3.5 8H12.5M9 4.5L12.5 8L9 11.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </Link>
          </article>

          <article className="bento-tile">
            <h2>Strict physical safety limits</h2>
            <p>
              Every recommended setpoint stays at least 2% inside equipment danger thresholds and
              remains quiet whenever the plant is running normally.
            </p>
            <Link to="/validation#validation-lab" className="bento-link">
              <span>Run live safety verification</span>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M3.5 8H12.5M9 4.5L12.5 8L9 11.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </Link>
          </article>

          <article className="bento-tile bento-tile--2x1">
            <div>
              <h2>Connect your first line from one historian CSV</h2>
              <p>
                Import a standard CSV export (up to 50,000 rows and 64 tags), plus optional SOP
                manuals or a P&amp;ID diagram. CausalTwin detects equipment roles, safe bands, and
                process links automatically.
              </p>
            </div>
            <div className="bento-tile__facts">
              <div className="counter-stat">
                <span className="label-muted">Required input</span>
                <span className="measure">Historian CSV</span>
              </div>
              <div className="counter-stat">
                <span className="label-muted">Optional context</span>
                <span className="measure">SOP PDF/MD + P&amp;ID</span>
              </div>
            </div>
          </article>

          <article className="bento-tile">
            <h2>CMMS &amp; lockout-tagout exports</h2>
            <p>
              Generate SAP PM and IBM Maximo JSON payloads alongside Markdown LOTO checklists backed
              by exact SOP page numbers.
            </p>
            <Link to="/app?factory=skab_water_loop" className="bento-link">
              <span>Inspect Cooling &amp; Water Loop</span>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M3.5 8H12.5M9 4.5L12.5 8L9 11.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </Link>
          </article>
        </section>

        {/* Technical Buyer FAQ Preview */}
        <section className="landing-section" aria-label="Common engineering and deployment questions">
          <div className="landing-section__head">
            <div>
              <h2>Common engineering questions</h2>
              <p className="label-muted">
                Straight answers on PLC safety, on-premise deployment, and pilot onboarding.
              </p>
            </div>
            <Link to="/contact#faq" className="btn btn--sm">
              Read all FAQs
            </Link>
          </div>
          <div className="faq-preview-grid">
            {FAQ_PREVIEW.map((item) => (
              <article key={item.q} className="role-card">
                <h3>{item.q}</h3>
                <p className="role-card__body">{item.a}</p>
              </article>
            ))}
          </div>
        </section>

        {/* Conversion Close */}
        <section className="landing-close" aria-label="Get started with CausalTwin">
          <div className="landing-close__copy">
            <h2>Ready to test CausalTwin on a live 5-plant facility?</h2>
            <p>
              Launch the interactive simulator immediately, or schedule a two-week read-only pilot
              with your own historian CSV and operating manuals.
            </p>
          </div>
          <div className="landing-close__actions">
            <Link to="/app" className="btn btn--primary btn--lg">
              Launch live simulator
            </Link>
            <Link to="/contact" className="btn btn--lg">
              Talk to an engineer
            </Link>
          </div>
        </section>

        {/* Structured B2B SaaS Footer */}
        <footer className="site-footer" aria-label="Site navigation">
          <div className="site-footer__col">
            <h3>Product</h3>
            <Link to="/app">5-Plant Live Simulator</Link>
            <Link to="/app?factory=apex_chemical">Chemical Processing P&amp;ID</Link>
            <Link to="/app?factory=apex_robotics_cell">6-Axis Robotics Cell</Link>
            <Link to="/app?factory=skab_water_loop">Cooling &amp; Water Loop</Link>
          </div>
          <div className="site-footer__col">
            <h3>Validation &amp; Benchmarks</h3>
            <Link to="/validation">How CausalTwin works</Link>
            <Link to="/validation#validation-lab">Live Safety &amp; Stress-Test Lab</Link>
          </div>
          <div className="site-footer__col">
            <h3>FAQ &amp; Contact</h3>
            <Link to="/contact#faq">Technical FAQ</Link>
            <Link to="/contact">Contact Engineering</Link>
            <Link to="/contact">Request a 2-Week Pilot</Link>
          </div>
        </footer>
      </main>
  );
}
