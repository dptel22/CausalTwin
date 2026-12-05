export type DomainActionType =
  | "SOFTWARE_PLC_CONTROL"
  | "HARDWARE_MAINTENANCE"
  | "PROCESS_OPTIMIZATION"
  | "OBSERVABLE_ONLY"
  | "SYMPTOM_TRAP"
  | "TARGET_METRIC";

export type EdgeStatus = "VERIFIED_CAUSAL" | "AMBIGUOUS_MEC" | "PRUNED_SPURIOUS";

export type DispatchActionKind =
  | "SOFTWARE_PATCH"
  | "HARDWARE_WORK_ORDER"
  | "PROCESS_ADJUSTMENT"
  | "SUPPRESSED_SYMPTOM";

export interface AssetBounds {
  min: number;
  max: number;
  danger_above: number | null;
  danger_below: number | null;
}

export interface AssetSpec {
  id: string;
  label: string;
  csv_column: string;
  asset_type: string;
  domain_type: DomainActionType;
  stage: string;
  unit: string;
  bounds: AssetBounds;
  nominal_value: number;
  position_3d: [number, number, number];
}

export interface FactoryManifest {
  factory_id: string;
  factory_name: string;
  description: string;
  target_metric: string;
  yield_metric: string | null;
  sampling_interval_sec: number;
  assets: AssetSpec[];
  pipes: [string, string][];
  sop_docs: string[];
  is_auto_inferred: boolean;
}

export interface HealthResponse {
  status: string;
  version: string;
  process_rss_mb: number;
  active_sessions: number;
  bundled_factories: string[];
}

export interface FactoryListItem {
  factory_id: string;
  factory_name: string;
  description: string;
  asset_count: number;
  target_metric: string;
  is_custom?: boolean;
}

export interface FactoryListResponse {
  session_id: string;
  factories: FactoryListItem[];
}

export interface FactoryTemplateResponse {
  manifest_template: FactoryManifest;
  sample_csv: string;
  instructions?: string;
}

export interface TelemetryTick {
  factory_id: string;
  tick_index: number;
  total_ticks: number;
  timestamp: string;
  values: Record<string, number>;
  z_scores: Record<string, number>;
  anomalous_assets: string[];
  is_fault_active: boolean;
  failure_risk: number;
  recent_values?: Record<string, number[]>;
}

export interface AnalyzeRequest {
  factory_id: string;
  tick_index?: number | null;
  window_size?: number;
}

export interface WhatIfRequest {
  factory_id: string;
  tick_index?: number | null;
  window_size?: number;
  interventions: Record<string, number>;
}

export interface CausalEdge {
  source: string;
  target: string;
  weight: number;
  lag: number;
  p_value: number;
  status: EdgeStatus;
  plain_explanation: string;
}

export interface RootCauseItem {
  asset_id: string;
  label: string;
  domain_type: DomainActionType;
  stage: string;
  current_value: number;
  nominal_value: number;
  z_score: number;
  attribution_share: number;
  predicted_risk_if_fixed_alone: number;
  plain_reason: string;
}

export interface RagCitation {
  doc_name: string;
  section: string;
  page_number: number;
  score: number;
  excerpt: string;
}

export interface AgentDispatchAction {
  worker_name: string;
  action_kind: DispatchActionKind;
  asset_id: string;
  label: string;
  stage: string;
  priority: string;
  recommended_value: number | null;
  delta_value: number | null;
  pct_change: number | null;
  summary: string;
  plc_payload: Record<string, unknown> | null;
  assignee_role: string | null;
  safety_warnings: string[];
  citations: RagCitation[];
  cbf_certified?: boolean;
  min_cbf_margin?: number | null;
}

export interface CbfMarginItem {
  asset_id: string;
  h_now: number;
  m_dyn: number;
  headroom_pct: number;
  slew_max: number;
  certified: boolean;
}

export interface CorrelationFoilReport {
  top_correlated_asset: string;
  top_correlated_label: string;
  pearson_correlation: number;
  treeshap_score: number;
  proposed_delta: number;
  predicted_risk_after_foil: number;
  causal_relief_delta: number;
  explanation: string;
}

export interface CounterfactualResult {
  interventions: Record<string, number>;
  baseline_risk: number;
  predicted_risk: number;
  risk_reduction: number;
  baseline_yield: number | null;
  predicted_yield: number | null;
  predicted_state: Record<string, number>;
  safety_violations: string[];
  cbf_certified?: boolean;
  min_cbf_margin?: number | null;
  cbf_warnings?: string[];
  cbf_margins?: Record<string, CbfMarginItem>;
}

