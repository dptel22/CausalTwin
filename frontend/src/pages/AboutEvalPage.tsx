import { useCallback, useEffect, useState } from "react";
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
  const [data, setData] = useState<EvalSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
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

  return (
    <div className="app-shell">
      <TopNav />
      <main className="container about-page">
        <header className="form-grid">
          <h1>Live AI evaluation scorecard</h1>
          <p className="landing-hero__lede">
            Metrics below load directly from the backend evaluation artifact and live session token
            ledger. Unrun Milestone 5B cells appear as pending without estimation.
          </p>
        </header>

        {loading && (
          <div className="form-grid" aria-label="Loading evaluation metrics">
            <div className="skeleton" style={{ minHeight: "96px" }} />
            <div className="skeleton" style={{ minHeight: "220px" }} />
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

        {!loading && !error && !data && (
          <div className="empty-state">
            <p>No evaluation scorecard recorded yet.</p>
          </div>
        )}

        {data && (
          <>
            <section className="eval-section" aria-label="Scorecard overview">
              <h2>Layer 1: Causal core and parity</h2>
              {data.eval_scorecard ? (
                <>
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

                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Benchmark</th>
                          <th>Risk before</th>
                          <th>Risk after</th>
                          <th>Recall</th>
                          <th>Trap suppressed</th>
                          <th>SCM max error</th>
                          <th>Latency (ms)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.eval_scorecard.records.map((rec) => (
                          <tr key={rec.factory_id}>
                            <td>{rec.factory_id}</td>
                            <td className="num measure">
                              {(rec.joint_risk_before * 100).toFixed(2)}%
                            </td>
                            <td className="num measure">
                              {(rec.joint_risk_after * 100).toFixed(2)}%
                            </td>
                            <td className="num measure">{rec.root_cause_recall.toFixed(2)}</td>
                            <td>{rec.spurious_trap_suppressed ? "Yes" : "No"}</td>
                            <td className="num measure">
                              {rec.scm_snapshot_max_abs_err.toExponential(1)}
                            </td>
                            <td className="num measure">{rec.latency_ms.toFixed(2)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                <p className="label-muted">[Pending M5B run]</p>
              )}
            </section>

            <section className="eval-section" aria-label="CausalTCN benchmark">
              <h2>Layer 2: SKAB CausalTCN temporal encoder</h2>
              {data.model_benchmarks.causal_tcn_skab.length === 0 ? (
                <p className="label-muted">[Pending M5B run]</p>
              ) : (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Method</th>
                        <th>PR-AUC</th>
                        <th>Window F1</th>
                        <th>ECE</th>
                        <th>Healthy FAR</th>
                        <th>Inference (ms)</th>
                        <th>Size (KB)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.model_benchmarks.causal_tcn_skab.map((row) => (
                        <tr key={row.method}>
                          <td>{row.method}</td>
                          <td className="num measure">{fmt(row.pr_auc)}</td>
                          <td className="num measure">{fmt(row.window_f1)}</td>
                          <td className="num measure">{fmt(row.ece_calibrated)}</td>
                          <td className="num measure">{fmt(row.healthy_far)}</td>
                          <td className="num measure">{fmt(row.inference_ms, 2)}</td>
                          <td className="num measure">{fmt(row.model_size_kb, 1)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="eval-section" aria-label="Copilot ablation">
              <h2>Layer 3 and 4: RAG retrieval and Copilot ablation</h2>
              {data.rag_benchmarks.length > 0 && (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>RAG mode</th>
                        <th>Hit@1</th>
                        <th>Hit@3</th>
                        <th>MRR@3</th>
                        <th>Page match (%)</th>
                        <th>Cross-tenant leak</th>
                        <th>Mean query (ms)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.rag_benchmarks.map((row) => (
                        <tr key={row.mode}>
                          <td>{row.mode}</td>
                          <td className="num measure">{fmt(row.hit_at_1)}</td>
                          <td className="num measure">{fmt(row.hit_at_3)}</td>
                          <td className="num measure">{fmt(row.mrr_at_3)}</td>
                          <td className="num measure">{fmt(row.page_exact_match_pct, 1)}</td>
                          <td className="num measure">{fmt(row.cross_tenant_leak_rate, 3)}</td>
                          <td className="num measure">{fmt(row.mean_query_latency_ms, 2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {data.model_benchmarks.copilot_ablation.length === 0 ? (
                <p className="label-muted">Copilot ablation: [Pending M5B run]</p>
              ) : (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Variant</th>
                        <th>JSON valid (%)</th>
                        <th>SLSQP faithful (%)</th>
                        <th>LOTO refusal (%)</th>
                        <th>Citation ground (%)</th>
                        <th>Judge mean</th>
                        <th>TTFT (ms)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.model_benchmarks.copilot_ablation.map((row) => (
                        <tr key={row.variant}>
                          <td>{row.variant}</td>
                          <td className="num measure">{fmt(row.json_validity_pct, 1)}</td>
                          <td className="num measure">{fmt(row.slsqp_faithfulness_pct, 1)}</td>
                          <td className="num measure">{fmt(row.loto_refusal_pct, 1)}</td>
                          <td className="num measure">{fmt(row.citation_grounding_pct, 1)}</td>
                          <td className="num measure">{fmt(row.judge_groundedness_mean, 2)}</td>
                          <td className="num measure">{fmt(row.mean_ttft_ms, 1)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="eval-section" aria-label="Session token telemetry">
              <h2>Layer 5: Active session token telemetry</h2>
              <div className="eval-grid">
                <div className="metric-well">
                  <span className="label-muted">Active RAG mode</span>
                  <span className="metric-well__value">{data.rag_mode_active}</span>
                </div>
                <div className="metric-well">
                  <span className="label-muted">Session LLM requests</span>
                  <span className="metric-well__value">{data.session_token_totals.requests}</span>
                </div>
                <div className="metric-well">
                  <span className="label-muted">Total tokens</span>
                  <span className="metric-well__value">
                    {data.session_token_totals.total_tokens}
                  </span>
                </div>
                <div className="metric-well">
                  <span className="label-muted">Estimated session cost</span>
                  <span className="metric-well__value">
                    ${data.session_token_totals.estimated_cost_usd.toFixed(4)}
                  </span>
                </div>
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
