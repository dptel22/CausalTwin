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
  drawerOpen?: boolean;
  onCloseDrawer?: () => void;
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
  onResetAll: () => void;
  onExportWorkOrder: () => void;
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
      return { label: "PLC adjustment", cls: "chip chip--cool" };
    case "PROCESS_ADJUSTMENT":
      return { label: "Process tuning", cls: "chip chip--cool" };
    case "HARDWARE_WORK_ORDER":
      return { label: "Maintenance order", cls: "chip chip--accent" };
    case "SUPPRESSED_SYMPTOM":
    default:
      return { label: "Downstream alarm", cls: "chip" };
  }
}

export function ControlDock({
  drawerOpen = true,
  onCloseDrawer,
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
  onResetAll,
  onExportWorkOrder,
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

  if (!drawerOpen) return null;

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
    onSendChat(msg);
  };

  return (
    <aside className="control-dock" aria-label="Equipment inspector drawer">
      {onCloseDrawer && (
        <div className="hud-drawer-head">
          <span className="label-muted">Inspector</span>
          <button type="button" className="btn btn--sm" onClick={onCloseDrawer}>
            Close
          </button>
        </div>
      )}

      <div className="dock-tabs" role="tablist" aria-label="Inspector sections">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "inspect"}
          className="dock-tab"
          onClick={() => onTabChange("inspect")}
        >
          Details
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "dispatch"}
          className="dock-tab"
          onClick={() => onTabChange("dispatch")}
        >
          Actions &amp; SOPs ({dispatchCount})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "copilot"}
          className="dock-tab"
          onClick={() => onTabChange("copilot")}
        >
          Assistant ({chatMessages.length})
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
              />
            ) : (
              <div className="empty-state">
                <p>Click any machine on the schematic to inspect limits and SOP steps.</p>
              </div>
            )}
          </>
        )}

        {activeTab === "dispatch" && (
          <>
            {!report && !analyzing && (
              <div className="empty-state">
                <p>Run diagnosis to view recommended actions and SOP citations.</p>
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
                    <span className="chip chip--cool">Diagnosis summary</span>
                    <span className="label-muted measure">
                      {(report.factual_failure_risk * 100).toFixed(1)}% baseline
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
                          <span className="measure">Target {act.recommended_value.toFixed(1)}</span>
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
                        <p className="label-muted">
                          Lockout/Tagout: {act.safety_warnings.join(" ")}
                        </p>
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
                onClick={() => onSendChat("Why is the downstream gauge not the root cause?")}
              >
                Why ignore downstream alarm?
              </button>
              <button
                type="button"
                className="btn btn--sm"
                disabled={chatBusy}
                onClick={() => onSendChat("What safety checks apply before changing setpoints?")}
              >
                Safety checks before change
              </button>
            </div>

            {chatMessages.length === 0 && (
              <p className="label-muted">
                Ask about likely causes, operating limits, or SOP procedures for this line.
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
                      ? "Engineer"
                      : msg.role === "error"
                        ? "Assistant unavailable"
                        : "Assistant"}
                  </span>
                </div>
                <p>{msg.text}</p>
              </div>
            ))}

            <form className="copilot-form" onSubmit={handleChatSubmit}>
              <label htmlFor="dock-copilot-input" className="visually-hidden">
                Ask assistant
              </label>
              <input
                id="dock-copilot-input"
                className="field"
                type="text"
                placeholder="Ask about equipment limits or SOPs"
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
          className="btn"
          disabled={Object.keys(interventions).length === 0}
          onClick={onResetAll}
        >
          Reset levers
        </button>
        <button
          type="button"
          className="btn btn--secondary"
          disabled={!report}
          onClick={onExportWorkOrder}
        >
          Work order
        </button>
        {!report && (
          <button
            type="button"
            className="btn btn--primary"
            disabled={analyzing}
            aria-busy={analyzing}
            onClick={onRunAnalyze}
          >
            Run diagnosis
          </button>
        )}
      </footer>
    </aside>
  );
}