export interface ScmMechanismSpec {
  gamma: number;
  is_logit: boolean;
  weights: Record<string, number>;
}

export interface ScmSnapshot {
  topo_order: string[];
  factual_values: Record<string, number>;
  mechanisms: Record<string, ScmMechanismSpec>;
}

export interface FactoryAnalysisReport {
  factory_id: string;
  tick_index: number;
  factual_failure_risk: number;
  factual_yield: number | null;
  causal_graph: CausalEdge[];
  root_causes: RootCauseItem[];
  correlation_foil: CorrelationFoilReport;
  dispatch_actions: AgentDispatchAction[];
  joint_predicted_risk: number;
  joint_predicted_yield: number | null;
  joint_risk_reduction: number;
  scm_snapshot: ScmSnapshot;
  node_latencies_ms: Record<string, number>;
  total_latency_ms: number;
  executive_summary: string;
  cbf_certified?: boolean;
  min_cbf_margin?: number | null;
  cbf_warnings?: string[];
  cbf_margins?: Record<string, CbfMarginItem>;
  symbolic_plc_proof?: SymbolicPlcVerificationProof;
  spoof_audit?: ByzantineSpoofAuditReport;
  pareto_frontier?: ParetoRecourseOption[];
  conformal_forecast_12tick?: ConformalForecastPoint[];
  episodic_case_match?: EpisodicCaseMatch | null;
  war_room_debate?: WarRoomAgentTurn[];
  fft_harmonics?: FftHarmonicBin[];
}

export interface TokenUsageRecord {
  provider: "meta_llama_api" | "local_qlora_gguf" | "deterministic_fallback";
  model: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  ttft_ms: number;
  total_latency_ms: number;
  tokens_per_sec: number;
  estimated_cost_usd: number;
  fallback_used: boolean;
}

export interface ImportAssumptionsReport {
  row_count: number;
  raw_column_count: number;
  selected_asset_ids: string[];
  dropped_columns: string[];
  target_source: "real_column" | "causal_tcn" | "heuristic_zscore";
  target_column_name: string;
  bounds_inferred_from_percentile: boolean;
  warnings: string[];
}

export interface ImportFactoryResponse {
  session_id: string;
  factory_id: string;
  manifest: FactoryManifest;
  total_ticks: number;
  sop_chunks_indexed: number;
  assumptions?: ImportAssumptionsReport;
  preview_only?: boolean;
}

export interface ImportPreviewResponse {
  session_id: string;
  preview_only: true;
  factory_id: string;
  manifest: FactoryManifest;
  total_ticks: number;
  sop_chunks_indexed: number;
  assumptions: ImportAssumptionsReport;
}

export interface DeleteFactoryResponse {
  session_id: string;
  deleted: boolean;
  factory_id: string;
}

export interface SopUploadResponse {
  session_id: string;
  factory_id: string;
  filename: string;
  chunks_indexed: number;
}

export interface PidImportResponse {
  session_id: string;
  committed: boolean;
  factory_id: string;
  draft_manifest: FactoryManifest;
  total_ticks: number;
  sop_chunks_indexed: number;
  extracted_pipes: [string, string][];
  column_mapping_confidence: Record<string, number>;
  vision_model_used: string;
  cache_hit: boolean;
  fallback_used: boolean;
  token_usage: TokenUsageRecord | null;
  assumptions: ImportAssumptionsReport;
}

export type AiDeploymentTier = "meta_cloud" | "onsite_edge" | "deterministic";

export type FaultScenarioPreset =
  | "compound_hw_fw"
  | "dual_root_cascade"
  | "hardware_loto"
  | "plc_drift"
  | "random";

export type DepartmentName =
  | "Mechanical Maintenance"
  | "Electrical & Controls"
  | "Process Safety"
  | "Robotics Reliability";

export type DepartmentTicketStatus =
  | "DRAFT"
  | "ROUTED_TO_DEPT"
  | "LOTO_SIGNED"
  | "ENGINEER_DISPATCHED"
  | "PART_REPLACED_VERIFIED";

