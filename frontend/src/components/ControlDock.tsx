import { useMemo, useState } from "react";
import type {
  AutonomousIncidentReport,
  CopilotChatResponse,
  CounterfactualResult,
  DispatchActionKind,
  FactoryAnalysisReport,
  FactoryManifest,
  LiveEnterpriseTick,
  TelemetryTick,
} from "../api/types";
import { stripMarkdownFormatting } from "../lib/humanLabels";
import { evaluateScmSnapshot } from "../lib/scmEvaluator";
import { AssetInspector, type DownstreamImpactItem } from "./AssetInspector";

export type DockTab = "inspect" | "dispatch" | "copilot";

export interface ChatTranscriptItem {
  id: string;
  role: "operator" | "copilot" | "error";
  text: string;
  response?: CopilotChatResponse;
}

export interface RagAuditProbe {
  name: string;
  passed: boolean;
  detail: string;
}

export interface RagAuditResult {
  passedCount: number;
  totalCount: number;
  providerLabel: string;
  probes: RagAuditProbe[];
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
  onRunRagAudit?: () => void;
  ragAuditBusy?: boolean;
  ragAuditResult?: RagAuditResult | null;
  historyValues?: number[];
  faultSandboxMode?: boolean;
  onToggleFaultSandbox?: () => void;
  downstreamImpacts?: DownstreamImpactItem[];
  onNavigateImpact?: (factoryId: string, assetId: string) => void;
  liveTick?: LiveEnterpriseTick | null;
  activeIncident?: AutonomousIncidentReport | null;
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
  onRunRagAudit,
  ragAuditBusy = false,
  ragAuditResult = null,
  historyValues,
  faultSandboxMode = false,
  onToggleFaultSandbox,
  downstreamImpacts = [],
  onNavigateImpact,
  liveTick = null,
  activeIncident = null,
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
          Controls
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "dispatch"}
          className="dock-tab"
          onClick={() => onTabChange("dispatch")}
        >
          Actions &amp; Foil ({dispatchCount})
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
                historyValues={historyValues ?? tick?.recent_values?.[selectedAsset.id]}
                faultSandboxMode={faultSandboxMode}
                onToggleFaultSandbox={onToggleFaultSandbox}
                downstreamImpacts={downstreamImpacts}
                onNavigateImpact={onNavigateImpact}
              />
            ) : (
              <div className="empty-state">
                <p>Click any asset on the schematic to inspect limits and live causal impact.</p>
              </div>
            )}
          </>
        )}

        {activeTab === "dispatch" && (
          <>
            {!report && !analyzing && (
              <div className="empty-state">
                <p>Run diagnosis to view recommended actions and correlation comparison.</p>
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
                    <span className="chip chip--cool">CausalTwin vs. Correlation ML</span>
                    <span className="label-muted measure">
                      {(report.factual_failure_risk * 100).toFixed(1)}% &rarr;{" "}
                      {(report.joint_predicted_risk * 100).toFixed(1)}%
                    </span>
                  </div>
                  <div className="foil-compare">
                    <div>
                      <span className="label-muted">Standard ML (XGBoost + TreeSHAP)</span>
                      <p className="measure">
                        Flags {report.correlation_foil.top_correlated_label} (r=
                        {report.correlation_foil.pearson_correlation.toFixed(2)}) &rarr;{" "}
                        {(report.correlation_foil.causal_relief_delta * 100).toFixed(1)}% relief
                      </p>
                    </div>
                    <div>
                      <span className="label-muted">CausalTwin Joint Recourse</span>
                      <p className="measure">
                        Fixes {report.root_causes.length} upstream driver(s) &rarr;{" "}
                        {((report.factual_failure_risk - report.joint_predicted_risk) * 100).toFixed(1)}%
                        relief
                      </p>
                    </div>
                  </div>
                </div>

                {report.dispatch_actions.map((act, idx) => {
                  const meta = chipMetaForKind(act.action_kind);
                  const hasRefs = act.safety_warnings.length > 0 || act.citations.length > 0;
                  return (
                    <div key={`${act.worker_name}-${act.asset_id}-${idx}`} className="ruled-row">
                      <div className="ruled-row__top">
                        <span className={meta.cls}>{meta.label}</span>
                        <div className="app-topbar__group">
                          {act.cbf_certified !== undefined && act.action_kind !== "SUPPRESSED_SYMPTOM" && (
                            <span className={`chip ${act.cbf_certified ? "chip--ok" : "chip--warn"}`}>
                              {act.cbf_certified ? "CBF OK" : "CBF Margin"}
                            </span>
                          )}
                          {act.recommended_value !== null && (
                            <span className="measure">
                              Target {act.recommended_value.toFixed(1)}
                              {act.min_cbf_margin !== undefined && act.min_cbf_margin !== null
                                ? ` (h=${act.min_cbf_margin.toFixed(2)})`
                                : ""}
                            </span>
                          )}
                        </div>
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
                      <p>{stripMarkdownFormatting(act.summary)}</p>
                      {hasRefs && (
                        <details className="citation-details">
                          <summary>
                            Safety &amp; SOP Reference (
                            {act.citations.length + act.safety_warnings.length})
                          </summary>
                          <div className="form-grid" style={{ marginTop: "var(--space-xs)" }}>
                            {act.safety_warnings.length > 0 && (
                              <p className="label-muted">
                                {stripMarkdownFormatting(act.safety_warnings.join(" "))}
                              </p>
                            )}
                            {act.citations.map((cit, cIdx) => (
                              <div key={`${cit.doc_name}-${cit.page_number}-${cIdx}`}>
                                <span className="label-muted">
                                  {cit.doc_name} page {cit.page_number} ({stripMarkdownFormatting(cit.section)})
                                </span>
                                <p className="citation-excerpt">
                                  {stripMarkdownFormatting(cit.excerpt)}
                                </p>
                              </div>
                            ))}
                          </div>
                        </details>
                      )}
                    </div>
                  );
                })}

                {(() => {
                  const inc = activeIncident ?? liveTick?.latest_incident ?? null;
                  const trace = inc?.blackboard_trace ?? [];
                  const ledger = liveTick?.episode_ledger ?? [];
                  const latestSigmaScale = ledger.length > 0 ? ledger[ledger.length - 1].sigma_est_scale : null;
                  return (
                    <>
                      {trace.length > 0 && (
                        <div className="ruled-row" aria-label="Multi-agent blackboard trace">
                          <div className="ruled-row__top">
                            <span className="chip chip--cool">Blackboard Trace ({trace.length})</span>
                            {inc?.llm_synthesis && (
                              <span className="chip">Firewalled LLM Synthesis</span>
                            )}
                          </div>
                          {inc?.llm_synthesis && (
                            <p className="label-muted">{stripMarkdownFormatting(inc.llm_synthesis)}</p>
                          )}
                          <ul className="blackboard-list">
                            {trace.map((msg, mIdx) => (
                              <li key={`${msg.wave}-${msg.sender_factory_id}-${mIdx}`} className="blackboard-msg">
                                <div className="blackboard-msg__meta">
                                  <span className="chip">
                                    Wave {msg.wave} | {msg.sender_factory_id}
                                    {msg.target_factory_id ? ` -> ${msg.target_factory_id}` : ""}
                                  </span>
                                  <span className="label-muted measure">
                                    {msg.message_type}
                                    {msg.min_cbf_margin !== null
                                      ? ` (h=${msg.min_cbf_margin.toFixed(2)})`
                                      : ""}
                                  </span>
                                </div>
                                <span>{stripMarkdownFormatting(msg.detail)}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {ledger.length > 0 && (
                        <div className="ruled-row" aria-label="Episode and falsification ledger">
                          <div className="ruled-row__top">
                            <span className="chip">Episode Ledger ({ledger.length})</span>
                            {latestSigmaScale !== null && (
                              <span className="label-muted measure">
                                Sigma scale {latestSigmaScale.toFixed(2)}x
                              </span>
                            )}
                          </div>
                          <ul className="ledger-list">
                            {ledger.slice(-6).reverse().map((ep) => {
                              const recalibrated = Math.abs(ep.falsification_error) > 0.12;
                              return (
                                <li key={ep.episode_id} className="ledger-row">
                                  <div className="ledger-row__top">
                                    <span className="measure">
                                      {ep.strategy.toUpperCase()} | t{ep.tick_index}
                                    </span>
                                    <span className={`chip ${recalibrated ? "chip--warn" : "chip--ok"}`}>
                                      {recalibrated ? "Recalibrated" : "Verified"}
                                    </span>
                                  </div>
                                  <span className="label-muted measure">
                                    Pred {(ep.predicted_risk_after * 100).toFixed(1)}% vs Obs{" "}
                                    {(ep.observed_risk_after * 100).toFixed(1)}% (err{" "}
                                    {(ep.falsification_error * 100).toFixed(1)}%)
                                  </span>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      )}
                    </>
                  );
                })()}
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
              {onRunRagAudit && (
                <button
                  type="button"
                  className="btn btn--sm btn--secondary"
                  disabled={ragAuditBusy || chatBusy}
                  aria-busy={ragAuditBusy}
                  onClick={onRunRagAudit}
                >
                  {ragAuditBusy ? "Running audit..." : "Run Live RAG & Safety Test"}
                </button>
              )}
            </div>

            {ragAuditResult && (
              <div className="audit-card" role="status" aria-label="Live RAG and Firewall Audit">
                <div className="ruled-row__top">
                  <span
                    className={`chip ${
                      ragAuditResult.passedCount === ragAuditResult.totalCount
                        ? "chip--cool"
                        : "chip--accent"
                    }`}
                  >
                    Live RAG &amp; Firewall Audit: {ragAuditResult.passedCount}/
                    {ragAuditResult.totalCount} PASSED
                  </span>
                  <span className="label-muted measure">{ragAuditResult.providerLabel}</span>
                </div>
                <ul className="audit-list">
                  {ragAuditResult.probes.map((p) => (
                    <li key={p.name} className="audit-list__item">
                      <span className={p.passed ? "audit-pass" : "audit-fail"}>
                        {p.passed ? "PASS" : "FAIL"}
                      </span>
                      <span>
                        <strong>{p.name}:</strong> {p.detail}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {chatMessages.length === 0 && (
              <p className="label-muted">
                Ask about root causes, cross-factory effects, or SOP procedures.
              </p>
            )}

            {chatMessages.map((msg) => {
              const resp = msg.response;
              const fwChip = resp
                ? resp.safety_override_rejected
                  ? { label: "Unsafe override blocked", cls: "chip chip--accent" }
                  : resp.firewall_corrected
                    ? { label: "Firewall corrected", cls: "chip chip--warn" }
                    : { label: "Firewall verified", cls: "chip chip--cool" }
                : null;
              const providerStr = resp
                ? `${resp.token_usage.fallback_used ? "Deterministic fallback" : resp.token_usage.model} | ${resp.token_usage.total_tokens} tok | ${Math.round(resp.token_usage.total_latency_ms)} ms`
                : null;

              return (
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
                    {fwChip && <span className={fwChip.cls}>{fwChip.label}</span>}
                  </div>
                  <p>{stripMarkdownFormatting(msg.text)}</p>
                  {providerStr && <p className="label-muted measure">{providerStr}</p>}
                  {resp && resp.citations.length > 0 && (
                    <div className="copilot-proof">
                      {resp.citations.slice(0, 4).map((cit, cIdx) => (
                        <span
                          key={`${cit.doc_name}-${cit.page_number}-${cIdx}`}
                          className="chip"
                          title={stripMarkdownFormatting(cit.excerpt)}
                        >
                          {cit.doc_name} p.{cit.page_number}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}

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
