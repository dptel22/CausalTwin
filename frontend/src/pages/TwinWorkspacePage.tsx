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
import {
  PidCausalSchematic,
  type SchematicViewMode,
} from "../components/PidCausalSchematic";
import { RiskSparklineScrubber } from "../components/RiskSparklineScrubber";
import { WorkOrderModal } from "../components/WorkOrderModal";
import { useTheme } from "../hooks/useTheme";
import { resolveDefaultFaultTick } from "../lib/dagLayout";
import { evaluateScmSnapshot } from "../lib/scmEvaluator";

export function TwinWorkspacePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { theme, toggleTheme } = useTheme();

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
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [hudHidden, setHudHidden] = useState<boolean>(false);
  const [viewMode, setViewMode] = useState<SchematicViewMode>("schematic");
  const [activeTab, setActiveTab] = useState<DockTab>("inspect");
  const [interventions, setInterventions] = useState<Record<string, number>>({});
  const [serverWhatIf, setServerWhatIf] = useState<CounterfactualResult | null>(null);
  const [focusNodeRequest, setFocusNodeRequest] = useState<{
    assetId: string;
    seq: number;
  } | null>(null);

  const [loadingFactory, setLoadingFactory] = useState(true);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [streaming, setStreaming] = useState(false);
  const stopStreamRef = useRef<(() => void) | null>(null);
  const whatIfTimerRef = useRef<number | null>(null);
  const whatIfSeqRef = useRef<number>(0);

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

  const runDiagnosisAtTick = useCallback(async (fid: string, targetTick: number) => {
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
  }, []);

  const loadFactory = useCallback(
    async (fid: string, requestedTick?: number) => {
      stopStream();
      setLoadingFactory(true);
      setError(null);
      setReport(null);
      setInterventions({});
      setServerWhatIf(null);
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
    // Run once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // H key hides/restores panels when not typing in an input
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key.toLowerCase() === "h") {
        setHudHidden((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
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
      setError(err instanceof ApiError ? err.guidance : "Failed to load sample.");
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
      const seq = ++whatIfSeqRef.current;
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
          if (seq === whatIfSeqRef.current) {
            setServerWhatIf(res);
          }
        } catch {
          // Keep instant client evaluation active
        }
      }, 180);
    },
    [factoryId, tick?.tick_index]
  );

  const handleChangeIntervention = (assetId: string, value: number) => {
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

  const handleResetAll = () => {
    if (whatIfTimerRef.current) window.clearTimeout(whatIfTimerRef.current);
    whatIfSeqRef.current += 1;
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
          : "Assistant request failed.";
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

  const baselineRisk = report?.factual_failure_risk ?? tick?.failure_risk ?? 0;
  const hasInterventions = Object.keys(interventions).length > 0;
  const liveRisk = manifest
    ? Math.min(1, Math.max(0, predictedState[manifest.target_metric] ?? baselineRisk))
    : 0;
  const isFaulted = liveRisk >= 0.2;

  const bottomSensors = useMemo(() => {
    if (!manifest) return [];
    const items: Array<{ id: string; label: string; value: number; unit: string; danger: boolean }> = [];
    if (manifest.yield_metric) {
      const yAsset = manifest.assets.find((a) => a.id === manifest.yield_metric);
      if (yAsset) {
        const yVal = predictedState[yAsset.id] ?? tick?.values[yAsset.id] ?? yAsset.nominal_value;
        items.push({
          id: yAsset.id,
          label: yAsset.label,
          value: yVal,
          unit: yAsset.unit,
          danger:
            (yAsset.bounds.danger_below !== null && yVal <= yAsset.bounds.danger_below) ||
            (yAsset.bounds.danger_above !== null && yVal >= yAsset.bounds.danger_above),
        });
      }
    }
    const remaining = manifest.assets
      .filter(
        (a) =>
          a.domain_type === "OBSERVABLE_ONLY" &&
          a.id !== manifest.target_metric &&
          a.id !== manifest.yield_metric
      )
      .sort(
        (a, b) =>
          Math.abs(tick?.z_scores[b.id] ?? 0) - Math.abs(tick?.z_scores[a.id] ?? 0)
      )
      .slice(0, manifest.yield_metric ? 3 : 4);

    for (const s of remaining) {
      const v = predictedState[s.id] ?? tick?.values[s.id] ?? s.nominal_value;
      items.push({
        id: s.id,
        label: s.label,
        value: v,
        unit: s.unit,
        danger:
          (s.bounds.danger_above !== null && v >= s.bounds.danger_above) ||
          (s.bounds.danger_below !== null && v <= s.bounds.danger_below),
      });
    }
    return items;
  }, [manifest, predictedState, tick?.values, tick?.z_scores]);

  return (
    <div className="stage-room">
      {hudHidden && (
        <button
          type="button"
          className="btn btn--sm hud-glass hud-restore-pill"
          onClick={() => setHudHidden(false)}
        >
          Show panels (H)
        </button>
      )}

      {!hudHidden && (
        <header className="hud-top">
          <div className="hud-cluster hud-glass">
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
                Remove
              </button>
            )}
            <div className="hud-state-pill" role="status" aria-live="polite">
              <span className="hud-state-dot" data-fault={isFaulted ? "true" : "false"} />
              <span>
                {isFaulted ? "Fault active" : "Normal"} · {(liveRisk * 100).toFixed(1)}% risk
              </span>
              {hasInterventions && (
                <span className="label-muted">(was {(baselineRisk * 100).toFixed(1)}%)</span>
              )}
            </div>
          </div>

          {tick && (
            <div className="hud-cluster hud-glass">
              <RiskSparklineScrubber
                tickIndex={tick.tick_index}
                totalTicks={tick.total_ticks}
                riskHistory={riskHistory}
                streaming={streaming}
                onToggleStream={handleToggleStream}
                onSeekTick={(t) => void handleSeekTick(t)}
                onJumpFault={() => void handleJumpFault()}
              />
            </div>
          )}

          <div className="hud-cluster hud-glass">
            <div className="segmented" role="group" aria-label="View mode">
              <button
                type="button"
                className="segmented__btn"
                aria-pressed={viewMode === "schematic"}
                onClick={() => setViewMode("schematic")}
              >
                Schematic
              </button>
              <button
                type="button"
                className="segmented__btn"
                aria-pressed={viewMode === "table"}
                onClick={() => setViewMode("table")}
              >
                Table
              </button>
            </div>
            <button
              type="button"
              className="btn btn--sm"
              aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
              onClick={toggleTheme}
            >
              {theme === "dark" ? "Light mode" : "Dark mode"}
            </button>
            <button type="button" className="btn btn--sm" onClick={() => setImportOpen(true)}>
              Import
            </button>
            <button
              type="button"
              className="btn btn--sm"
              disabled={!report}
              onClick={() => setWorkOrderOpen(true)}
            >
              Work order
            </button>
            <button
              type="button"
              className={drawerOpen ? "btn btn--primary btn--sm" : "btn btn--sm"}
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen((prev) => !prev)}
            >
              Inspector
            </button>
            <button
              type="button"
              className="btn btn--sm"
              onClick={() => setHudHidden(true)}
            >
              Hide panels (H)
            </button>
            <Link to="/about" className="nav-link">
              Guide
            </Link>
          </div>
        </header>
      )}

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

      {loadingFactory && !manifest ? (
        <main className="container" style={{ paddingBlock: "var(--space-xl)" }}>
          <div className="form-grid">
            <div className="skeleton" style={{ minHeight: "420px" }} />
          </div>
        </main>
      ) : manifest ? (
        <>
          <PidCausalSchematic
            manifest={manifest}
            tick={tick}
            report={report}
            selectedAssetId={selectedAssetId}
            onSelectAsset={(id) => {
              setSelectedAssetId(id);
              setDrawerOpen(true);
              setActiveTab("inspect");
              syncUrl(factoryId, tick?.tick_index ?? null, id);
            }}
            interventions={interventions}
            onChangeIntervention={handleChangeIntervention}
            onCommitWhatIf={handleCommitWhatIf}
            onResetIntervention={handleResetIntervention}
            focusNodeRequest={focusNodeRequest}
            viewMode={viewMode}
            analyzing={analyzing}
          />

          {!hudHidden && drawerOpen && (
            <div className="hud-drawer-right hud-glass">
              <ControlDock
                drawerOpen={drawerOpen}
                onCloseDrawer={() => setDrawerOpen(false)}
                activeTab={activeTab}
                onTabChange={setActiveTab}
                manifest={manifest}
                tick={tick}
                report={report}
                selectedAssetId={selectedAssetId}
                onSelectAsset={(id) => {
                  setSelectedAssetId(id);
                  setFocusNodeRequest({ assetId: id, seq: Date.now() });
                  syncUrl(factoryId, tick?.tick_index ?? null, id);
                }}
                interventions={interventions}
                onChangeIntervention={handleChangeIntervention}
                onCommitWhatIf={handleCommitWhatIf}
                onResetIntervention={handleResetIntervention}
                onResetAll={handleResetAll}
                onExportWorkOrder={() => setWorkOrderOpen(true)}
                analyzing={analyzing}
                onRunAnalyze={() =>
                  void runDiagnosisAtTick(factoryId, tick?.tick_index ?? 0)
                }
                serverWhatIfResult={serverWhatIf}
                chatMessages={chatMessages}
                chatBusy={chatBusy}
                onSendChat={(msg) => void handleSendChat(msg)}
              />
            </div>
          )}

          {!hudHidden && bottomSensors.length > 0 && (
            <footer className="hud-bottom-strip" aria-label="Key sensor readouts">
              {bottomSensors.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="hud-sensor-btn hud-glass"
                  data-active={selectedAssetId === s.id ? "true" : "false"}
                  data-danger={s.danger ? "true" : "false"}
                  onClick={() => {
                    setSelectedAssetId(s.id);
                    setFocusNodeRequest({ assetId: s.id, seq: Date.now() });
                    setDrawerOpen(true);
                    setActiveTab("inspect");
                    syncUrl(factoryId, tick?.tick_index ?? null, s.id);
                  }}
                >
                  <span className="label-muted">{s.label}</span>
                  <span className="measure">
                    {s.value.toFixed(1)} {s.unit}
                  </span>
                </button>
              ))}
            </footer>
          )}
        </>
      ) : (
        <main className="empty-state">
          <p>No factory loaded. Select a line or import a CSV.</p>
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