export interface FirmwarePatchSpec {
  patch_id: string;
  controller_id: string;
  factory_id: string;
  factory_name: string;
  asset_id: string;
  asset_label: string;
  current_version: string;
  target_version: string;
  language: "IEC_61131_3_ST";
  summary: string;
  diff_lines: string[];
  sha256: string;
  safety_verified: boolean;
  status: "PENDING" | "VERIFYING" | "FLASHING" | "ACTIVE";
  applied_at_iso?: string | null;
}

export interface DepartmentWorkOrderTicket {
  ticket_id: string;
  incident_id: string;
  factory_id: string;
  factory_name: string;
  asset_id: string;
  asset_label: string;
  department: DepartmentName;
  assignee_name: string;
  status: DepartmentTicketStatus;
  parts_required: string[];
  loto_steps: string[];
  safety_warnings: string[];
  citations: RagCitation[];
  signed_by: string | null;
  updated_at_iso: string;
}

export interface CascadeTraceHop {
  step: number;
  factory_id: string;
  factory_name: string;
  asset_id: string;
  asset_label: string;
  role: "ROOT_CAUSE" | "TIE_LINE_IMPACT" | "DOWNSTREAM_SYMPTOM";
  risk: number;
  lag_ticks: number;
  link_label: string | null;
}

export interface NonlinearRemediationPlan {
  incident_id: string;
  scenario_preset: FaultScenarioPreset;
  scenario_title: string;
  is_compound: boolean;
  requires_plc_ramp: boolean;
  requires_firmware_patch: boolean;
  requires_hardware_loto: boolean;
  plc_ramp_status: "NOT_REQUIRED" | "PENDING" | "RAMPING" | "CONTAINED" | "COMPLETED";
  plc_ramp_progress: number;
  plc_ramp_steps_total: number;
  plc_ramp_steps_done: number;
  firmware_status: "NOT_REQUIRED" | "PENDING" | "ACTIVE";
  hardware_status: "NOT_REQUIRED" | "PENDING_DISPATCH" | "AWAITING_LOTO" | "IN_REPAIR" | "VERIFIED";
  cascade_hops: CascadeTraceHop[];
  residual_hazard_note: string | null;
  partial_containment_active: boolean;
  fully_resolved: boolean;
}

export interface ToolExecutionTrace {
  tool_name: string;
  status: "VERIFIED" | "BLOCKED" | "FALLBACK";
  latency_ms: number;
  summary: string;
}

export interface InlineAssistantAction {
  id: string;
  label: string;
  action_type:
    | "plc_ramp"
    | "stage_firmware"
    | "dispatch_dept_loto"
    | "sign_dept_loto"
    | "complete_hw_repair"
    | "test_foil"
    | "focus_asset"
    | "open_work_orders"
    | "simulate_upgrade"
    | "import_upgraded_unit";
  factory_id?: string | null;
  asset_id?: string | null;
  ticket_id?: string | null;
  variant?: "primary" | "secondary" | "danger";
}

export interface SchematicUpgradeNode {
  id: string;
  label: string;
  stage: string;
  is_new?: boolean;
  domain_type?: string;
}

export interface SchematicUpgradeRecommendation {
  category: "HARDWARE" | "FIRMWARE" | "INSTRUMENTATION";
  title: string;
  department: DepartmentName;
  impact_summary: string;
  detail: string;
  code_diff?: string[];
}

export interface SchematicUpgradePlan {
  plan_id: string;
  factory_id: string;
  factory_name: string;
  schematic_name: string;
  detected_nodes: string[];
  detected_pipes: [string, string][];
  bottlenecks: string[];
  recommendations: SchematicUpgradeRecommendation[];
  estimated_risk_reduction_pct: number;
  before_nodes: SchematicUpgradeNode[];
  after_nodes: SchematicUpgradeNode[];
  before_edges: [string, string][];
  after_edges: [string, string][];
  added_edges: [string, string][];
  model_used: string;
  provider: "meta_llama_api" | "local_qlora_gguf" | "deterministic_fallback";
  cache_hit: boolean;
  citations: RagCitation[];
}

export interface GeneralizedImportSampleInfo {
  sample_id: string;
  title: string;
  industry: string;
  description: string;
  has_csv: boolean;
  has_schematic: boolean;
  has_sop: boolean;
  schematic_svg: string;
}

export interface SopExtractedLimit {
  asset_id: string;
  label: string;
  danger_above: number | null;
  danger_below: number | null;
  unit: string;
  citation: string;
}

