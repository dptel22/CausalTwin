import { useCallback, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError, getEvalSummary } from "../api/client";
import type { EvalSummaryResponse } from "../api/types";
import { TopNav } from "../components/TopNav";

function fmt(val: number | null | undefined, digits = 3): string {
  if (val === null || val === undefined || !Number.isFinite(val)) {
    return "[Pending M5B run]";
  }
  return val.toFixed(digits);
}

export function AboutEvalPage() {
  const [diagOpen, setDiagOpen] = useState(false);
  const [data, setData] = useState<EvalSummaryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchSummary = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getEvalSummary();
      setData(res);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? `${err.detail} (${err.guidance})`
          : "Unable to load evaluation summary from backend."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  const handleToggleDiagnostics = (e: React.SyntheticEvent<HTMLDetailsElement>) => {
    const nextOpen = e.currentTarget.open;
    setDiagOpen(nextOpen);
    if (nextOpen && !data && !loading) {
      void fetchSummary();
    }
  };

  return (
    <div className="app-shell">
      <TopNav />
      <main className="container about-page">
        <header className="guide-head">
          <h1>How CausalTwin works on your line</h1>
          <p className="counter-hero__lede">
            A practical workflow for reliability and process engineers: go from raw historian CSVs
            to safe counterfactual setpoints and lockout-tagout work orders.
          </p>
          <div className="counter-hero__actions">
            <Link to="/app" className="btn btn--primary">
              Open simulator
            </Link>
            <Link to="/" className="btn">
              Back to overview
            </Link>
          </div>
        </header>

        <section className="guide-steps" aria-label="Four-step engineering workflow">
          <article className="guide-step">
            <span className="guide-step__num measure">01</span>
            <div>
              <h2>Import your line</h2>
              <p>
                Open the simulator and click <strong>Import</strong> to upload a time-series CSV
                export (up to 50,000 rows and 64 columns). You can also attach SOP PDFs or Markdown
                procedures and a P&amp;ID diagram image. CausalTwin infers sensor roles, nominal
                operating ranges, and causal pipes automatically without manual graph coding.
              </p>
            </div>
          </article>

          <article className="guide-step">
            <span className="guide-step__num measure">02</span>
            <div>
              <h2>Separate root causes from noisy alarms</h2>
              <p>
                Standard correlation models often rank downstream gauges highest because passive
                sensors swing dramatically during a trip. CausalTwin runs lagged causal discovery to
                trace faults back to upstream PLC setpoints and actuators, suppressing symptom traps
                with 0% causal relief.
              </p>
            </div>
          </article>

          <article className="guide-step">
            <span className="guide-step__num measure">03</span>
            <div>
              <h2>Tinker safely with live sliders</h2>
              <p>
                Every controllable lever appears directly below the 2D P&amp;ID schematic. Drag any
                slider to propagate changes downstream in real time at 60 FPS before writing a
                single PLC register. Automated SLSQP recommendations maintain a 2% margin inside
                danger limits and remain silent whenever failure risk is below 15%.
              </p>
            </div>
          </article>

          <article className="guide-step">
            <span className="guide-step__num measure">04</span>
            <div>
              <h2>Dispatch SOP-grounded work orders</h2>
              <p>
                Once a recovery setpoint is verified, export a CMMS-ready JSON payload (SAP PM /
                IBM Maximo compatible) and a Markdown lockout-tagout checklist. Every cited SOP
                section and page number is verified against your indexed manuals.
              </p>
            </div>
          </article>
        </section>

        <section className="guide-roles" aria-label="Asset classification guide">
          <h2>How assets are classified on your schematic</h2>
          <div className="guide-roles__grid">
            <div className="guide-role">
              <h3>Controllable levers</h3>
              <p>
                <code>SOFTWARE_PLC_CONTROL</code>, <code>PROCESS_OPTIMIZATION</code>, and{" "}
                <code>HARDWARE_MAINTENANCE</code> assets expose interactive sliders in the Live
                Levers deck so you can test interventions directly.
              </p>
            </div>
            <div className="guide-role">
              <h3>Observable gauges</h3>
              <p>
                <code>OBSERVABLE_ONLY</code> sensors (such as exhaust temperature or pressure
                gauges) track downstream effects and cannot be dragged directly, preventing false
                symptom fixes.
              </p>
            </div>
            <div className="guide-role">
              <h3>Safety &amp; Copilot firewall</h3>
              <p>
                The Copilot never invents causal edges, alters SLSQP setpoints, or fabricates SOP
                page numbers. Unverified claims are stripped before reaching the operator.
              </p>
            </div>
          </div>
        </section>

        <details
          className="diagnostics-disclosure"
          open={diagOpen}
          onToggle={handleToggleDiagnostics}
        >
          <summary>System diagnostics &amp; verification ledger</summary>
          <div className="diagnostics-disclosure__body">
            {loading && (
              <div className="form-grid" aria-label="Loading evaluation metrics">
                <div className="skeleton" style={{ minHeight: "84px" }} />
              </div>
            )}

            {error && (
              <div className="status-banner status-banner--error" role="alert">
                <span>{error}</span>
                <button type="button" className="btn btn--sm" onClick={() => void fetchSummary()}>
                  Retry
                </button>
              </div>
            )}

            {data && (
              <div className="diagnostics-content">
                {data.eval_scorecard && (
                  <div className="eval-grid">
                    <div className="metric-well">
                      <span className="label-muted">Schema pass rate</span>
                      <span className="metric-well__value">
                        {(data.eval_scorecard.schema_pass_rate * 100).toFixed(0)}%
                      </span>
                    </div>
                    <div className="metric-well">
                      <span className="label-muted">Mean root-cause recall</span>
                      <span className="metric-well__value">
                        {data.eval_scorecard.mean_root_cause_recall.toFixed(2)}
                      </span>
                    </div>
                    <div className="metric-well">
                      <span className="label-muted">Mean analysis latency</span>
                      <span className="metric-well__value">
                        {data.eval_scorecard.mean_latency_ms.toFixed(2)}
                        <span className="metric-well__unit">ms</span>
                      </span>
                    </div>
                    <div className="metric-well">
                      <span className="label-muted">Process memory</span>
                      <span className="metric-well__value">
                        {data.eval_scorecard.process_rss_mb.toFixed(1)}
                        <span className="metric-well__unit">MB</span>
                      </span>
                    </div>
                  </div>
                )}

                {data.model_benchmarks.causal_tcn_skab.length > 0 && (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Method</th>
                          <th>PR-AUC</th>
                          <th>Window F1</th>
                          <th>Inference</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.model_benchmarks.causal_tcn_skab.map((row) => (
                          <tr key={row.method}>
                            <td>{row.method}</td>
                            <td className="measure">{fmt(row.pr_auc)}</td>
                            <td className="measure">{fmt(row.window_f1)}</td>
                            <td className="measure">
                              {row.inference_ms === null
                                ? "[Pending M5B run]"
                                : `${row.inference_ms.toFixed(2)} ms`}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <p className="label-muted">
                  RAG mode: {data.rag_mode_active} | Session requests:{" "}
                  {data.session_token_totals.requests} | Total tokens:{" "}
                  {data.session_token_totals.total_tokens}
                </p>
              </div>
            )}
          </div>
        </details>
      </main>
    </div>
  );
}
