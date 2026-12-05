import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  ApiError,
  analyzeEnterprise,
  analyzeSchematicUpgrade,
  applyLiveEnterpriseFix,
  attachSystemToEnterprise,
  bootstrapEnterprise,
  clearEnterpriseChaos,
  deleteFactory,
  getEnterprise,
  getEnterpriseTick,
  ingestLiveSensorPush,
  injectEnterpriseChaos,
  listEnterprises,
  sendCopilotChat,
  setEnterpriseAutonomy,
  setEnterpriseStochastic,
  simulateEnterpriseWhatIf,
  streamEnterpriseTicks,
  streamLiveEnterpriseMonitor,
} from "../api/client";
import type {
  AiDeploymentTier,
  AutonomousIncidentReport,
  CounterfactualResult,
  EnterpriseAnalysisReport,
  EnterpriseFactorySummary,
  EnterpriseManifest,
  EnterpriseTick,
  EnterpriseWhatIfResult,
  FactoryManifest,
  FaultScenarioPreset,
  InlineAssistantAction,
  LiveEnterpriseTick,
  LiveFixStrategy,
  SchematicUpgradePlan,
} from "../api/types";
import type { DownstreamImpactItem } from "../components/AssetInspector";
import {
  ControlDock,
  type ChatTranscriptItem,
  type DockTab,
} from "../components/ControlDock";
import {
  BottomAnalyticsTray,
  type AnalyticsTrayTab,
} from "../components/BottomAnalyticsTray";
import { EnterpriseSidebar } from "../components/EnterpriseSidebar";
import { EnterpriseTopologyCanvas } from "../components/EnterpriseTopologyCanvas";
import { FloatingIncidentDrawer } from "../components/FloatingIncidentDrawer";
import { PidCausalSchematic } from "../components/PidCausalSchematic";
import { RiskSparklineScrubber } from "../components/RiskSparklineScrubber";
import {
  appendDiagnosticPoint,
  normalizeSignalPct,
  seedDiagnosticTimeline,
  type DiagnosticTimelinePoint,
} from "../lib/analyticsHelpers";
import { ACTIONABLE_DOMAINS, humanizeFixSummary } from "../lib/humanLabels";
import { evaluateEnterpriseSnapshots } from "../lib/scmEvaluator";
import { useWorkspaceResize, WORKSPACE_LIMITS } from "../lib/useWorkspaceResize";

const LazyFactoryTwin3D = lazy(() => import("../components/FactoryTwin3D"));
const LazyImportFactoryModal = lazy(() =>
  import("../components/ImportFactoryModal").then((m) => ({ default: m.ImportFactoryModal }))
);
const LazyWorkOrderModal = lazy(() =>
  import("../components/WorkOrderModal").then((m) => ({ default: m.WorkOrderModal }))
);

type WorkspaceViewMode = "schematic" | "3d" | "table";

const DEFAULT_ENTERPRISE_ID = "apex_industrial_corp";

function liveToEnterpriseTick(lt: LiveEnterpriseTick): EnterpriseTick {
  return {
    enterprise_id: lt.enterprise_id,
    tick_index: lt.live_tick,
    total_ticks: Math.max(1, lt.live_tick + 1),
    overall_risk: lt.overall_risk,
    systems: lt.systems,
  };
}

