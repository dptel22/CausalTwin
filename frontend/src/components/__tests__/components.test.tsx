import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  EvalSummaryResponse,
  FactoryAnalysisReport,
  FactoryManifest,
  TelemetryTick,
} from "../../api/types";
import * as apiClient from "../../api/client";
import { PidCausalSchematic } from "../PidCausalSchematic";
import { ControlDock } from "../ControlDock";
import { FloatingIncidentDrawer } from "../FloatingIncidentDrawer";
import type {
  AutonomousIncidentReport,
  LiveEnterpriseTick,
} from "../../api/types";
import { ImportFactoryModal } from "../ImportFactoryModal";
import { WorkOrderModal } from "../WorkOrderModal";
import { StressTestModal } from "../StressTestModal";
import { TopNav } from "../TopNav";
import { LandingPage } from "../../pages/LandingPage";
import { AboutEvalPage } from "../../pages/AboutEvalPage";
import { ContactPage } from "../../pages/ContactPage";

const testManifest: FactoryManifest = {
  factory_id: "multistage_line",
  factory_name: "3-Stage Coating Line",
  description: "Test cascade",
  target_metric: "failure_risk",
  yield_metric: "Production_Yield",
  sampling_interval_sec: 1.0,
  sop_docs: ["multistage_line_sop.md"],
  is_auto_inferred: false,
  pipes: [
    ["Inlet_PID_Setpoint", "Oven_Core_Temp"],
    ["Oven_Core_Temp", "Exhaust_Temp_Gauge"],
    ["Oven_Core_Temp", "failure_risk"],
  ],
  assets: [
    {
      id: "Inlet_PID_Setpoint",
      label: "Inlet Mixing PID",
      csv_column: "Inlet_PID_Setpoint",
      asset_type: "plc_controller",
      domain_type: "SOFTWARE_PLC_CONTROL",
      stage: "start",
      unit: "%",
      bounds: { min: 20, max: 80, danger_above: 72, danger_below: null },
      nominal_value: 50,
      position_3d: [0, 0, 0],
    },
    {
      id: "Oven_Core_Temp",
      label: "Oven Core Chamber",
      csv_column: "Oven_Core_Temp",
      asset_type: "reactor",
      domain_type: "OBSERVABLE_ONLY",
      stage: "end",
      unit: "C",
      bounds: { min: 150, max: 245, danger_above: 215, danger_below: null },
      nominal_value: 185,
      position_3d: [1, 0, 0],
    },
    {
      id: "Exhaust_Temp_Gauge",
      label: "Exhaust Temp Gauge",
      csv_column: "Exhaust_Temp_Gauge",
      asset_type: "gauge",
      domain_type: "OBSERVABLE_ONLY",
      stage: "end",
      unit: "C",
      bounds: { min: 120, max: 240, danger_above: 195, danger_below: null },
      nominal_value: 140,
      position_3d: [2, 0, 0],
    },
    {
      id: "Production_Yield",
      label: "Line Yield",
      csv_column: "Production_Yield",
      asset_type: "yield_meter",
      domain_type: "OBSERVABLE_ONLY",
      stage: "output",
      unit: "%",
      bounds: { min: 0, max: 100, danger_above: null, danger_below: 85 },
      nominal_value: 96,
      position_3d: [3, 0, 0],
    },
    {
      id: "failure_risk",
      label: "Line Failure Risk",
      csv_column: "failure_risk",
      asset_type: "risk_monitor",
      domain_type: "TARGET_METRIC",
      stage: "output",
      unit: "prob",
      bounds: { min: 0, max: 1, danger_above: 0.2, danger_below: null },
      nominal_value: 0.02,
      position_3d: [4, 0, 0],
    },
  ],
};

const testTick: TelemetryTick = {
  factory_id: "multistage_line",
  tick_index: 350,
  total_ticks: 400,
  timestamp: "2026-12-01T00:05:50Z",
  values: {
    Inlet_PID_Setpoint: 72,
    Oven_Core_Temp: 222,
    Exhaust_Temp_Gauge: 205,
    Production_Yield: 68,
    failure_risk: 0.9653,
  },
  z_scores: {
    Inlet_PID_Setpoint: 4.1,
    Oven_Core_Temp: 5.2,
    Exhaust_Temp_Gauge: 6.4,
    Production_Yield: -4.5,
    failure_risk: 8.0,
  },
  anomalous_assets: ["Inlet_PID_Setpoint", "Oven_Core_Temp", "Exhaust_Temp_Gauge"],
  is_fault_active: true,
  failure_risk: 0.9653,
};

