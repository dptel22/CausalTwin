import { useState } from "react";
import { Link } from "react-router-dom";
import { ScrollReveal } from "../components/ScrollReveal";

interface PlantLaunchItem {
  id: string;
  name: string;
  loop: string;
  role: string;
}

const MONITORED_PLANTS: PlantLaunchItem[] = [
  {
    id: "apex_utilities",
    name: "Power & Steam Utilities",
    loop: "Boiler feedwater & turbine header",
    role: "Upstream supply",
  },
  {
    id: "skab_water_loop",
    name: "Cooling & Water Loop",
    loop: "Circulation valve & pump drive",
    role: "Thermal loop",
  },
  {
    id: "apex_chemical",
    name: "Chemical Processing",
    loop: "Reactor coolant & exothermic core",
    role: "Core reaction",
  },
  {
    id: "multistage_line",
    name: "Coating & Curing Line",
    loop: "Inlet mixing PID & curing oven",
    role: "Assembly line",
  },
  {
    id: "apex_robotics_cell",
    name: "6-Axis Robotics Cell",
    loop: "400V servo bus & pneumatic gripper",
    role: "Final cell",
  },
];

export function LandingPage() {
  // Interactive Hero loop preview state
  const [heroFaulted, setHeroFaulted] = useState(true);

  // Interactive Beat 2 mini safe-setpoint preview state (safe band: 40% - 75%, nominal: 58%)
  const [previewValve, setPreviewValve] = useState(82);
  const clampedDelta = Math.max(0, previewValve - 58);
  const previewRiskPct = Math.min(96, Math.max(5, Math.round(5 + clampedDelta * 3.1)));
  const previewSafe = previewValve >= 40 && previewValve <= 75;

  return (
    <div className="home-shell">
      <main className="home-main">
        {/* 1. Above-the-Fold Hero (1280x800 fit, visual-first, zero filler) */}
        <section className="home-hero" aria-label="Rootline overview">
          <div className="home-hero__copy">
            <h1 className="home-h1">Find the upstream cause before shutdown.</h1>
            <p className="home-lead">
              Trace live plant cascades, simulate safe setpoints, and verify every fix.
            </p>
            <div className="home-actions">
              <Link to="/app" className="btn btn--primary">
                Launch Simulator
              </Link>
              <Link to="/validation" className="btn">
                View Benchmarks
              </Link>
            </div>
          </div>

          <div
            className="home-stage"
            data-testid="hero-live-preview"
            aria-label="Interactive process cascade preview"
          >
            <div className="home-stage__bar">
              <span className="home-stage__title">Coating &amp; Curing Line</span>
              <span
                className={
                  heroFaulted
                    ? "home-stage__status home-stage__status--fault"
                    : "home-stage__status home-stage__status--safe"
                }
              >
                {heroFaulted ? "96.5% trip risk" : "5.0% stabilized"}
              </span>
            </div>

            <div className="home-stage__diagram">
              <div
                className={
                  heroFaulted
                    ? "home-loop-node home-loop-node--origin"
                    : "home-loop-node home-loop-node--safe"
                }
              >
                <span className="home-loop-node__role">Upstream controller</span>
                <strong className="home-loop-node__name">Inlet Mixing PID</strong>
                <span className="home-loop-node__val measure">
                  {heroFaulted ? "86.2 % (high)" : "51.4 % (safe)"}
                </span>
              </div>

              <div className="home-loop-link" aria-hidden="true">
                <span className="home-loop-link__lag measure">+1m</span>
                <svg viewBox="0 0 64 16" className="home-loop-link__svg">
                  <path
                    d="M2 8H56"
                    className={
                      heroFaulted
                        ? "home-loop-link__path home-loop-link__path--fault"
                        : "home-loop-link__path home-loop-link__path--safe"
                    }
                  />
                  <path
                    d="M52 4L59 8L52 12"
                    className={
                      heroFaulted
                        ? "home-loop-link__head home-loop-link__head--fault"
                        : "home-loop-link__head home-loop-link__head--safe"
                    }
                  />
                </svg>
              </div>

              <div className="home-loop-node">
                <span className="home-loop-node__role">Process stage</span>
                <strong className="home-loop-node__name">Curing Oven Core</strong>
                <span className="home-loop-node__val measure">
                  {heroFaulted ? "194.8 °C" : "162.1 °C"}
                </span>
              </div>

              <div className="home-loop-link" aria-hidden="true">
                <span className="home-loop-link__lag measure">+1m</span>
                <svg viewBox="0 0 64 16" className="home-loop-link__svg">
                  <path
                    d="M2 8H56"
                    className={
                      heroFaulted
                        ? "home-loop-link__path home-loop-link__path--fault"
                        : "home-loop-link__path home-loop-link__path--safe"
                    }
                  />
                  <path
                    d="M52 4L59 8L52 12"
                    className={
                      heroFaulted
                        ? "home-loop-link__head home-loop-link__head--fault"
                        : "home-loop-link__head home-loop-link__head--safe"
                    }
                  />
                </svg>
              </div>

              <div className="home-loop-node home-loop-node--symptom">
                <span className="home-loop-node__role">Downstream alarm</span>
                <strong className="home-loop-node__name">Exhaust Gauge</strong>
                <span className="home-loop-node__val measure">
                  {heroFaulted ? "228.4 °C (symptom)" : "178.0 °C (nominal)"}
                </span>
              </div>
            </div>

            <div className="home-stage__footer">
              <span className="label-muted">
                {heroFaulted
                  ? "Root cause isolated at Inlet Mixing PID. Exhaust gauge suppressed."
                  : "Safe setpoint applied within 2% hardware buffer."}
              </span>
              <button
                type="button"
                className="btn btn--sm"
                onClick={() => setHeroFaulted((prev) => !prev)}
                data-testid="hero-toggle-demo"
              >
                {heroFaulted ? "Apply Safe Setpoint" : "Replay Upset"}
              </button>
            </div>
          </div>
        </section>

        {/* 2. Three Visual Product Beats with Directional Left-Right Scroll Reveals */}
        <section className="home-beats" aria-label="Product capabilities">
          {/* Beat 1: Visual Left -> Copy Right */}
          <div className="home-beat">
            <ScrollReveal direction="left" className="home-beat__visual">
              <div className="home-visual-panel">
                <div className="home-cascade-row">
                  <div className="home-cascade-unit home-cascade-unit--origin">
                    <span>Power &amp; Steam</span>
                    <strong className="measure">Origin</strong>
                  </div>
                  <span className="home-cascade-wire" aria-hidden="true">
                    HP Steam (+1m)
                  </span>
                  <div className="home-cascade-unit">
                    <span>Chemical Reactor</span>
                    <strong className="measure">Downstream</strong>
                  </div>
                  <span className="home-cascade-wire" aria-hidden="true">
                    Feedstock (+1m)
                  </span>
                  <div className="home-cascade-unit">
                    <span>Coating Line</span>
                    <strong className="measure">Downstream</strong>
                  </div>
                </div>
                <div className="home-visual-caption measure">
                  Cross-plant lag trace: Boiler Feedwater Valve drives Reactor &amp; Oven alarms 2 minutes later.
                </div>
              </div>
            </ScrollReveal>

            <ScrollReveal direction="right" delayMs={60} className="home-beat__copy">
              <h2 className="home-h2">Follow cascades across every unit</h2>
              <p className="home-body">
                When five plant areas alarm together, Rootline traces upstream process lag to the
                exact valve or drive starting the chain.
              </p>
              <Link to="/app" className="home-text-link">
                Open Plant Overview
              </Link>
            </ScrollReveal>
          </div>

          {/* Beat 2: Copy Left -> Interactive Safe Setpoint Visual Right */}
          <div className="home-beat home-beat--reverse">
            <ScrollReveal direction="left" className="home-beat__copy">
              <h2 className="home-h2">Test safe setpoints before touching hardware</h2>
              <p className="home-body">
                Drag any controllable actuator inside its verified operating band and preview
                downstream sensor response instantly.
              </p>
              <Link to="/app?factory=apex_utilities" className="home-text-link">
                Try Safe Setpoint Simulator
              </Link>
            </ScrollReveal>

            <ScrollReveal direction="right" delayMs={60} className="home-beat__visual">
              <div className="home-visual-panel">
                <div className="home-setpoint-head">
                  <div>
                    <strong>Boiler Feedwater Valve</strong>
                    <span className="label-muted">Safe operating band: 40% to 75%</span>
                  </div>
                  <span
                    className={
                      previewSafe
                        ? "home-stage__status home-stage__status--safe measure"
                        : "home-stage__status home-stage__status--fault measure"
                    }
                  >
                    {previewRiskPct}% risk
                  </span>
                </div>

                <div className="home-setpoint-track">
                  <div className="home-setpoint-zones" aria-hidden="true">
                    <span className="home-setpoint-zone home-setpoint-zone--danger" style={{ width: "30%" }} />
                    <span className="home-setpoint-zone home-setpoint-zone--safe" style={{ width: "44%" }} />
                    <span className="home-setpoint-zone home-setpoint-zone--danger" style={{ width: "26%" }} />
                  </div>
                  <input
                    type="range"
                    className="home-setpoint-slider"
                    aria-label="Preview Boiler Feedwater Valve setpoint"
                    min={20}
                    max={95}
                    value={previewValve}
                    onChange={(e) => setPreviewValve(Number(e.target.value))}
                  />
                </div>

                <div className="home-setpoint-foot measure">
                  <span>Current: {previewValve}%</span>
                  <span>Nominal: 58%</span>
                  <button
                    type="button"
                    className="btn btn--sm"
                    onClick={() => setPreviewValve(58)}
                  >
                    Snap to safe setpoint
                  </button>
                </div>
              </div>
            </ScrollReveal>
          </div>

          {/* Beat 3: Visual Left -> Copy Right */}
          <div className="home-beat">
            <ScrollReveal direction="left" className="home-beat__visual">
              <div className="home-visual-panel home-track-list">
                <div className="home-track-row">
                  <span className="home-track-num measure">01</span>
                  <div className="home-track-info">
                    <strong>Stabilize PLC controls</strong>
                    <span className="label-muted">4-tick bounded slew inside 2% buffer</span>
                  </div>
                  <span className="home-track-badge home-track-badge--ok">Done</span>
                </div>
                <div className="home-track-row">
                  <span className="home-track-num measure">02</span>
                  <div className="home-track-info">
                    <strong>Deploy controller patch</strong>
                    <span className="label-muted">IEC 61131-3 anti-windup diff verified</span>
                  </div>
                  <span className="home-track-badge home-track-badge--ok">Verified</span>
                </div>
                <div className="home-track-row">
                  <span className="home-track-num measure">03</span>
                  <div className="home-track-info">
                    <strong>Sign mechanical LOTO permit</strong>
                    <span className="label-muted">Routed to lead department engineer</span>
                  </div>
                  <span className="home-track-badge">Ready</span>
                </div>
              </div>
            </ScrollReveal>

            <ScrollReveal direction="right" delayMs={60} className="home-beat__copy">
              <h2 className="home-h2">Coordinate controls, firmware, and LOTO</h2>
              <p className="home-body">
                Compound upsets need more than one slider. Rootline tracks software containment,
                PLC logic patches, and hardware sign-off in one view.
              </p>
              <Link to="/contact#how-to-use" className="home-text-link">
                Read 3-step operator guide
              </Link>
            </ScrollReveal>
          </div>
        </section>

        {/* 3. Five Monitored Plants Quick-Launch Grid */}
        <section className="home-plants" aria-label="Monitored plant areas">
          <ScrollReveal direction="up">
            <div className="home-plants__head">
              <h2 className="home-h2">Jump into any monitored unit</h2>
              <Link to="/app" className="home-text-link">
                View full facility
              </Link>
            </div>
          </ScrollReveal>

          <div className="home-plants__grid">
            {MONITORED_PLANTS.map((plant, idx) => (
              <ScrollReveal key={plant.id} direction="up" delayMs={idx * 45}>
                <Link to={`/app?factory=${plant.id}`} className="home-plant-card">
                  <span className="home-plant-card__role">{plant.role}</span>
                  <strong className="home-plant-card__name">{plant.name}</strong>
                  <span className="home-plant-card__loop">{plant.loop}</span>
                  <span className="home-plant-card__cta">Open schematic</span>
                </Link>
              </ScrollReveal>
            ))}
          </div>
        </section>

        {/* 4. Quiet Conversion Close */}
        <ScrollReveal direction="up">
          <section className="home-close" aria-label="Launch Rootline">
            <div className="home-close__inner">
              <div>
                <h2 className="home-h2">Ready to run a live upset?</h2>
                <p className="home-body">
                  Launch the 5-plant simulator or review verified recovery benchmarks.
                </p>
              </div>
              <div className="home-actions">
                <Link to="/app" className="btn btn--primary">
                  Launch Simulator
                </Link>
                <Link to="/contact" className="btn">
                  Contact Engineering
                </Link>
              </div>
            </div>
          </section>
        </ScrollReveal>
      </main>

      <footer className="home-footer">
        <div className="home-footer__inner">
          <span className="label-muted">Rootline Industrial Root-Cause Platform</span>
          <nav className="home-footer__links" aria-label="Footer navigation">
            <Link to="/app">Simulator</Link>
            <Link to="/validation">Benchmarks</Link>
            <Link to="/contact#how-to-use">How to Use</Link>
            <Link to="/contact#faq">FAQ</Link>
            <Link to="/contact">Contact</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