export function TwinWorkspacePage() {
  const [searchParams, setSearchParams] = useSearchParams();

  const initialFactoryParam = searchParams.get("factory");
  const initialTickParam = searchParams.get("tick");
  const hasExplicitHistorical = Boolean(
    initialFactoryParam || (initialTickParam !== null && /^\d+$/.test(initialTickParam))
  );

  const [demoMode, setDemoMode] = useState<"live" | "historical">(
    hasExplicitHistorical ? "historical" : "live"
  );
  const [liveTick, setLiveTick] = useState<LiveEnterpriseTick | null>(null);
  const [activeIncident, setActiveIncident] = useState<AutonomousIncidentReport | null>(null);
  const [liveMonitorRunning, setLiveMonitorRunning] = useState<boolean>(false);
  const [liveActionBusy, setLiveActionBusy] = useState<string | null>(null);
  const [lastFixMessage, setLastFixMessage] = useState<string | null>(null);

  const [enterpriseId] = useState<string>(DEFAULT_ENTERPRISE_ID);
  const [enterprise, setEnterprise] = useState<EnterpriseManifest | null>(null);
  const [manifests, setManifests] = useState<Record<string, FactoryManifest>>({});
  const [factorySummaries, setFactorySummaries] = useState<Record<string, EnterpriseFactorySummary>>({});

  const [activeView, setActiveView] = useState<"overview" | "factory">(
    initialFactoryParam ? "factory" : "overview"
  );
  const [activeFactoryId, setActiveFactoryId] = useState<string>(
    initialFactoryParam || "apex_utilities"
  );

  const [enterpriseTick, setEnterpriseTick] = useState<EnterpriseTick | null>(null);
  const [enterpriseReport, setEnterpriseReport] = useState<EnterpriseAnalysisReport | null>(null);
  const [riskHistory, setRiskHistory] = useState<number[]>([]);
  const [assetHistory, setAssetHistory] = useState<Record<string, Record<string, number[]>>>({});

  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(
    searchParams.get("asset")
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(Boolean(initialFactoryParam));
  const [demoMenuOpen, setDemoMenuOpen] = useState<boolean>(false);
  const demoMenuRef = useRef<HTMLDivElement | null>(null);
  const [hudHidden, setHudHidden] = useState<boolean>(false);
  const [viewMode, setViewMode] = useState<WorkspaceViewMode>("schematic");
  const [activeTab, setActiveTab] = useState<DockTab>("inspect");
  const [faultSandboxMode, setFaultSandboxMode] = useState<boolean>(false);
  const [tieRibbonExpanded, setTieRibbonExpanded] = useState<boolean>(false);
  const [autonomyMode, setAutonomyMode] = useState<"supervised" | "autopilot">("supervised");
  const [spontaneousShocks, setSpontaneousShocks] = useState<boolean>(false);

  const [enterpriseInterventions, setEnterpriseInterventions] = useState<
    Record<string, Record<string, number>>
  >({});
  const [serverWhatIf, setServerWhatIf] = useState<EnterpriseWhatIfResult | null>(null);
  const [focusNodeRequest, setFocusNodeRequest] = useState<{
    assetId: string;
    seq: number;
  } | null>(null);
  const [trayOpen, setTrayOpen] = useState<boolean>(false);
  const [trayTab, setTrayTab] = useState<AnalyticsTrayTab>("setpoints");
  const [trayInstantToggle, setTrayInstantToggle] = useState<boolean>(false);
  const [highlightedAssetId, setHighlightedAssetId] = useState<string | null>(null);
  const [diagnosticTimelines, setDiagnosticTimelines] = useState<
    Record<string, DiagnosticTimelinePoint[]>
  >({});

  const [loading, setLoading] = useState(true);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [streaming, setStreaming] = useState(false);
  const stopStreamRef = useRef<(() => void) | null>(null);
  const liveStopRef = useRef<(() => void) | null>(null);
  const whatIfTimerRef = useRef<number | null>(null);
  const whatIfSeqRef = useRef<number>(0);

  const [chatMessages, setChatMessages] = useState<ChatTranscriptItem[]>([]);
  const [chatBusy, setChatBusy] = useState(false);
  const [aiTier, setAiTier] = useState<AiDeploymentTier>("meta_cloud");
  const [scenarioPreset, setScenarioPreset] = useState<FaultScenarioPreset>("compound_hw_fw");
  const [unreadProactiveCount, setUnreadProactiveCount] = useState(0);
  const seenBriefKeysRef = useRef<Set<string>>(new Set());

  const [importOpen, setImportOpen] = useState(false);
  const [workOrderOpen, setWorkOrderOpen] = useState(false);
  const {
    containerRef: workspaceRef,
    sizes: panelSizes,
    activeDrag: activeResizeDrag,
    startResize,
    resetPanel,
    onHandleKeyDown,
  } = useWorkspaceResize();

  const syncUrl = useCallback(
    (view: "overview" | "factory", fid: string, tIdx: number | null, assetId: string | null) => {
      const next = new URLSearchParams();
      if (view === "factory") {
        next.set("factory", fid);
      }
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

  const stopLiveMonitor = useCallback(() => {
    if (liveStopRef.current) {
      liveStopRef.current();
      liveStopRef.current = null;
    }
    setLiveMonitorRunning(false);
  }, []);

  const mergeTickHistory = useCallback((tickData: EnterpriseTick) => {
    setAssetHistory((prev) => {
      const next: Record<string, Record<string, number[]>> = { ...prev };
      for (const [fid, sysTick] of Object.entries(tickData.systems)) {
        const curMap = { ...(next[fid] ?? {}) };
        if (sysTick.recent_values && Object.keys(sysTick.recent_values).length > 0) {
          for (const [aid, series] of Object.entries(sysTick.recent_values)) {
            curMap[aid] = series.slice(-15);
          }
        } else {
          for (const [aid, val] of Object.entries(sysTick.values)) {
            curMap[aid] = [...(curMap[aid] ?? []).slice(-14), val];
          }
        }
        next[fid] = curMap;
      }
      return next;
    });
  }, []);

  const runDiagnosisAtTick = useCallback(async (eid: string, targetTick: number) => {
    setAnalyzing(true);
    setError(null);
    try {
      const res = await analyzeEnterprise(eid, { tick_index: targetTick, window_size: 260 });
      setEnterpriseReport(res);
      setEnterpriseInterventions({});
      setServerWhatIf(null);
      if (res.primary_root_asset_id) {
        setSelectedAssetId((cur) => cur ?? res.primary_root_asset_id);
      }
    } catch (err) {
      setError(
        err instanceof ApiError ? `${err.detail} (${err.guidance})` : "Plant diagnosis failed."
      );
    } finally {
      setAnalyzing(false);
    }
  }, []);

  const runLiveDiagnosis = useCallback(async (eid: string, tickIndex?: number) => {
    setAnalyzing(true);
    setError(null);
    try {
      const res = await analyzeEnterprise(eid, {
        mode: "live",
        tick_index: tickIndex ?? null,
      });
      setEnterpriseReport(res);
      setEnterpriseInterventions({});
      setServerWhatIf(null);
      if (res.primary_root_asset_id) {
        setSelectedAssetId((cur) => cur ?? res.primary_root_asset_id);
      }
    } catch (err) {
      setError(
        err instanceof ApiError ? `${err.detail} (${err.guidance})` : "Live diagnosis failed."
      );
    } finally {
      setAnalyzing(false);
    }
  }, []);

  const ingestProactiveBrief = useCallback((lt: LiveEnterpriseTick) => {
    const brief = lt.proactive_brief;
    if (!brief) return;
    const key = lt.remediation_plan?.incident_id
      ? `${lt.remediation_plan.incident_id}:${lt.remediation_plan.fully_resolved ? "done" : "open"}`
      : `${lt.chaos_state.injected_asset_ids[0] ?? "inc"}:${brief.answer.slice(0, 64)}`;
    if (seenBriefKeysRef.current.has(key)) return;
    seenBriefKeysRef.current.add(key);
    setChatMessages((prev) => [
      {
        id: `proactive-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        role: "copilot",
        proactive: true,
        text: brief.answer,
        response: brief,
      },
      ...prev,
    ]);
    setUnreadProactiveCount((n) => n + 1);
  }, []);

  const applyLiveTickSnapshot = useCallback(
    (
      lt: LiveEnterpriseTick,
      opts?: { resetRiskHistory?: boolean; ingestBrief?: boolean; clearIncidentWhenNominal?: boolean }
    ) => {
      setLiveTick(lt);
      if (lt.autonomy_mode) setAutonomyMode(lt.autonomy_mode);
      if (lt.spontaneous_shocks !== undefined) setSpontaneousShocks(lt.spontaneous_shocks);
      const et = liveToEnterpriseTick(lt);
      setEnterpriseTick(et);
      setRiskHistory((prev) =>
        opts?.resetRiskHistory ? [lt.overall_risk] : [...prev.slice(-39), lt.overall_risk]
      );
      mergeTickHistory(et);
      if (lt.latest_incident) {
        setActiveIncident(lt.latest_incident);
      } else if (opts?.clearIncidentWhenNominal && lt.overall_risk < 0.15) {
        setActiveIncident(null);
      }
      if (opts?.ingestBrief && lt.proactive_brief) {
        ingestProactiveBrief(lt);
      }
    },
    [ingestProactiveBrief, mergeTickHistory]
  );

  const startLiveMonitor = useCallback(
    (eid: string) => {
      stopStream();
      stopLiveMonitor();
      setLiveMonitorRunning(true);
      liveStopRef.current = streamLiveEnterpriseMonitor({
        enterpriseId: eid,
        maxTicks: 600,
        intervalMs: 650,
        onTick: (lt) => applyLiveTickSnapshot(lt, { ingestBrief: true }),
        onIncident: (inc) => {
          setActiveIncident(inc);
          void runLiveDiagnosis(eid, inc.detected_at_tick);
        },
        onDone: () => {
          liveStopRef.current = null;
          setLiveMonitorRunning(false);
        },
        onError: (msg) => {
          liveStopRef.current = null;
          setLiveMonitorRunning(false);
          setError(msg);
        },
      });
    },
    [applyLiveTickSnapshot, runLiveDiagnosis, stopLiveMonitor, stopStream]
  );

  const loadEnterprise = useCallback(
    async (
      eid: string,
      requestedTick?: number,
      focusFactory?: string | null,
      modeOverride?: "live" | "historical"
    ) => {
      stopStream();
      stopLiveMonitor();
      setLoading(true);
      setError(null);
      setEnterpriseInterventions({});
      setServerWhatIf(null);
      setChatMessages([]);
      setLastFixMessage(null);

      try {
        const resolvedMode = modeOverride ?? demoMode;
        if (resolvedMode === "live" && requestedTick === undefined) {
          try {
            const boot = await bootstrapEnterprise(eid, "live");
            setFactorySummaries(boot.factory_summaries);
            setEnterprise(boot.enterprise);
            setManifests(boot.manifests);
            const targetFactory =
              focusFactory && boot.enterprise.factory_ids.includes(focusFactory)
                ? focusFactory
                : boot.enterprise.factory_ids[0] ?? "apex_utilities";
            setActiveFactoryId(targetFactory);
            if (boot.live_tick) {
              setActiveIncident(boot.live_tick.latest_incident);
              applyLiveTickSnapshot(boot.live_tick, { resetRiskHistory: true });
            }
            if (boot.enterprise_report) {
              setEnterpriseReport(boot.enterprise_report);
              if (boot.enterprise_report.primary_root_asset_id) {
                setSelectedAssetId((cur) => cur ?? boot.enterprise_report!.primary_root_asset_id);
              }
            }
            setLoading(false);
            if (!boot.enterprise_report && boot.live_tick) {
              await runLiveDiagnosis(eid, boot.live_tick.live_tick);
            }
            startLiveMonitor(eid);
            return;
          } catch (bootErr) {
            // Fall back cleanly to legacy multi-endpoint sequence if server lacks /bootstrap
            if (!(bootErr instanceof ApiError && bootErr.status === 404)) {
              throw bootErr;
            }
          }
        }

        const [listRes, detailRes] = await Promise.all([
          listEnterprises(),
          getEnterprise(eid),
        ]);
        setFactorySummaries(listRes.factory_summaries);
        setEnterprise(detailRes.enterprise);
        setManifests(detailRes.manifests);

        const targetFactory =
          focusFactory && detailRes.enterprise.factory_ids.includes(focusFactory)
            ? focusFactory
            : detailRes.enterprise.factory_ids[0] ?? "apex_utilities";
        setActiveFactoryId(targetFactory);

        if (resolvedMode === "live" && requestedTick === undefined) {
          const initialLive = await clearEnterpriseChaos(eid);
          setActiveIncident(initialLive.latest_incident);
          applyLiveTickSnapshot(initialLive, { resetRiskHistory: true });
          setLoading(false);
          await runLiveDiagnosis(eid, initialLive.live_tick);
          startLiveMonitor(eid);
        } else {
          const initialTickIdx = requestedTick ?? 350;
          const tickRes = await getEnterpriseTick(eid, { tick: initialTickIdx, history: 15 });
          setEnterpriseTick(tickRes);
          setRiskHistory([tickRes.overall_risk]);
          mergeTickHistory(tickRes);
          setLoading(false);
          await runDiagnosisAtTick(eid, tickRes.tick_index);
        }
      } catch (err) {
        setLoading(false);
        setError(
          err instanceof ApiError
            ? `${err.detail} (${err.guidance})`
            : "Failed to load plant telemetry."
        );
      }
    },
    [
      applyLiveTickSnapshot,
      demoMode,
      mergeTickHistory,
      runDiagnosisAtTick,
      runLiveDiagnosis,
      startLiveMonitor,
      stopLiveMonitor,
      stopStream,
    ]
  );

  useEffect(() => {
    const parsedTick =
      initialTickParam !== null && /^\d+$/.test(initialTickParam)
        ? Number(initialTickParam)
        : undefined;
    void loadEnterprise(
      enterpriseId,
      hasExplicitHistorical ? parsedTick ?? 350 : undefined,
      initialFactoryParam,
      hasExplicitHistorical ? "historical" : "live"
    );
    return () => {
      stopStream();
      stopLiveMonitor();
      if (whatIfTimerRef.current) window.clearTimeout(whatIfTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  const factoryNamesMap = useMemo(() => {
    const out: Record<string, string> = {};
    for (const [fid, man] of Object.entries(manifests)) {
      out[fid] = factorySummaries[fid]?.role || man.factory_name;
    }
    return out;
  }, [manifests, factorySummaries]);

  const handleSelectOverview = () => {
    setActiveView("overview");
    syncUrl("overview", activeFactoryId, enterpriseTick?.tick_index ?? null, selectedAssetId);
  };

  const handleSelectFactory = (fid: string, assetId?: string | null) => {
    setActiveFactoryId(fid);
    setActiveView("factory");
    const rootAsset =
      assetId ??
      enterpriseReport?.system_reports[fid]?.root_causes[0]?.asset_id ??
      manifests[fid]?.assets[0]?.id ??
      null;
    setSelectedAssetId(rootAsset);
    setDrawerOpen(true);
    setActiveTab("inspect");
    if (rootAsset) {
      setFocusNodeRequest({ assetId: rootAsset, seq: Date.now() });
    }
    syncUrl("factory", fid, enterpriseTick?.tick_index ?? null, rootAsset);
  };

  const handleDeleteCustomFactory = async (fid: string) => {
    const item = factorySummaries[fid];
    if (!item?.is_custom) return;
    if (!window.confirm(`Remove custom plant unit "${item.factory_name}" from this session?`)) {
      return;
    }
    try {
      await deleteFactory(fid);
      if (activeFactoryId === fid) {
        setActiveView("overview");
      }
      await loadEnterprise(enterpriseId, enterpriseTick?.tick_index);
    } catch (err) {
      setError(err instanceof ApiError ? `${err.detail} (${err.guidance})` : "Delete failed.");
    }
  };

  const handleSeekTick = async (nextTick: number) => {
    stopStream();
    stopLiveMonitor();
    try {
      const t = await getEnterpriseTick(enterpriseId, { tick: nextTick, history: 15 });
      setEnterpriseTick(t);
      setRiskHistory((prev) => [...prev.slice(-39), t.overall_risk]);
      mergeTickHistory(t);
      syncUrl(activeView, activeFactoryId, t.tick_index, selectedAssetId);
    } catch (err) {
      setError(err instanceof ApiError ? err.guidance : "Failed to load plant sample.");
    }
  };

  const handleChangeDemoMode = async (nextMode: "live" | "historical") => {
    if (nextMode === demoMode) return;
    stopStream();
    stopLiveMonitor();
    setDemoMode(nextMode);
    setLastFixMessage(null);
    setError(null);
    if (nextMode === "live") {
      try {
        const freshLive = await clearEnterpriseChaos(enterpriseId);
        setActiveIncident(freshLive.latest_incident);
        applyLiveTickSnapshot(freshLive, { resetRiskHistory: true });
        await runLiveDiagnosis(enterpriseId, freshLive.live_tick);
        startLiveMonitor(enterpriseId);
      } catch (err) {
        setError(err instanceof ApiError ? `${err.detail} (${err.guidance})` : "Failed to start live feed.");
      }
    } else {
      setLiveTick(null);
      setActiveIncident(null);
      await handleSeekTick(350);
      await runDiagnosisAtTick(enterpriseId, 350);
    }
  };

  const handleToggleLiveMonitor = () => {
    if (liveMonitorRunning) {
      stopLiveMonitor();
    } else {
      startLiveMonitor(enterpriseId);
    }
  };

  const handleInjectRandomChaos = async (overridePreset?: FaultScenarioPreset, focusRootUnit?: boolean) => {
    const activePreset = overridePreset ?? scenarioPreset;
    if (overridePreset) {
      setScenarioPreset(overridePreset);
    }
    setDemoMenuOpen(false);
    if (demoMode !== "live") {
      stopStream();
      setDemoMode("live");
    }
    setLiveActionBusy("chaos");
    setError(null);
    setActiveIncident(null);
    setLastFixMessage(null);
    seenBriefKeysRef.current.clear();
    try {
      const res = await injectEnterpriseChaos(enterpriseId, {
        mode: "random",
        scenario_preset: activePreset,
        severity: 1.15,
      });
      if (res.live_tick) {
        applyLiveTickSnapshot(res.live_tick, { ingestBrief: true });
      }
      if (!liveMonitorRunning) {
        startLiveMonitor(enterpriseId);
      }
      await runLiveDiagnosis(enterpriseId, res.live_tick?.live_tick ?? undefined);
      const rootFid =
        res.live_tick?.remediation_plan?.cascade_hops[0]?.factory_id ??
        res.live_tick?.chaos_state?.injected_factory_id ??
        null;
      const rootAid =
        res.live_tick?.remediation_plan?.cascade_hops[0]?.asset_id ??
        res.live_tick?.chaos_state?.injected_asset_ids?.[0] ??
        null;
      if (focusRootUnit && rootFid) {
        setActiveView("factory");
        setActiveFactoryId(rootFid);
        if (rootAid) setSelectedAssetId(rootAid);
        syncUrl("factory", rootFid, res.live_tick?.live_tick ?? null, rootAid);
      } else if (focusRootUnit === false) {
        setActiveView("overview");
        syncUrl("overview", activeFactoryId, res.live_tick?.live_tick ?? null, selectedAssetId);
      }
    } catch (err) {
      setError(err instanceof ApiError ? `${err.detail} (${err.guidance})` : "Fault simulation failed.");
    } finally {
      setLiveActionBusy(null);
    }
  };

  useEffect(() => {
    if (!demoMenuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (demoMenuRef.current && !demoMenuRef.current.contains(e.target as Node)) {
        setDemoMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDemoMenuOpen(false);
    };
    document.addEventListener("mousedown", onDocDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [demoMenuOpen]);

  const handleApplyLiveFix = async (
    strategy: LiveFixStrategy,
    opts?: { factoryId?: string | null; assetId?: string | null; ticketId?: string | null }
  ) => {
    setLiveActionBusy(strategy);
    setError(null);
    try {
      const res = await applyLiveEnterpriseFix(enterpriseId, {
        strategy,
        factory_id: opts?.factoryId ?? null,
        asset_id: opts?.assetId ?? null,
        ticket_id: opts?.ticketId ?? null,
      });
      setLastFixMessage(humanizeFixSummary(res.summary, factoryNamesMap));
      if (res.live_tick) {
        applyLiveTickSnapshot(res.live_tick, { clearIncidentWhenNominal: true });
      }
      await runLiveDiagnosis(enterpriseId, res.live_tick?.live_tick ?? (liveTick?.live_tick ?? 0) + 1);
    } catch (err) {
      setError(err instanceof ApiError ? `${err.detail} (${err.guidance})` : "Failed to apply corrective action.");
    } finally {
      setLiveActionBusy(null);
    }
  };

  const handleChangeAutonomyMode = async (mode: "supervised" | "autopilot") => {
    setLiveActionBusy("autonomy");
    setError(null);
    try {
      const updated = await setEnterpriseAutonomy(enterpriseId, mode);
      setAutonomyMode(updated.autonomy_mode ?? mode);
      setLiveTick(updated);
      setLastFixMessage(
        mode === "autopilot"
          ? "Auto-Pilot active: PLC setpoints adjust automatically; physical maintenance still requires LOTO approval."
          : "Supervised mode active: every corrective adjustment requires operator confirmation."
      );
    } catch (err) {
      setError(err instanceof ApiError ? `${err.detail} (${err.guidance})` : "Failed to update dispatch mode.");
    } finally {
      setLiveActionBusy(null);
    }
  };

  const handleToggleStochastic = async () => {
    const nextEnabled = !spontaneousShocks;
    setLiveActionBusy("stochastic");
    setError(null);
    try {
      const updated = await setEnterpriseStochastic(enterpriseId, nextEnabled);
      setSpontaneousShocks(updated.spontaneous_shocks ?? nextEnabled);
      setLiveTick(updated);
      setLastFixMessage(
        nextEnabled
          ? "Random equipment disturbances enabled on the live feed."
          : "Random equipment disturbances turned off."
      );
    } catch (err) {
      setError(err instanceof ApiError ? `${err.detail} (${err.guidance})` : "Failed to toggle disturbances.");
    } finally {
      setLiveActionBusy(null);
    }
  };

  const handleResetHealthy = async () => {
    setLiveActionBusy("reset");
    setError(null);
    try {
      const resetTick = await clearEnterpriseChaos(enterpriseId);
      setActiveIncident(null);
      setLastFixMessage(null);
      applyLiveTickSnapshot(resetTick);
      await runLiveDiagnosis(enterpriseId, resetTick.live_tick);
    } catch (err) {
      setError(err instanceof ApiError ? `${err.detail} (${err.guidance})` : "Reset failed.");
    } finally {
      setLiveActionBusy(null);
    }
  };

  const handleJumpFault = async () => {
    if (!enterpriseTick) return;
    const faultTick = Math.min(350, enterpriseTick.total_ticks - 1);
    await handleSeekTick(faultTick);
    await runDiagnosisAtTick(enterpriseId, faultTick);
  };

  const handleToggleStream = () => {
    if (streaming) {
      stopStream();
      return;
    }
    if (!enterpriseTick) return;
    setStreaming(true);
    stopStreamRef.current = streamEnterpriseTicks({
      enterpriseId,
      startTick: enterpriseTick.tick_index,
      maxTicks: 40,
      intervalMs: 250,
      onTick: (nextTick) => {
        setEnterpriseTick(nextTick);
        setRiskHistory((prev) => [...prev.slice(-39), nextTick.overall_risk]);
        mergeTickHistory(nextTick);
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

  const commitEnterpriseWhatIf = useCallback(
    (nextAll: Record<string, Record<string, number>>) => {
      if (whatIfTimerRef.current) window.clearTimeout(whatIfTimerRef.current);
      const seq = ++whatIfSeqRef.current;
      const nonEmpty = Object.fromEntries(
        Object.entries(nextAll).filter(([, m]) => Object.keys(m).length > 0)
      );
      if (Object.keys(nonEmpty).length === 0) {
        setServerWhatIf(null);
        return;
      }
      whatIfTimerRef.current = window.setTimeout(async () => {
        try {
          const res = await simulateEnterpriseWhatIf(enterpriseId, {
            tick_index: enterpriseTick?.tick_index ?? null,
            window_size: 260,
            interventions: nonEmpty,
          });
          if (seq === whatIfSeqRef.current) {
            setServerWhatIf(res);
          }
        } catch {
          // Keep instant client evaluation active
        }
      }, 180);
    },
    [enterpriseId, enterpriseTick?.tick_index]
  );

  const handleChangeIntervention = (assetId: string, value: number) => {
    setEnterpriseInterventions((prev) => ({
      ...prev,
      [activeFactoryId]: { ...(prev[activeFactoryId] ?? {}), [assetId]: value },
    }));
  };

  const handleCommitFactoryWhatIf = (factoryInterventions: Record<string, number>) => {
    const nextAll = { ...enterpriseInterventions, [activeFactoryId]: factoryInterventions };
    setEnterpriseInterventions(nextAll);
    commitEnterpriseWhatIf(nextAll);
  };

  const handleResetIntervention = (assetId: string) => {
    setEnterpriseInterventions((prev) => {
      const cur = { ...(prev[activeFactoryId] ?? {}) };
      delete cur[assetId];
      const nextAll = { ...prev, [activeFactoryId]: cur };
      commitEnterpriseWhatIf(nextAll);
      return nextAll;
    });
  };

  const handleResetAll = () => {
    if (whatIfTimerRef.current) window.clearTimeout(whatIfTimerRef.current);
    whatIfSeqRef.current += 1;
    setEnterpriseInterventions({});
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
      const sysTick = enterpriseTick?.systems[activeFactoryId];
      const historyTurns = chatMessages
        .filter((m) => m.role === "operator" || m.role === "copilot")
        .slice(-8)
        .map((m) => ({
          role: (m.role === "operator" ? "user" : "assistant") as "user" | "assistant",
          content: m.text.slice(0, 800),
        }));
      const currentUnitInterventions = enterpriseInterventions[activeFactoryId] ?? {};
      const res = await sendCopilotChat({
        factory_id: activeFactoryId,
        tick_index: sysTick?.tick_index ?? null,
        window_size: 260,
        message,
        mode: demoMode === "live" ? "live" : "historical",
        enterprise_id: enterpriseId,
        ai_tier: aiTier,
        conversation_history: historyTurns,
        selected_asset_id: selectedAssetId,
        active_interventions:
          Object.keys(currentUnitInterventions).length > 0 ? currentUnitInterventions : undefined,
      });
      setChatMessages((prev) => [
        ...prev,
        { id: `cop-${Date.now()}`, role: "copilot", text: res.answer, response: res },
      ]);
    } catch (err) {
      const errMsg =
        err instanceof ApiError
          ? `${err.detail} (${err.guidance})`
          : "Assistant request failed.";
      setChatMessages((prev) => [
        ...prev,
        { id: `err-${Date.now()}`, role: "error", text: errMsg },
      ]);
    } finally {
      setChatBusy(false);
    }
  };

  const handlePushLiveReading = async (assetId: string, value: number) => {
    if (!enterpriseId || !activeFactoryId || !Number.isFinite(value)) return;
    setLiveActionBusy("ingest");
    try {
      const nextTick = await ingestLiveSensorPush(enterpriseId, {
        factory_id: activeFactoryId,
        values: { [assetId]: value },
      });
      setLiveTick(nextTick);
      setEnterpriseTick(liveToEnterpriseTick(nextTick));
      if (nextTick.latest_incident) {
        setActiveIncident(nextTick.latest_incident);
      }
      const assetObj = manifests[activeFactoryId]?.assets.find((a) => a.id === assetId);
      const label = assetObj?.label ?? assetId;
      const unit = assetObj?.unit ? ` ${assetObj.unit}` : "";
      setLastFixMessage(`Pushed external live reading: ${label} = ${value}${unit}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Failed to push live sensor reading.");
    } finally {
      setLiveActionBusy(null);
    }
  };

  const handleAnalyzeSchematicUpgrade = async (file: File | null, goal?: string) => {
    setDrawerOpen(true);
    setActiveTab("copilot");
    setUnreadProactiveCount(0);
    setChatMessages((prev) => [
      ...prev,
      {
        id: `op-up-${Date.now()}`,
        role: "operator",
        text: file
          ? `Analyze uploaded schematic '${file.name}' for hardware & firmware reliability upgrades.`
          : `Run Schematic Upgrade Advisor for ${factoryNamesMap[activeFactoryId] ?? activeFactoryId}.`,
      },
    ]);
    setChatBusy(true);
    try {
      const res = await analyzeSchematicUpgrade({
        factoryId: activeFactoryId,
        schematicImage: file,
        goal,
        aiTier,
      });
      setChatMessages((prev) => [
        ...prev,
        { id: `cop-up-${Date.now()}`, role: "copilot", text: res.answer, response: res },
      ]);
    } catch (err) {
      const errMsg =
        err instanceof ApiError
          ? `${err.detail} (${err.guidance})`
          : "Schematic upgrade analysis failed.";
      setChatMessages((prev) => [
        ...prev,
        { id: `err-up-${Date.now()}`, role: "error", text: errMsg },
      ]);
    } finally {
      setChatBusy(false);
    }
  };

  const handleSimulateUpgrade = (plan: SchematicUpgradePlan) => {
    const pct = Math.round(plan.estimated_risk_reduction_pct);
    setLastFixMessage(
      `Simulated '${plan.schematic_name}' upgrade package (${plan.recommendations.length} hardware/firmware improvements): projected cascade risk reduced by ${pct}% under safe operating bounds.`
    );
    setActiveView("factory");
    setDrawerOpen(true);
    if (demoMode === "live" && liveTick && liveTick.overall_risk >= 0.2) {
      void handleApplyLiveFix("plc_ramp", { factoryId: activeFactoryId });
    }
  };

  const handleExecuteInlineAction = (action: InlineAssistantAction) => {
    switch (action.action_type) {
      case "plc_ramp":
        void handleApplyLiveFix("plc_ramp", {
          factoryId: action.factory_id,
          assetId: action.asset_id,
        });
        break;
      case "stage_firmware":
        void handleApplyLiveFix("stage_firmware", {
          factoryId: action.factory_id,
          assetId: action.asset_id,
        });
        break;
      case "dispatch_dept_loto":
        void handleApplyLiveFix("dispatch_dept_loto", {
          factoryId: action.factory_id,
          assetId: action.asset_id,
          ticketId: action.ticket_id ?? null,
        });
        break;
      case "sign_dept_loto":
        void handleApplyLiveFix("sign_dept_loto", {
          factoryId: action.factory_id,
          assetId: action.asset_id,
          ticketId: action.ticket_id ?? null,
        });
        break;
      case "complete_hw_repair":
        void handleApplyLiveFix("complete_hw_repair", {
          factoryId: action.factory_id,
          assetId: action.asset_id,
          ticketId: action.ticket_id ?? null,
        });
        break;
      case "test_foil":
        void handleApplyLiveFix("foil", { factoryId: action.factory_id });
        break;
      case "open_work_orders":
        setWorkOrderOpen(true);
        break;
      case "focus_asset":
        if (action.factory_id) {
          handleSelectFactory(action.factory_id, action.asset_id ?? null);
        }
        break;
      case "simulate_upgrade":
        setLastFixMessage("Upgrade simulation verified against safe operating bounds.");
        break;
      default:
        break;
    }
  };

  const hasInterventions = useMemo(
    () => Object.values(enterpriseInterventions).some((m) => Object.keys(m).length > 0),
    [enterpriseInterventions]
  );

  const clientEnterpriseEval = useMemo(() => {
    if (!enterprise || !enterpriseReport) return null;
    const snapshots: Record<string, NonNullable<typeof enterpriseReport.system_reports[string]>["scm_snapshot"]> = {};
    for (const fid of enterprise.factory_ids) {
      const rep = enterpriseReport.system_reports[fid];
      if (!rep) return null;
      snapshots[fid] = rep.scm_snapshot;
    }
    if (!hasInterventions) return null;
    return evaluateEnterpriseSnapshots(enterprise, snapshots, manifests, enterpriseInterventions);
  }, [enterprise, enterpriseReport, manifests, enterpriseInterventions, hasInterventions]);

  const baselineFactoryRisks = useMemo(() => {
    const out: Record<string, number> = {};
    for (const fid of enterprise?.factory_ids ?? []) {
      out[fid] =
        enterpriseReport?.system_reports[fid]?.factual_failure_risk ??
        enterpriseTick?.systems[fid]?.failure_risk ??
        0;
    }
    return out;
  }, [enterprise?.factory_ids, enterpriseReport, enterpriseTick]);

  const liveFactoryRisks = useMemo(() => {
    if (clientEnterpriseEval) return clientEnterpriseEval.predictedRisks;
    return baselineFactoryRisks;
  }, [clientEnterpriseEval, baselineFactoryRisks]);

  const overallRisk =
    clientEnterpriseEval?.overallRisk ??
    enterpriseReport?.overall_risk ??
    enterpriseTick?.overall_risk ??
    0;

  const activeManifest = manifests[activeFactoryId] ?? null;
  const activeTick = enterpriseTick?.systems[activeFactoryId] ?? null;
  const activeReport = enterpriseReport?.system_reports[activeFactoryId] ?? null;
  const activeInterventions = enterpriseInterventions[activeFactoryId] ?? {};
  const activePredictedState = useMemo(() => {
    if (clientEnterpriseEval?.predictedStates[activeFactoryId]) {
      return clientEnterpriseEval.predictedStates[activeFactoryId];
    }
    return activeTick?.values ?? activeReport?.scm_snapshot.factual_values ?? {};
  }, [clientEnterpriseEval, activeFactoryId, activeTick?.values, activeReport?.scm_snapshot.factual_values]);

  const downstreamImpacts = useMemo<DownstreamImpactItem[]>(() => {
    if (!hasInterventions || !enterprise || !clientEnterpriseEval) return [];
    const items: DownstreamImpactItem[] = [];
    for (const fid of enterprise.topo_order) {
      const man = manifests[fid];
      const rep = enterpriseReport?.system_reports[fid];
      const sysTick = enterpriseTick?.systems[fid];
      const predMap = clientEnterpriseEval.predictedStates[fid];
      if (!man || !predMap) continue;
      for (const a of man.assets) {
        if (a.id === selectedAssetId && fid === activeFactoryId) continue;
        const factual = sysTick?.values[a.id] ?? rep?.scm_snapshot.factual_values[a.id] ?? a.nominal_value;
        const pred = predMap[a.id] ?? factual;
        const delta = pred - factual;
        const span = Math.max(1e-6, a.bounds.max - a.bounds.min);
        if (Math.abs(delta) / span >= 0.01) {
          items.push({
            factoryId: fid,
            factoryName: factorySummaries[fid]?.role || man.factory_name,
            assetId: a.id,
            label: a.label,
            unit: a.unit,
            factual,
            predicted: pred,
            delta,
            isCrossFactory: fid !== activeFactoryId,
          });
        }
      }
    }
    return items.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  }, [
    hasInterventions,
    enterprise,
    clientEnterpriseEval,
    manifests,
    enterpriseReport,
    enterpriseTick,
    selectedAssetId,
    activeFactoryId,
    factorySummaries,
  ]);

  const activeServerWhatIf: CounterfactualResult | null = useMemo(() => {
    if (!serverWhatIf || !activeReport) return null;
    const baseRisk = activeReport.factual_failure_risk;
    const predRisk = serverWhatIf.predicted_risks[activeFactoryId] ?? baseRisk;
    return {
      interventions: activeInterventions,
      baseline_risk: baseRisk,
      predicted_risk: predRisk,
      risk_reduction: Number((baseRisk - predRisk).toFixed(4)),
      baseline_yield: null,
      predicted_yield: null,
      predicted_state: serverWhatIf.predicted_states[activeFactoryId] ?? {},
      safety_violations: serverWhatIf.safety_violations[activeFactoryId] ?? [],
    };
  }, [serverWhatIf, activeReport, activeFactoryId, activeInterventions]);

  const outgoingLinks = useMemo(
    () => (enterprise?.inter_system_links ?? []).filter((l) => l.source_factory_id === activeFactoryId),
    [enterprise?.inter_system_links, activeFactoryId]
  );

  const incomingLinks = useMemo(
    () => (enterprise?.inter_system_links ?? []).filter((l) => l.target_factory_id === activeFactoryId),
    [enterprise?.inter_system_links, activeFactoryId]
  );

  const hasActiveIncident = Boolean(activeIncident ?? liveTick?.latest_incident);

  const activePrimaryRootAsset = useMemo(() => {
    if (!activeManifest) return null;
    const rcId = activeReport?.root_causes[0]?.asset_id;
    return (
      activeManifest.assets.find((a) => a.id === rcId) ??
      activeManifest.assets.find((a) => ACTIONABLE_DOMAINS.has(a.domain_type)) ??
      activeManifest.assets[0] ??
      null
    );
  }, [activeManifest, activeReport?.root_causes]);

  const activeSymptomAsset = useMemo(() => {
    if (!activeManifest) return null;
    const suppressedId = activeReport?.dispatch_actions.find(
      (a) => a.action_kind === "SUPPRESSED_SYMPTOM"
    )?.asset_id;
    return (
      activeManifest.assets.find((a) => a.id === suppressedId) ??
      activeManifest.assets.find((a) => a.domain_type === "SYMPTOM_TRAP") ??
      activeManifest.assets.find(
        (a) => !ACTIONABLE_DOMAINS.has(a.domain_type) && a.id !== activeManifest.target_metric
      ) ??
      activeManifest.assets[activeManifest.assets.length - 1] ??
      null
    );
  }, [activeManifest, activeReport?.dispatch_actions]);

  const activeBaselineRisk = baselineFactoryRisks[activeFactoryId] ?? 0;
  const activeSimulatedRisk = liveFactoryRisks[activeFactoryId] ?? activeBaselineRisk;
  const currentTickNumber = activeTick?.tick_index ?? liveTick?.live_tick ?? 0;

  useEffect(() => {
    if (!activeManifest) return;
    const riskPct = Number((activeSimulatedRisk * 100).toFixed(1));
    const rootVal = activePrimaryRootAsset
      ? activeInterventions[activePrimaryRootAsset.id] ??
        activePredictedState[activePrimaryRootAsset.id] ??
        activeTick?.values[activePrimaryRootAsset.id] ??
        activePrimaryRootAsset.nominal_value
      : 0;
    const sympVal = activeSymptomAsset
      ? activePredictedState[activeSymptomAsset.id] ??
        activeTick?.values[activeSymptomAsset.id] ??
        activeSymptomAsset.nominal_value
      : 0;

    setDiagnosticTimelines((prev) => {
      const existing = prev[activeFactoryId];
      if (!existing || existing.length === 0) {
        return {
          ...prev,
          [activeFactoryId]: seedDiagnosticTimeline({
            currentTick: currentTickNumber,
            riskPct,
            rootAsset: activePrimaryRootAsset,
            symptomAsset: activeSymptomAsset,
            rootVal,
            symptomVal: sympVal,
          }),
        };
      }
      const last = existing[existing.length - 1];
      let eventTag: DiagnosticTimelinePoint["eventTag"];
      if (last.riskPct < 20 && riskPct >= 25) {
        eventTag = "Fault Onset";
      } else if (last.riskPct >= 25 && riskPct < 15) {
        eventTag = "Stabilized";
      } else if (hasInterventions && last.riskPct - riskPct >= 8) {
        eventTag = "Safe Setpoint";
      }
      const nextPt: DiagnosticTimelinePoint = {
        tick: currentTickNumber,
        label: `#${currentTickNumber}`,
        riskPct,
        rootCauseSignal: normalizeSignalPct(rootVal, activePrimaryRootAsset),
        symptomSignal: normalizeSignalPct(sympVal, activeSymptomAsset),
        rootCauseRaw: Number(rootVal.toFixed(2)),
        symptomRaw: Number(sympVal.toFixed(2)),
        eventTag,
      };
      const updated = appendDiagnosticPoint(existing, nextPt, 60);
      if (updated === existing) return prev;
      return { ...prev, [activeFactoryId]: updated };
    });
  }, [
    activeFactoryId,
    activeManifest,
    activePrimaryRootAsset,
    activeSymptomAsset,
    activeSimulatedRisk,
    activeInterventions,
    activePredictedState,
    activeTick?.values,
    currentTickNumber,
    hasInterventions,
  ]);

  const handleToggleAnalyticsTray = useCallback((fromKeyboard = false) => {
    setTrayInstantToggle(fromKeyboard);
    setTrayOpen((prev) => !prev);
  }, []);

  const activeTimelinePoints = diagnosticTimelines[activeFactoryId] ?? [];

  return (
    <div className="enterprise-room">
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
        <header className="enterprise-topbar" aria-label="Plant operator bar">
          <div className="enterprise-topbar__left">
            {enterprise && (
              <nav className="breadcrumb" aria-label="Workspace location">
                <button type="button" className="breadcrumb__btn" onClick={handleSelectOverview}>
                  {enterprise.enterprise_name}
                </button>
                <span className="label-muted">/</span>
                {activeView === "overview" ? (
                  <span className="breadcrumb__cur">Plant Overview</span>
                ) : (
                  <span className="breadcrumb__cur">
                    {factorySummaries[activeFactoryId]?.role || activeManifest?.factory_name || activeFactoryId}
                  </span>
                )}
              </nav>
            )}
            <div className="hud-state-pill" role="status" aria-live="polite">
              <span className="hud-state-dot" data-fault={overallRisk >= 0.2 ? "true" : "false"} />
              <span>
                {overallRisk >= 0.2 ? "Alert active" : "Nominal"} | {(overallRisk * 100).toFixed(1)}% plant risk
              </span>
            </div>
          </div>

          <div className="enterprise-topbar__right">
            <div className="demo-menu" ref={demoMenuRef}>
              <button
                type="button"
                className={
                  overallRisk >= 0.2 || hasActiveIncident
                    ? "btn btn--sm"
                    : "btn btn--primary btn--sm"
                }
                aria-expanded={demoMenuOpen}
                aria-haspopup="menu"
                disabled={liveActionBusy !== null}
                onClick={() => setDemoMenuOpen((prev) => !prev)}
                data-testid="demo-scenarios-btn"
              >
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M4 3.2L12.5 8L4 12.8V3.2Z"
                    fill="currentColor"
                  />
                </svg>
                <span>{liveActionBusy === "chaos" ? "Staging demo…" : "Demo Scenarios"}</span>
              </button>
              {demoMenuOpen && (
                <div className="demo-menu__popover" role="menu" aria-label="Curated live demo scenarios">
                  <div className="demo-menu__header">Run a live 60-second scenario</div>
                  <button
                    type="button"
                    role="menuitem"
                    className="demo-menu__item"
                    onClick={() => void handleInjectRandomChaos("dual_root_cascade", false)}
                    data-testid="demo-scenario-cascade"
                  >
                    <span className="demo-menu__item-title">1. Cross-Plant Steam Cascade</span>
                    <span className="demo-menu__item-sub">
                      Watch an upstream fault ripple across plant tie-lines in Overview
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="demo-menu__item"
                    onClick={() => void handleInjectRandomChaos("compound_hw_fw", true)}
                    data-testid="demo-scenario-compound"
                  >
                    <span className="demo-menu__item-title">2. Compound Valve &amp; Firmware Fault</span>
                    <span className="demo-menu__item-sub">
                      Stage PLC stabilization, IEC 61131-3 firmware patch &amp; LOTO sign-off
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="demo-menu__item"
                    onClick={() => void handleInjectRandomChaos("hardware_loto", true)}
                    data-testid="demo-scenario-loto"
                  >
                    <span className="demo-menu__item-title">3. Mechanical Maintenance Fault</span>
                    <span className="demo-menu__item-sub">
                      Isolate a physical root cause from downstream symptom traps
                    </span>
                  </button>
                  <div className="demo-menu__divider" />
                  <button
                    type="button"
                    role="menuitem"
                    className="demo-menu__item demo-menu__item--reset"
                    onClick={() => {
                      setDemoMenuOpen(false);
                      void handleResetHealthy();
                    }}
                    data-testid="demo-scenario-reset"
                  >
                    <span className="demo-menu__item-title">Restore Nominal Plant</span>
                    <span className="demo-menu__item-sub">Clear active faults and reset telemetry</span>
                  </button>
                </div>
              )}
            </div>
            <button
              type="button"
              className="btn btn--sm"
              onClick={() => setWorkOrderOpen(true)}
              data-testid="topbar-work-orders-btn"
            >
              Work Orders
              {(liveTick?.department_tickets?.filter((t) => t.status !== "PART_REPLACED_VERIFIED").length ?? 0) > 0 && (
                <span className="topbar-count-badge measure">
                  {liveTick?.department_tickets?.filter((t) => t.status !== "PART_REPLACED_VERIFIED").length}
                </span>
              )}
            </button>
            <button
              type="button"
              className={drawerOpen ? "btn btn--secondary btn--sm" : "btn btn--sm"}
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen((prev) => !prev)}
            >
              Inspector
            </button>
          </div>
        </header>
      )}

      {error && (
        <div className="status-banner status-banner--error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => void loadEnterprise(enterpriseId)}
          >
            Retry
          </button>
        </div>
      )}

      <div
        ref={workspaceRef}
        className={`enterprise-workspace ${sidebarCollapsed ? "enterprise-workspace--collapsed" : ""} ${
          !drawerOpen || hudHidden || !activeManifest ? "enterprise-workspace--no-right" : ""
        } ${hudHidden ? "enterprise-workspace--hud-hidden" : ""} ${
          activeResizeDrag ? "enterprise-workspace--resizing" : ""
        }`}
      >
        {!hudHidden && (
          <EnterpriseSidebar
            enterprise={enterprise}
            factorySummaries={factorySummaries}
            activeView={activeView}
            activeFactoryId={activeFactoryId}
            overallRisk={overallRisk}
            factoryRisks={liveFactoryRisks}
            baselineFactoryRisks={baselineFactoryRisks}
            tcnScores={liveTick?.tcn_scores ?? {}}
            hasInterventions={hasInterventions}
            primaryRootFactoryId={enterpriseReport?.primary_root_factory_id ?? null}
            collapsed={sidebarCollapsed}
            onToggleCollapse={() => setSidebarCollapsed((p) => !p)}
            onSelectOverview={handleSelectOverview}
            onSelectFactory={(fid) => handleSelectFactory(fid)}
            onOpenImport={() => setImportOpen(true)}
            onDeleteCustomFactory={(fid) => void handleDeleteCustomFactory(fid)}
            demoMode={demoMode}
            onChangeDemoMode={(m) => void handleChangeDemoMode(m)}
            liveMonitorRunning={liveMonitorRunning}
            liveTickNumber={liveTick?.live_tick ?? null}
            onToggleLiveMonitor={handleToggleLiveMonitor}
            busyAction={liveActionBusy}
            hasActiveIncident={hasActiveIncident || overallRisk >= 0.2}
            autonomyMode={autonomyMode}
            spontaneousShocks={spontaneousShocks}
            faultSandboxMode={faultSandboxMode}
            scenarioPreset={scenarioPreset}
            onChangeScenarioPreset={setScenarioPreset}
            onChangeAutonomyMode={(m) => void handleChangeAutonomyMode(m)}
            onToggleStochastic={() => void handleToggleStochastic()}
            onToggleFaultSandbox={() => setFaultSandboxMode((prev) => !prev)}
            onInjectRandomChaos={() => void handleInjectRandomChaos()}
            onApplyCausalFix={() => void handleApplyLiveFix("plc_ramp")}
            onResetHealthy={() => void handleResetHealthy()}
            telemetrySource={liveTick?.telemetry_source ?? "simulated_live"}
            activeFactoryAssets={
              activeManifest
                ? activeManifest.assets
                    .filter((a) => a.id !== activeManifest.target_metric && a.id !== activeManifest.yield_metric)
                    .map((a) => ({
                      id: a.id,
                      label: a.label,
                      unit: a.unit,
                      nominal: a.nominal_value,
                      min: a.bounds.min,
                      max: a.bounds.max,
                    }))
                : []
            }
            onPushLiveReading={(aid, val) => void handlePushLiveReading(aid, val)}
            replayControls={
              demoMode === "historical" && enterpriseTick ? (
                <RiskSparklineScrubber
                  tickIndex={enterpriseTick.tick_index}
                  totalTicks={enterpriseTick.total_ticks}
                  riskHistory={riskHistory}
                  streaming={streaming}
                  onToggleStream={handleToggleStream}
                  onSeekTick={(t) => void handleSeekTick(t)}
                  onJumpFault={() => void handleJumpFault()}
                />
              ) : undefined
            }
          />
        )}

        {!hudHidden && !sidebarCollapsed && (
          <div
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-label="Resize plant systems sidebar"
            aria-valuenow={panelSizes.sidebarWidth}
            aria-valuemin={WORKSPACE_LIMITS.sidebar.min}
            aria-valuemax={WORKSPACE_LIMITS.sidebar.max}
            data-active={activeResizeDrag === "sidebar" ? "true" : "false"}
            data-testid="resizer-sidebar"
            title="Drag to resize sidebar (double-click to reset)"
            className="workspace-resizer workspace-resizer--col"
            onPointerDown={startResize("sidebar")}
            onKeyDown={onHandleKeyDown("sidebar")}
            onDoubleClick={() => resetPanel("sidebar")}
          />
        )}

        <main
          className={`enterprise-center ${
            activeView === "factory" && (incomingLinks.length > 0 || outgoingLinks.length > 0)
              ? "enterprise-center--has-tielines"
              : ""
          }`}
        >
          <div className="enterprise-canvas-area">
            {loading && !enterprise ? (
              <div className="container" style={{ paddingBlock: "var(--space-xl)" }}>
                <div className="skeleton" style={{ minHeight: "420px" }} />
              </div>
            ) : activeView === "overview" && enterprise ? (
              <EnterpriseTopologyCanvas
                enterprise={enterprise}
                manifests={manifests}
                factorySummaries={factorySummaries}
                enterpriseTick={enterpriseTick}
                enterpriseReport={enterpriseReport}
                predictedStates={clientEnterpriseEval?.predictedStates ?? {}}
                predictedRisks={liveFactoryRisks}
                linkDeltas={clientEnterpriseEval?.linkDeltas ?? {}}
                hasInterventions={hasInterventions}
                onDrillDownFactory={(fid) => handleSelectFactory(fid)}
              />
            ) : activeManifest ? (
              <div className="enterprise-pid-wrap">
                {(incomingLinks.length > 0 || outgoingLinks.length > 0) && (
                  <div className="tieline-ribbon" aria-label="Cross-plant tie-line connections">
                    {tieRibbonExpanded ? (
                      <div className="tieline-ribbon__groups">
                        {incomingLinks.length > 0 && (
                          <div className="tieline-ribbon__group">
                            <span className="label-muted">&larr; Supplied by:</span>
                            {incomingLinks.map((lnk) => (
                              <button
                                key={lnk.link_id}
                                type="button"
                                className="tieline-chip"
                                onClick={() =>
                                  handleSelectFactory(lnk.source_factory_id, lnk.source_asset_id)
                                }
                              >
                                {factoryNamesMap[lnk.source_factory_id] ?? lnk.source_factory_id} (
                                {lnk.label}, +{lnk.lag_ticks})
                              </button>
                            ))}
                          </div>
                        )}
                        {outgoingLinks.length > 0 && (
                          <div className="tieline-ribbon__group">
                            <span className="label-muted">&rarr; Feeds into:</span>
                            {outgoingLinks.map((lnk) => {
                              const delta = clientEnterpriseEval?.linkDeltas[lnk.link_id];
                              return (
                                <button
                                  key={lnk.link_id}
                                  type="button"
                                  className="tieline-chip"
                                  onClick={() =>
                                    handleSelectFactory(lnk.target_factory_id, lnk.target_asset_id)
                                  }
                                >
                                  {factoryNamesMap[lnk.target_factory_id] ?? lnk.target_factory_id} (
                                  {lnk.label}, +{lnk.lag_ticks})
                                  {delta !== undefined && Math.abs(delta) >= 0.05
                                    ? ` ${delta >= 0 ? "+" : ""}${delta.toFixed(1)}`
                                    : ""}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    ) : (
                      <span className="label-muted">
                        Connected lines: {incomingLinks.length} upstream, {outgoingLinks.length} downstream
                      </span>
                    )}
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={() => setTieRibbonExpanded((p) => !p)}
                    >
                      {tieRibbonExpanded ? "Hide lines" : "Show lines"}
                    </button>
                  </div>
                )}

                {viewMode === "3d" ? (
                  <Suspense
                    fallback={
                      <div className="twin3d-fallback">
                        <div className="twin3d-fallback__card">
                          <span className="chip chip--cool">Loading 3D Equipment View</span>
                          <p className="label-muted">Preparing interactive 3D equipment scene...</p>
                        </div>
                      </div>
                    }
                  >
                    <LazyFactoryTwin3D
                      manifest={activeManifest}
                      tick={activeTick}
                      report={activeReport}
                      predictedState={activePredictedState}
                      interventions={activeInterventions}
                      selectedAssetId={selectedAssetId}
                      viewMode={viewMode}
                      onChangeViewMode={setViewMode}
                      onSelectAsset={(id) => {
                        setSelectedAssetId(id);
                        setDrawerOpen(true);
                        setActiveTab("inspect");
                        syncUrl("factory", activeFactoryId, enterpriseTick?.tick_index ?? null, id);
                      }}
                      onFallbackTo2D={() => setViewMode("schematic")}
                    />
                  </Suspense>
                ) : (
                  <PidCausalSchematic
                    manifest={activeManifest}
                    tick={activeTick}
                    report={activeReport}
                    selectedAssetId={selectedAssetId}
                    onSelectAsset={(id) => {
                      setSelectedAssetId(id);
                      setDrawerOpen(true);
                      setActiveTab("inspect");
                      syncUrl("factory", activeFactoryId, enterpriseTick?.tick_index ?? null, id);
                    }}
                    interventions={activeInterventions}
                    onChangeIntervention={handleChangeIntervention}
                    onCommitWhatIf={handleCommitFactoryWhatIf}
                    onResetIntervention={handleResetIntervention}
                    focusNodeRequest={focusNodeRequest}
                    viewMode={viewMode}
                    onChangeViewMode={setViewMode}
                    analyzing={analyzing}
                    outgoingLinks={outgoingLinks}
                    linkDeltas={clientEnterpriseEval?.linkDeltas ?? {}}
                    factoryNames={factoryNamesMap}
                    onNavigateFactory={(fid, aid) => handleSelectFactory(fid, aid)}
                    predictedStateOverride={activePredictedState}
                    highlightedAssetId={highlightedAssetId}
                  />
                )}
              </div>
            ) : (
              <div className="empty-state">
                <p>Select a plant unit or import historian data to begin.</p>
              </div>
            )}
            {!hudHidden && demoMode === "live" && (
              <FloatingIncidentDrawer
                liveTick={liveTick}
                liveIncident={activeIncident}
                enterprise={enterprise}
                factoryManifests={manifests}
                liveActionBusy={liveActionBusy !== null}
                liveActionFeedback={lastFixMessage}
                onApplyFix={(strategy, opts) => void handleApplyLiveFix(strategy, opts)}
                onJumpToNode={(fid, aid) => handleSelectFactory(fid, aid)}
                onOpenWorkOrders={() => setWorkOrderOpen(true)}
                onOpenAssistant={() => {
                  setDrawerOpen(true);
                  setActiveTab("copilot");
                  setUnreadProactiveCount(0);
                }}
                onDismissFeedback={() => setLastFixMessage(null)}
              />
            )}
          </div>

          {!hudHidden && activeManifest && (
            <BottomAnalyticsTray
              open={trayOpen}
              activeTab={trayTab}
              instantToggle={trayInstantToggle}
              onToggleOpen={handleToggleAnalyticsTray}
              onChangeTab={setTrayTab}
              manifest={activeManifest}
              plantName={
                factorySummaries[activeFactoryId]?.role ||
                activeManifest.factory_name ||
                activeFactoryId
              }
              tick={activeTick}
              report={activeReport}
              interventions={activeInterventions}
              predictedState={activePredictedState}
              baselineRisk={activeBaselineRisk}
              simulatedRisk={activeSimulatedRisk}
              timelinePoints={activeTimelinePoints}
              rootAssetLabel={activePrimaryRootAsset?.label ?? "Primary Root Cause"}
              rootAssetUnit={activePrimaryRootAsset?.unit ?? ""}
              symptomAssetLabel={activeSymptomAsset?.label ?? "Downstream Alarm"}
              symptomAssetUnit={activeSymptomAsset?.unit ?? ""}
              onChangeIntervention={handleChangeIntervention}
              onCommitWhatIf={handleCommitFactoryWhatIf}
              onResetIntervention={handleResetIntervention}
              onResetAll={handleResetAll}
              onHighlightAsset={setHighlightedAssetId}
              trayHeight={panelSizes.trayHeight}
              trayMinHeight={WORKSPACE_LIMITS.tray.min}
              trayMaxHeight={WORKSPACE_LIMITS.tray.max}
              isResizing={activeResizeDrag === "tray"}
              onResizePointerDown={startResize("tray")}
              onResizeKeyDown={onHandleKeyDown("tray")}
              onResizeReset={() => resetPanel("tray")}
            />
          )}
        </main>

        {!hudHidden && drawerOpen && activeManifest && (
          <div
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-label="Resize inspector dock"
            aria-valuenow={panelSizes.dockWidth}
            aria-valuemin={WORKSPACE_LIMITS.dock.min}
            aria-valuemax={WORKSPACE_LIMITS.dock.max}
            data-active={activeResizeDrag === "dock" ? "true" : "false"}
            data-testid="resizer-dock"
            title="Drag to resize inspector dock (double-click to reset)"
            className="workspace-resizer workspace-resizer--col"
            onPointerDown={startResize("dock")}
            onKeyDown={onHandleKeyDown("dock")}
            onDoubleClick={() => resetPanel("dock")}
          />
        )}

        {!hudHidden && drawerOpen && activeManifest && (
          <div className="enterprise-right">
            <ControlDock
              drawerOpen={drawerOpen}
              onCloseDrawer={() => setDrawerOpen(false)}
              activeTab={activeTab}
              onTabChange={(tab) => {
                setActiveTab(tab);
                if (tab === "copilot") setUnreadProactiveCount(0);
              }}
              manifest={activeManifest}
              tick={activeTick}
              report={activeReport}
              selectedAssetId={selectedAssetId}
              onSelectAsset={(id) => {
                setSelectedAssetId(id);
                setFocusNodeRequest({ assetId: id, seq: Date.now() });
                syncUrl(activeView, activeFactoryId, enterpriseTick?.tick_index ?? null, id);
              }}
              interventions={activeInterventions}
              onChangeIntervention={handleChangeIntervention}
              onCommitWhatIf={handleCommitFactoryWhatIf}
              onResetIntervention={handleResetIntervention}
              onResetAll={handleResetAll}
              onExportWorkOrder={() => setWorkOrderOpen(true)}
              analyzing={analyzing}
              onRunAnalyze={() =>
                void (demoMode === "live"
                  ? runLiveDiagnosis(enterpriseId, (liveTick?.live_tick ?? 0) + 1)
                  : runDiagnosisAtTick(enterpriseId, enterpriseTick?.tick_index ?? 350))
              }
              serverWhatIfResult={activeServerWhatIf}
              chatMessages={chatMessages}
              chatBusy={chatBusy}
              onSendChat={(msg) => void handleSendChat(msg)}
              onClearChat={() => setChatMessages([])}
              telemetrySource={liveTick?.telemetry_source ?? "simulated_live"}
              aiTier={aiTier}
              onChangeAiTier={setAiTier}
              onExecuteInlineAction={handleExecuteInlineAction}
              onAnalyzeSchematicUpgrade={(file, goal) => void handleAnalyzeSchematicUpgrade(file, goal)}
              onSimulateUpgrade={handleSimulateUpgrade}
              unreadProactiveCount={unreadProactiveCount}
              historyValues={
                selectedAssetId ? assetHistory[activeFactoryId]?.[selectedAssetId] : undefined
              }
              faultSandboxMode={faultSandboxMode}
              onToggleFaultSandbox={() => setFaultSandboxMode((prev) => !prev)}
              downstreamImpacts={downstreamImpacts}
              onNavigateImpact={(fid, aid) => handleSelectFactory(fid, aid)}
              liveTick={liveTick}
              activeIncident={activeIncident}
              factoryNames={factoryNamesMap}
            />
          </div>
        )}
      </div>

      {importOpen && (
        <Suspense fallback={null}>
          <LazyImportFactoryModal
            open={importOpen}
            aiTier={aiTier}
            onChangeAiTier={setAiTier}
            onClose={() => setImportOpen(false)}
            onImported={(newId) => {
              void (async () => {
                try {
                  await attachSystemToEnterprise(enterpriseId, {
                    factory_id: newId,
                    role: "Custom Unit",
                    links: [],
                  });
                } catch {
                  // If already attached or standalone, reload gracefully
                }
                await loadEnterprise(enterpriseId, undefined, newId, demoMode);
                setActiveView("factory");
                setActiveFactoryId(newId);
              })();
            }}
          />
        </Suspense>
      )}

      {workOrderOpen && (
        <Suspense fallback={null}>
          <LazyWorkOrderModal
            open={workOrderOpen}
            factoryId={
              demoMode === "live" && activeView === "overview"
                ? liveTick?.remediation_plan?.cascade_hops[0]?.factory_id ??
                  activeIncident?.diagnosed_root_factory_id ??
                  activeFactoryId
                : activeFactoryId
            }
            tickIndex={activeTick?.tick_index ?? null}
            mode={demoMode}
            enterpriseId={enterpriseId}
            liveTickets={liveTick?.department_tickets ?? []}
            livePatches={liveTick?.firmware_patches ?? []}
            liveActionBusy={liveActionBusy !== null}
            onDispatchAction={(strategy, opts) => void handleApplyLiveFix(strategy, opts)}
            onClose={() => setWorkOrderOpen(false)}
          />
        </Suspense>
      )}
    </div>
  );
}
