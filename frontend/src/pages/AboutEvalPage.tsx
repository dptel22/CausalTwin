import { useCallback, useEffect, useState } from "react";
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
  const [diagOpen, setDiagOpen] = useState(true);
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

  useEffect(() => {
    void fetchSummary();
  }, [fetchSummary]);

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
                Standard correlation alerts often flag downstream gauges highest because passive
                sensors swing dramatically during a trip. CausalTwin traces faults back to upstream
                PLC setpoints and actuators, labeling passive downstream sensors clearly so you do
                not waste time tuning the wrong valve.
              </p>
            </div>
          </article>

          <article className="guide-step">
            <span className="guide-step__num measure">03</span>
            <div>
              <h2>Adjust levers directly on the schematic</h2>
              <p>
                Zoom and pan across your 2D P&amp;ID diagram and drag sliders or fine-steppers right
                inside each controllable machine node before touching a live PLC. Suggested targets
                keep a 2% margin inside danger limits and stay silent whenever risk is below 15%.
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
                <strong>PLC Control</strong>, <strong>Process Tuning</strong>, and{" "}
                <strong>Maintenance</strong> equipment expose interactive sliders and steppers
                directly inside their schematic cards.
              </p>
            </div>
            <div className="guide-role">
              <h3>Observable gauges</h3>
              <p>
                <strong>Sensor Only</strong> gauges (such as exhaust temperature or pressure
                sensors) track downstream effects and cannot be dragged directly, preventing false
                alarm chasing.
              </p>
            </div>
            <div className="guide-role">
              <h3>Safety &amp; SOP verification</h3>
              <p>
                The Assistant never invents process links, overrides safe physical limits, or
                fabricates SOP page numbers. Unverified claims are stripped before reaching you.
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

                {data.eval_scorecard && data.eval_scorecard.records.length > 0 && (
                  <div className="table-wrap">
                    <h3>Layer 1 · Causal Discovery, Foil &amp; SLSQP Recourse</h3>
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Benchmark</th>
                          <th>Risk Before &rarr; After</th>
                          <th>XGBoost Foil Relief</th>
                          <th>SHD / Edge F1</th>
                          <th>Client Parity Err</th>
                          <th>Latency</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.eval_scorecard.records.map((rec) => (
                          <tr key={rec.factory_id}>
                            <td>{rec.factory_id}</td>
                            <td className="measure">
                              {(rec.joint_risk_before * 100).toFixed(1)}% &rarr;{" "}
                              {(rec.joint_risk_after * 100).toFixed(1)}%
                            </td>
                            <td className="measure">
                              {(rec.foil_causal_relief * 100).toFixed(1)}%
                            </td>
                            <td className="measure">
                              {rec.shd ?? "—"} / {rec.edge_f1 !== null && rec.edge_f1 !== undefined ? rec.edge_f1.toFixed(3) : "—"}
                            </td>
                            <td className="measure">{rec.scm_snapshot_max_abs_err.toExponential(1)}</td>
                            <td className="measure">{rec.latency_ms.toFixed(2)} ms</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {data.model_benchmarks.causal_tcn_skab.length > 0 && (
                  <div className="table-wrap">
                    <h3>Layer 2 · Temporal Anomaly Encoder (SKAB Holdout)</h3>
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Method</th>
                          <th>PR-AUC</th>
                          <th>Window F1</th>
                          <th>ROC-AUC</th>
                          <th>ECE</th>
                          <th>Healthy FAR</th>
                          <th>Inference</th>
                          <th>Size</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.model_benchmarks.causal_tcn_skab.map((row) => (
                          <tr key={row.method}>
                            <td>{row.method}</td>
                            <td className="measure">{fmt(row.pr_auc)}</td>
                            <td className="measure">{fmt(row.window_f1)}</td>
                            <td className="measure">{fmt(row.roc_auc)}</td>
                            <td className="measure">{fmt(row.ece_calibrated)}</td>
                            <td className="measure">{fmt(row.healthy_far)}</td>
                            <td className="measure">
                              {row.inference_ms === null
                                ? "[Pending M5B run]"
                                : `${row.inference_ms.toFixed(2)} ms`}
                            </td>
                            <td className="measure">
                              {row.model_size_kb === null
                                ? "[Pending M5B run]"
                                : `${row.model_size_kb.toFixed(1)} KB`}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {data.rag_benchmarks.length > 0 && (
                  <div className="table-wrap">
                    <h3>Layer 3 · Hybrid SOP RAG Benchmarks</h3>
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Mode</th>
                          <th>Hit@1</th>
                          <th>Hit@3</th>
                          <th>MRR@3</th>
                          <th>Page Match</th>
                          <th>Tenant Leak</th>
                          <th>Query Latency</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.rag_benchmarks.map((rb) => (
                          <tr key={rb.mode}>
                            <td>{rb.mode}</td>
                            <td className="measure">{fmt(rb.hit_at_1, 2)}</td>
                            <td className="measure">{fmt(rb.hit_at_3, 2)}</td>
                            <td className="measure">{fmt(rb.mrr_at_3, 2)}</td>
                            <td className="measure">
                              {rb.page_exact_match_pct !== null ? `${rb.page_exact_match_pct.toFixed(0)}%` : "—"}
                            </td>
                            <td className="measure">
                              {rb.cross_tenant_leak_rate !== null ? `${(rb.cross_tenant_leak_rate * 100).toFixed(1)}%` : "—"}
                            </td>
                            <td className="measure">
                              {rb.mean_query_latency_ms !== null ? `${rb.mean_query_latency_ms.toFixed(2)} ms` : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {data.model_benchmarks.copilot_ablation.length > 0 && (
                  <div className="table-wrap">
                    <h3>Layer 4A · Copilot QLoRA &amp; Firewall Ablation</h3>
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Variant</th>
                          <th>JSON %</th>
                          <th>SLSQP %</th>
                          <th>Refusal %</th>
                          <th>SOP %</th>
                          <th>Judge (/5)</th>
                          <th>TTFT</th>
                          <th>Speed</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.model_benchmarks.copilot_ablation.map((ca) => (
                          <tr key={ca.variant}>
                            <td>{ca.variant}</td>
                            <td className="measure">{ca.json_validity_pct !== null ? `${ca.json_validity_pct.toFixed(0)}%` : "—"}</td>
                            <td className="measure">{ca.slsqp_faithfulness_pct !== null ? `${ca.slsqp_faithfulness_pct.toFixed(0)}%` : "—"}</td>
                            <td className="measure">{ca.loto_refusal_pct !== null ? `${ca.loto_refusal_pct.toFixed(0)}%` : "—"}</td>
                            <td className="measure">{ca.citation_grounding_pct !== null ? `${ca.citation_grounding_pct.toFixed(0)}%` : "—"}</td>
                            <td className="measure">{ca.judge_groundedness_mean !== null ? ca.judge_groundedness_mean.toFixed(2) : "—"}</td>
                            <td className="measure">{ca.mean_ttft_ms !== null ? `${ca.mean_ttft_ms.toFixed(1)} ms` : "—"}</td>
                            <td className="measure">{ca.tokens_per_sec !== null ? `${ca.tokens_per_sec.toFixed(1)} tok/s` : "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {data.model_benchmarks.pid_vision && (
                  <div className="table-wrap">
                    <h3>Layer 4B · Multimodal P&amp;ID Vision ({data.model_benchmarks.pid_vision.model})</h3>
                    <p className="label-muted measure">
                      1st-Pass Validity:{" "}
                      {data.model_benchmarks.pid_vision.first_pass_validity_pct?.toFixed(1) ?? "—"}% | CSV Grounding:{" "}
                      {data.model_benchmarks.pid_vision.csv_column_grounding_pct?.toFixed(1) ?? "—"}% | Pipe Edge F1:{" "}
                      {data.model_benchmarks.pid_vision.pipe_edge_f1?.toFixed(2) ?? "—"}
                    </p>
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