export interface GeneralizedImportResponse extends PidImportResponse {
  industry_domain: string;
  telemetry_format: "csv" | "tsv" | "json" | "ndjson" | "synthetic_from_schematic";
  synthetic_telemetry_generated: boolean;
  sop_limits_extracted: SopExtractedLimit[];
  schematic_preview_svg?: string | null;
}

export interface CopilotConversationTurn {
  role: "user" | "assistant";
  content: string;
}

export interface CopilotChatRequest {
  factory_id: string;
  tick_index?: number | null;
  window_size?: number;
  message: string;
  model_preference?: "auto" | "cloud_meta" | "local_gguf" | "deterministic";
  ai_tier?: AiDeploymentTier;
  mode?: "historical" | "live";
  enterprise_id?: string | null;
  conversation_history?: CopilotConversationTurn[];
  selected_asset_id?: string | null;
  active_interventions?: Record<string, number> | null;
}

export interface CopilotChatResponse {
  intent:
    | "APPLY_JOINT_FIX"
    | "EXPLAIN_TRAP"
    | "SAFETY_REFUSAL"
    | "INSPECT_SOP"
    | "SCHEMATIC_UPGRADE"
    | "PROACTIVE_BRIEFING"
    | "GENERAL_QA";
  answer: string;
  actions: AgentDispatchAction[];
  suppressed_explanation: string;
  safety_override_rejected: boolean;
  citations: RagCitation[];
  firewall_verified: boolean;
  firewall_corrected: boolean;
  token_usage: TokenUsageRecord;
  tool_traces?: ToolExecutionTrace[];
  inline_actions?: InlineAssistantAction[];
  upgrade_plan?: SchematicUpgradePlan | null;
  ai_tier_active?: AiDeploymentTier;
  proactive?: boolean;
}

export interface WorkOrderExportRequest {
  factory_id: string;
  tick_index?: number | null;
  window_size?: number;
  format?: "json" | "markdown";
  mode?: "historical" | "live";
  enterprise_id?: string | null;
}

export interface CmmsWorkOrderItem {
  work_order_item_id: string;
  asset_id: string;
  label: string;
  stage: string;
  priority: string;
  assignee_role: string;
  department?: DepartmentName;
  ticket_status?: DepartmentTicketStatus;
  summary: string;
  safety_warnings: string[];
  citations: RagCitation[];
}

export interface PlcChangeRequestItem {
  asset_id: string;
  label: string;
  current_value: number;
  recommended_value: number;
  delta_value: number;
  pct_change: number;
  unit: string;
  plc_payload: Record<string, unknown>;
  safety_bounds_verified: boolean;
}

export interface WorkOrderExportResponse {
  work_order_id: string;
  generated_at_iso: string;
  factory_name: string;
  predicted_risk_before: number;
  predicted_risk_after: number;
  cmms_payload: {
    external_system_compat: ["SAP_PM", "IBM_MAXIMO"];
    priority: string;
    work_orders: CmmsWorkOrderItem[];
    plc_change_requests: PlcChangeRequestItem[];
    firmware_change_requests?: FirmwarePatchSpec[];
  };
  loto_checklist: string[];
  markdown_ticket: string;
  department_tickets?: DepartmentWorkOrderTicket[];
  firmware_patches?: FirmwarePatchSpec[];
}

export interface EvalMetricRecord {
  factory_id: string;
  schema_valid: boolean;
  root_cause_recall: number;
  spurious_trap_suppressed: boolean;
  foil_causal_relief: number;
  joint_risk_before: number;
  joint_risk_after: number;
  safety_bounds_respected: boolean;
  rag_citation_count: number;
  scm_snapshot_max_abs_err: number;
  latency_ms: number;
  shd?: number | null;
  edge_f1?: number | null;
  token_usage?: TokenUsageRecord | null;
}

export interface CausalTcnBenchmarkRow {
  method: "heuristic_mad_zscore" | "rolling_xgboost" | "causal_tcn_onnx";
  pr_auc: number | null;
  window_f1: number | null;
  roc_auc: number | null;
  ece_calibrated: number | null;
  healthy_far: number | null;
  inference_ms: number | null;
  model_size_kb: number | null;
}

export interface CopilotAblationRow {
  variant:
    | "base_llama32_3b"
    | "qlora_distilled_llama32_3b"
    | "v6_qlora_dpo_symbolic_verifier"
    | "cloud_meta_api";
  json_validity_pct: number | null;
  slsqp_faithfulness_pct: number | null;
  loto_refusal_pct: number | null;
  citation_grounding_pct: number | null;
  judge_groundedness_mean: number | null;
  mean_ttft_ms: number | null;
  tokens_per_sec: number | null;
}

