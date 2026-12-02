import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  ApiError,
  analyzeFactory,
  deleteFactory,
  getFactoryManifest,
  getFactoryTick,
  listFactories,
  sendCopilotChat,
  simulateWhatIf,
  streamFactoryTicks,
} from "../api/client";
import type {
  CounterfactualResult,
  FactoryAnalysisReport,
  FactoryListItem,
  FactoryManifest,
  TelemetryTick,
} from "../api/types";
import { ControlDock, type ChatTranscriptItem, type DockTab } from "../components/ControlDock";
import { ImportFactoryModal } from "../components/ImportFactoryModal";
import { LiveLeversBar } from "../components/LiveLeversBar";
import { PidCausalSchematic } from "../components/PidCausalSchematic";
import { RiskSparklineScrubber } from "../components/RiskSparklineScrubber";
import { WorkOrderModal } from "../components/WorkOrderModal";
import { resolveDefaultFaultTick } from "../lib/dagLayout";
import { evaluateScmSnapshot } from "../lib/scmEvaluator";

export function TwinWorkspacePage() {
  const [searchParams, setSearchParams] = useSearchParams();

  const [factories, setFactories] = useState<FactoryListItem[]>([]);
  const [factoryId, setFactoryId] = useState<string>(
    searchParams.get("factory") || "multistage_line"
  );
  const [manifest, setManifest] = useState<FactoryManifest | null>(null);
  const [tick, setTick] = useState<TelemetryTick | null>(null);
  const [report, setReport] = useState<FactoryAnalysisReport | null>(null);
  const [riskHistory, setRiskHistory] = useState<number[]>([]);

  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(
    searchParams.get("asset")
  );
  const [activeTab, setActiveTab] = useState<DockTab>("inspect");
  const [interventions, setInterventions] = useState<Record<string, number>>({});
  const [serverWhatIf, setServerWhatIf] = useState<CounterfactualResult | null>(null);
  const [foilTestActive, setFoilTestActive] = useState(false);

  const [loadingFactory, setLoadingFactory] = useState(true);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [streaming, setStreaming] = useState(false);
  const stopStreamRef = useRef<(() => void) | null>(null);
  const whatIfTimerRef = useRef<number | null>(null);

  const [chatMessages, setChatMessages] = useState<ChatTranscriptItem[]>([]);
  const [chatBusy, setChatBusy] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [workOrderOpen, setWorkOrderOpen] = useState(false);

  const syncUrl = useCallback(
    (fid: string, tIdx: number | null, assetId: string | null) => {
      const next = new URLSearchParams();
      next.set("factory", fid);
      if (tIdx !== null) next.set("tick", String(tIdx));
      if (assetId) next.set("asset", assetId);
      setSearchParams(next, { replace: true });
    },
    [setSearchParams]
  );

  const stopStream = useCallback(() => {
    if (stopStreamRef.current) {
      stopStreamRef.current();
      stopStreamRef.current = null;
    }
    setStreaming(false);
  }, []);

  const runDiagnosisAtTick = useCallback(
    async (fid: string, targetTick: number) => {
      setAnalyzing(true);
      setError(null);
      try {
        const res = await analyzeFactory({
          factory_id: fid,
          tick_index: targetTick,
          window_size: 260,
        });
        setReport(res);
        setInterventions({});
        setServerWhatIf(null);
        setFoilTestActive(false);
        const topRoot = res.root_causes[0]?.asset_id ?? null;
        if (topRoot) {
          setSelectedAssetId(topRoot);
        }
      } catch (err) {
        setError(
          err instanceof ApiError ? `${err.detail} (${err.guidance})` : "Diagnosis failed."
        );
      } finally {
        setAnalyzing(false);
      }
    },
    []
  );

  const loadFactory = useCallback(
    async (fid: string, requestedTick?: number) => {
      stopStream();
      setLoadingFactory(true);
      setError(null);
      setReport(null);
      setInterventions({});
      setServerWhatIf(null);
      setFoilTestActive(false);
      setChatMessages([]);

      try {
        const [listRes, manRes, initialTick] = await Promise.all([
          listFactories(),
          getFactoryManifest(fid),
          getFactoryTick(fid, requestedTick !== undefined ? { tick: requestedTick } : {}),
        ]);
        setFactories(listRes.factories);
        setManifest(manRes);

        const defaultTick =
          requestedTick !== undefined
            ? requestedTick
            : resolveDefaultFaultTick(fid, initialTick.total_ticks);

        const activeTick =
          defaultTick === initialTick.tick_index
            ? initialTick
            : await getFactoryTick(fid, { tick: defaultTick });

        setTick(activeTick);
        setRiskHistory([activeTick.failure_risk]);
        syncUrl(fid, activeTick.tick_index, selectedAssetId);
        setLoadingFactory(false);

        await runDiagnosisAtTick(fid, activeTick.tick_index);
      } catch (err) {
        setLoadingFactory(false);
        setError(
          err instanceof ApiError
            ? `${err.detail} (${err.guidance})`
            : "Failed to load factory telemetry."
        );
      }
    },
    [runDiagnosisAtTick, selectedAssetId, stopStream, syncUrl]
  );

  useEffect(() => {
    const urlTick = searchParams.get("tick");
    const parsedTick = urlTick !== null && /^\d+$/.test(urlTick) ? Number(urlTick) : undefined;
    void loadFactory(factoryId, parsedTick);
    return () => {
      stopStream();
      if (whatIfTimerRef.current) window.clearTimeout(whatIfTimerRef.current);
    };
    // Run once on initial mount or explicit factory switch via handler
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSelectFactory = (nextFid: string) => {
    setFactoryId(nextFid);
    setSelectedAssetId(null);
    void loadFactory(nextFid);
  };

  const handleDeleteCustomFactory = async () => {
    const item = factories.find((f) => f.factory_id === factoryId);
    if (!item?.is_custom) return;
    if (!window.confirm(`Remove custom factory "${item.factory_name}" from this session?`)) {
      return;
    }
    try {
      await deleteFactory(factoryId);
      const fallback = "multistage_line";
      setFactoryId(fallback);
      setSelectedAssetId(null);
      await loadFactory(fallback);
    } catch (err) {
      setError(err instanceof ApiError ? `${err.detail} (${err.guidance})` : "Delete failed.");
    }
  };

  const handleSeekTick = async (nextTick: number) => {
    stopStream();
    try {
      const t = await getFactoryTick(factoryId, { tick: nextTick });
      setTick(t);
      setRiskHistory((prev) => [...prev.slice(-39), t.failure_risk]);
      syncUrl(factoryId, t.tick_index, selectedAssetId);
    } catch (err) {
      setError(err instanceof ApiError ? err.guidance : "Failed to seek tick.");
    }
  };

  const handleJumpFault = async () => {
    if (!tick) return;
    const faultTick = resolveDefaultFaultTick(factoryId, tick.total_ticks);
    await handleSeekTick(faultTick);
    await runDiagnosisAtTick(factoryId, faultTick);
  };

  const handleToggleStream = () => {
    if (streaming) {
      stopStream();
      return;
    }
    if (!tick) return;
    setStreaming(true);
    stopStreamRef.current = streamFactoryTicks({
      factoryId,
      startTick: tick.tick_index,
      maxTicks: 40,
      intervalMs: 250,
      onTick: (nextTick) => {
        setTick(nextTick);
        setRiskHistory((prev) => [...prev.slice(-39), nextTick.failure_risk]);
      },
      onDone: () => {
        setStreaming(false);
        stopStreamRef.current = null;
      },
      onError: (msg) => {
        setStreaming(false);
        stopStreamRef.current = null;
        setError(msg);
      },
    });
  };

  const handleCommitWhatIf = useCallback(
    (nextInterventions: Record<string, number>) => {
      if (whatIfTimerRef.current) window.clearTimeout(whatIfTimerRef.current);
      if (Object.keys(nextInterventions).length === 0) {
        setServerWhatIf(null);
        return;
      }
      whatIfTimerRef.current = window.setTimeout(async () => {
        try {
          const res = await simulateWhatIf({
            factory_id: factoryId,
            tick_index: tick?.tick_index ?? null,
            window_size: 260,
            interventions: nextInterventions,
          });
          setServerWhatIf(res);
        } catch {
          // Keep client ScmSnapshot evaluation active; surface errors only on direct actions
        }
      }, 180);
    },
    [factoryId, tick?.tick_index]
  );

  const handleChangeIntervention = (assetId: string, value: number) => {
    setFoilTestActive(false);
    setInterventions((prev) => ({ ...prev, [assetId]: value }));
  };

  const handleResetIntervention = (assetId: string) => {
    setInterventions((prev) => {
      const next = { ...prev };
      delete next[assetId];
      handleCommitWhatIf(next);
      return next;
    });
  };

  const handleToggleFoilMode = (active: boolean) => {
    if (!active) {
      setFoilTestActive(false);
      return;
    }
    if (!report) return;
    const foilAsset = report.correlation_foil.top_correlated_asset;
    const assetSpec = manifest?.assets.find((a) => a.id === foilAsset);
    setFoilTestActive(true);
    setSelectedAssetId(foilAsset);
    setActiveTab("inspect");
    if (assetSpec) {
      const foilInterventions = { [foilAsset]: assetSpec.nominal_value };
      setInterventions(foilInterventions);
      handleCommitWhatIf(foilInterventions);
    }
  };

  const handleApplyJointFix = () => {
    if (!report) return;
    const next: Record<string, number> = {};
    for (const act of report.dispatch_actions) {
      if (act.recommended_value !== null) {
        next[act.asset_id] = act.recommended_value;
      }
    }
    setFoilTestActive(false);
    setInterventions(next);
    handleCommitWhatIf(next);
    setActiveTab("dispatch");
  };

  const handleResetAll = () => {
    setFoilTestActive(false);
    setInterventions({});
    setServerWhatIf(null);
  };

  const handleSendChat = async (message: string) => {
    const opItem: ChatTranscriptItem = {
      id: `op-${Date.now()}`,
      role: "operator",
      text: message,
    };
    setChatMessages((prev) => [...prev, opItem]);
    setChatBusy(true);
    try {
      const res = await sendCopilotChat({
        factory_id: factoryId,
        tick_index: tick?.tick_index ?? null,
        window_size: 260,
        message,
      });
      setChatMessages((prev) => [
        ...prev,
        {
          id: `cop-${Date.now()}`,
          role: "copilot",
          text: res.answer,
          response: res,
        },
      ]);
    } catch (err) {
      const errMsg =
        err instanceof ApiError
          ? `${err.detail} (${err.guidance})`
          : "Copilot request failed.";
      setChatMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: "error",
          text: errMsg,
        },
      ]);
    } finally {
      setChatBusy(false);
    }
  };

  const currentFactoryMeta = factories.find((f) => f.factory_id === factoryId);

  const predictedState = useMemo(() => {
    if (report?.scm_snapshot && Object.keys(interventions).length > 0) {
      return evaluateScmSnapshot(report.scm_snapshot, interventions);
    }
    return tick?.values ?? report?.scm_snapshot.factual_values ?? {};
  }, [report?.scm_snapshot, interventions, tick?.values]);

  const liveRisk = manifest
    ? predictedState[manifest.target_metric] ?? tick?.failure_risk ?? report?.factual_failure_risk ?? 0
    : 0;
  const hasInterventions = Object.keys(interventions).length > 0;
  const isFaulted = liveRisk >= 0.2;

  return (
    <div className="app-shell app-shell--room">
      <header className="app-topbar">
        <div className="app-topbar__inner">
          <div className="app-topbar__group">
            <Link to="/" className="topbar__brand">
              CausalTwin
            </Link>
            <label htmlFor="factory-select" className="visually-hidden">
              Select factory
            </label>
            <select
              id="factory-select"
              className="field"
              value={factoryId}
              disabled={loadingFactory}
              onChange={(e) => handleSelectFactory(e.target.value)}
            >
              {factories.length === 0 ? (
                <option value={factoryId}>{factoryId}</option>
              ) : (
                factories.map((f) => (
                  <option key={f.factory_id} value={f.factory_id}>
                    {f.factory_name}
                  </option>
                ))
              )}
            </select>
            {currentFactoryMeta?.is_custom && (
              <button
                type="button"
                className="btn btn--sm"
                onClick={handleDeleteCustomFactory}
              >
                Delete custom
              </button>
            )}
          </div>

          {tick && (
            <RiskSparklineScrubber
              tickIndex={tick.tick_index}
              totalTicks={tick.total_ticks}
              riskHistory={riskHistory}
              streaming={streaming}
              onToggleStream={handleToggleStream}
              onSeekTick={(t) => void handleSeekTick(t)}
              onJumpFault={() => void handleJumpFault()}
            />
          )}

          <div className="app-topbar__group">
            <button
              type="button"
              className="btn btn--sm"
              onClick={() => setImportOpen(true)}
            >
              Import factory
            </button>
            <button
              type="button"
              className="btn btn--sm"
              disabled={!report}
              onClick={() => setWorkOrderOpen(true)}
            >
              Export work order
            </button>
            <Link to="/about" className="nav-link">
              Guide
            </Link>
          </div>
        </div>
      </header>

      {error && (
        <div className="status-banner status-banner--error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => void loadFactory(factoryId)}
          >
            Retry
          </button>
        </div>
      )}

      {manifest && (
        <div className="workspace-guide-bar" role="status" aria-live="polite">
          <div className="workspace-guide-bar__text">
            <span
              className={
                isFaulted ? "counter-badge counter-badge--fault" : "counter-badge counter-badge--safe"
              }
            >
              {isFaulted ? `Fault ${(liveRisk * 100).toFixed(1)}%` : `Safe ${(liveRisk * 100).toFixed(1)}%`}
            </span>
            <span>
              {isFaulted
                ? "Drag any lever below to test a fix, or apply the recommended setpoint."
                : "Line is inside safe bounds. Drag any lever below to test what-if scenarios."}
            </span>
          </div>
          <div className="workspace-guide-bar__actions">
            {isFaulted && report && (
              <button
                type="button"
                className="btn btn--primary btn--sm"
                onClick={handleApplyJointFix}
              >
                Apply recommended fix
              </button>
            )}
            {hasInterventions && (
              <button type="button" className="btn btn--sm" onClick={handleResetAll}>
                Reset levers
              </button>
            )}
          </div>
        </div>
      )}

      {loadingFactory && !manifest ? (
        <main className="container" style={{ paddingBlock: "var(--space-xl)" }}>
          <div className="form-grid">
            <div className="skeleton" style={{ minHeight: "420px" }} />
          </div>
        </main>
      ) : manifest ? (
        <main className="control-room">
          <div className="workspace-stage">
            <PidCausalSchematic
              manifest={manifest}
              tick={tick}
              report={report}
              selectedAssetId={selectedAssetId}
              onSelectAsset={(id) => {
                setSelectedAssetId(id);
                setActiveTab("inspect");
                syncUrl(factoryId, tick?.tick_index ?? null, id);
              }}
              interventions={interventions}
              foilTestActive={foilTestActive}
              onToggleFoilMode={handleToggleFoilMode}
              analyzing={analyzing}
            />

            <LiveLeversBar
              manifest={manifest}
              tick={tick}
              report={report}
              interventions={interventions}
              predictedState={predictedState}
              onChangeIntervention={handleChangeIntervention}
              onCommitWhatIf={handleCommitWhatIf}
              onResetIntervention={handleResetIntervention}
            />
          </div>

          <ControlDock
            activeTab={activeTab}
            onTabChange={setActiveTab}
            manifest={manifest}
            tick={tick}
            report={report}
            selectedAssetId={selectedAssetId}
            onSelectAsset={(id) => {
              setSelectedAssetId(id);
              syncUrl(factoryId, tick?.tick_index ?? null, id);
            }}
            interventions={interventions}
            onChangeIntervention={handleChangeIntervention}
            onCommitWhatIf={handleCommitWhatIf}
            onResetIntervention={handleResetIntervention}
            onApplyJointFix={handleApplyJointFix}
            onResetAll={handleResetAll}
            onExportWorkOrder={() => setWorkOrderOpen(true)}
            foilTestActive={foilTestActive}
            analyzing={analyzing}
            onRunAnalyze={() =>
              void runDiagnosisAtTick(factoryId, tick?.tick_index ?? 0)
            }
            serverWhatIfResult={serverWhatIf}
            chatMessages={chatMessages}
            chatBusy={chatBusy}
            onSendChat={(msg) => void handleSendChat(msg)}
          />
        </main>
      ) : (
        <main className="empty-state">
          <p>No factory loaded. Select a bundled line or import a CSV.</p>
          <button type="button" className="btn btn--primary" onClick={() => setImportOpen(true)}>
            Import factory
          </button>
        </main>
      )}

      <ImportFactoryModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={(newId) => {
          setFactoryId(newId);
          setSelectedAssetId(null);
          void loadFactory(newId);
        }}
      />

      <WorkOrderModal
        open={workOrderOpen}
        factoryId={factoryId}
        tickIndex={tick?.tick_index ?? null}
        onClose={() => setWorkOrderOpen(false)}
      />
    </div>
  );
}
