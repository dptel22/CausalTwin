import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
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
  humanizeSopDocName,
  humanizeVerificationStep,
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
  onClearChat?: () => void;
  telemetrySource?: "simulated_live" | "external_live";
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

/** Safe React JSX formatter for paragraphs and numbered/bulleted steps (zero raw HTML injection). */
function renderStructuredProse(text: string): ReactNode {
  const blocks = text
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);
  if (blocks.length === 0) return null;

  return blocks.map((block, bIdx) => {
    const lines = block
      .split(/\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const isOrdered = lines.length >= 2 && lines.every((l) => /^\d+[.)]\s+/.test(l));
    const isUnordered = lines.length >= 2 && lines.every((l) => /^[-*•]\s+/.test(l));

    if (isOrdered) {
      return (
        <ol key={bIdx} className="chat-prose__list">
          {lines.map((l, i) => (
            <li key={i}>{l.replace(/^\d+[.)]\s+/, "")}</li>
          ))}
        </ol>
      );
    }
    if (isUnordered) {
      return (
        <ul key={bIdx} className="chat-prose__list">
          {lines.map((l, i) => (
            <li key={i}>{l.replace(/^[-*•]\s+/, "")}</li>
          ))}
        </ul>
      );
    }

    // Mixed block (lead sentence + inline numbered steps separated by single newlines)
    const firstStepIdx = lines.findIndex((l) => /^\d+[.)]\s+/.test(l) || /^[-*•]\s+/.test(l));
    if (firstStepIdx > 0) {
      const lead = lines.slice(0, firstStepIdx).join(" ");
      const rest = lines.slice(firstStepIdx);
      const restOrdered = rest.every((l) => /^\d+[.)]\s+/.test(l));
      return (
        <div key={bIdx} className="chat-prose__group">
          <p>{lead}</p>
          {restOrdered ? (
            <ol className="chat-prose__list">
              {rest.map((l, i) => (
                <li key={i}>{l.replace(/^\d+[.)]\s+/, "")}</li>
              ))}
            </ol>
          ) : (
            <ul className="chat-prose__list">
              {rest.map((l, i) => (
                <li key={i}>{l.replace(/^[-*•]\s+/, "")}</li>
              ))}
            </ul>
          )}
        </div>
      );
    }

    return <p key={bIdx}>{lines.join(" ")}</p>;
  });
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
  onClearChat,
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
  telemetrySource = "simulated_live",
}: ControlDockProps) {
  const [input, setInput] = useState("");
  const [toolsOpen, setToolsOpen] = useState(false);
  const schematicInputRef = useRef<HTMLInputElement>(null);
  const chatStreamRef = useRef<HTMLDivElement | null>(null);

  const assetLabelsMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const a of manifest.assets) {
      map[a.id] = a.label;
    }
    return map;
  }, [manifest.assets]);

  const focusedAssetLabel = useMemo(() => {
    if (!selectedAssetId) return null;
    return manifest.assets.find((a) => a.id === selectedAssetId)?.label ?? null;
  }, [manifest.assets, selectedAssetId]);

  const predictedState = useMemo(() => {
    if (report?.scm_snapshot && Object.keys(interventions).length > 0) {
      return evaluateScmSnapshot(report.scm_snapshot, interventions);
    }
    return tick?.values ?? report?.scm_snapshot.factual_values ?? {};
  }, [report?.scm_snapshot, interventions, tick?.values]);

  useEffect(() => {
    if (activeTab !== "copilot") return;
    const el = chatStreamRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [activeTab, chatMessages.length, chatBusy]);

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

      <div className={`dock-scroll ${activeTab === "copilot" ? "dock-scroll--chat" : ""}`}>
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
          <div className="chat-shell" data-testid="copilot-panel">
            {/* Compact 1-row context & tools header */}
            <div className="chat-header-bar">
              <div className="chat-header-context" title={manifest.factory_name}>
                <span className="chat-header-unit">
                  {factoryNames?.[manifest.factory_id] || manifest.factory_name}
                </span>
                {focusedAssetLabel && (
                  <>
                    <span className="label-muted" aria-hidden="true">/</span>
                    <span className="chat-header-asset">{focusedAssetLabel}</span>
                  </>
                )}
              </div>
              <div className="chat-header-actions">
                <button
                  type="button"
                  className="chat-subtle-btn"
                  aria-expanded={toolsOpen}
                  onClick={() => setToolsOpen((prev) => !prev)}
                  data-testid="assistant-tools-toggle"
                >
                  {toolsOpen ? "Hide tools" : "Tools"}
                </button>
                {onClearChat && chatMessages.length > 0 && (
                  <button
                    type="button"
                    className="chat-subtle-btn"
                    onClick={onClearChat}
                    disabled={chatBusy}
                    data-testid="assistant-clear-chat"
                  >
                    New
                  </button>
                )}
              </div>
            </div>

            {toolsOpen && (
              <div className="chat-tools-drawer">
                <div className="chat-tools-row">
                  <label htmlFor="assistant-ai-tier-select" className="label-muted">
                    Model engine
                  </label>
                  {onChangeAiTier ? (
                    <select
                      id="assistant-ai-tier-select"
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
                    <span className="label-muted">Meta Cloud</span>
                  )}
                </div>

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
                      onClick={() => {
                        setToolsOpen(false);
                        onAnalyzeSchematicUpgrade(
                          null,
                          "Upgrade this unit schematic with redundant isolation bypass valves, dual-voting thermal sensors, and anti-windup firmware interlocks."
                        );
                      }}
                      data-testid="assistant-sample-upgrade-btn"
                    >
                      Try sample upgrade
                    </button>
                  </div>
                )}

                <div className="chat-tools-feed-note label-muted">
                  Data source:{" "}
                  <strong>
                    {telemetrySource === "external_live" ? "External live feed" : "Simulated live feed"}
                  </strong>
                </div>
              </div>
            )}

            {/* Independent scrollable conversation stream */}
            <div className="chat-stream" ref={chatStreamRef}>
              {chatMessages.length === 0 && (
                <div className="chat-empty">
                  <p className="chat-empty__lead">
                    Ask anything about live readings, safe operating limits, or what to do next on{" "}
                    {factoryNames?.[manifest.factory_id] || manifest.factory_name}.
                  </p>
                  <div className="chat-starters">
                    <button
                      type="button"
                      className="chat-starter-btn"
                      disabled={chatBusy}
                      onClick={() => onSendChat("What's happening on this unit right now?")}
                    >
                      What&apos;s happening right now?
                    </button>
                    <button
                      type="button"
                      className="chat-starter-btn"
                      disabled={chatBusy}
                      onClick={() => onSendChat("What should I do first?")}
                    >
                      What should I do first?
                    </button>
                    <button
                      type="button"
                      className="chat-starter-btn"
                      disabled={chatBusy}
                      onClick={() =>
                        onSendChat(
                          focusedAssetLabel
                            ? `What is the current reading and safe range for ${focusedAssetLabel}?`
                            : "Which operating limits and SOP procedures apply right now?"
                        )
                      }
                    >
                      {focusedAssetLabel ? `Check ${focusedAssetLabel}` : "Check safety limits"}
                    </button>
                  </div>
                </div>
              )}

              {chatMessages.map((msg) => {
                const resp = msg.response;
                const displayText =
                  msg.role === "copilot"
                    ? humanizeEngineeringCopy(msg.text, factoryNames, assetLabelsMap)
                    : stripMarkdownFormatting(msg.text);

                if (msg.role === "operator") {
                  return (
                    <div key={msg.id} className="chat-turn chat-turn--user">
                      <div className="chat-bubble-user">{displayText}</div>
                    </div>
                  );
                }

                if (msg.role === "error") {
                  return (
                    <div key={msg.id} className="chat-turn chat-turn--error" role="alert">
                      <span className="chat-eyebrow chat-eyebrow--error">Connection issue</span>
                      <p className="chat-prose">{displayText}</p>
                    </div>
                  );
                }

                return (
                  <article
                    key={msg.id}
                    className={`chat-turn chat-turn--assistant ${msg.proactive ? "chat-turn--proactive" : ""}`}
                    data-testid={msg.proactive ? "proactive-brief-card" : undefined}
                  >
                    {msg.proactive && (
                      <div className="chat-eyebrow chat-eyebrow--alert">Active incident brief</div>
                    )}

                    {resp?.safety_override_rejected && (
                      <div className="chat-safety-note chat-safety-note--blocked" role="status">
                        Blocked: request exceeds safe operating or lockout limits.
                      </div>
                    )}
                    {resp && !resp.safety_override_rejected && resp.firewall_corrected && (
                      <div className="chat-safety-note chat-safety-note--adjusted" role="status">
                        Adjusted to stay within verified operating limits.
                      </div>
                    )}

                    <div className="chat-prose">{renderStructuredProse(displayText)}</div>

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

                    {resp && ((resp.tool_traces && resp.tool_traces.length > 0) || resp.citations.length > 0) && (
                      <details className="chat-checks-details">
                        <summary>
                          How I checked this · {providerBadgeLabel(resp)}
                        </summary>
                        <div className="chat-checks-body">
                          {resp.tool_traces && resp.tool_traces.length > 0 && (
                            <ul className="chat-check-list">
                              {resp.tool_traces.map((t, idx) => (
                                <li key={`${t.tool_name}-${idx}`}>
                                  <strong>{humanizeVerificationStep(t.tool_name)}:</strong>{" "}
                                  {humanizeEngineeringCopy(t.summary, factoryNames, assetLabelsMap)}
                                </li>
                              ))}
                            </ul>
                          )}
                          {resp.citations.length > 0 && (
                            <div className="chat-sop-refs">
                              <span className="label-muted">Manual references: </span>
                              {resp.citations.slice(0, 3).map((cit, cIdx) => (
                                <span
                                  key={`${cit.doc_name}-${cit.page_number}-${cIdx}`}
                                  className="chat-sop-ref"
                                  title={stripMarkdownFormatting(cit.excerpt)}
                                >
                                  {cIdx > 0 ? " · " : ""}
                                  {humanizeSopDocName(cit.doc_name)} p.{cit.page_number}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </details>
                    )}
                  </article>
                );
              })}

              {chatBusy && (
                <div className="chat-thinking" role="status" aria-live="polite">
                  Checking live sensors and plant manuals…
                </div>
              )}
            </div>

            {/* Pinned bottom composer */}
            <form className="chat-composer" onSubmit={handleChatSubmit}>
              <label htmlFor="dock-copilot-input" className="visually-hidden">
                Ask assistant
              </label>
              <input
                id="dock-copilot-input"
                className="field chat-composer__input"
                type="text"
                placeholder={
                  focusedAssetLabel
                    ? `Ask about ${focusedAssetLabel}, limits, or next steps…`
                    : "Ask about live readings, limits, or next steps…"
                }
                value={input}
                disabled={chatBusy}
                onChange={(e) => setInput(e.target.value)}
                data-testid="copilot-chat-input"
              />
              <button
                type="submit"
                className="btn btn--primary btn--sm"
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