export interface PidVisionBenchmark {
  model: string;
  first_pass_validity_pct: number | null;
  post_repair_validity_pct: number | null;
  csv_column_grounding_pct: number | null;
  pipe_edge_f1: number | null;
}

export interface RagBenchmarkRow {
  mode: "bm25_tfidf" | "auto_fastembed_onnx";
  hit_at_1: number | null;
  hit_at_3: number | null;
  mrr_at_3: number | null;
  page_exact_match_pct: number | null;
  cross_tenant_leak_rate: number | null;
  mean_query_latency_ms: number | null;
}

export interface SymbolicPlcVerificationProof {
  patch_id: string;
  controller_id: string;
  traces_tested: number;
  traces_passed: number;
  cbf_invariance_passed: boolean;
  zero_chattering_passed: boolean;
  interlock_liveness_cycles: number;
  max_overshoot_pct: number;
  min_barrier_margin: number;
  certificate_hash: string;
  verdict: "VERIFIED_SAFE" | "REJECTED_UNSAFE";
}

export interface ByzantineSpoofAuditReport {
  spoof_detected: boolean;
  spoofed_asset_ids: string[];
  dpcr_scores: Record<string, number>;
  parent_residuals: Record<string, number>;
  summary: string;
}

export interface ParetoRecourseOption {
  mode: "max_safety" | "balanced_yield" | "min_wear";
  label: string;
  lambda_weight: number;
  interventions: Record<string, number>;
  predicted_risk: number;
  predicted_yield_pct: number;
  hourly_yield_retained_usd: number;
  hourly_savings_vs_unmitigated_usd: number;
  power_delta_kw: number;
  co2_avoided_kg_hr: number;
  actuator_wear_pct: number;
  using_backup_actuator: boolean;
  backup_actuator_id?: string | null;
}

export interface ConformalForecastPoint {
  step_label: string;
  tick_offset: number;
  unmitigated_risk_pct: number;
  stabilized_risk_pct: number;
  conformal_lower95_pct: number;
  conformal_upper95_pct: number;
  forked_reality_b_pct: number;
}

export interface EpisodicCaseMatch {
  episode_id: string;
  title: string;
  factory_id: string;
  root_asset_id: string;
  root_asset_label: string;
  cosine_similarity: number;
  historical_recovery_ticks: number;
  proven_setpoints: Record<string, number>;
  hourly_loss_prevented_usd: number;
  lesson_summary: string;
}

export interface WarRoomAgentTurn {
  agent_id: "foil_bot" | "causal_economist" | "red_team_verifier";
  agent_name: string;
  role_badge: string;
  verdict: "REJECTED_TRAP" | "CAUSAL_OPTIMAL" | "FORMALLY_VERIFIED";
  claim: string;
  mathematical_proof: string;
  recommended_action: string;
}

export interface FftHarmonicBin {
  freq_hz: number;
  order_label: string;
  amplitude_mm_s: number;
  nominal_mm_s: number;
  is_cavitation_band: boolean;
}

export interface EvalSummaryResponse {
  eval_scorecard: {
    records: EvalMetricRecord[];
    schema_pass_rate: number;
    mean_root_cause_recall: number;
    mean_latency_ms: number;
    process_rss_mb: number;
  } | null;
  model_benchmarks: {
    causal_tcn_skab: CausalTcnBenchmarkRow[];
    copilot_ablation: CopilotAblationRow[];
    pid_vision: PidVisionBenchmark | null;
  };
  rag_benchmarks: RagBenchmarkRow[];
  v6_verification_benchmarks?: {
    symbolic_plc_traces_tested: number;
    symbolic_plc_pass_rate_pct: number;
    byzantine_spoof_cases_tested: number;
    byzantine_spoof_isolation_pct: number;
    rag_golden_queries_total: number;
    rag_plants_covered: number;
    episodic_case_bank_size: number;
    episodic_top1_recall_pct: number;
  };
  session_token_totals: {
    requests: number;
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    estimated_cost_usd: number;
  };
  measured_at_iso: string | null;
  rag_mode_active: string;
}

export interface InterSystemLink {
  link_id: string;
  label: string;
  source_factory_id: string;
  source_asset_id: string;
  target_factory_id: string;
  target_asset_id: string;
  coupling_type: "mass_flow" | "thermal" | "electrical" | "control_signal";
  gain: number;
  lag_ticks: number;
}