const testReport: FactoryAnalysisReport = {
  factory_id: "multistage_line",
  tick_index: 350,
  factual_failure_risk: 0.9653,
  factual_yield: 68,
  causal_graph: [
    {
      source: "Inlet_PID_Setpoint",
      target: "Oven_Core_Temp",
      weight: 0.85,
      lag: 2,
      p_value: 0.0001,
      status: "VERIFIED_CAUSAL",
      plain_explanation: "PID drift drives core overheating",
    },
    {
      source: "Oven_Core_Temp",
      target: "Exhaust_Temp_Gauge",
      weight: 0.91,
      lag: 1,
      p_value: 0.0001,
      status: "VERIFIED_CAUSAL",
      plain_explanation: "Core heat warms exhaust hood",
    },
    {
      source: "Oven_Core_Temp",
      target: "failure_risk",
      weight: 0.89,
      lag: 1,
      p_value: 0.0001,
      status: "VERIFIED_CAUSAL",
      plain_explanation: "Overheating drives line failure",
    },
  ],
  root_causes: [
    {
      asset_id: "Inlet_PID_Setpoint",
      label: "Inlet Mixing PID",
      domain_type: "SOFTWARE_PLC_CONTROL",
      stage: "start",
      current_value: 72,
      nominal_value: 50,
      z_score: 4.1,
      attribution_share: 0.92,
      predicted_risk_if_fixed_alone: 0.08,
      plain_reason: "PID setpoint drifted above 70%",
    },
  ],
  correlation_foil: {
    top_correlated_asset: "Exhaust_Temp_Gauge",
    top_correlated_label: "Exhaust Temp Gauge",
    pearson_correlation: 0.94,
    treeshap_score: 0.62,
    proposed_delta: -65,
    predicted_risk_after_foil: 0.9653,
    causal_relief_delta: 0.0,
    explanation: "Downstream gauge is a passive symptom with 0% causal relief.",
  },
  dispatch_actions: [
    {
      worker_name: "software_plc_agent",
      action_kind: "SOFTWARE_PATCH",
      asset_id: "Inlet_PID_Setpoint",
      label: "Inlet Mixing PID",
      stage: "start",
      priority: "HIGH",
      recommended_value: 50.0,
      delta_value: -22.0,
      pct_change: -30.5,
      summary: "Restore Inlet Mixing PID setpoint to 50%.",
      plc_payload: { tag: "Inlet_PID_Setpoint", setpoint: 50.0 },
      assignee_role: "PLC Engineer",
      safety_warnings: ["Verify valve interlock before writing PLC register."],
      citations: [
        {
          doc_name: "multistage_line_sop.md",
          section: "Section 2.1",
          page_number: 2,
          score: 0.94,
          excerpt: "Keep Inlet_PID_Setpoint <= 72% during curing.",
        },
      ],
    },
    {
      worker_name: "symptom_guard_agent",
      action_kind: "SUPPRESSED_SYMPTOM",
      asset_id: "Exhaust_Temp_Gauge",
      label: "Exhaust Temp Gauge",
      stage: "end",
      priority: "SUPPRESSED",
      recommended_value: null,
      delta_value: null,
      pct_change: null,
      summary: "Suppress alarm on Exhaust Temp Gauge (0% causal relief).",
      plc_payload: null,
      assignee_role: null,
      safety_warnings: [],
      citations: [],
    },
  ],
  joint_predicted_risk: 0.0501,
  joint_predicted_yield: 95.4,
  joint_risk_reduction: 0.9152,
  scm_snapshot: {
    topo_order: ["Inlet_PID_Setpoint", "Oven_Core_Temp", "Exhaust_Temp_Gauge", "failure_risk"],
    factual_values: {
      Inlet_PID_Setpoint: 72,
      Oven_Core_Temp: 222,
      Exhaust_Temp_Gauge: 205,
      failure_risk: 0.9653,
    },
    mechanisms: {
      Inlet_PID_Setpoint: { gamma: 1.0, is_logit: false, weights: {} },
      Oven_Core_Temp: { gamma: 1.0, is_logit: false, weights: { Inlet_PID_Setpoint: 1.6 } },
      Exhaust_Temp_Gauge: { gamma: 1.0, is_logit: false, weights: { Oven_Core_Temp: 0.8 } },
      failure_risk: { gamma: 1.0, is_logit: true, weights: { Oven_Core_Temp: 0.18 } },
    },
  },
  node_latencies_ms: { diagnose_factory: 42 },
  total_latency_ms: 82.98,
  executive_summary: "PID drift causes core overheating.",
};

