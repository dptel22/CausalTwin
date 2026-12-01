import { useMemo, useState } from "react";
import type {
  CopilotChatResponse,
  CounterfactualResult,
  DispatchActionKind,
  FactoryAnalysisReport,
  FactoryManifest,
  TelemetryTick,
} from "../api/types";
import { evaluateScmSnapshot } from "../lib/scmEvaluator";
import { AssetInspector } from "./AssetInspector";

export type DockTab = "inspect" | "dispatch" | "copilot";

export interface ChatTranscriptItem {
  id: string;
  role: "operator" | "copilot" | "error";
  text: string;
  response?: CopilotChatResponse;
}

export interface ControlDockProps {
  activeTab: DockTab;
  onTabChange: (tab: DockTab) => void;
  manifest: FactoryManifest;
  tick: TelemetryTick | null;
  report: FactoryAnalysisReport | null;
  selectedAssetId: string | null;
  onSelectAsset: (assetId: string) => void;
  interventions: Record<string, number>;
  onChangeIntervention: (assetId: string, value: number) => void;
  onCommitWhatIf: (interventions: Record<string, number>) => void;
  onResetIntervention: (assetId: string) => void;
  onApplyJointFix: () => void;
  onResetAll: () => void;
  onExportWorkOrder: () => void;
  foilTestActive: boolean;
  analyzing: boolean;
  onRunAnalyze: () => void;
  serverWhatIfResult?: CounterfactualResult | null;
  chatMessages: ChatTranscriptItem[];
  chatBusy: boolean;
  onSendChat: (message: string) => void;
}

function chipMetaForKind(kind: DispatchActionKind): { label: string; cls: string } {
  switch (kind) {
    case "SOFTWARE_PATCH":
      return { label: "Software patch", cls: "chip chip--cool" };
    case "PROCESS_ADJUSTMENT":
      return { label: "Process adjustment", cls: "chip chip--cool" };
    case "HARDWARE_WORK_ORDER":
      return { label: "Hardware work order", cls: "chip chip--accent" };
    case "SUPPRESSED_SYMPTOM":
    default:
      return { label: "Suppressed symptom", cls: "chip" };
  }
}