export interface EnterpriseManifest {
  enterprise_id: string;
  enterprise_name: string;
  industry: string;
  description: string;
  factory_ids: string[];
  factory_roles: Record<string, string>;
  tick_offsets: Record<string, number>;
  inter_system_links: InterSystemLink[];
  topo_order: string[];
}

export interface EnterpriseFactorySummary {
  factory_id: string;
  factory_name: string;
  role: string;
  description: string;
  asset_count: number;
  target_metric: string;
  is_custom: boolean;
}

export interface EnterpriseListResponse {
  session_id: string;
  enterprises: EnterpriseManifest[];
  factory_summaries: Record<string, EnterpriseFactorySummary>;
}

export interface EnterpriseDetailResponse {
  enterprise: EnterpriseManifest;
  manifests: Record<string, FactoryManifest>;
}

export interface EnterpriseBootstrapResponse {
  session_id: string;
  enterprise: EnterpriseManifest;
  manifests: Record<string, FactoryManifest>;
  factory_summaries: Record<string, EnterpriseFactorySummary>;
  live_tick: LiveEnterpriseTick | null;
  enterprise_report: EnterpriseAnalysisReport | null;
}

export interface EnterpriseTick {
  enterprise_id: string;
  tick_index: number;
  total_ticks: number;
  overall_risk: number;
  systems: Record<string, TelemetryTick>;
}

export interface CrossFactoryCascade {
  link_id: string;
  label: string;
  source_factory_id: string;
  source_asset_id: string;
  target_factory_id: string;
  target_asset_id: string;
  coupling_type: string;
  source_risk: number;
  target_risk: number;
  gain: number;
}

export interface EnterpriseAnalysisReport {
  enterprise_id: string;
  tick_index: number;
  overall_risk: number;
  primary_root_factory_id: string | null;
  primary_root_asset_id: string | null;
  system_reports: Record<string, FactoryAnalysisReport>;
  inter_system_links: InterSystemLink[];
  active_cascades: CrossFactoryCascade[];
}

export interface EnterpriseWhatIfRequest {
  tick_index?: number | null;
  window_size?: number;
  interventions: Record<string, Record<string, number>>;
}

export interface EnterpriseWhatIfResult {
  enterprise_id: string;
  tick_index: number;
  overall_risk: number;
  predicted_states: Record<string, Record<string, number>>;
  predicted_risks: Record<string, number>;
  link_deltas: Record<string, number>;
  safety_violations: Record<string, string[]>;
}

export interface AttachSystemRequest {
  factory_id: string;
  role?: string;
  tick_offset?: number;
  links?: InterSystemLink[];
}

export interface LiveIngestRequest {
  factory_id: string;
  values: Record<string, number>;
}

export interface LiveAutonomyRequest {
  autonomy_mode: "supervised" | "autopilot";
}

export interface LiveStochasticRequest {
  spontaneous_shocks: boolean;
}

export interface ChaosInjectRequest {
  mode?: "random" | "targeted";
  scenario_preset?: FaultScenarioPreset;
  factory_id?: string | null;
  asset_id?: string | null;
  severity?: number;
}

export interface ChaosFaultState {
  active: boolean;
  scenario_name: string;
  scenario_preset?: FaultScenarioPreset;
  injected_factory_id: string | null;
  injected_asset_ids: string[];
  injected_factory_ids?: string[];
  injected_assets_by_factory?: Record<string, string[]>;
  fault_mechanism?: string;
  injected_at_tick: number;
  revealed: boolean;
}

export interface BlackboardMessage {
  wave: number;
  sender_factory_id: string;
  target_factory_id: string | null;
  message_type: "PROPOSE_TIE_DELTA" | "ACK_SAFE" | "CONFLICT_BARRIER_BREACH" | "RESOLVE_COMMIT";
  detail: string;
  delta_payload: Record<string, number>;
  min_cbf_margin: number | null;
}

export interface EpisodeRecord {
  episode_id: string;
  incident_id: string;
  tick_index: number;
  factory_id: string;
  strategy:
    | "foil"
    | "causal"
    | "loto_approve"
    | "autopilot"
    | "plc_ramp"
    | "stage_firmware"
    | "dispatch_dept_loto"
    | "sign_dept_loto"
    | "complete_hw_repair";
  predicted_risk_after: number;
  observed_risk_after: number;
  falsification_error: number;
  sigma_est_scale: number;
  cbf_certified: boolean;
  summary: string;
  timestamp: string;
}