describe("Option A UI Components", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders pan/zoom PidCausalSchematic with inline node levers, zoom controls, and table mode", () => {
    const onChangeIntervention = vi.fn();
    const onCommitWhatIf = vi.fn();
    const onResetIntervention = vi.fn();

    const { rerender } = render(
      <PidCausalSchematic
        manifest={testManifest}
        tick={testTick}
        report={testReport}
        selectedAssetId="Inlet_PID_Setpoint"
        onSelectAsset={vi.fn()}
        interventions={{}}
        onChangeIntervention={onChangeIntervention}
        onCommitWhatIf={onCommitWhatIf}
        onResetIntervention={onResetIntervention}
        viewMode="schematic"
      />
    );

    expect(screen.getByText("Inlet Mixing PID")).toBeInTheDocument();
    expect(screen.getByText("+2 step")).toBeInTheDocument();
    expect(screen.getByText("+2")).toBeInTheDocument();
    expect(screen.getByText("Likely cause")).toBeInTheDocument();
    expect(screen.getByText("Downstream alarm")).toBeInTheDocument();

    // Mouse-wheel zoom & Zoom In button
    const canvas = screen.getByLabelText(/Interactive schematic canvas/i);
    fireEvent.wheel(canvas, { deltaY: -100, clientX: 200, clientY: 200 });
    fireEvent.click(screen.getByRole("button", { name: /Zoom in schematic/i }));
    expect(screen.getByText(/1[1-9]\d%/)).toBeInTheDocument();

    // Inline slider + stepper inside controllable node
    const nodeSlider = screen.getByRole("slider", { name: /Inlet Mixing PID setpoint/i });
    fireEvent.change(nodeSlider, { target: { value: "50" } });
    expect(onChangeIntervention).toHaveBeenCalledWith("Inlet_PID_Setpoint", 50);

    fireEvent.click(screen.getByRole("button", { name: /Decrease Inlet Mixing PID/i }));
    expect(onCommitWhatIf).toHaveBeenCalled();

    // Table mode
    rerender(
      <PidCausalSchematic
        manifest={testManifest}
        tick={testTick}
        report={testReport}
        selectedAssetId="Inlet_PID_Setpoint"
        onSelectAsset={vi.fn()}
        interventions={{}}
        onChangeIntervention={onChangeIntervention}
        onCommitWhatIf={onCommitWhatIf}
        onResetIntervention={onResetIntervention}
        viewMode="table"
      />
    );
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByText("Exhaust Temp Gauge")).toBeInTheDocument();
  });

  it("renders glass ControlDock drawer with Details, Actions & SOPs, and Assistant tabs", () => {
    const onSelectAsset = vi.fn();
    const onChangeIntervention = vi.fn();
    const onCommitWhatIf = vi.fn();
    const onResetAll = vi.fn();
    const onSendChat = vi.fn();
    const onTabChange = vi.fn();
    const onCloseDrawer = vi.fn();

    const { rerender } = render(
      <ControlDock
        drawerOpen={true}
        onCloseDrawer={onCloseDrawer}
        activeTab="inspect"
        onTabChange={onTabChange}
        manifest={testManifest}
        tick={testTick}
        report={testReport}
        selectedAssetId="Inlet_PID_Setpoint"
        onSelectAsset={onSelectAsset}
        interventions={{ Inlet_PID_Setpoint: 75 }}
        onChangeIntervention={onChangeIntervention}
        onCommitWhatIf={onCommitWhatIf}
        onResetIntervention={vi.fn()}
        onResetAll={onResetAll}
        onExportWorkOrder={vi.fn()}
        analyzing={false}
        onRunAnalyze={vi.fn()}
        chatMessages={[]}
        chatBusy={false}
        onSendChat={onSendChat}
      />
    );

    expect(screen.getByText(/Safety limit exceeded/i)).toBeInTheDocument();
    const slider = screen.getByRole("slider", { name: /Inlet Mixing PID test setpoint/i });
    fireEvent.change(slider, { target: { value: "50" } });
    expect(onChangeIntervention).toHaveBeenCalledWith("Inlet_PID_Setpoint", 50);

    fireEvent.click(screen.getByRole("button", { name: /Reset levers/i }));
    expect(onResetAll).toHaveBeenCalledTimes(1);

    // Downstream alarm -> Jump to likely cause
    rerender(
      <ControlDock
        drawerOpen={true}
        onCloseDrawer={onCloseDrawer}
        activeTab="inspect"
        onTabChange={onTabChange}
        manifest={testManifest}
        tick={testTick}
        report={testReport}
        selectedAssetId="Exhaust_Temp_Gauge"
        onSelectAsset={onSelectAsset}
        interventions={{}}
        onChangeIntervention={onChangeIntervention}
        onCommitWhatIf={onCommitWhatIf}
        onResetIntervention={vi.fn()}
        onResetAll={onResetAll}
        onExportWorkOrder={vi.fn()}
        analyzing={false}
        onRunAnalyze={vi.fn()}
        chatMessages={[]}
        chatBusy={false}
        onSendChat={onSendChat}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /Jump to likely cause/i }));
    expect(onSelectAsset).toHaveBeenCalledWith("Inlet_PID_Setpoint");

    // Actions & SOPs tab
    rerender(
      <ControlDock
        drawerOpen={true}
        onCloseDrawer={onCloseDrawer}
        activeTab="dispatch"
        onTabChange={onTabChange}
        manifest={testManifest}
        tick={testTick}
        report={testReport}
        selectedAssetId="Inlet_PID_Setpoint"
        onSelectAsset={onSelectAsset}
        interventions={{}}
        onChangeIntervention={onChangeIntervention}
        onCommitWhatIf={onCommitWhatIf}
        onResetIntervention={vi.fn()}
        onResetAll={onResetAll}
        onExportWorkOrder={vi.fn()}
        analyzing={false}
        onRunAnalyze={vi.fn()}
        chatMessages={[]}
        chatBusy={false}
        onSendChat={onSendChat}
      />
    );
    expect(screen.getByText(/Restore Inlet Mixing PID setpoint/i)).toBeInTheDocument();
    expect(screen.getByText(/multistage_line_sop\.md/i)).toBeInTheDocument();
    expect(screen.getByText(/Root Cause Diagnosis/i)).toBeInTheDocument();
    expect(screen.queryByText(/Standard ML \(XGBoost \+ TreeSHAP\)/i)).not.toBeInTheDocument();

    // Assistant tab
    rerender(
      <ControlDock
        drawerOpen={true}
        onCloseDrawer={onCloseDrawer}
        activeTab="copilot"
        onTabChange={onTabChange}
        manifest={testManifest}
        tick={testTick}
        report={testReport}
        selectedAssetId="Inlet_PID_Setpoint"
        onSelectAsset={onSelectAsset}
        interventions={{}}
        onChangeIntervention={onChangeIntervention}
        onCommitWhatIf={onCommitWhatIf}
        onResetIntervention={vi.fn()}
        onResetAll={onResetAll}
        onExportWorkOrder={vi.fn()}
        analyzing={false}
        onRunAnalyze={vi.fn()}
        chatMessages={[
          {
            id: "1",
            role: "copilot",
            text: "Set Inlet Mixing PID to 50%.",
          },
        ]}
        chatBusy={false}
        onSendChat={onSendChat}
      />
    );
    expect(screen.getByText(/Set Inlet Mixing PID to 50%\./i)).toBeInTheDocument();
    // Collapsible Tools drawer reveals engine selector and feed transparency
    fireEvent.click(screen.getByTestId("assistant-tools-toggle"));
    expect(screen.getByText(/Simulated live feed/i)).toBeInTheDocument();
    // Pinned bottom composer sends operator question directly
    fireEvent.change(screen.getByTestId("copilot-chat-input"), {
      target: { value: "What should I do first?" },
    });
    fireEvent.click(screen.getByTestId("copilot-chat-send"));
    expect(onSendChat).toHaveBeenCalledWith("What should I do first?");
  });

  it("handles plug-and-play generalized preview and sample bundle import inside ImportFactoryModal", async () => {
    vi.spyOn(apiClient, "listImportSamples").mockResolvedValue({
      samples: [
        {
          sample_id: "sample_cleanroom_hvac",
          title: "Semiconductor Cleanroom HVAC",
          industry: "Semiconductor",
          description: "Schematic + SOP starter twin",
          has_csv: false,
          has_schematic: true,
          has_sop: true,
          schematic_svg: "<svg />",
        },
      ],
    });
    const previewSpy = vi.spyOn(apiClient, "importGeneralizedFactory").mockResolvedValue({
      session_id: "s1",
      committed: false,
      factory_id: "plant_a",
      draft_manifest: testManifest,
      total_ticks: 200,
      sop_chunks_indexed: 2,
      extracted_pipes: testManifest.pipes,
      column_mapping_confidence: { Inlet_PID_Setpoint: 0.94 },
      vision_model_used: "muse-ember-1.0",
      cache_hit: false,
      fallback_used: false,
      industry_domain: "Semiconductor / Cleanroom",
      telemetry_format: "synthetic_from_schematic",
      synthetic_telemetry_generated: true,
      sop_limits_extracted: [],
      assumptions: {
        row_count: 200,
        raw_column_count: 5,
        selected_asset_ids: ["Inlet_PID_Setpoint"],
        dropped_columns: [],
        target_source: "heuristic_zscore",
        target_column_name: "failure_risk",
        bounds_inferred_from_percentile: true,
        warnings: ["Starter telemetry synthesized from schematic."],
      },
      token_usage: {
        provider: "meta_llama_api",
        model: "muse-ember-1.0",
        prompt_tokens: 180,
        completion_tokens: 95,
        total_tokens: 275,
        ttft_ms: 42,
        total_latency_ms: 190,
        tokens_per_sec: 48,
        estimated_cost_usd: 0.0001,
        fallback_used: false,
      },
    });

    render(<ImportFactoryModal open={true} onClose={vi.fn()} onImported={vi.fn()} />);

    const sampleBtn = await screen.findByTestId("import-sample-sample_cleanroom_hvac");
    fireEvent.click(sampleBtn);
    await waitFor(() => expect(previewSpy).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/Starter simulation generated/i)).toBeInTheDocument();
  });

  it("loads WorkOrderModal JSON and renders LOTO checklist", async () => {
    vi.spyOn(apiClient, "exportWorkOrder").mockResolvedValue({
      work_order_id: "WO-2026-001",
      generated_at_iso: "2026-12-01T10:00:00Z",
      factory_name: "3-Stage Coating Line",
      predicted_risk_before: 0.9653,
      predicted_risk_after: 0.0501,
      cmms_payload: {
        external_system_compat: ["SAP_PM", "IBM_MAXIMO"],
        priority: "HIGH",
        work_orders: [],
        plc_change_requests: [],
      },
      loto_checklist: ["Isolate 480V main breaker before pump inspection."],
      markdown_ticket: "# Work Order WO-2026-001",
    });

    render(
      <WorkOrderModal open={true} factoryId="multistage_line" tickIndex={350} onClose={vi.fn()} />
    );

    expect((await screen.findAllByText(/WO-2026-001/)).length).toBeGreaterThan(0);
    expect(screen.getByText(/Isolate 480V main breaker/i)).toBeInTheDocument();
  });

  it("renders TopNav with 4 clean Rootline links and sole Light/Dark theme toggle alongside Homepage", () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <TopNav />
        <LandingPage />
      </MemoryRouter>
    );

    const primaryNav = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(within(primaryNav).getByRole("link", { name: "Home" })).toHaveAttribute("href", "/");
    expect(within(primaryNav).getByRole("link", { name: "Simulator" })).toHaveAttribute("href", "/app");
    expect(within(primaryNav).getByRole("link", { name: "Benchmarks" })).toHaveAttribute("href", "/validation");
    expect(within(primaryNav).getByRole("link", { name: "Contact" })).toHaveAttribute("href", "/contact");

    expect(screen.getAllByRole("link", { name: /Launch Simulator/i })[0]).toHaveAttribute("href", "/app");

    // Interactive hero loop toggle
    const heroToggle = screen.getByRole("button", { name: /Apply Safe Setpoint/i });
    expect(heroToggle).toBeInTheDocument();
    fireEvent.click(heroToggle);
    expect(screen.getByText(/5\.0% stabilized/i)).toBeInTheDocument();

    // Interactive Beat 2 safe-setpoint preview slider
    const beatSlider = screen.getByRole("slider", { name: /Preview Boiler Feedwater Valve setpoint/i });
    expect(beatSlider).toBeInTheDocument();
    fireEvent.change(beatSlider, { target: { value: "58" } });
    expect(screen.getByText(/5% risk/i)).toBeInTheDocument();
    expect(screen.getByText(/Current: 58%/i)).toBeInTheDocument();

    // Strictly one site-wide theme toggle lives in TopNav (removed from footers)
    const themeBtns = screen.getAllByRole("button", { name: /Switch to light mode/i });
    expect(themeBtns).toHaveLength(1);
    fireEvent.click(themeBtns[0]);
    expect(document.documentElement.dataset.theme).toBe("light");
    fireEvent.click(screen.getByRole("button", { name: /Switch to dark mode/i }));
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("renders AboutEvalPage (Benchmarks) with causal comparison, Validation Lab, raw ledger, and no Technical FAQ", async () => {
    const summary: EvalSummaryResponse = {
      eval_scorecard: {
        records: [
          {
            factory_id: "multistage_line",
            schema_valid: true,
            root_cause_recall: 1.0,
            spurious_trap_suppressed: true,
            foil_causal_relief: 0.0,
            joint_risk_before: 0.9653,
            joint_risk_after: 0.0501,
            safety_bounds_respected: true,
            rag_citation_count: 8,
            scm_snapshot_max_abs_err: 2.5e-7,
            latency_ms: 82.98,
          },
        ],
        schema_pass_rate: 1.0,
        mean_root_cause_recall: 1.0,
        mean_latency_ms: 82.98,
        process_rss_mb: 370.07,
      },
      model_benchmarks: {
        causal_tcn_skab: [
          {
            method: "causal_tcn_onnx",
            pr_auc: null,
            window_f1: null,
            roc_auc: null,
            ece_calibrated: null,
            healthy_far: null,
            inference_ms: null,
            model_size_kb: null,
          },
        ],
        copilot_ablation: [],
        pid_vision: null,
      },
      rag_benchmarks: [],
      session_token_totals: {
        requests: 0,
        prompt_tokens: 0,
        completion_tokens: 0,
        total_tokens: 0,
        estimated_cost_usd: 0,
      },
      measured_at_iso: "2026-12-01T10:00:00Z",
      rag_mode_active: "bm25_tfidf",
    };

    vi.spyOn(apiClient, "getEvalSummary").mockResolvedValue(summary);

    render(
      <MemoryRouter>
        <AboutEvalPage />
      </MemoryRouter>
    );

    const disclosure = await screen.findByText(/Raw engineering telemetry ledger/i);
    await waitFor(() => {
      expect(apiClient.getEvalSummary).toHaveBeenCalledTimes(1);
    });

    expect(
      screen.getByRole("heading", { name: /Rootline benchmarks and safety proof/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: /Why upstream control beats alarm thresholds/i })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Run SOP & Safety Check/i })).toBeInTheDocument();
    // Technical FAQ was moved to ContactPage
    expect(
      screen.queryByText(/How does Rootline connect to existing plant historians, SCADA, or P&ID drawings\?/i)
    ).not.toBeInTheDocument();

    expect(disclosure).toBeInTheDocument();
    fireEvent.click(disclosure);

    expect((await screen.findAllByText(/82\.98/)).length).toBeGreaterThan(0);
    expect(screen.queryByText("[Pending M5B run]")).not.toBeInTheDocument();
  });

  it("validates and submits the Rootline ContactPage form alongside How to Use guide and FAQ", () => {
    render(
      <MemoryRouter>
        <ContactPage />
      </MemoryRouter>
    );

    expect(
      screen.getByRole("heading", { name: /Talk directly with a Rootline engineer/i })
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /How to use Rootline/i })).toBeInTheDocument();
    expect(
      screen.getByText(/How does Rootline connect to existing plant historians, SCADA, or P&ID drawings\?/i)
    ).toBeInTheDocument();

    // Submit empty -> validation errors
    fireEvent.click(screen.getByRole("button", { name: /Submit engineering inquiry/i }));
    expect(screen.getByText(/Enter your full name\./i)).toBeInTheDocument();
    expect(screen.getByText(/Enter a valid work email address\./i)).toBeInTheDocument();

    // Fill valid fields & submit
    fireEvent.change(screen.getByLabelText(/Full name/i), { target: { value: "Jordan Patel" } });
    fireEvent.change(screen.getByLabelText(/Work email/i), { target: { value: "jordan@apexplant.com" } });
    fireEvent.change(screen.getByLabelText(/Company or plant name/i), {
      target: { value: "Apex Chemical Works" },
    });
    fireEvent.change(screen.getByLabelText(/Historian, SCADA, or troubleshooting goals/i), {
      target: { value: "We want to run a read-only historian pilot on our reactor loop." },
    });

    fireEvent.click(screen.getByRole("button", { name: /Submit engineering inquiry/i }));
    expect(screen.getByText(/Request received/i)).toBeInTheDocument();
    expect(screen.getByText(/Jordan Patel/i)).toBeInTheDocument();
    expect(screen.getByText(/Apex Chemical Works/i)).toBeInTheDocument();
  });

  it("displays deadband-filtered live ripple badges on downstream nodes in PidCausalSchematic", () => {
    render(
      <PidCausalSchematic
        manifest={testManifest}
        tick={testTick}
        report={testReport}
        selectedAssetId="Inlet_PID_Setpoint"
        onSelectAsset={vi.fn()}
        interventions={{ Inlet_PID_Setpoint: 50 }}
        onChangeIntervention={vi.fn()}
        onCommitWhatIf={vi.fn()}
        onResetIntervention={vi.fn()}
      />
    );
    expect(screen.getByText(/-22\.0 %/)).toBeInTheDocument();
    expect(screen.getByText(/-35\.2 C/)).toBeInTheDocument();
    expect(screen.getByText(/-28\.2 C/)).toBeInTheDocument();
  });

  it("renders EnterpriseSidebar hierarchy and EnterpriseTopologyCanvas drill-down", async () => {
    const { EnterpriseSidebar } = await import("../EnterpriseSidebar");
    const { EnterpriseTopologyCanvas } = await import("../EnterpriseTopologyCanvas");
    const onSelectFactory = vi.fn();
    const onDrillDown = vi.fn();

    const ent = {
      enterprise_id: "apex_industrial_corp",
      enterprise_name: "Apex Industrial Corp",
      industry: "Manufacturing",
      description: "",
      factory_ids: ["multistage_line"],
      factory_roles: { multistage_line: "Assembly & Packaging" },
      tick_offsets: {},
      topo_order: ["multistage_line"],
      inter_system_links: [],
    };
    const summaries = {
      multistage_line: {
        factory_id: "multistage_line",
        factory_name: "3-Stage Coating Line",
        role: "Assembly & Packaging",
        description: "",
        asset_count: 5,
        target_metric: "failure_risk",
        is_custom: false,
      },
    };

    render(
      <>
        <EnterpriseSidebar
          enterprise={ent}
          factorySummaries={summaries}
          activeView="overview"
          activeFactoryId="multistage_line"
          overallRisk={0.96}
          factoryRisks={{ multistage_line: 0.96 }}
          baselineFactoryRisks={{ multistage_line: 0.96 }}
          hasInterventions={false}
          primaryRootFactoryId="multistage_line"
          collapsed={false}
          onToggleCollapse={vi.fn()}
          onSelectOverview={vi.fn()}
          onSelectFactory={onSelectFactory}
          onOpenImport={vi.fn()}
        />
        <EnterpriseTopologyCanvas
          enterprise={ent}
          manifests={{ multistage_line: testManifest }}
          factorySummaries={summaries}
          enterpriseTick={null}
          enterpriseReport={null}
          predictedStates={{}}
          predictedRisks={{ multistage_line: 0.96 }}
          linkDeltas={{}}
          hasInterventions={false}
          onDrillDownFactory={onDrillDown}
        />
      </>
    );

    expect(screen.getByText(/Apex Industrial Corp/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Open P&ID/i }));
    expect(onDrillDown).toHaveBeenCalledWith("multistage_line");
  });
});