export function ControlDock({
  activeTab,
  onTabChange,
  manifest,
  tick,
  report,
  selectedAssetId,
  onSelectAsset,
  interventions,
  onChangeIntervention,
  onCommitWhatIf,
  onResetIntervention,
  onApplyJointFix,
  onResetAll,
  onExportWorkOrder,
  foilTestActive,
  analyzing,
  onRunAnalyze,
  serverWhatIfResult,
  chatMessages,
  chatBusy,
  onSendChat,
}: ControlDockProps) {
  const [input, setInput] = useState("");

  const predictedState = useMemo(() => {
    if (report?.scm_snapshot && Object.keys(interventions).length > 0) {
      return evaluateScmSnapshot(report.scm_snapshot, interventions);
    }
    return tick?.values ?? report?.scm_snapshot.factual_values ?? {};
  }, [report?.scm_snapshot, interventions, tick?.values]);

  const selectedAsset =
    manifest.assets.find((a) => a.id === selectedAssetId) ??
    manifest.assets.find((a) => report?.root_causes.some((rc) => rc.asset_id === a.id)) ??
    manifest.assets[0] ??
    null;

  const dispatchCount = report?.dispatch_actions.length ?? 0;

  const handleChatSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const msg = input.trim();
    if (!msg) return;
    setInput("");
    if (msg === "/analyze") return onRunAnalyze();
    if (msg === "/apply-joint-fix") return onApplyJointFix();
    if (msg === "/reset") return onResetAll();
    onSendChat(msg);
  };

  return (
    <aside className="control-dock" aria-label="Contextual control dock">
      <div className="dock-tabs" role="tablist" aria-label="Control dock sections">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "inspect"}
          className="dock-tab"
          onClick={() => onTabChange("inspect")}
        >
          Inspect
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "dispatch"}
          className="dock-tab"
          onClick={() => onTabChange("dispatch")}
        >
          Dispatch ({dispatchCount})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "copilot"}
          className="dock-tab"
          onClick={() => onTabChange("copilot")}
        >
          Copilot ({chatMessages.length})
        </button>
      </div>

      <div className="dock-scroll">
        {activeTab === "inspect" && (
          <>
            {selectedAsset ? (
              <AssetInspector
                asset={selectedAsset}
                manifest={manifest}
                tick={tick}
                report={report}
                predictedState={predictedState}
                interventions={interventions}
                onChangeIntervention={onChangeIntervention}
                onCommitWhatIf={onCommitWhatIf}
                onResetIntervention={onResetIntervention}
                onSelectAsset={onSelectAsset}
                serverWhatIfResult={serverWhatIfResult}
                foilHighlightedAssetId={
                  foilTestActive ? report?.correlation_foil.top_correlated_asset ?? null : null
                }
              />
            ) : (
              <div className="empty-state">
                <p>Select any asset node on the schematic to inspect limits and simulate setpoints.</p>
              </div>
            )}
          </>
        )}

        {activeTab === "dispatch" && (
          <>
            {!report && !analyzing && (
              <div className="empty-state">
                <p>Run diagnosis to generate bounded setpoints and SOP-cited work orders.</p>
              </div>
            )}

            {analyzing && !report && (
              <div className="ruled-row">
                <div className="skeleton" />
                <div className="skeleton" />
              </div>
            )}

            {report && (
              <>
                <div className="ruled-row">
                  <div className="ruled-row__top">
                    <span className="chip chip--cool">Causal summary</span>
                    <span className="label-muted measure">
                      {(report.factual_failure_risk * 100).toFixed(2)}% to{" "}
                      {(report.joint_predicted_risk * 100).toFixed(2)}% |{" "}
                      {report.total_latency_ms.toFixed(1)} ms
                    </span>
                  </div>
                  <p>{report.executive_summary}</p>
                </div>

                {report.dispatch_actions.map((act, idx) => {
                  const meta = chipMetaForKind(act.action_kind);
                  return (
                    <div key={`${act.worker_name}-${act.asset_id}-${idx}`} className="ruled-row">
                      <div className="ruled-row__top">
                        <span className={meta.cls}>{meta.label}</span>
                        {act.recommended_value !== null && (
                          <span className="measure">Set {act.recommended_value.toFixed(2)}</span>
                        )}
                      </div>
                      <button
                        type="button"
                        className="btn btn--sm"
                        onClick={() => {
                          onSelectAsset(act.asset_id);
                          onTabChange("inspect");
                        }}
                      >
                        Inspect {act.label}
                      </button>
                      <p>{act.summary}</p>
                      {act.safety_warnings.length > 0 && (
                        <p className="label-muted">LOTO: {act.safety_warnings.join(" ")}</p>
                      )}
                      {act.citations.map((cit, cIdx) => (
                        <details
                          key={`${cit.doc_name}-${cit.page_number}-${cIdx}`}
                          className="citation-details"
                        >
                          <summary>
                            {cit.doc_name} page {cit.page_number} ({cit.section})
                          </summary>
                          <p className="citation-excerpt">{cit.excerpt}</p>
                        </details>
                      ))}
                    </div>
                  );
                })}
              </>
            )}
          </>
        )}

        {activeTab === "copilot" && (
          <div className="copilot-box">
            <div className="copilot-prompts">
              <button
                type="button"
                className="btn btn--sm"
                disabled={chatBusy}
                onClick={() => onSendChat("Explain why the correlated gauge is a symptom trap")}
              >
                Explain symptom trap
              </button>
              <button
                type="button"
                className="btn btn--sm"
                disabled={chatBusy}
                onClick={() => onSendChat("Set Curing Oven Feed Rate to 140 units/hr")}
              >
                Set Curing Oven Feed Rate to 140 units/hr
              </button>
            </div>

            {chatMessages.length === 0 && (
              <p className="label-muted">
                Ask about root causes, safety limits, or SOP pages. All numeric claims are checked
                against SLSQP and session RAG citations.
              </p>
            )}

            {chatMessages.map((msg) => (
              <div key={msg.id} className="ruled-row">
                <div className="ruled-row__top">
                  <span
                    className={
                      msg.role === "operator"
                        ? "chip chip--accent"
                        : msg.role === "error"
                          ? "chip chip--bad"
                          : "chip chip--cool"
                    }
                  >
                    {msg.role === "operator"
                      ? "Operator"
                      : msg.role === "error"
                        ? "Copilot unavailable"
                        : "Copilot"}
                  </span>
                  {msg.response && (
                    <span className="label-muted measure">
                      {msg.response.firewall_verified ? "Firewall verified" : "Unverified"} |{" "}
                      {msg.response.token_usage.total_tokens} tok |{" "}
                      {msg.response.token_usage.ttft_ms.toFixed(0)} ms
                    </span>
                  )}
                </div>
                <p>{msg.text}</p>
              </div>
            ))}

            <form className="copilot-form" onSubmit={handleChatSubmit}>
              <label htmlFor="dock-copilot-input" className="visually-hidden">
                Ask copilot
              </label>
              <input
                id="dock-copilot-input"
                className="field"
                type="text"
                placeholder="Ask about causal path or safety limits"
                value={input}
                disabled={chatBusy}
                onChange={(e) => setInput(e.target.value)}
              />
              <button
                type="submit"
                className="btn btn--secondary"
                disabled={chatBusy || !input.trim()}
                aria-busy={chatBusy}
              >
                Send
              </button>
            </form>
          </div>
        )}
      </div>

      <footer className="dock-footer">
        <button
          type="button"
          className="btn btn--primary"
          disabled={!report || report.dispatch_actions.length === 0}
          onClick={onApplyJointFix}
        >
          Simulate optimal fix
        </button>
        <button
          type="button"
          className="btn"
          disabled={Object.keys(interventions).length === 0}
          onClick={onResetAll}
        >
          Reset
        </button>
        {activeTab === "dispatch" && (
          <button
            type="button"
            className="btn btn--secondary"
            disabled={!report}
            onClick={onExportWorkOrder}
          >
            Export work order
          </button>
        )}
        {!report && (
          <button
            type="button"
            className="btn btn--secondary"
            disabled={analyzing}
            aria-busy={analyzing}
            onClick={onRunAnalyze}
          >
            Diagnose tick
          </button>
        )}
      </footer>
    </aside>
  );
}
