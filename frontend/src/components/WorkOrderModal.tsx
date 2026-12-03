import { useEffect, useRef, useState } from "react";
import { ApiError, exportWorkOrder } from "../api/client";
import type {
  DepartmentWorkOrderTicket,
  FirmwarePatchSpec,
  LiveFixStrategy,
  WorkOrderExportResponse,
} from "../api/types";

export interface WorkOrderModalProps {
  open: boolean;
  factoryId: string;
  tickIndex: number | null;
  mode?: "live" | "historical";
  enterpriseId?: string | null;
  liveTickets?: DepartmentWorkOrderTicket[];
  livePatches?: FirmwarePatchSpec[];
  liveActionBusy?: boolean;
  onDispatchAction?: (
    strategy: LiveFixStrategy,
    opts?: { factoryId?: string | null; assetId?: string | null; ticketId?: string | null }
  ) => void;
  onClose: () => void;
}

const TICKET_STATUS_LABEL: Record<string, string> = {
  DRAFT: "Draft",
  ROUTED_TO_DEPT: "Assigned to Team",
  LOTO_SIGNED: "LOTO Signed",
  ENGINEER_DISPATCHED: "Engineer Dispatched",
  PART_REPLACED_VERIFIED: "Verified Complete",
};

export function WorkOrderModal({
  open,
  factoryId,
  tickIndex,
  mode = "historical",
  enterpriseId = null,
  liveTickets = [],
  livePatches = [],
  liveActionBusy = false,
  onDispatchAction,
  onClose,
}: WorkOrderModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<WorkOrderExportResponse | null>(null);
  const [copied, setCopied] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);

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

  const ticketStateSig = liveTickets.map((t) => `${t.ticket_id}:${t.status}`).join("|");
  const patchStateSig = livePatches.map((p) => `${p.patch_id}:${p.status}`).join("|");

  useEffect(() => {
    if (!open || !factoryId) return;
    let active = true;
    setLoading(true);
    setError(null);
    setCopied(false);
    exportWorkOrder({
      factory_id: factoryId,
      tick_index: mode === "live" ? null : tickIndex,
      mode,
      enterprise_id: enterpriseId,
      format: "json",
    })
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
  }, [open, factoryId, tickIndex, mode, enterpriseId, ticketStateSig, patchStateSig, refreshNonce]);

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

  const displayedTickets =
    liveTickets.length > 0 ? liveTickets : data?.department_tickets ?? [];
  const displayedPatches =
    livePatches.length > 0
      ? livePatches
      : data?.firmware_patches ?? data?.cmms_payload.firmware_change_requests ?? [];

  return (
    <dialog
      ref={dialogRef}
      className="rim-dialog rim-dialog--wide"
      aria-labelledby="wo-dialog-title"
      data-testid="work-order-modal"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-head">
        <div>
          <h2 id="wo-dialog-title">Maintenance Work Orders &amp; Safety Sign-Off</h2>
          <p className="label-muted" style={{ margin: "2px 0 0" }}>
            {mode === "live" ? "Synchronized with live plant state" : "Historical replay snapshot"} · SAP PM / Maximo JSON &amp; OSHA LOTO checklist
          </p>
        </div>
        <div className="workspace-bar__group">
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={() => setRefreshNonce((n) => n + 1)}
            disabled={loading}
          >
            Refresh
          </button>
          <button type="button" className="btn btn--sm" onClick={onClose}>
            Close
          </button>
        </div>
      </div>

      <div className="dialog-body">
        {loading && !data && <div className="skeleton" />}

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
                  {data.factory_name} · Risk{" "}
                  <span className="measure">
                    {(data.predicted_risk_before * 100).toFixed(1)}% -&gt;{" "}
                    {(data.predicted_risk_after * 100).toFixed(1)}%
                  </span>
                </div>
              </div>
              <div className="workspace-bar__group">
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  onClick={handleCopyMarkdown}
                  data-testid="wo-copy-markdown"
                >
                  {copied ? "Copied Markdown" : "Copy Markdown"}
                </button>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={handleDownloadJson}
                  data-testid="wo-download-json"
                >
                  Download CMMS JSON
                </button>
              </div>
            </div>

            {displayedTickets.length > 0 && (
              <div className="form-grid">
                <h3>Department Hardware LOTO Queue</h3>
                <div className="wo-ticket-list">
                  {displayedTickets.map((ticket) => (
                    <div key={ticket.ticket_id} className="wo-ticket-card" data-testid={`wo-ticket-${ticket.ticket_id}`}>
                      <div className="wo-ticket-head">
                        <div>
                          <strong>{ticket.department}</strong>{" "}
                          <span className="label-muted">
                            · {ticket.assignee_name} · Ticket {ticket.ticket_id}
                          </span>
                        </div>
                        <span className={`ticket-state-badge status-${ticket.status.toLowerCase()}`}>
                          {TICKET_STATUS_LABEL[ticket.status] ?? ticket.status}
                        </span>
                      </div>
                      <p className="wo-ticket-summary">
                        <strong>{ticket.asset_label}:</strong>{" "}
                        {ticket.loto_steps[0] ?? "Lockout-tagout isolation and mechanical inspection."}
                      </p>
                      <div className="wo-ticket-meta">
                        {ticket.signed_by && <span>Signed by {ticket.signed_by}</span>}
                        {ticket.parts_required.length > 0 && (
                          <span>Parts: {ticket.parts_required.join(", ")}</span>
                        )}
                      </div>
                      {onDispatchAction && mode === "live" && (
                        <div className="wo-ticket-actions">
                          {(ticket.status === "DRAFT" || ticket.status === "ROUTED_TO_DEPT") && (
                            <button
                              type="button"
                              className="btn btn--primary btn--sm"
                              disabled={liveActionBusy}
                              onClick={() =>
                                onDispatchAction("sign_dept_loto", {
                                  factoryId: ticket.factory_id,
                                  assetId: ticket.asset_id,
                                  ticketId: ticket.ticket_id,
                                })
                              }
                            >
                              Sign LOTO Permit ({ticket.ticket_id})
                            </button>
                          )}
                          {(ticket.status === "LOTO_SIGNED" || ticket.status === "ENGINEER_DISPATCHED") && (
                            <button
                              type="button"
                              className="btn btn--primary btn--sm"
                              disabled={liveActionBusy}
                              onClick={() =>
                                onDispatchAction("complete_hw_repair", {
                                  factoryId: ticket.factory_id,
                                  assetId: ticket.asset_id,
                                  ticketId: ticket.ticket_id,
                                })
                              }
                            >
                              Confirm Part Replacement &amp; Clear LOTO
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {displayedPatches.length > 0 && (
              <div className="form-grid">
                <h3>Controller Firmware Updates</h3>
                <div className="wo-ticket-list">
                  {displayedPatches.map((patch) => {
                    const isDone = patch.status === "ACTIVE";
                    return (
                      <div key={patch.patch_id} className="wo-ticket-card">
                        <div className="wo-ticket-head">
                          <div>
                            <strong>{patch.controller_id}</strong>{" "}
                            <span className="mono-inline">
                              {patch.current_version} -&gt; {patch.target_version}
                            </span>
                          </div>
                          <span className={`ticket-state-badge status-${isDone ? "part_replaced_verified" : "routed_to_dept"}`}>
                            {isDone ? "Installed" : "Update Needed"}
                          </span>
                        </div>
                        <p className="wo-ticket-summary">{patch.summary}</p>
                        <pre className="firmware-diff-box">{patch.diff_lines.join("\n")}</pre>
                        {onDispatchAction && mode === "live" && !isDone && (
                          <div className="wo-ticket-actions">
                            <button
                              type="button"
                              className="btn btn--primary btn--sm"
                              disabled={liveActionBusy}
                              onClick={() =>
                                onDispatchAction("stage_firmware", {
                                  factoryId: patch.factory_id,
                                  assetId: patch.asset_id,
                                })
                              }
                            >
                              Deploy Update {patch.target_version}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {data.cmms_payload.plc_change_requests.length > 0 && (
              <div className="form-grid">
                <h3>PLC Setpoint Changes</h3>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Equipment</th>
                      <th>Current</th>
                      <th>Recommended</th>
                      <th>Safety Verified</th>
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
                <h3>Lockout-Tagout Safety Checklist</h3>
                <ul>
                  {data.loto_checklist.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="form-row">
              <label htmlFor="wo-markdown">Work Order Summary (Markdown)</label>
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