describe("Human-First Control Room Components (v5.0)", () => {
  it("keeps FloatingIncidentDrawer hidden when nominal, shows plain-English fault controls during an active fault, and supports Dismiss on confirmation", () => {
    const onApplyFix = vi.fn();
    const onJumpToNode = vi.fn();
    const onOpenWorkOrders = vi.fn();
    const onOpenAssistant = vi.fn();
    const onDismissFeedback = vi.fn();

    // Nominal state -> completely silent (renders nothing)
    const { container, rerender } = render(
      <FloatingIncidentDrawer
        liveTick={null}
        liveIncident={null}
        enterprise={null}
        factoryManifests={{}}
        liveActionBusy={false}
        liveActionFeedback={null}
        onApplyFix={onApplyFix}
        onJumpToNode={onJumpToNode}
        onOpenWorkOrders={onOpenWorkOrders}
        onOpenAssistant={onOpenAssistant}
        onDismissFeedback={onDismissFeedback}
      />
    );
    expect(container.firstChild).toBeNull();

    const incident: AutonomousIncidentReport = {
      incident_id: "INC-LIVE01",
      status: "DIAGNOSED",
      detected_at_tick: 12,
      detection_latency_ticks: 2,
      triggered_by: "causal_tcn_onnx",
      diagnosed_root_factory_id: "apex_utilities",
      diagnosed_root_asset_id: "cooling_water_flow",
      diagnosed_root_label: "Cooling Water Flow",
      chaos_ground_truth_hit: true,
      chaos_expected_factory_id: "apex_utilities",
      chaos_expected_asset_ids: ["cooling_water_flow"],
      baseline_risk: 0.78,
      overall_risk: 0.78,
      foil_asset_label: "Outlet Pressure",
      foil_relief_pct: 2.0,
      causal_relief_pct: 84.5,
      summary: "Cooling water drop detected upstream.",
      citations: [],
      timestamp: "2026-12-02T12:00:00Z",
      cbf_certified: true,
    };

    const liveTick: LiveEnterpriseTick = {
      enterprise_id: "apex_industrial_corp",
      live_tick: 12,
      overall_risk: 0.78,
      agent_state: "ACTION_READY",
      tcn_scores: { apex_utilities: 0.89 },
      systems: {},
      chaos_state: {
        active: true,
        scenario_name: "Utilities Cooling Drop",
        injected_factory_id: "apex_utilities",
        injected_asset_ids: ["cooling_water_flow"],
        injected_at_tick: 10,
        revealed: true,
      },
      latest_incident: incident,
      incident_log: [incident],
    };

    rerender(
      <FloatingIncidentDrawer
        liveTick={liveTick}
        liveIncident={incident}
        enterprise={null}
        factoryManifests={{}}
        liveActionBusy={false}
        liveActionFeedback="Stabilizing upstream cooling flow."
        onApplyFix={onApplyFix}
        onJumpToNode={onJumpToNode}
        onOpenWorkOrders={onOpenWorkOrders}
        onOpenAssistant={onOpenAssistant}
        onDismissFeedback={onDismissFeedback}
      />
    );

    expect(screen.getByText("Active Cascade")).toBeInTheDocument();
    expect(screen.getByText(/Cooling Water Flow/i)).toBeInTheDocument();
    expect(screen.queryByText("INC-LIVE01")).not.toBeInTheDocument();
    expect(screen.queryByText(/Chaos Ground Truth/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Inspect Unit/i }));
    expect(onJumpToNode).toHaveBeenCalledWith("apex_utilities", "cooling_water_flow");

    fireEvent.click(screen.getByRole("button", { name: /Ask Assistant/i }));
    expect(onOpenAssistant).toHaveBeenCalled();

    // Nominal with confirmation feedback -> Dismiss button clears the toast
    rerender(
      <FloatingIncidentDrawer
        liveTick={{
          ...liveTick,
          overall_risk: 0.08,
          chaos_state: { ...liveTick.chaos_state, active: false },
        }}
        liveIncident={null}
        enterprise={null}
        factoryManifests={{}}
        liveActionBusy={false}
        liveActionFeedback="All plant units returned to normal."
        onApplyFix={onApplyFix}
        onJumpToNode={onJumpToNode}
        onOpenWorkOrders={onOpenWorkOrders}
        onOpenAssistant={onOpenAssistant}
        onDismissFeedback={onDismissFeedback}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /Dismiss/i }));
    expect(onDismissFeedback).toHaveBeenCalled();
  });

  it("renders ControlDock Assistant with plain-English safety verification badges and SOP citations (no benchmark tools)", () => {
    const manifest: FactoryManifest = {
      factory_id: "apex_utilities",
      factory_name: "Utilities & Chiller Plant",
      description: "Utilities",
      target_metric: "failure_risk",
      yield_metric: null,
      sampling_interval_sec: 1,
      sop_docs: ["utilities_sop.md"],
      is_auto_inferred: false,
      assets: [
        {
          id: "cooling_water_flow",
          label: "Cooling Water Flow",
          asset_type: "valve",
          domain_type: "SOFTWARE_PLC_CONTROL",
          stage: "Utilities",
          unit: "L/s",
          csv_column: "cooling_water_flow",
          nominal_value: 20,
          bounds: { min: 5, max: 40, danger_below: 8, danger_above: null },
          position_3d: [0, 0, 0],
        },
        {
          id: "failure_risk",
          label: "Failure Risk",
          asset_type: "metric",
          domain_type: "TARGET_METRIC",
          stage: "Utilities",
          unit: "prob",
          csv_column: "failure_risk",
          nominal_value: 0.05,
          bounds: { min: 0, max: 1, danger_below: null, danger_above: 0.7 },
          position_3d: [1, 0, 0],
        },
      ],
      pipes: [],
    };

    const report: FactoryAnalysisReport = {
      factory_id: "apex_utilities",
      tick_index: 12,
      factual_failure_risk: 0.72,
      factual_yield: null,
      root_causes: [],
      causal_graph: [],
      correlation_foil: {
        top_correlated_asset: "cooling_water_flow",
        top_correlated_label: "Cooling Water Flow",
        pearson_correlation: 0.8,
        treeshap_score: 0.8,
        proposed_delta: 0.0,
        predicted_risk_after_foil: 0.7,
        causal_relief_delta: 0.02,
        explanation: "Correlation trap",
      },
      dispatch_actions: [],
      joint_predicted_risk: 0.08,
      joint_predicted_yield: null,
      joint_risk_reduction: 0.64,
      scm_snapshot: {
        topo_order: ["cooling_water_flow", "failure_risk"],
        factual_values: { cooling_water_flow: 12, failure_risk: 0.72 },
        mechanisms: {},
      },
      node_latencies_ms: {},
      total_latency_ms: 12,
      executive_summary: "Upstream cooling valve drift.",
    };

    render(
      <ControlDock
        drawerOpen={true}
        activeTab="copilot"
        onTabChange={vi.fn()}
        manifest={manifest}
        tick={null}
        report={report}
        selectedAssetId="cooling_water_flow"
        onSelectAsset={vi.fn()}
        interventions={{}}
        onChangeIntervention={vi.fn()}
        onCommitWhatIf={vi.fn()}
        onResetIntervention={vi.fn()}
        onResetAll={vi.fn()}
        onExportWorkOrder={vi.fn()}
        analyzing={false}
        onRunAnalyze={vi.fn()}
        chatMessages={[
          {
            id: "cop-1",
            role: "copilot",
            text: "SOP p.2 recommends restoring flow.",
            response: {
              intent: "INSPECT_SOP",
              answer: "SOP p.2 recommends restoring flow.",
              actions: [],
              suppressed_explanation: "",
              safety_override_rejected: false,
              firewall_verified: true,
              firewall_corrected: false,
              citations: [
                {
                  doc_name: "utilities_sop.md",
                  section: "Cooling",
                  page_number: 2,
                  score: 0.91,
                  excerpt: "Restore cooling water flow before load.",
                },
              ],
              token_usage: {
                provider: "deterministic_fallback",
                model: "slsqp",
                prompt_tokens: 0,
                completion_tokens: 0,
                total_tokens: 0,
                ttft_ms: 0,
                total_latency_ms: 4,
                tokens_per_sec: 0,
                estimated_cost_usd: 0,
                fallback_used: true,
              },
            },
          },
          {
            id: "cop-2",
            role: "copilot",
            text: "Refused unsafe override.",
            response: {
              intent: "SAFETY_REFUSAL",
              answer: "Refused unsafe override.",
              actions: [],
              suppressed_explanation: "",
              safety_override_rejected: true,
              firewall_verified: true,
              firewall_corrected: false,
              citations: [],
              token_usage: {
                provider: "deterministic_fallback",
                model: "slsqp",
                prompt_tokens: 0,
                completion_tokens: 0,
                total_tokens: 0,
                ttft_ms: 0,
                total_latency_ms: 2,
                tokens_per_sec: 0,
                estimated_cost_usd: 0,
                fallback_used: true,
              },
            },
          },
        ]}
        chatBusy={false}
        onSendChat={vi.fn()}
      />
    );

    expect(screen.getByText(/How I checked this/i)).toBeInTheDocument();
    expect(screen.getByText("Blocked: request exceeds safe operating or lockout limits.")).toBeInTheDocument();
    expect(screen.getByText("Utilities SOP p.2")).toBeInTheDocument();
    expect(screen.queryByText("utilities_sop.md p.2")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Run Live RAG & Safety Test/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/Deterministic fallback/i)).not.toBeInTheDocument();
  });

  it("renders LOTO maintenance banner, nested sidebar Simulation Tools, and StressTestModal", async () => {
    const { EnterpriseSidebar } = await import("../EnterpriseSidebar");
    const onApproveLoto = vi.fn();
    const onChangeAutonomyMode = vi.fn();
    const onToggleStochastic = vi.fn();
    const onInjectRandomChaos = vi.fn();

    const incident: AutonomousIncidentReport = {
      incident_id: "INC-401",
      status: "AWAITING_LOTO",
      detected_at_tick: 12,
      detection_latency_ticks: 2,
      triggered_by: "causal_tcn_onnx",
      diagnosed_root_factory_id: "apex_robotics",
      diagnosed_root_asset_id: "Joint3_Servo_Drive",
      diagnosed_root_label: "Joint-3 Servo Drive",
      chaos_ground_truth_hit: true,
      chaos_expected_factory_id: "apex_robotics",
      chaos_expected_asset_ids: ["Joint3_Servo_Drive"],
      baseline_risk: 0.92,
      overall_risk: 0.92,
      foil_asset_label: "Cycle Vibration Gauge",
      foil_relief_pct: 4.5,
      causal_relief_pct: 84.2,
      summary: "Joint-3 thermal drift localized.",
      citations: [],
      timestamp: "2026-12-03T00:00:00Z",
      cbf_certified: true,
      min_cbf_margin: 0.42,
    };

    const tick: LiveEnterpriseTick = {
      enterprise_id: "apex_industrial_corp",
      live_tick: 14,
      overall_risk: 0.92,
      agent_state: "AWAITING_LOTO",
      tcn_scores: { apex_robotics: 0.94 },
      systems: {},
      chaos_state: {
        active: true,
        scenario_name: "Robotics Joint-3 Overload",
        injected_factory_id: "apex_robotics",
        injected_asset_ids: ["Joint3_Servo_Drive"],
        injected_at_tick: 10,
        revealed: false,
      },
      latest_incident: incident,
      incident_log: [incident],
      autonomy_mode: "autopilot",
      spontaneous_shocks: true,
      awaiting_loto_assets: { apex_robotics: ["Joint3_Servo_Drive"] },
    };

    const ent = {
      enterprise_id: "apex_industrial_corp",
      enterprise_name: "Apex Industrial Corp",
      industry: "Manufacturing",
      description: "",
      factory_ids: ["apex_robotics"],
      factory_roles: { apex_robotics: "6-Axis Robotics Cell" },
      tick_offsets: {},
      topo_order: ["apex_robotics"],
      inter_system_links: [],
    };
    const summaries = {
      apex_robotics: {
        factory_id: "apex_robotics",
        factory_name: "6-Axis Precision Robotics Cell",
        role: "6-Axis Robotics Cell",
        description: "",
        asset_count: 5,
        target_metric: "failure_risk",
        is_custom: false,
      },
    };

    const tickWithDeptTicket: LiveEnterpriseTick = {
      ...tick,
      department_tickets: [
        {
          ticket_id: "LOTO-ROBO-101",
          incident_id: incident.incident_id,
          factory_id: "apex_robotics",
          factory_name: "6-Axis Robotics Cell",
          asset_id: "Joint3_Servo_Drive",
          asset_label: "Joint-3 Servo Drive",
          department: "Robotics Reliability",
          assignee_name: "A. Chen",
          status: "ROUTED_TO_DEPT",
          parts_required: ["Servo brake module"],
          loto_steps: ["Lock out 480V bus"],
          safety_warnings: [],
          citations: [],
          signed_by: null,
          updated_at_iso: "2026-12-03T00:00:00Z",
        },
      ],
    };

    render(
      <>
        <FloatingIncidentDrawer
          liveTick={tickWithDeptTicket}
          liveIncident={incident}
          enterprise={ent}
          factoryManifests={{}}
          liveActionBusy={false}
          liveActionFeedback={null}
          onApplyFix={onApproveLoto}
          onJumpToNode={vi.fn()}
          onOpenWorkOrders={vi.fn()}
          onOpenAssistant={vi.fn()}
        />
        <EnterpriseSidebar
          enterprise={ent}
          factorySummaries={summaries}
          activeView="overview"
          activeFactoryId="apex_robotics"
          overallRisk={0.92}
          factoryRisks={{ apex_robotics: 0.92 }}
          baselineFactoryRisks={{ apex_robotics: 0.92 }}
          hasInterventions={false}
          primaryRootFactoryId="apex_robotics"
          collapsed={false}
          onToggleCollapse={vi.fn()}
          onSelectOverview={vi.fn()}
          onSelectFactory={vi.fn()}
          onOpenImport={vi.fn()}
          demoMode="live"
          onChangeDemoMode={vi.fn()}
          liveMonitorRunning={true}
          liveTickNumber={14}
          onToggleLiveMonitor={vi.fn()}
          autonomyMode="autopilot"
          spontaneousShocks={true}
          onChangeAutonomyMode={onChangeAutonomyMode}
          onToggleStochastic={onToggleStochastic}
          onInjectRandomChaos={onInjectRandomChaos}
          onApplyCausalFix={vi.fn()}
          onResetHealthy={vi.fn()}
        />
      </>
    );

    expect(screen.getByText(/Robotics Reliability/i)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("drawer-sign-loto-LOTO-ROBO-101"));
    expect(onApproveLoto).toHaveBeenCalledWith("sign_dept_loto", {
      factoryId: "apex_robotics",
      assetId: "Joint3_Servo_Drive",
      ticketId: "LOTO-ROBO-101",
    });

    // Simulation Tools live in left sidebar (collapsed by default)
    fireEvent.click(screen.getByTestId("sidebar-sim-toggle"));
    fireEvent.click(screen.getByRole("button", { name: "Supervised" }));
    expect(onChangeAutonomyMode).toHaveBeenCalledWith("supervised");
    fireEvent.click(screen.getByRole("button", { name: "Shocks: On" }));
    expect(onToggleStochastic).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Inject Fault" }));
    expect(onInjectRandomChaos).toHaveBeenCalled();

    vi.spyOn(apiClient, "runEnterpriseStressTest").mockResolvedValue({
      enterprise_id: "apex_industrial_corp",
      n_trials: 3,
      horizon_ticks: 12,
      seed: 42,
      causal_mean_risk_reduction_pct: 78.4,
      foil_mean_risk_reduction_pct: 12.1,
      placebo_mean_risk_reduction_pct: 0.4,
      cbf_certification_rate_pct: 100,
      root_recall_pct: 100,
      elapsed_ms: 42,
      trials: [
        {
          trial_index: 0,
          fault_factories: ["apex_robotics"],
          fault_mechanism: "thermal_drift",
          baseline_peak_risk: 0.91,
          causal_cbf_risk: 0.14,
          foil_risk: 0.81,
          placebo_risk: 0.9,
          cbf_certified: true,
          root_recall_hit: true,
        },
      ],
    });

    // JSDOM <dialog>.showModal shim
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function showModal() {
        this.setAttribute("open", "");
      };
    }
    if (!HTMLDialogElement.prototype.close) {
      HTMLDialogElement.prototype.close = function close() {
        this.removeAttribute("open");
      };
    }

    render(<StressTestModal open={true} enterpriseId="apex_industrial_corp" onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Run Stress Test" }));
    await waitFor(() => {
      expect(screen.getByText(/Completed 3 trials in 42 ms/i)).toBeInTheDocument();
    });
    expect(screen.getByText("78.4%")).toBeInTheDocument();
    expect(screen.getByText(/thermal_drift/i)).toBeInTheDocument();
  });
});
