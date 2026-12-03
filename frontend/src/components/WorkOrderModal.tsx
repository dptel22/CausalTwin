import { useEffect, useRef, useState } from "react";
import { ApiError, exportWorkOrder } from "../api/client";
import type { WorkOrderExportResponse } from "../api/types";

export interface WorkOrderModalProps {
  open: boolean;
  factoryId: string;
  tickIndex: number | null;
  onClose: () => void;
}

export function WorkOrderModal({
  open,
  factoryId,
  tickIndex,
  onClose,
}: WorkOrderModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<WorkOrderExportResponse | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open) {
      if (typeof dlg.showModal === "function") {
        if (!dlg.open) dlg.showModal();
      } else {
        dlg.setAttribute("open", "");
      }
    } else {
      if (typeof dlg.close === "function") {
        if (dlg.open) dlg.close();
      } else {
        dlg.removeAttribute("open");
      }
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setError(null);
    setCopied(false);
    exportWorkOrder({ factory_id: factoryId, tick_index: tickIndex, format: "json" })
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (!active) return;
        setError(
          err instanceof ApiError
            ? `${err.detail} (${err.guidance})`
            : "Failed to export CMMS work order."
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, factoryId, tickIndex]);

  const handleCopyMarkdown = async () => {
    if (!data) return;
    try {
      await navigator.clipboard.writeText(data.markdown_ticket);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const handleDownloadJson = () => {
    if (!data) return;
    const blob = new Blob([JSON.stringify(data.cmms_payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${data.work_order_id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      className="rim-dialog"
      aria-labelledby="wo-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-head">
        <h2 id="wo-dialog-title">Maintenance work order &amp; LOTO export</h2>
        <button type="button" className="btn btn--sm" onClick={onClose}>
          Close
        </button>
      </div>

      <div className="dialog-body">
        {loading && <div className="skeleton" />}

        {error && (
          <div className="status-banner status-banner--error" role="alert">
            <span>{error}</span>
          </div>
        )}

        {data && (
          <>
            <div className="status-banner status-banner--ok">
              <div>
                <strong className="measure">{data.work_order_id}</strong>
                <div className="label-muted">
                  {data.factory_name} | Risk{" "}
                  <span className="measure">
                    {(data.predicted_risk_before * 100).toFixed(2)}% to{" "}
                    {(data.predicted_risk_after * 100).toFixed(2)}%
                  </span>
                </div>
              </div>
              <div className="workspace-bar__group">
                <button type="button" className="btn btn--primary btn--sm" onClick={handleCopyMarkdown}>
                  {copied ? "Copied Markdown" : "Copy Markdown"}
                </button>
                <button type="button" className="btn btn--secondary btn--sm" onClick={handleDownloadJson}>
                  Download JSON
                </button>
              </div>
            </div>

            {data.cmms_payload.plc_change_requests.length > 0 && (
              <div className="form-grid">
                <h3>PLC setpoint changes</h3>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Equipment</th>
                      <th>Current</th>
                      <th>Recommended</th>
                      <th>Safety verified</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.cmms_payload.plc_change_requests.map((req) => (
                      <tr key={req.asset_id}>
                        <td>{req.label}</td>
                        <td className="num measure">
                          {req.current_value.toFixed(2)} {req.unit}
                        </td>
                        <td className="num measure">
                          {req.recommended_value.toFixed(2)} {req.unit}
                        </td>
                        <td>{req.safety_bounds_verified ? "Verified" : "Check limits"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {data.loto_checklist.length > 0 && (
              <div className="form-grid">
                <h3>Lockout-tagout safety checklist</h3>
                <ul>
                  {data.loto_checklist.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="form-row">
              <label htmlFor="wo-markdown">Work order summary (Markdown)</label>
              <textarea
                id="wo-markdown"
                className="code-area"
                readOnly
                value={data.markdown_ticket}
              />
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}