export type LiveFixStrategy =
  | "foil"
  | "causal"
  | "loto_approve"
  | "plc_ramp"
  | "stage_firmware"
  | "dispatch_dept_loto"
  | "sign_dept_loto"
  | "complete_hw_repair";

export interface LiveApplyFixRequest {
  strategy: LiveFixStrategy;
  factory_id?: string | null;
  asset_id?: string | null;
  ticket_id?: string | null;
  signer_name?: string | null;
}

export interface LiveApplyFixResponse {
  strategy: LiveFixStrategy;
  factory_id: string;
  applied_interventions: Record<string, number>;
  physically_actuatable: boolean;
  risk_before: number;
  risk_after: number;
  overall_risk_after: number;
  summary: string;
  ramp_steps?: number;
  awaiting_loto_assets?: string[];
  episode_record?: EpisodeRecord | null;
  live_tick?: LiveEnterpriseTick;
  remediation_plan?: NonlinearRemediationPlan | null;
  department_tickets?: DepartmentWorkOrderTicket[];
  firmware_patches?: FirmwarePatchSpec[];
}

export interface AutonomousIncidentReport {
  incident_id: string;
  status: "DETECTED" | "DIAGNOSED" | "FOIL_TESTED" | "REMEDIATED" | "AWAITING_LOTO";
  detected_at_tick: number;
  detection_latency_ticks: number | null;
  triggered_by: "failure_risk" | "causal_tcn_onnx";
  diagnosed_root_factory_id: string | null;
  diagnosed_root_asset_id: string | null;
  diagnosed_root_label: string | null;
  chaos_ground_truth_hit: boolean | null;
  chaos_expected_factory_id: string | null;
  chaos_expected_asset_ids: string[];
  baseline_risk: number;
  overall_risk: number;
  foil_asset_label: string;
  foil_relief_pct: number;
  causal_relief_pct: number;
  summary: string;
  citations: RagCitation[];
  timestamp: string;
  blackboard_trace?: BlackboardMessage[];
  cbf_certified?: boolean;
  min_cbf_margin?: number | null;
  llm_synthesis?: string;
  episode_record?: EpisodeRecord | null;
}

export interface LiveEnterpriseTick {
  enterprise_id: string;
  live_tick: number;
  overall_risk: number;
  agent_state: "MONITORING" | "ANOMALY_DETECTED" | "DIAGNOSING" | "ACTION_READY" | "AWAITING_LOTO" | "RESOLVED";
  tcn_scores: Record<string, number>;
  systems: Record<string, TelemetryTick>;
  chaos_state: ChaosFaultState;
  latest_incident: AutonomousIncidentReport | null;
  incident_log: AutonomousIncidentReport[];
  autonomy_mode?: "supervised" | "autopilot";
  spontaneous_shocks?: boolean;
  agent_states?: Record<string, string>;
  awaiting_loto_assets?: Record<string, string[]>;
  wear_levels?: Record<string, Record<string, number>>;
  regime_modes?: Record<string, string>;
  episode_ledger?: EpisodeRecord[];
  active_ramp_progress?: Record<string, number>;
  remediation_plan?: NonlinearRemediationPlan | null;
  department_tickets?: DepartmentWorkOrderTicket[];
  firmware_patches?: FirmwarePatchSpec[];
  proactive_brief?: CopilotChatResponse | null;
  telemetry_source?: "simulated_live" | "external_live";
}

export interface StressTestRequest {
  n_trials?: number;
  horizon_ticks?: number;
  seed?: number;
}

export interface StressTestTrialSummary {
  trial_index: number;
  fault_factories: string[];
  fault_mechanism: string;
  baseline_peak_risk: number;
  causal_cbf_risk: number;
  foil_risk: number;
  placebo_risk: number;
  cbf_certified: boolean;
  root_recall_hit: boolean;
}

export interface StressTestResponse {
  enterprise_id: string;
  n_trials: number;
  horizon_ticks: number;
  seed: number;
  causal_mean_risk_reduction_pct: number;
  foil_mean_risk_reduction_pct: number;
  placebo_mean_risk_reduction_pct: number;
  cbf_certification_rate_pct: number;
  root_recall_pct: number;
  elapsed_ms: number;
  trials: StressTestTrialSummary[];
}
