import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
import { ImportFactoryModal } from "../ImportFactoryModal";
import { WorkOrderModal } from "../WorkOrderModal";
import { LandingPage } from "../../pages/LandingPage";
import { AboutEvalPage } from "../../pages/AboutEvalPage";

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

  it("renders uncluttered PidCausalSchematic with Moving Analog Indicators, Foil toggle, and Sortable Asset Table", () => {
    const onToggleFoilMode = vi.fn();

    render(
      <PidCausalSchematic
        manifest={testManifest}
        tick={testTick}
        report={testReport}
        selectedAssetId="Inlet_PID_Setpoint"
        onSelectAsset={vi.fn()}
        interventions={{}}
        foilTestActive={false}
        onToggleFoilMode={onToggleFoilMode}
      />
    );

    expect(screen.getByText("Inlet Mixing PID")).toBeInTheDocument();
    expect(screen.getByText("+2 tick")).toBeInTheDocument();
    expect(screen.getByTestId("mai-bar-Inlet_PID_Setpoint")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Compare correlation foil/i }));
    expect(onToggleFoilMode).toHaveBeenCalledWith(true);

    fireEvent.click(screen.getByRole("button", { name: /Asset table/i }));
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByText("Exhaust Temp Gauge")).toBeInTheDocument();
  });

  it("renders smoked-glass ControlDock with Inspect, Dispatch, and Copilot tabs plus footer actions", () => {
    const onSelectAsset = vi.fn();
    const onChangeIntervention = vi.fn();
    const onCommitWhatIf = vi.fn();
    const onApplyJointFix = vi.fn();
    const onSendChat = vi.fn();
    const onTabChange = vi.fn();

    const { rerender } = render(
      <ControlDock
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
        onApplyJointFix={onApplyJointFix}
        onResetAll={vi.fn()}
        onExportWorkOrder={vi.fn()}
        foilTestActive={false}
        analyzing={false}
        onRunAnalyze={vi.fn()}
        chatMessages={[
          {
            id: "1",
            role: "copilot",
            text: "Set Inlet Mixing PID to 50%.",
            response: {
              intent: "APPLY_JOINT_FIX",
              answer: "Set Inlet Mixing PID to 50%.",
              actions: [],
              suppressed_explanation: "",
              safety_override_rejected: false,
              citations: [],
              firewall_verified: true,
              firewall_corrected: false,
              token_usage: {
                provider: "meta_llama_api",
                model: "Llama-3.3-8B-Instruct",
                prompt_tokens: 120,
                completion_tokens: 40,
                total_tokens: 160,
                ttft_ms: 210,
                total_latency_ms: 420,
                tokens_per_sec: 95,
                estimated_cost_usd: 0.0002,
                fallback_used: false,
              },
            },
          },
        ]}
        chatBusy={false}
        onSendChat={onSendChat}
      />
    );

    // Inspect tab: slider + danger alert
    expect(screen.getByText(/exceeds danger_above/i)).toBeInTheDocument();
    const slider = screen.getByRole("slider", { name: /Inlet Mixing PID/i });
    fireEvent.change(slider, { target: { value: "50" } });
    expect(onChangeIntervention).toHaveBeenCalledWith("Inlet_PID_Setpoint", 50);

    // Footer action: Simulate optimal fix
    fireEvent.click(screen.getByRole("button", { name: /Simulate optimal fix/i }));
    expect(onApplyJointFix).toHaveBeenCalledTimes(1);

    // Suppressed trap -> Jump to root cause
    rerender(
      <ControlDock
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
        onApplyJointFix={onApplyJointFix}
        onResetAll={vi.fn()}
        onExportWorkOrder={vi.fn()}
        foilTestActive={true}
        analyzing={false}
        onRunAnalyze={vi.fn()}
        chatMessages={[]}
        chatBusy={false}
        onSendChat={onSendChat}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /Jump to root cause/i }));
    expect(onSelectAsset).toHaveBeenCalledWith("Inlet_PID_Setpoint");

    // Dispatch tab
    rerender(
      <ControlDock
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
        onApplyJointFix={onApplyJointFix}
        onResetAll={vi.fn()}
        onExportWorkOrder={vi.fn()}
        foilTestActive={false}
        analyzing={false}
        onRunAnalyze={vi.fn()}
        chatMessages={[]}
        chatBusy={false}
        onSendChat={onSendChat}
      />
    );
    expect(screen.getByText(/Restore Inlet Mixing PID setpoint/i)).toBeInTheDocument();
    expect(screen.getByText(/multistage_line_sop\.md/i)).toBeInTheDocument();

    // Copilot tab
    rerender(
      <ControlDock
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
        onApplyJointFix={onApplyJointFix}
        onResetAll={vi.fn()}
        onExportWorkOrder={vi.fn()}
        foilTestActive={false}
        analyzing={false}
        onRunAnalyze={vi.fn()}
        chatMessages={[
          {
            id: "1",
            role: "copilot",
            text: "Set Inlet Mixing PID to 50%.",
            response: {
              intent: "APPLY_JOINT_FIX",
              answer: "Set Inlet Mixing PID to 50%.",
              actions: [],
              suppressed_explanation: "",
              safety_override_rejected: false,
              citations: [],
              firewall_verified: true,
              firewall_corrected: false,
              token_usage: {
                provider: "meta_llama_api",
                model: "Llama-3.3-8B-Instruct",
                prompt_tokens: 120,
                completion_tokens: 40,
                total_tokens: 160,
                ttft_ms: 210,
                total_latency_ms: 420,
                tokens_per_sec: 95,
                estimated_cost_usd: 0.0002,
                fallback_used: false,
              },
            },
          },
        ]}
        chatBusy={false}
        onSendChat={onSendChat}
      />
    );
    expect(screen.getByText(/Firewall verified/i)).toBeInTheDocument();
    expect(screen.getByText(/160 tok/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Set Curing Oven Feed Rate to 140/i }));
    expect(onSendChat).toHaveBeenCalledWith("Set Curing Oven Feed Rate to 140 units/hr");
  });

  it("handles stateless CSV preview and P&ID draft import inside ImportFactoryModal", async () => {
    const previewSpy = vi.spyOn(apiClient, "importFactory").mockResolvedValue({
      session_id: "s1",
      preview_only: true,
      factory_id: "plant_a",
      manifest: testManifest,
      total_ticks: 100,
      sop_chunks_indexed: 0,
      assumptions: {
        row_count: 100,
        raw_column_count: 12,
        selected_asset_ids: ["Inlet_PID_Setpoint"],
        dropped_columns: ["Unused_Aux_1"],
        target_source: "causal_tcn",
        target_column_name: "Failure_Risk",
        bounds_inferred_from_percentile: true,
        warnings: ["1 Hz SKAB dynamics assumed."],
      },
    });

    render(<ImportFactoryModal open={true} onClose={vi.fn()} onImported={vi.fn()} />);

    const fileInput = screen.getByLabelText(/Telemetry CSV/i);
    const csvFile = new File(["t,a,b\n1,2,3\n"], "plant.csv", { type: "text/csv" });
    fireEvent.change(fileInput, { target: { files: [csvFile] } });

    fireEvent.click(screen.getByRole("button", { name: /Preview import/i }));
    await waitFor(() => expect(previewSpy).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/Unused_Aux_1/i)).toBeInTheDocument();
    expect(screen.getByText(/causal_tcn/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /P&ID Vision/i }));
    expect(screen.getByLabelText(/P&ID diagram image/i)).toBeInTheDocument();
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

  it("renders LandingPage Hallmark Bento Grid with interactive Counter hero and Correlation vs CausalTwin switcher", () => {
    render(
      <MemoryRouter>
        <LandingPage />
      </MemoryRouter>
    );

    expect(screen.getAllByRole("link", { name: /Open simulator/i })[0]).toHaveAttribute("href", "/app");
    const heroSlider = screen.getByRole("slider", { name: /Try Inlet Mixing PID setpoint/i });
    expect(heroSlider).toBeInTheDocument();
    fireEvent.change(heroSlider, { target: { value: "50" } });
    expect(screen.getByText(/Safe envelope/i)).toBeInTheDocument();
    expect(screen.getAllByText(/5\.01%/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: /Correlation ML/i }));
    expect(screen.getAllByText(/0\.0% causal relief/i).length).toBeGreaterThan(0);
  });

  it("renders AboutEvalPage as an engineer workflow guide with diagnostics collapsed by default", async () => {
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

    expect(screen.getByRole("heading", { name: /How CausalTwin works on your line/i })).toBeInTheDocument();
    expect(screen.getByText(/Import your line/i)).toBeInTheDocument();

    const disclosure = screen.getByText(/System diagnostics & verification ledger/i);
    expect(disclosure).toBeInTheDocument();
    fireEvent.click(disclosure);

    expect((await screen.findAllByText(/82\.98/)).length).toBeGreaterThan(0);
    expect(screen.getAllByText("[Pending M5B run]").length).toBeGreaterThan(0);
  });

  it("renders LiveLeversBar with immediate multi-lever sliders for direct tinkering", async () => {
    const { LiveLeversBar } = await import("../LiveLeversBar");
    const onChangeIntervention = vi.fn();
    const onCommitWhatIf = vi.fn();

    render(
      <LiveLeversBar
        manifest={testManifest}
        tick={testTick}
        report={testReport}
        interventions={{}}
        predictedState={testTick.values}
        onChangeIntervention={onChangeIntervention}
        onCommitWhatIf={onCommitWhatIf}
        onResetIntervention={vi.fn()}
      />
    );

    const slider = screen.getByRole("slider", { name: /Inlet Mixing PID lever/i });
    expect(slider).toBeInTheDocument();
    fireEvent.change(slider, { target: { value: "52" } });
    expect(onChangeIntervention).toHaveBeenCalledWith("Inlet_PID_Setpoint", 52);
  });
});
