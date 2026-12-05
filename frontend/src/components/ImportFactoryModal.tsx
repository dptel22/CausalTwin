import { useEffect, useRef, useState } from "react";
import {
  ApiError,
  getFactoryTemplate,
  importGeneralizedFactory,
  listImportSamples,
} from "../api/client";
import type {
  AiDeploymentTier,
  FactoryManifest,
  GeneralizedImportResponse,
  GeneralizedImportSampleInfo,
} from "../api/types";
import {
  GENERATIVE_TWIN_PRESETS,
  type GenerativeTwinPreset,
} from "../lib/v6AutonomousCore";

export interface ImportFactoryModalProps {
  open: boolean;
  aiTier?: AiDeploymentTier;
  onChangeAiTier?: (tier: AiDeploymentTier) => void;
  onClose: () => void;
  onImported: (factoryId: string, manifest: FactoryManifest) => void;
}

export function ImportFactoryModal({
  open,
  aiTier = "meta_cloud",
  onChangeAiTier,
  onClose,
  onImported,
}: ImportFactoryModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [factoryName, setFactoryName] = useState("");
  const [telemetryFile, setTelemetryFile] = useState<File | null>(null);
  const [schematicFile, setSchematicFile] = useState<File | null>(null);
  const [sopFile, setSopFile] = useState<File | null>(null);
  const [notesText, setNotesText] = useState("");
  const [selectedSampleId, setSelectedSampleId] = useState<string | null>(null);
  const [samples, setSamples] = useState<GeneralizedImportSampleInfo[]>([]);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<GeneralizedImportResponse | null>(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open) {
      if (typeof dlg.showModal === "function") {
        if (!dlg.open) dlg.showModal();
      } else {
        dlg.setAttribute("open", "");
      }
      listImportSamples()
        .then((res) => setSamples(res.samples))
        .catch(() => setSamples([]));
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
    setSelectedSampleId(null);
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
      a.download = "rootline_template.csv";
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof ApiError ? err.guidance : "Failed to fetch starter template.");
    }
  };

  const runPreview = async (sampleIdOverride: string | null) => {
    setBusy(true);
    setError(null);
    setSelectedSampleId(sampleIdOverride);
    try {
      const res = await importGeneralizedFactory({
        factoryName: factoryName.trim() || undefined,
        telemetryFile: sampleIdOverride ? null : telemetryFile,
        schematicImage: sampleIdOverride ? null : schematicFile,
        sopFile: sampleIdOverride ? null : sopFile,
        notesText: sampleIdOverride ? undefined : notesText,
        sampleId: sampleIdOverride,
        aiTier,
        commit: false,
      });
      setPreview(res);
      if (!factoryName.trim()) {
        setFactoryName(res.draft_manifest.factory_name);
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? `${err.detail} (${err.guidance})`
          : "Multimodal normalization preview failed."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSynthesizePreset = async (preset: GenerativeTwinPreset) => {
    setBusy(true);
    setError(null);
    setSelectedSampleId(null);
    setFactoryName(preset.factory_name);
    setNotesText(preset.prompt_text);
    try {
      const res = await importGeneralizedFactory({
        factoryName: preset.factory_name,
        notesText: `${preset.prompt_text} (${preset.nodes_summary})`,
        aiTier,
        commit: false,
      });
      setPreview(res);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? `${err.detail} (${err.guidance})`
          : "Zero-shot physics twin synthesis failed."
      );
    } finally {
      setBusy(false);
    }
  };

  const handlePreviewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!telemetryFile && !schematicFile && !sopFile && !notesText.trim() && !selectedSampleId) {
      setError(
        "Upload any combination of telemetry (CSV/TSV/JSON), schematic image, SOP manual, engineering notes, or select a built-in customer sample below."
      );
      return;
    }
    await runPreview(selectedSampleId);
  };

  const handleCommit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await importGeneralizedFactory({
        factoryName: factoryName.trim() || preview?.draft_manifest.factory_name || "Custom Plant Unit",
        telemetryFile: selectedSampleId ? null : telemetryFile,
        schematicImage: selectedSampleId ? null : schematicFile,
        sopFile: selectedSampleId ? null : sopFile,
        notesText: selectedSampleId ? undefined : notesText,
        sampleId: selectedSampleId,
        aiTier,
        commit: true,
      });
      onImported(res.factory_id, res.draft_manifest);
      handleClose();
    } catch (err) {
      setError(
        err instanceof ApiError ? `${err.detail} (${err.guidance})` : "Failed to launch digital twin."
      );
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      className="rim-dialog rim-dialog--wide"
      aria-labelledby="import-dialog-title"
      data-testid="import-factory-modal"
      onCancel={(e) => {
        e.preventDefault();
        handleClose();
      }}
    >
      <div className="dialog-head">
        <div>
          <h2 id="import-dialog-title">Connect or Synthesize a Plant Unit</h2>
          <p className="label-muted" style={{ margin: "2px 0 0" }}>
            Synthesize a zero-shot causal physics twin from plain English or upload spreadsheets, P&amp;ID drawings, and SOP manuals.
          </p>
        </div>
        <div className="workspace-bar__group">
          <button type="button" className="btn btn--sm" onClick={handleDownloadTemplate}>
            Template CSV
          </button>
          <button type="button" className="btn btn--sm" onClick={handleClose}>
            Close
          </button>
        </div>
      </div>

      <div className="dialog-body">
        {error && (
          <div className="status-banner status-banner--error" role="alert">
            <span>{error}</span>
          </div>
        )}

        {/* v6 Zero-Shot Text-to-Live-Causal-Twin Generative Physics Synthesizer */}
        <div className="import-sample-strip" data-testid="v6-generative-twin-synthesizer">
          <div className="import-sample-head">
            <strong>Zero-Shot Text-to-Live-Causal-Twin Physics Synthesizer (1 click)</strong>
            <span className="label-muted" style={{ fontSize: "0.75rem" }}>
              Generates a 6-node DAG, 600-tick non-Markovian ODE telemetry stream &amp; LOTO SOP clauses
            </span>
          </div>
          <div className="v6-gen-preset-grid">
            {GENERATIVE_TWIN_PRESETS.map((preset) => (
              <button
                key={preset.preset_id}
                type="button"
                className={`v6-gen-preset-card ${
                  factoryName === preset.factory_name ? "v6-gen-preset-card--active" : ""
                }`}
                disabled={busy}
                onClick={() => handleSynthesizePreset(preset)}
                data-testid={`gen-preset-${preset.preset_id}`}
              >
                <div className="import-sample-title">{preset.title}</div>
                <div className="label-muted" style={{ fontSize: "0.73rem" }}>
                  {preset.industry}
                </div>
                <p className="import-sample-desc" style={{ margin: 0 }}>
                  {preset.nodes_summary}
                </p>
              </button>
            ))}
          </div>
        </div>

        {/* 1-Click Built-in Customer Samples */}
        {samples.length > 0 && (
          <div className="import-sample-strip">
            <div className="import-sample-head">
              <strong>Try a sample plant bundle (1 click)</strong>
              {onChangeAiTier && (
                <select
                  aria-label="Import parsing engine"
                  className="field assistant-tier-select"
                  value={aiTier}
                  onChange={(e) => onChangeAiTier(e.target.value as AiDeploymentTier)}
                >
                  <option value="meta_cloud">Meta Cloud Vision (Recommended)</option>
                  <option value="onsite_edge">On-Site Private Server</option>
                  <option value="deterministic">Offline Parser</option>
                </select>
              )}
            </div>
            <div className="import-sample-grid">
              {samples.map((s) => {
                const tags = [
                  s.has_csv ? "Telemetry" : null,
                  s.has_schematic ? "P&ID Schematic" : null,
                  s.has_sop ? "SOP Manual" : null,
                ].filter((t): t is string => t !== null);
                return (
                  <button
                    key={s.sample_id}
                    type="button"
                    className={`import-sample-card ${selectedSampleId === s.sample_id ? "selected" : ""}`}
                    disabled={busy}
                    onClick={() => runPreview(s.sample_id)}
                    data-testid={`import-sample-${s.sample_id}`}
                  >
                    <div className="import-sample-title">{s.title}</div>
                    <div className="label-muted">{s.industry}</div>
                    <p className="import-sample-desc">{s.description}</p>
                    <div className="import-sample-tags">
                      {tags.map((tag) => (
                        <span key={tag} className="chip">
                          {tag}
                        </span>
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <form className="form-grid" onSubmit={handlePreviewSubmit}>
          <div className="import-two-col">
            <div className="form-row">
              <label htmlFor="gen-factory-name">Plant unit name (optional)</label>
              <input
                id="gen-factory-name"
                className="field"
                type="text"
                placeholder="e.g., East Chiller Loop CH-04"
                value={factoryName}
                onChange={(e) => setFactoryName(e.target.value)}
              />
            </div>

            <div className="form-row">
              <label htmlFor="gen-telemetry">Telemetry export (CSV, TSV, JSON, NDJSON — optional)</label>
              <input
                id="gen-telemetry"
                className="field"
                type="file"
                accept=".csv,.tsv,.json,.ndjson,.jsonl,.txt"
                onChange={(e) => {
                  setSelectedSampleId(null);
                  setTelemetryFile(e.target.files?.[0] ?? null);
                }}
              />
            </div>

            <div className="form-row">
              <label htmlFor="gen-schematic">P&amp;ID or system schematic (PNG, JPG, WebP, SVG — optional)</label>
              <input
                id="gen-schematic"
                className="field"
                type="file"
                accept="image/*,.svg"
                onChange={(e) => {
                  setSelectedSampleId(null);
                  setSchematicFile(e.target.files?.[0] ?? null);
                }}
              />
            </div>

            <div className="form-row">
              <label htmlFor="gen-sop">SOP manual / safety datasheet (PDF, MD, TXT — optional)</label>
              <input
                id="gen-sop"
                className="field"
                type="file"
                accept=".pdf,.md,.txt"
                onChange={(e) => {
                  setSelectedSampleId(null);
                  setSopFile(e.target.files?.[0] ?? null);
                }}
              />
            </div>
          </div>

          <div className="form-row">
            <label htmlFor="gen-notes">Engineering notes or tag descriptions (optional)</label>
            <textarea
              id="gen-notes"
              className="field"
              rows={2}
              placeholder="Example: Inlet valve feeds primary compressor and heat exchanger; high vibration trips compressor above 5.5 mm/s…"
              value={notesText}
              onChange={(e) => {
                setSelectedSampleId(null);
                setNotesText(e.target.value);
              }}
            />
          </div>

          <div className="workspace-bar__group">
            <button
              type="submit"
              className="btn btn--secondary"
              disabled={busy}
              aria-busy={busy}
              data-testid="import-preview-btn"
            >
              {busy ? "Analyzing files…" : "Preview unit setup"}
            </button>
            {preview && (
              <button
                type="button"
                className="btn btn--primary"
                disabled={busy}
                onClick={handleCommit}
                data-testid="import-commit-btn"
              >
                Open unit ({preview.draft_manifest.assets.length} nodes)
              </button>
            )}
          </div>
        </form>

        {preview && (
          <div className="form-grid import-preview-panel" data-testid="import-preview-panel">
            <div className="status-banner status-banner--ok">
              <div>
                <strong>{preview.draft_manifest.factory_name}</strong>{" "}
                <span className="label-muted">({preview.industry_domain})</span>
                <div className="import-preview-meta label-muted">
                  <span>Format: {preview.telemetry_format}</span>
                  <span>{preview.total_ticks} readings</span>
                  <span>{preview.extracted_pipes.length} connections</span>
                  {preview.synthetic_telemetry_generated && (
                    <span>Starter simulation generated</span>
                  )}
                </div>
              </div>
              <button
                type="button"
                className="btn btn--primary btn--sm"
                disabled={busy}
                onClick={handleCommit}
              >
                Open unit
              </button>
            </div>

            {preview.sop_limits_extracted.length > 0 && (
              <div>
                <h3 style={{ marginBottom: 6 }}>Safety Limits Extracted from SOP</h3>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Asset / Tag</th>
                      <th>Limit</th>
                      <th>Source Clause</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.sop_limits_extracted.slice(0, 6).map((lim, idx) => (
                      <tr key={`${lim.asset_id}-${idx}`}>
                        <td>{lim.label}</td>
                        <td className="measure">
                          {lim.danger_above !== null ? `> ${lim.danger_above}` : ""}
                          {lim.danger_below !== null ? `< ${lim.danger_below}` : ""} {lim.unit}
                        </td>
                        <td className="label-muted">{lim.citation}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {preview.assumptions.warnings.length > 0 && (
              <ul className="import-notes-list">
                {preview.assumptions.warnings.map((n, idx) => (
                  <li key={idx} className="label-muted">
                    {n}
                  </li>
                ))}
              </ul>
            )}

            <details className="citation-details">
              <summary>
                Inspect Inferred Manifest ({preview.draft_manifest.assets.length} assets,{" "}
                {preview.extracted_pipes.length} pipes)
              </summary>
              <pre className="firmware-diff-box" style={{ marginTop: 6 }}>
                {JSON.stringify(preview.draft_manifest, null, 2)}
              </pre>
            </details>
          </div>
        )}
      </div>
    </dialog>
  );
}
