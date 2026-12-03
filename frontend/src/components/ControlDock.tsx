import { useMemo, useRef, useState } from "react";
import type {
  AiDeploymentTier,
  AutonomousIncidentReport,
  CopilotChatResponse,
  CounterfactualResult,
  DispatchActionKind,
  FactoryAnalysisReport,
  FactoryManifest,
  InlineAssistantAction,
  LiveEnterpriseTick,
  SchematicUpgradePlan,
  TelemetryTick,
} from "../api/types";
import {
  humanizeEngineeringCopy,
  humanizeIncidentSummary,
  stripMarkdownFormatting,
} from "../lib/humanLabels";
import { evaluateScmSnapshot } from "../lib/scmEvaluator";
import { AssetInspector, type DownstreamImpactItem } from "./AssetInspector";
import { SchematicDiffCard } from "./SchematicDiffCard";

export type DockTab = "inspect" | "dispatch" | "copilot";

export interface ChatTranscriptItem {
  id: string;
  role: "operator" | "copilot" | "error";
  text: string;
  proactive?: boolean;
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
  aiTier?: AiDeploymentTier;
  onChangeAiTier?: (tier: AiDeploymentTier) => void;
  onExecuteInlineAction?: (action: InlineAssistantAction) => void;
  onAnalyzeSchematicUpgrade?: (file: File | null, goal?: string) => void;
  onSimulateUpgrade?: (plan: SchematicUpgradePlan) => void;
  unreadProactiveCount?: number;
  historyValues?: number[];
  faultSandboxMode?: boolean;
  onToggleFaultSandbox?: () => void;
  downstreamImpacts?: DownstreamImpactItem[];
  onNavigateImpact?: (factoryId: string, assetId: string) => void;
  liveTick?: LiveEnterpriseTick | null;
  activeIncident?: AutonomousIncidentReport | null;
  factoryNames?: Record<string, string>;
  // Optional legacy props preserved for backwards compatibility
  onRunRagAudit?: () => void;
  ragAuditBusy?: boolean;
  ragAuditResult?: RagAuditResult | null;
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

function providerBadgeLabel(resp: CopilotChatResponse): string {
  const provider = resp.token_usage?.provider;
  const model = resp.token_usage?.model || "muse-ember-1.0";
  if (provider === "meta_llama_api") return `Meta Cloud (${model})`;
  if (provider === "local_qlora_gguf") return `On-Site Server (${model})`;
  return "On-Site Safety Engine";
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
  aiTier = "meta_cloud",
  onChangeAiTier,
  onExecuteInlineAction,
  onAnalyzeSchematicUpgrade,
  onSimulateUpgrade,
  unreadProactiveCount = 0,
  historyValues,
  faultSandboxMode = false,
  onToggleFaultSandbox,
  downstreamImpacts = [],
  onNavigateImpact,
  liveTick = null,
  activeIncident = null,
  factoryNames,
}: ControlDockProps) {
  const [input, setInput] = useState("");
  const schematicInputRef = useRef<HTMLInputElement>(null);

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
  const incident = activeIncident ?? liveTick?.latest_incident ?? null;
  const topRoot = report?.root_causes[0] ?? null;

  const handleChatSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const msg = input.trim();
    if (!msg) return;
    setInput("");
    onSendChat(msg);
  };

  const handleSchematicFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    e.target.value = "";
    if (file && onAnalyzeSchematicUpgrade) {
      onAnalyzeSchematicUpgrade(file, input.trim() || undefined);
      setInput("");
    }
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
          data-testid="dock-tab-inspect"
        >
          Controls
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "dispatch"}
          className="dock-tab"
          onClick={() => onTabChange("dispatch")}
          data-testid="dock-tab-dispatch"
        >
          Actions ({dispatchCount})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "copilot"}
          className="dock-tab"
          onClick={() => onTabChange("copilot")}
          data-testid="dock-tab-copilot"
        >
          Assistant ({chatMessages.length})
          {unreadProactiveCount > 0 && activeTab !== "copilot" && (
            <span className="dock-tab-dot" aria-label={`${unreadProactiveCount} new incident brief`} />
          )}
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
                <p>Select any equipment node on the schematic to inspect operating limits and live impact.</p>
              </div>
            )}
          </>
        )}

        {activeTab === "dispatch" && (
          <>
            {!report && !analyzing && (
              <div className="empty-state">
                <p>Run diagnosis to view root-cause findings and recommended setpoint actions.</p>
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
                    <span className={`chip ${report.factual_failure_risk >= 0.2 ? "chip--accent" : "chip--ok"}`}>
                      {report.factual_failure_risk >= 0.2 ? "Root Cause Diagnosis" : "Unit Status"}
                    </span>
                    <span className="label-muted measure">
                      {(report.factual_failure_risk * 100).toFixed(1)}% &rarr;{" "}
                      {(report.joint_predicted_risk * 100).toFixed(1)}%
                    </span>
                  </div>
                  {incident ? (
                    (() => {
                      const summary = humanizeIncidentSummary(incident, factoryNames);
                      return (
                        <>
                          <p>
                            <strong>{summary.headline}</strong>
                          </p>
                          <p className="label-muted">{summary.explanation}</p>
                          <p className="label-muted">{summary.actionNote}</p>
                        </>
                      );
                    })()
                  ) : (
                    <p>
                      {report.factual_failure_risk >= 0.15 && topRoot
                        ? `Primary driver: ${topRoot.label} (${(topRoot.attribution_share * 100).toFixed(0)}% contribution). Recommended adjustments lower unit risk from ${(report.factual_failure_risk * 100).toFixed(1)}% to ${(report.joint_predicted_risk * 100).toFixed(1)}%.`
                        : `Unit is operating within normal limits (${(report.factual_failure_risk * 100).toFixed(1)}% risk). No setpoint changes are required right now.`}
                    </p>
                  )}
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
                              {act.cbf_certified ? "Within safe limits" : "Check limits"}
                            </span>
                          )}
                          {act.recommended_value !== null && (
                            <span className="measure">Target {act.recommended_value.toFixed(1)}</span>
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
                      <p>{humanizeEngineeringCopy(act.summary, factoryNames)}</p>
                      {hasRefs && (
                        <details className="citation-details">
                          <summary>
                            Safety &amp; SOP Reference (
                            {act.citations.length + act.safety_warnings.length})
                          </summary>
                          <div className="form-grid" style={{ marginTop: "var(--space-xs)" }}>
                            {act.safety_warnings.length > 0 && (
                              <p className="label-muted">
                                {humanizeEngineeringCopy(act.safety_warnings.join(" "), factoryNames)}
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
              </>
            )}
          </>
        )}

        {activeTab === "copilot" && (
          <div className="copilot-box" data-testid="copilot-panel">
            {/* Compact Engine Selector inside Assistant */}
            <div className="assistant-tier-bar">
              <div className="assistant-tier-label">
                <span className="label-muted">Assistant engine</span>
              </div>
              {onChangeAiTier ? (
                <select
                  aria-label="Assistant engine"
                  className="field assistant-tier-select"
                  value={aiTier}
                  onChange={(e) => onChangeAiTier(e.target.value as AiDeploymentTier)}
                  data-testid="assistant-ai-tier"
                >
                  <option value="meta_cloud">Meta Cloud (Recommended)</option>
                  <option value="onsite_edge">On-Site Private Server</option>
                  <option value="deterministic">Offline Safety Engine</option>
                </select>
              ) : (
                <span className="chip chip--cool">Meta Cloud</span>
              )}
            </div>

            {/* Schematic Upload & Upgrade Advisor */}
            {onAnalyzeSchematicUpgrade && (
              <div className="assistant-upgrade-strip">
                <input
                  ref={schematicInputRef}
                  type="file"
                  accept="image/*,.svg"
                  className="visually-hidden"
                  onChange={handleSchematicFileChange}
                  data-testid="assistant-schematic-input"
                />
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  disabled={chatBusy}
                  onClick={() => schematicInputRef.current?.click()}
                  data-testid="assistant-upload-schematic-btn"
                >
                  Upload schematic
                </button>
                <button
                  type="button"
                  className="btn btn--sm"
                  disabled={chatBusy}
                  onClick={() =>
                    onAnalyzeSchematicUpgrade(
                      null,
                      "Upgrade this unit schematic with redundant isolation bypass valves, dual-voting thermal sensors, and anti-windup firmware interlocks."
                    )
                  }
                  data-testid="assistant-sample-upgrade-btn"
                >
                  Try sample upgrade
                </button>
              </div>
            )}

            <div className="copilot-prompts">
              <button
                type="button"
                className="btn btn--sm"
                disabled={chatBusy}
                onClick={() =>
                  onSendChat("Diagnose the active fault, required firmware update, and which department engineer must sign LOTO.")
                }
              >
                Full repair plan
              </button>
              <button
                type="button"
                className="btn btn--sm"
                disabled={chatBusy}
                onClick={() => onSendChat("Which SOP procedures and safety limits apply right now?")}
              >
                SOP &amp; limits
              </button>
              <button
                type="button"
                className="btn btn--sm"
                disabled={chatBusy}
                onClick={() => onSendChat("How does this unit affect downstream plants?")}
              >
                Downstream impact
              </button>
            </div>

            {chatMessages.length === 0 && (
              <div className="empty-state">
                <p>
                  When a fault occurs, a verified repair brief appears here automatically. Ask which team needs
                  to sign off, review firmware changes, or upload a plant schematic for upgrade advice.
                </p>
              </div>
            )}

            {chatMessages.map((msg) => {
              const resp = msg.response;
              const safetyChip = resp
                ? resp.safety_override_rejected
                  ? { label: "Blocked — exceeds safety limits", cls: "chip chip--accent" }
                  : resp.firewall_corrected
                    ? { label: "Adjusted to safe limits", cls: "chip chip--warn" }
                    : { label: "Checked against plant SOPs", cls: "chip chip--ok" }
                : null;

              const displayText =
                msg.role === "copilot"
                  ? humanizeEngineeringCopy(msg.text, factoryNames)
                  : stripMarkdownFormatting(msg.text);

              return (
                <div
                  key={msg.id}
                  className={`ruled-row ${msg.proactive ? "assistant-proactive-msg" : ""}`}
                  data-testid={msg.proactive ? "proactive-brief-card" : undefined}
                >
                  <div className="ruled-row__top">
                    <span
                      className={
                        msg.role === "operator"
                          ? "chip chip--accent"
                          : msg.role === "error"
                            ? "chip chip--bad"
                            : msg.proactive
                              ? "chip chip--warn"
                              : "chip chip--cool"
                      }
                    >
                      {msg.role === "operator"
                        ? "Engineer"
                        : msg.role === "error"
                          ? "Assistant unavailable"
                          : msg.proactive
                            ? "Active Fault Brief"
                            : "Assistant"}
                    </span>
                    {safetyChip && <span className={safetyChip.cls}>{safetyChip.label}</span>}
                  </div>

                  <p>{displayText}</p>

                  {resp && resp.inline_actions && resp.inline_actions.length > 0 && onExecuteInlineAction && (
                    <div className="assistant-inline-actions">
                      {resp.inline_actions.map((act) => (
                        <button
                          key={act.id}
                          type="button"
                          className={`btn btn--sm ${
                            act.variant === "primary" ||
                            act.action_type === "plc_ramp" ||
                            act.action_type === "stage_firmware" ||
                            act.action_type === "sign_dept_loto" ||
                            act.action_type === "complete_hw_repair"
                              ? "btn--primary"
                              : "btn--secondary"
                          }`}
                          disabled={chatBusy}
                          onClick={() => onExecuteInlineAction(act)}
                          data-testid={`inline-action-${act.action_type}`}
                        >
                          {act.label}
                        </button>
                      ))}
                    </div>
                  )}

                  {resp?.upgrade_plan && (
                    <SchematicDiffCard
                      plan={resp.upgrade_plan}
                      onSimulateUpgrade={onSimulateUpgrade}
                      onOpenWorkOrders={onExportWorkOrder}
                    />
                  )}

                  {resp && resp.tool_traces && resp.tool_traces.length > 0 && (
                    <details className="citation-details tool-trace-details">
                      <summary>
                        How this was verified ({resp.tool_traces.length} checks · {providerBadgeLabel(resp)})
                      </summary>
                      <div className="tool-trace-list">
                        {resp.tool_traces.map((t, idx) => (
                          <div key={`${t.tool_name}-${idx}`} className="tool-trace-row">
                            <span className={`tool-status-dot status-${t.status.toLowerCase()}`} />
                            <code className="tool-name-code">{t.tool_name}</code>
                            <span className="label-muted">{t.summary}</span>
                          </div>
                        ))}
                      </div>
                    </details>
                  )}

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
                placeholder="Ask about compound fixes, firmware, LOTO, or upgrades..."
                value={input}
                disabled={chatBusy}
                onChange={(e) => setInput(e.target.value)}
                data-testid="copilot-chat-input"
              />
              <button
                type="submit"
                className="btn btn--secondary"
                disabled={chatBusy || !input.trim()}
                aria-busy={chatBusy}
                data-testid="copilot-chat-send"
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
          disabled={!report && !liveTick}
          onClick={onExportWorkOrder}
          data-testid="dock-work-order-btn"
        >
          Work orders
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
