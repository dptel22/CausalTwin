import { useEffect, useRef, useState } from "react";
import { ApiError, runEnterpriseStressTest } from "../api/client";
import type { StressTestResponse } from "../api/types";

export interface StressTestModalProps {
  open: boolean;
  enterpriseId: string;
  onClose: () => void;
}

export function StressTestModal({ open, enterpriseId, onClose }: StressTestModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [nTrials, setNTrials] = useState<number>(8);
  const [horizonTicks, setHorizonTicks] = useState<number>(18);
  const [running, setRunning] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<StressTestResponse | null>(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleCancelRun = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setRunning(false);
  };

  const handleRun = async () => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setRunning(true);
    setError(null);
    try {
      const clampedTrials = Math.min(25, Math.max(3, Math.round(nTrials)));
      const clampedHorizon = Math.min(40, Math.max(10, Math.round(horizonTicks)));
      const res = await runEnterpriseStressTest(
        enterpriseId,
        {
          n_trials: clampedTrials,
          horizon_ticks: clampedHorizon,
          seed: 42,
        },
        ctrl.signal
      );
      setResult(res);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setError("Stress test canceled.");
      } else if (err instanceof ApiError) {
        setError(`${err.detail} (${err.guidance})`);
      } else {
        setError("Stress test failed to complete.");
      }
    } finally {
      if (abortRef.current === ctrl) {
        abortRef.current = null;
      }
      setRunning(false);
    }
  };

  const handleClose = () => {
    handleCancelRun();
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      className="rim-dialog"
      aria-labelledby="stress-modal-title"
      onCancel={(e) => {
        e.preventDefault();
        handleClose();
      }}
    >
      <div className="dialog-head">
        <div>
          <h2 id="stress-modal-title">Unscripted Multi-Fault Stress Test</h2>
          <span className="label-muted">
            Randomized 1-to-3 factory shocks | CausalTwin DT-CBF vs. Correlation Foil vs. Placebo
          </span>
        </div>
        <button type="button" className="btn btn--sm" onClick={handleClose}>
          Close
        </button>
      </div>

      <div className="dialog-body">
        <div className="stress-controls">
          <div className="form-row">
            <label htmlFor="stress-n-trials">Trials (3 to 25)</label>
            <input
              id="stress-n-trials"
              type="number"
              className="field measure"
              min={3}
              max={25}
              value={nTrials}
              disabled={running}
              onChange={(e) => setNTrials(Number(e.target.value))}
            />
          </div>
          <div className="form-row">
            <label htmlFor="stress-horizon">Horizon ticks per trial (10 to 40)</label>
            <input
              id="stress-horizon"
              type="number"
              className="field measure"
              min={10}
              max={40}
              value={horizonTicks}
              disabled={running}
              onChange={(e) => setHorizonTicks(Number(e.target.value))}
            />
          </div>
        </div>

        <div className="app-topbar__group">
          <button
            type="button"
            className="btn btn--primary btn--sm"
            disabled={running}
            aria-busy={running}
            onClick={() => void handleRun()}
          >
            {running ? "Running bounded Monte Carlo..." : "Run Stress Test"}
          </button>
          {running && (
            <button type="button" className="btn btn--sm btn--danger" onClick={handleCancelRun}>
              Cancel
            </button>
          )}
          {result && (
            <span className="label-muted measure">
              Completed {result.n_trials} trials in {Math.round(result.elapsed_ms)} ms
            </span>
          )}
        </div>

        {error && (
          <div className="status-banner status-banner--error" role="alert">
            <span>{error}</span>
          </div>
        )}

        {result && (
          <>
            <div className="stress-metrics" role="region" aria-label="Stress test aggregate metrics">
              <div className="stress-metric">
                <span className="label-muted">CausalTwin DT-CBF Relief</span>
                <span className="stress-metric__val measure comparison-stat--ok">
                  {result.causal_mean_risk_reduction_pct.toFixed(1)}%
                </span>
              </div>
              <div className="stress-metric">
                <span className="label-muted">Correlation Foil Relief</span>
                <span className="stress-metric__val measure comparison-stat--bad">
                  {result.foil_mean_risk_reduction_pct.toFixed(1)}%
                </span>
              </div>
              <div className="stress-metric">
                <span className="label-muted">Placebo Relief</span>
                <span className="stress-metric__val measure">
                  {result.placebo_mean_risk_reduction_pct.toFixed(1)}%
                </span>
              </div>
              <div className="stress-metric">
                <span className="label-muted">DT-CBF Certified Rate</span>
                <span className="stress-metric__val measure comparison-stat--ok">
                  {result.cbf_certification_rate_pct.toFixed(0)}%
                </span>
              </div>
              <div className="stress-metric">
                <span className="label-muted">Root Localization</span>
                <span className="stress-metric__val measure">
                  {result.root_recall_pct.toFixed(0)}%
                </span>
              </div>
              <div className="stress-metric">
                <span className="label-muted">Horizon</span>
                <span className="stress-metric__val measure">
                  {result.horizon_ticks} ticks
                </span>
              </div>
            </div>

            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Trial</th>
                    <th>Injected Faults</th>
                    <th>Baseline</th>
                    <th>CausalTwin</th>
                    <th>Foil</th>
                    <th>DT-CBF</th>
                  </tr>
                </thead>
                <tbody>
                  {result.trials.map((t) => (
                    <tr key={t.trial_index}>
                      <td className="measure">#{t.trial_index + 1}</td>
                      <td>
                        <span className="measure">{t.fault_factories.length}x</span>{" "}
                        {t.fault_factories.join(", ")} ({t.fault_mechanism})
                      </td>
                      <td className="measure">{(t.baseline_peak_risk * 100).toFixed(1)}%</td>
                      <td className="measure">{(t.causal_cbf_risk * 100).toFixed(1)}%</td>
                      <td className="measure">{(t.foil_risk * 100).toFixed(1)}%</td>
                      <td>
                        <span className={`chip ${t.cbf_certified ? "chip--ok" : "chip--warn"}`}>
                          {t.cbf_certified ? "Certified" : "Margin"}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}
