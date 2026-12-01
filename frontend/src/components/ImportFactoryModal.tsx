import { useEffect, useRef, useState } from "react";
import {
  ApiError,
  getFactoryTemplate,
  importFactory,
  importPidFactory,
} from "../api/client";
import type {
  FactoryManifest,
  ImportFactoryResponse,
  ImportPreviewResponse,
  PidImportResponse,
} from "../api/types";

export interface ImportFactoryModalProps {
  open: boolean;
  onClose: () => void;
  onImported: (factoryId: string, manifest: FactoryManifest) => void;
}

export function ImportFactoryModal({ open, onClose, onImported }: ImportFactoryModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<"csv" | "pid">("csv");
  const [factoryName, setFactoryName] = useState("Custom Plant Line");
  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [manifestFile, setManifestFile] = useState<File | null>(null);
  const [sopFile, setSopFile] = useState<File | null>(null);
  const [pidImage, setPidImage] = useState<File | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportPreviewResponse | null>(null);
  const [pidDraft, setPidDraft] = useState<PidImportResponse | null>(null);
  const [draftJsonText, setDraftJsonText] = useState("");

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

  const handleClose = () => {
    setError(null);
    setPreview(null);
    setPidDraft(null);
    onClose();
  };

  const handleDownloadTemplate = async () => {
    setError(null);
    try {
      const tpl = await getFactoryTemplate();
      const blob = new Blob([tpl.sample_csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "causaltwin_template.csv";
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      const msg = err instanceof ApiError ? err.guidance : "Failed to fetch starter template.";
      setError(msg);
    }
  };

  const handlePreviewCsv = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!csvFile) {
      setError("Select a telemetry CSV file first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await importFactory({
        factoryName: factoryName.trim() || "Custom Factory",
        telemetryCsv: csvFile,
        manifestJson: manifestFile,
        sopFile,
        preview: true,
      });
      if ("preview_only" in res && res.preview_only) {
        setPreview(res as ImportPreviewResponse);
      } else {
        const committed = res as ImportFactoryResponse;
        onImported(committed.factory_id, committed.manifest);
        handleClose();
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(`${err.detail} (${err.guidance})`);
      } else {
        setError("Import preview failed.");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCommitCsv = async () => {
    if (!csvFile) return;
    setBusy(true);
    setError(null);
    try {
      const res = await importFactory({
        factoryName: factoryName.trim() || "Custom Factory",
        telemetryCsv: csvFile,
        manifestJson: manifestFile,
        sopFile,
        preview: false,
      });
      onImported(res.factory_id, res.manifest);
      handleClose();
    } catch (err) {
      setError(err instanceof ApiError ? `${err.detail} (${err.guidance})` : "Commit failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleRunPidImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pidImage || !csvFile) {
      setError("Select both a P&ID diagram image and a telemetry CSV.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await importPidFactory({
        factoryName: factoryName.trim() || "Custom P&ID Factory",
        pidImage,
        telemetryCsv: csvFile,
        sopFile,
        commit: false,
      });
      setPidDraft(res);
      setDraftJsonText(JSON.stringify(res.draft_manifest, null, 2));
    } catch (err) {
      setError(
        err instanceof ApiError
          ? `${err.detail} (${err.guidance})`
          : "P&ID vision import failed."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleCommitPidDraft = async () => {
    if (!csvFile) return;
    setBusy(true);
    setError(null);
    try {
      JSON.parse(draftJsonText);
      const manifestBlob = new Blob([draftJsonText], { type: "application/json" });
      const res = await importFactory({
        factoryName: factoryName.trim() || "Custom P&ID Factory",
        telemetryCsv: csvFile,
        manifestJson: manifestBlob,
        sopFile,
        preview: false,
      });
      onImported(res.factory_id, res.manifest);
      handleClose();
    } catch (err) {
      setError(
        err instanceof SyntaxError
          ? "Draft manifest JSON has a syntax error. Fix JSON before committing."
          : err instanceof ApiError
            ? `${err.detail} (${err.guidance})`
            : "Commit failed."
      );
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      className="rim-dialog"
      aria-labelledby="import-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        handleClose();
      }}
    >
      <div className="dialog-head">
        <h2 id="import-dialog-title">Import custom factory</h2>
        <div className="workspace-bar__group">
          <button type="button" className="btn btn--sm" onClick={handleDownloadTemplate}>
            Download template CSV
          </button>
          <button type="button" className="btn btn--sm" onClick={handleClose}>
            Close
          </button>
        </div>
      </div>

      <div className="dialog-tabs" role="tablist" aria-label="Import mode">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "csv"}
          className="dialog-tab"
          onClick={() => {
            setTab("csv");
            setError(null);
          }}
        >
          Raw CSV + SOP
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "pid"}
          className="dialog-tab"
          onClick={() => {
            setTab("pid");
            setError(null);
          }}
        >
          P&amp;ID Vision + CSV
        </button>
      </div>

      <div className="dialog-body">
        {error && (
          <div className="status-banner status-banner--error" role="alert">
            <span>{error}</span>
          </div>
        )}

        {tab === "csv" && (
          <form className="form-grid" onSubmit={handlePreviewCsv}>
            <div className="form-row">
              <label htmlFor="imp-factory-name">Factory name</label>
              <input
                id="imp-factory-name"
                className="field"
                type="text"
                value={factoryName}
                onChange={(e) => setFactoryName(e.target.value)}
              />
            </div>

            <div className="form-row">
              <label htmlFor="imp-csv">Telemetry CSV (max 15 MB, 50k rows, 64 cols)</label>
              <input
                id="imp-csv"
                className="field"
                type="file"
                accept=".csv,text/csv"
                onChange={(e) => setCsvFile(e.target.files?.[0] ?? null)}
              />
            </div>

            <div className="form-row">
              <label htmlFor="imp-manifest">Optional factory.json manifest</label>
              <input
                id="imp-manifest"
                className="field"
                type="file"
                accept=".json,application/json"
                onChange={(e) => setManifestFile(e.target.files?.[0] ?? null)}
              />
            </div>

            <div className="form-row">
              <label htmlFor="imp-sop">Optional SOP manual (PDF or Markdown)</label>
              <input
                id="imp-sop"
                className="field"
                type="file"
                accept=".pdf,.md,.txt"
                onChange={(e) => setSopFile(e.target.files?.[0] ?? null)}
              />
            </div>

            <div className="workspace-bar__group">
              <button
                type="submit"
                className="btn btn--secondary"
                disabled={busy}
                aria-busy={busy}
              >
                Preview import
              </button>
              {preview && (
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={busy}
                  onClick={handleCommitCsv}
                >
                  Commit factory
                </button>
              )}
            </div>
          </form>
        )}

        {tab === "csv" && preview && (
          <div className="form-grid">
            <h3>What we assumed (stateless preview)</h3>
            <table className="data-table">
              <tbody>
                <tr>
                  <th>Rows / raw columns</th>
                  <td className="measure">
                    {preview.assumptions.row_count} / {preview.assumptions.raw_column_count}
                  </td>
                </tr>
                <tr>
                  <th>Target source</th>
                  <td className="measure">
                    {preview.assumptions.target_source} ({preview.assumptions.target_column_name})
                  </td>
                </tr>
                <tr>
                  <th>Dropped columns</th>
                  <td className="measure">
                    {preview.assumptions.dropped_columns.length > 0
                      ? preview.assumptions.dropped_columns.join(", ")
                      : "None"}
                  </td>
                </tr>
                <tr>
                  <th>Inferred bounds</th>
                  <td>
                    {preview.assumptions.bounds_inferred_from_percentile
                      ? "Derived from observed percentiles"
                      : "Explicit manifest bounds"}
                  </td>
                </tr>
              </tbody>
            </table>
            {preview.assumptions.warnings.length > 0 && (
              <div className="status-banner status-banner--warn">
                <span>{preview.assumptions.warnings.join(" | ")}</span>
              </div>
            )}
          </div>
        )}

        {tab === "pid" && (
          <form className="form-grid" onSubmit={handleRunPidImport}>
            <div className="form-row">
              <label htmlFor="pid-factory-name">Factory name</label>
              <input
                id="pid-factory-name"
                className="field"
                type="text"
                value={factoryName}
                onChange={(e) => setFactoryName(e.target.value)}
              />
            </div>
            <div className="form-row">
              <label htmlFor="pid-image">P&amp;ID diagram image (PNG, JPG, WebP)</label>
              <input
                id="pid-image"
                className="field"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => setPidImage(e.target.files?.[0] ?? null)}
              />
            </div>
            <div className="form-row">
              <label htmlFor="pid-csv">Telemetry CSV</label>
              <input
                id="pid-csv"
                className="field"
                type="file"
                accept=".csv,text/csv"
                onChange={(e) => setCsvFile(e.target.files?.[0] ?? null)}
              />
            </div>
            <div className="form-row">
              <label htmlFor="pid-sop">Optional SOP manual (PDF or Markdown)</label>
              <input
                id="pid-sop"
                className="field"
                type="file"
                accept=".pdf,.md,.txt"
                onChange={(e) => setSopFile(e.target.files?.[0] ?? null)}
              />
            </div>
            <div className="workspace-bar__group">
              <button
                type="submit"
                className="btn btn--secondary"
                disabled={busy}
                aria-busy={busy}
              >
                Analyze P&amp;ID diagram
              </button>
              {pidDraft && (
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={busy}
                  onClick={handleCommitPidDraft}
                >
                  Commit edited manifest
                </button>
              )}
            </div>
          </form>
        )}

        {tab === "pid" && pidDraft && (
          <div className="form-grid">
            <div className="status-banner status-banner--ok">
              <span>
                Model {pidDraft.vision_model_used} | Cache hit: {String(pidDraft.cache_hit)} |
                Fallback: {String(pidDraft.fallback_used)}
              </span>
              {pidDraft.token_usage && (
                <span className="measure">{pidDraft.token_usage.total_tokens} tok</span>
              )}
            </div>
            <div className="form-row">
              <label htmlFor="pid-draft-json">Editable draft manifest JSON</label>
              <textarea
                id="pid-draft-json"
                className="code-area"
                value={draftJsonText}
                onChange={(e) => setDraftJsonText(e.target.value)}
              />
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}
