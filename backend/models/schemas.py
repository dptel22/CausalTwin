"""Pydantic v2 domain contracts for CausalTwin (SNH-AI-01)."""

from __future__ import annotations

from collections import deque
from enum import Enum
from typing import Any, Literal

from pydantic import BaseModel, Field, model_validator


class DomainActionType(str, Enum):
    """Operational actionability classification for each factory asset/sensor."""

    SOFTWARE_PLC_CONTROL = "SOFTWARE_PLC_CONTROL"
    HARDWARE_MAINTENANCE = "HARDWARE_MAINTENANCE"
    PROCESS_OPTIMIZATION = "PROCESS_OPTIMIZATION"
    OBSERVABLE_ONLY = "OBSERVABLE_ONLY"
    SYMPTOM_TRAP = "SYMPTOM_TRAP"
    TARGET_METRIC = "TARGET_METRIC"


class EdgeStatus(str, Enum):
    """Orientation confidence of a discovered causal graph edge."""

    VERIFIED_CAUSAL = "VERIFIED_CAUSAL"
    AMBIGUOUS_MEC = "AMBIGUOUS_MEC"
    PRUNED_SPURIOUS = "PRUNED_SPURIOUS"


class DispatchActionKind(str, Enum):
    """Category of parallel worker action emitted by the LangGraph fan-out."""

    SOFTWARE_PATCH = "SOFTWARE_PATCH"
    HARDWARE_WORK_ORDER = "HARDWARE_WORK_ORDER"
    PROCESS_ADJUSTMENT = "PROCESS_ADJUSTMENT"
    SUPPRESSED_SYMPTOM = "SUPPRESSED_SYMPTOM"


class AssetBounds(BaseModel):
    """Physical and safety operating limits for a factory asset or sensor."""

    min: float
    max: float
    danger_above: float | None = None
    danger_below: float | None = None

    @model_validator(mode="after")
    def _validate_range(self) -> AssetBounds:
        if self.min > self.max:
            raise ValueError(f"AssetBounds min ({self.min}) cannot exceed max ({self.max})")
        return self


class AssetSpec(BaseModel):
    """Single machine, controller, sensor, or KPI node in a factory manifest."""

    id: str
    label: str
    csv_column: str
    asset_type: str = "sensor"
    domain_type: DomainActionType = DomainActionType.OBSERVABLE_ONLY
    stage: str = "middle"
    unit: str = ""
    bounds: AssetBounds
    nominal_value: float
    position_3d: tuple[float, float, float] = (0.0, 0.0, 0.0)


class FactoryManifest(BaseModel):
    """Complete structural & physical description of an onboarded factory."""

    factory_id: str = Field(pattern=r"^[a-zA-Z0-9_-]+$")
    factory_name: str
    description: str = ""
    target_metric: str
    yield_metric: str | None = None
    sampling_interval_sec: float = Field(default=1.0, gt=0.0)
    assets: list[AssetSpec] = Field(min_length=2)
    pipes: list[tuple[str, str]] = Field(default_factory=list)
    sop_docs: list[str] = Field(default_factory=list)
    is_auto_inferred: bool = False

    @model_validator(mode="after")
    def _validate_manifest(self) -> FactoryManifest:
        ids = [a.id for a in self.assets]
        if len(ids) != len(set(ids)):
            raise ValueError("FactoryManifest contains duplicate asset IDs.")
        cols = [a.csv_column for a in self.assets]
        if len(cols) != len(set(cols)):
            raise ValueError("FactoryManifest contains duplicate csv_column mappings.")
        id_set = set(ids)
        if self.target_metric not in id_set:
            raise ValueError(f"target_metric '{self.target_metric}' must match an asset id.")
        if self.yield_metric is not None and self.yield_metric not in id_set:
            raise ValueError(f"yield_metric '{self.yield_metric}' must match an asset id.")
        for src, dst in self.pipes:
            if src not in id_set or dst not in id_set:
                raise ValueError(f"Pipe ({src}, {dst}) references an unknown asset id.")
        return self


class TelemetryTick(BaseModel):
    """Single live replay tick emitted by LiveFactoryReplayer."""

    factory_id: str
    tick_index: int = Field(ge=0)
    total_ticks: int = Field(ge=1)
    timestamp: str
    values: dict[str, float]
    z_scores: dict[str, float]
    anomalous_assets: list[str]
    is_fault_active: bool
    failure_risk: float = Field(ge=0.0, le=1.0)
    recent_values: dict[str, list[float]] = Field(default_factory=dict)


class CausalEdge(BaseModel):
    """Directed or ambiguous link in the discovered factory causal graph."""

    source: str
    target: str
    weight: float
    lag: int = Field(default=0, ge=0)
    p_value: float = Field(default=0.01, ge=0.0, le=1.0)
    status: EdgeStatus = EdgeStatus.VERIFIED_CAUSAL
    plain_explanation: str = ""


class RootCauseItem(BaseModel):
    """Quantified root cause contributor identified via counterfactual noise clamping."""

    asset_id: str
    label: str
    domain_type: DomainActionType
    stage: str
    current_value: float
    nominal_value: float
    z_score: float
    attribution_share: float = Field(ge=0.0, le=1.0)
    predicted_risk_if_fixed_alone: float = Field(ge=0.0, le=1.0)
    plain_reason: str


class RagCitation(BaseModel):
    """Page/section-cited SOP excerpt returned by HybridRagEngine."""

    doc_name: str
    section: str
    page_number: int = Field(ge=1)
    score: float
    excerpt: str


class AgentDispatchAction(BaseModel):
    """Action item generated in parallel by a specialized LangGraph worker agent."""

    worker_name: str
    action_kind: DispatchActionKind
    asset_id: str
    label: str
    stage: str
    priority: str = "HIGH"
    recommended_value: float | None = None
    delta_value: float | None = None
    pct_change: float | None = None
    summary: str
    plc_payload: dict[str, Any] | None = None
    assignee_role: str | None = None
    safety_warnings: list[str] = Field(default_factory=list)
    citations: list[RagCitation] = Field(default_factory=list)
    cbf_certified: bool = True
    min_cbf_margin: float | None = None


class CbfMarginItem(BaseModel):
    """Per-asset smooth discrete-time Control Barrier Function (DT-CBF) margin readout."""

    asset_id: str
    h_now: float
    m_dyn: float
    headroom_pct: float = Field(ge=0.0, le=100.0)
    slew_max: float = Field(ge=0.0)
    certified: bool = True


class ScmMechanismSpec(BaseModel):
    """Serializable Ridge + equilibrium gain parameters for a single DAG node."""

    gamma: float
    is_logit: bool = False
    weights: dict[str, float] = Field(default_factory=dict)


class ScmSnapshot(BaseModel):
    """Lightweight (<2 KB) JSON snapshot enabling exact 60-FPS client-side mirror."""

    topo_order: list[str]
    factual_values: dict[str, float]
    mechanisms: dict[str, ScmMechanismSpec]


class CorrelationFoilReport(BaseModel):
    """Proof separating naive XGBoost+TreeSHAP correlation from true causal intervention."""

    top_correlated_asset: str
    top_correlated_label: str
    pearson_correlation: float
    treeshap_score: float
    proposed_delta: float
    predicted_risk_after_foil: float = Field(ge=0.0, le=1.0)
    causal_relief_delta: float
    explanation: str


class CounterfactualResult(BaseModel):
    """Result of simulating one or more simultaneous do(X) interventions."""

    interventions: dict[str, float]
    baseline_risk: float = Field(ge=0.0, le=1.0)
    predicted_risk: float = Field(ge=0.0, le=1.0)
    risk_reduction: float
    baseline_yield: float | None = None
    predicted_yield: float | None = None
    predicted_state: dict[str, float]
    safety_violations: list[str] = Field(default_factory=list)
    cbf_certified: bool = True
    min_cbf_margin: float | None = None
    cbf_warnings: list[str] = Field(default_factory=list)
    cbf_margins: dict[str, CbfMarginItem] = Field(default_factory=dict)


class FactoryAnalysisReport(BaseModel):
    """End-to-end CausalTwin + LangGraph parallel dispatch report."""

    factory_id: str
    tick_index: int
    factual_failure_risk: float = Field(ge=0.0, le=1.0)
    factual_yield: float | None = None
    causal_graph: list[CausalEdge]
    root_causes: list[RootCauseItem]
    correlation_foil: CorrelationFoilReport
    dispatch_actions: list[AgentDispatchAction]
    joint_predicted_risk: float = Field(ge=0.0, le=1.0)
    joint_predicted_yield: float | None = None
    joint_risk_reduction: float
    scm_snapshot: ScmSnapshot
    node_latencies_ms: dict[str, float] = Field(default_factory=dict)
    total_latency_ms: float = 0.0
    executive_summary: str
    cbf_certified: bool = True
    min_cbf_margin: float | None = None
    cbf_warnings: list[str] = Field(default_factory=list)
    cbf_margins: dict[str, CbfMarginItem] = Field(default_factory=dict)


class TokenUsageRecord(BaseModel):
    """Token, latency, and estimated cost telemetry for a generative inference call."""

    provider: Literal["meta_llama_api", "local_qlora_gguf", "deterministic_fallback"]
    model: str
    prompt_tokens: int = Field(default=0, ge=0)
    completion_tokens: int = Field(default=0, ge=0)
    total_tokens: int = Field(default=0, ge=0)
    ttft_ms: float = Field(default=0.0, ge=0.0)
    total_latency_ms: float = Field(default=0.0, ge=0.0)
    tokens_per_sec: float = Field(default=0.0, ge=0.0)
    estimated_cost_usd: float = Field(default=0.0, ge=0.0)
    fallback_used: bool = False


class ImportAssumptionsReport(BaseModel):
    """Transparency summary explaining automated inferences made during CSV onboarding."""

    row_count: int = Field(ge=0)
    raw_column_count: int = Field(ge=0)
    selected_asset_ids: list[str] = Field(default_factory=list)
    dropped_columns: list[str] = Field(default_factory=list)
    target_source: Literal["real_column", "causal_tcn", "heuristic_zscore"]
    target_column_name: str
    bounds_inferred_from_percentile: bool = True
    warnings: list[str] = Field(default_factory=list)


class ImportPreviewResponse(BaseModel):
    """Stateless dry-run preview returned when POST /api/factories/import?preview=true."""

    session_id: str
    preview_only: Literal[True] = True
    factory_id: str
    manifest: FactoryManifest
    total_ticks: int = Field(ge=1)
    sop_chunks_indexed: int = Field(default=0, ge=0)
    assumptions: ImportAssumptionsReport


class DeleteFactoryResponse(BaseModel):
    """Confirmation payload returned by DELETE /api/factories/{factory_id}."""

    session_id: str
    deleted: bool = True
    factory_id: str


class PidImportResponse(BaseModel):
    """Draft FactoryManifest & CSV column mapping extracted from an uploaded P&ID image."""

    session_id: str
    committed: bool = False
    factory_id: str
    draft_manifest: FactoryManifest
    total_ticks: int = Field(ge=1)
    sop_chunks_indexed: int = Field(default=0, ge=0)
    extracted_pipes: list[tuple[str, str]] = Field(default_factory=list)
    column_mapping_confidence: dict[str, float] = Field(default_factory=dict)
    vision_model_used: str
    cache_hit: bool = False
    fallback_used: bool = False
    token_usage: TokenUsageRecord | None = None
    assumptions: ImportAssumptionsReport


class CopilotChatRequest(BaseModel):
    """Single-turn operator copilot query scoped to a factory tick."""

    factory_id: str = "multistage_line"
    tick_index: int | None = Field(default=None, ge=0)
    window_size: int = Field(default=260, ge=30, le=1000)
    message: str = Field(min_length=1, max_length=2000)
    model_preference: Literal["auto", "cloud_meta", "local_gguf", "deterministic"] = "auto"
    mode: Literal["historical", "live"] = "historical"
    enterprise_id: str | None = None


class CopilotChatResponse(BaseModel):
    """Grounded natural-language remediation response verified by the Deterministic Math Firewall."""

    intent: Literal["APPLY_JOINT_FIX", "EXPLAIN_TRAP", "SAFETY_REFUSAL", "INSPECT_SOP", "GENERAL_QA"]
    answer: str
    actions: list[AgentDispatchAction] = Field(default_factory=list)
    suppressed_explanation: str = ""
    safety_override_rejected: bool = False
    citations: list[RagCitation] = Field(default_factory=list)
    firewall_verified: bool = True
    firewall_corrected: bool = False
    token_usage: TokenUsageRecord


class WorkOrderExportRequest(BaseModel):
    """Request to export CMMS work orders and PLC change requests for an analyzed tick."""

    factory_id: str = "multistage_line"
    tick_index: int | None = Field(default=None, ge=0)
    window_size: int = Field(default=260, ge=30, le=1000)
    format: Literal["json", "markdown"] = "json"


class CmmsWorkOrderItem(BaseModel):
    """Hardware maintenance work-order item compatible with SAP PM / IBM Maximo schemas."""

    work_order_item_id: str
    asset_id: str
    label: str
    stage: str
    priority: str
    assignee_role: str
    summary: str
    safety_warnings: list[str] = Field(default_factory=list)
    citations: list[RagCitation] = Field(default_factory=list)


class PlcChangeRequestItem(BaseModel):
    """Setpoint change request for PLC or process control parameters."""

    asset_id: str
    label: str
    current_value: float
    recommended_value: float
    delta_value: float
    pct_change: float
    unit: str
    plc_payload: dict[str, Any] = Field(default_factory=dict)
    safety_bounds_verified: bool = True


class CmmsPayload(BaseModel):
    """Structured CMMS export bundle."""

    external_system_compat: tuple[Literal["SAP_PM"], Literal["IBM_MAXIMO"]] = ("SAP_PM", "IBM_MAXIMO")
    priority: str
    work_orders: list[CmmsWorkOrderItem] = Field(default_factory=list)
    plc_change_requests: list[PlcChangeRequestItem] = Field(default_factory=list)


class WorkOrderExportResponse(BaseModel):
    """Full 1-click CMMS JSON + printable Markdown ticket payload."""

    work_order_id: str
    generated_at_iso: str
    factory_name: str
    predicted_risk_before: float = Field(ge=0.0, le=1.0)
    predicted_risk_after: float = Field(ge=0.0, le=1.0)
    cmms_payload: CmmsPayload
    loto_checklist: list[str] = Field(default_factory=list)
    markdown_ticket: str


class CausalTcnBenchmarkRow(BaseModel):
    """3-way SKAB holdout comparison entry for temporal risk estimation."""

    method: Literal["heuristic_mad_zscore", "rolling_xgboost", "causal_tcn_onnx"]
    pr_auc: float | None = None
    window_f1: float | None = None
    roc_auc: float | None = None
    ece_calibrated: float | None = None
    healthy_far: float | None = None
    inference_ms: float | None = None
    model_size_kb: float | None = None


class CopilotAblationRow(BaseModel):
    """4-way Copilot evaluation entry across base, QLoRA distilled, v6 QLoRA+DPO+Symbolic Verifier, and cloud Meta models."""

    variant: Literal[
        "base_llama32_3b",
        "qlora_distilled_llama32_3b",
        "v6_qlora_dpo_symbolic_verifier",
        "cloud_meta_api",
    ]
    json_validity_pct: float | None = None
    slsqp_faithfulness_pct: float | None = None
    loto_refusal_pct: float | None = None
    citation_grounding_pct: float | None = None
    judge_groundedness_mean: float | None = None
    mean_ttft_ms: float | None = None
    tokens_per_sec: float | None = None


class PidVisionBenchmark(BaseModel):
    """Multimodal P&ID parsing evaluation summary."""

    model: str
    first_pass_validity_pct: float | None = None
    post_repair_validity_pct: float | None = None
    csv_column_grounding_pct: float | None = None
    pipe_edge_f1: float | None = None


class RagBenchmarkRow(BaseModel):
    """Retrieval quality & latency comparison across offline fallback and neural ONNX modes."""

    mode: Literal["bm25_tfidf", "auto_fastembed_onnx"]
    hit_at_1: float | None = None
    hit_at_3: float | None = None
    mrr_at_3: float | None = None
    page_exact_match_pct: float | None = None
    cross_tenant_leak_rate: float | None = None
    mean_query_latency_ms: float | None = None


class ModelBenchmarksBundle(BaseModel):
    """Typed container holding pending or measured model benchmarks for GET /api/eval/summary."""

    causal_tcn_skab: list[CausalTcnBenchmarkRow] = Field(default_factory=list)
    copilot_ablation: list[CopilotAblationRow] = Field(default_factory=list)
    pid_vision: PidVisionBenchmark | None = None


class SessionTokenTotals(BaseModel):
    """Cumulative session token telemetry served by GET /api/eval/summary."""

    requests: int = Field(default=0, ge=0)
    prompt_tokens: int = Field(default=0, ge=0)
    completion_tokens: int = Field(default=0, ge=0)
    total_tokens: int = Field(default=0, ge=0)
    estimated_cost_usd: float = Field(default=0.0, ge=0.0)


class EvalMetricRecord(BaseModel):
    """Per-factory verification metrics emitted by the eval & schema harness."""

    factory_id: str
    schema_valid: bool
    root_cause_recall: float = Field(ge=0.0, le=1.0)
    spurious_trap_suppressed: bool
    foil_causal_relief: float
    joint_risk_before: float = Field(ge=0.0, le=1.0)
    joint_risk_after: float = Field(ge=0.0, le=1.0)
    safety_bounds_respected: bool
    rag_citation_count: int = Field(ge=0)
    scm_snapshot_max_abs_err: float
    latency_ms: float
    shd: int | None = None
    edge_f1: float | None = None
    token_usage: TokenUsageRecord | None = None


class EvalScorecard(BaseModel):
    """Aggregate benchmark & production readiness scorecard."""

    records: list[EvalMetricRecord]
    schema_pass_rate: float = Field(ge=0.0, le=1.0)
    mean_root_cause_recall: float = Field(ge=0.0, le=1.0)
    mean_latency_ms: float
    process_rss_mb: float


class AnalyzeRequest(BaseModel):
    """Request payload for full causal discovery, TreeSHAP foil, SLSQP & RAG dispatch."""

    factory_id: str = "multistage_line"
    tick_index: int | None = Field(default=None, ge=0)
    window_size: int = Field(default=260, ge=30, le=1000)


class WhatIfRequest(BaseModel):
    """Server-verified counterfactual simulation request."""

    factory_id: str = "multistage_line"
    tick_index: int | None = Field(default=None, ge=0)
    window_size: int = Field(default=260, ge=30, le=1000)
    interventions: dict[str, float]


class EvalSummaryResponse(BaseModel):
    """Live evaluation payload served at GET /api/eval/summary for /about."""

    eval_scorecard: EvalScorecard | None = None
    model_benchmarks: ModelBenchmarksBundle
    rag_benchmarks: list[RagBenchmarkRow] = Field(default_factory=list)
    session_token_totals: SessionTokenTotals
    measured_at_iso: str | None = None
    rag_mode_active: str


# ---------------------------------------------------------------------------
# Enterprise Multi-Factory Contracts (CausalTwin v3.2)
# ---------------------------------------------------------------------------


class InterSystemLink(BaseModel):
    """Directed physical or control coupling between an upstream and downstream factory."""

    link_id: str = Field(pattern=r"^[a-zA-Z0-9_-]+$")
    label: str
    source_factory_id: str
    source_asset_id: str
    target_factory_id: str
    target_asset_id: str
    coupling_type: Literal["mass_flow", "thermal", "electrical", "control_signal"] = "mass_flow"
    gain: float
    lag_ticks: int = Field(default=1, ge=0)


class EnterpriseManifest(BaseModel):
    """A company/enterprise composed of interconnected factories in a strict DAG."""

    enterprise_id: str = Field(pattern=r"^[a-zA-Z0-9_-]+$")
    enterprise_name: str
    industry: str = "Industrial Manufacturing"
    description: str = ""
    factory_ids: list[str] = Field(min_length=1)
    factory_roles: dict[str, str] = Field(default_factory=dict)
    tick_offsets: dict[str, int] = Field(default_factory=dict)
    inter_system_links: list[InterSystemLink] = Field(default_factory=list)
    topo_order: list[str] = Field(default_factory=list)

    @model_validator(mode="after")
    def _validate_enterprise(self) -> EnterpriseManifest:
        if len(self.factory_ids) != len(set(self.factory_ids)):
            raise ValueError("EnterpriseManifest contains duplicate factory_ids.")
        fid_set = set(self.factory_ids)
        adj: dict[str, list[str]] = {fid: [] for fid in self.factory_ids}
        indegree: dict[str, int] = {fid: 0 for fid in self.factory_ids}
        link_ids: set[str] = set()
        for link in self.inter_system_links:
            if link.link_id in link_ids:
                raise ValueError(f"Duplicate link_id '{link.link_id}'.")
            link_ids.add(link.link_id)
            if link.source_factory_id not in fid_set:
                raise ValueError(f"Link '{link.link_id}' references unknown source_factory_id '{link.source_factory_id}'.")
            if link.target_factory_id not in fid_set:
                raise ValueError(f"Link '{link.link_id}' references unknown target_factory_id '{link.target_factory_id}'.")
            if link.source_factory_id == link.target_factory_id:
                raise ValueError(f"Link '{link.link_id}' cannot connect a factory to itself.")
            adj[link.source_factory_id].append(link.target_factory_id)
            indegree[link.target_factory_id] += 1

        queue = deque([fid for fid in self.factory_ids if indegree[fid] == 0])
        order: list[str] = []
        while queue:
            cur = queue.popleft()
            order.append(cur)
            for nxt in adj[cur]:
                indegree[nxt] -= 1
                if indegree[nxt] == 0:
                    queue.append(nxt)

        if len(order) != len(self.factory_ids):
            raise ValueError("Enterprise inter_system_links contain a cycle; a strict factory DAG is required.")
        self.topo_order = order
        return self


class EnterpriseFactorySummary(BaseModel):
    """Lightweight factory metadata returned alongside enterprise listings."""

    factory_id: str
    factory_name: str
    role: str = ""
    description: str = ""
    asset_count: int
    target_metric: str
    is_custom: bool = False


class EnterpriseListResponse(BaseModel):
    """Session-scoped list of available enterprises and member factory summaries."""

    session_id: str
    enterprises: list[EnterpriseManifest]
    factory_summaries: dict[str, EnterpriseFactorySummary]


class EnterpriseTick(BaseModel):
    """Synchronized telemetry snapshot across all factories in an enterprise."""

    enterprise_id: str
    tick_index: int = Field(ge=0)
    total_ticks: int = Field(ge=1)
    overall_risk: float = Field(ge=0.0, le=1.0)
    systems: dict[str, TelemetryTick]


class CrossFactoryCascade(BaseModel):
    """Active fault propagation edge between two connected factories."""

    link_id: str
    label: str
    source_factory_id: str
    source_asset_id: str
    target_factory_id: str
    target_asset_id: str
    coupling_type: str
    source_risk: float = Field(ge=0.0, le=1.0)
    target_risk: float = Field(ge=0.0, le=1.0)
    gain: float


class EnterpriseAnalysisReport(BaseModel):
    """Full enterprise causal diagnosis combining per-factory reports and cross-factory cascades."""

    enterprise_id: str
    tick_index: int = Field(ge=0)
    overall_risk: float = Field(ge=0.0, le=1.0)
    primary_root_factory_id: str | None = None
    primary_root_asset_id: str | None = None
    system_reports: dict[str, FactoryAnalysisReport]
    inter_system_links: list[InterSystemLink]
    active_cascades: list[CrossFactoryCascade] = Field(default_factory=list)


class EnterpriseAnalyzeRequest(BaseModel):
    """Request payload for running enterprise-wide diagnosis at an aligned tick."""

    tick_index: int | None = Field(default=None, ge=0)
    window_size: int = Field(default=260, ge=30, le=1000)
    mode: Literal["historical", "live"] = "historical"


class EnterpriseWhatIfRequest(BaseModel):
    """Cross-factory counterfactual simulation request."""

    tick_index: int | None = Field(default=None, ge=0)
    window_size: int = Field(default=260, ge=30, le=1000)
    interventions: dict[str, dict[str, float]] = Field(default_factory=dict)


class EnterpriseWhatIfResult(BaseModel):
    """Cross-factory counterfactual simulation output with per-factory risks and tie-line deltas."""

    enterprise_id: str
    tick_index: int = Field(ge=0)
    overall_risk: float = Field(ge=0.0, le=1.0)
    predicted_states: dict[str, dict[str, float]]
    predicted_risks: dict[str, float]
    link_deltas: dict[str, float]
    safety_violations: dict[str, list[str]]


class AttachSystemRequest(BaseModel):
    """Attach an imported/custom factory and optional tie-lines into a session's enterprise."""

    factory_id: str
    role: str = "Custom System"
    tick_offset: int = 0
    links: list[InterSystemLink] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Live Autonomous Monitor & Chaos Fault-Injection Contracts (CausalTwin v3.3)
# ---------------------------------------------------------------------------


class LiveIngestRequest(BaseModel):
    """External live sensor push payload for a factory inside an enterprise."""

    factory_id: str
    values: dict[str, float]


class LiveAutonomyRequest(BaseModel):
    """Set the non-actuating monitoring mode for one session's live simulator."""

    autonomy_mode: Literal["supervised", "autopilot"]


class LiveStochasticRequest(BaseModel):
    """Enable or disable optional spontaneous SHS shocks for one live simulator."""

    spontaneous_shocks: bool


class ChaosInjectRequest(BaseModel):
    """Request to inject either a random multi-root/cascade fault or a targeted fault."""

    mode: Literal["random", "targeted"] = "random"
    factory_id: str | None = None
    asset_id: str | None = None
    severity: float = Field(default=1.0, ge=0.2, le=2.0)


class ChaosFaultState(BaseModel):
    """Current active chaos injection state (ground truth hidden until agent diagnoses)."""

    active: bool = False
    scenario_name: str = ""
    injected_factory_id: str | None = None
    injected_asset_ids: list[str] = Field(default_factory=list)
    injected_factory_ids: list[str] = Field(default_factory=list)
    injected_assets_by_factory: dict[str, list[str]] = Field(default_factory=dict)
    fault_mechanism: str = "abrupt_shock"
    injected_at_tick: int = 0
    revealed: bool = False


class BlackboardMessage(BaseModel):
    """Typed Wave 1 / Wave 2 Async Blackboard PAVE coordination record."""

    wave: int = Field(ge=1, le=3)
    sender_factory_id: str
    target_factory_id: str | None = None
    message_type: Literal["PROPOSE_TIE_DELTA", "ACK_SAFE", "CONFLICT_BARRIER_BREACH", "RESOLVE_COMMIT"]
    detail: str
    delta_payload: dict[str, float] = Field(default_factory=dict)
    min_cbf_margin: float | None = None


class EpisodeRecord(BaseModel):
    """Closed-loop PAVE Episode & Falsification Ledger record."""

    episode_id: str
    incident_id: str
    tick_index: int = Field(ge=0)
    factory_id: str
    strategy: Literal["foil", "causal", "loto_approve", "autopilot"]
    predicted_risk_after: float = Field(ge=0.0, le=1.0)
    observed_risk_after: float = Field(ge=0.0, le=1.0)
    falsification_error: float = Field(ge=0.0, le=1.0)
    sigma_est_scale: float = Field(default=1.0, ge=0.5, le=3.0)
    cbf_certified: bool = True
    summary: str = ""
    timestamp: str = ""


class LiveApplyFixRequest(BaseModel):
    """Apply either the standard correlation AI recommendation (foil), CausalTwin CBF fix, or LOTO approval."""

    strategy: Literal["foil", "causal", "loto_approve"]
    factory_id: str | None = None


class LiveApplyFixResponse(BaseModel):
    """Outcome of applying a fix strategy onto the running live enterprise simulator."""

    strategy: Literal["foil", "causal", "loto_approve"]
    factory_id: str
    applied_interventions: dict[str, float] = Field(default_factory=dict)
    physically_actuatable: bool = True
    risk_before: float = Field(ge=0.0, le=1.0)
    risk_after: float = Field(ge=0.0, le=1.0)
    overall_risk_after: float = Field(ge=0.0, le=1.0)
    summary: str
    ramp_steps: int = Field(default=0, ge=0)
    awaiting_loto_assets: list[str] = Field(default_factory=list)
    episode_record: EpisodeRecord | None = None


class AutonomousIncidentReport(BaseModel):
    """Autonomous monitoring incident emitted when the live agent detects and diagnoses a fault."""

    incident_id: str
    status: Literal["DETECTED", "DIAGNOSED", "FOIL_TESTED", "REMEDIATED", "AWAITING_LOTO"]
    detected_at_tick: int = Field(ge=0)
    detection_latency_ticks: int | None = None
    triggered_by: Literal["failure_risk", "causal_tcn_onnx"] = "failure_risk"
    diagnosed_root_factory_id: str | None = None
    diagnosed_root_asset_id: str | None = None
    diagnosed_root_label: str | None = None
    chaos_ground_truth_hit: bool | None = None
    chaos_expected_factory_id: str | None = None
    chaos_expected_asset_ids: list[str] = Field(default_factory=list)
    baseline_risk: float = Field(ge=0.0, le=1.0)
    overall_risk: float = Field(ge=0.0, le=1.0)
    foil_asset_label: str = ""
    foil_relief_pct: float = 0.0
    causal_relief_pct: float = 0.0
    summary: str = ""
    citations: list[RagCitation] = Field(default_factory=list)
    timestamp: str = ""
    blackboard_trace: list[BlackboardMessage] = Field(default_factory=list)
    cbf_certified: bool = True
    min_cbf_margin: float | None = None
    llm_synthesis: str = ""
    episode_record: EpisodeRecord | None = None


class LiveEnterpriseTick(BaseModel):
    """Live autonomous monitor tick with calibrated CausalTCN scores, SHS state, and incidents."""

    enterprise_id: str
    live_tick: int = Field(ge=0)
    overall_risk: float = Field(ge=0.0, le=1.0)
    agent_state: Literal["MONITORING", "ANOMALY_DETECTED", "DIAGNOSING", "ACTION_READY", "AWAITING_LOTO", "RESOLVED"]
    tcn_scores: dict[str, float] = Field(default_factory=dict)
    systems: dict[str, TelemetryTick]
    chaos_state: ChaosFaultState
    latest_incident: AutonomousIncidentReport | None = None
    incident_log: list[AutonomousIncidentReport] = Field(default_factory=list)
    autonomy_mode: Literal["supervised", "autopilot"] = "supervised"
    spontaneous_shocks: bool = False
    agent_states: dict[str, str] = Field(default_factory=dict)
    awaiting_loto_assets: dict[str, list[str]] = Field(default_factory=dict)
    wear_levels: dict[str, dict[str, float]] = Field(default_factory=dict)
    regime_modes: dict[str, str] = Field(default_factory=dict)
    episode_ledger: list[EpisodeRecord] = Field(default_factory=list)
    active_ramp_progress: dict[str, float] = Field(default_factory=dict)


class StressTestRequest(BaseModel):
    """Bounded Monte Carlo falsification stress-test request (strictly capped for single-worker safety)."""

    n_trials: int = Field(default=10, ge=1, le=25)
    horizon_ticks: int = Field(default=20, ge=5, le=40)
    seed: int = Field(default=42, ge=0, le=1_000_000)


class StressTestTrialSummary(BaseModel):
    """Per-trial falsification outcome comparing CausalTwin DT-CBF vs. Foil and Placebo baselines."""

    trial_index: int
    fault_factories: list[str]
    fault_mechanism: str
    baseline_peak_risk: float = Field(ge=0.0, le=1.0)
    causal_cbf_risk: float = Field(ge=0.0, le=1.0)
    foil_risk: float = Field(ge=0.0, le=1.0)
    placebo_risk: float = Field(ge=0.0, le=1.0)
    cbf_certified: bool = True
    root_recall_hit: bool = True


class StressTestResponse(BaseModel):
    """Aggregated Monte Carlo falsification benchmark under nonlinear SHS dynamics."""

    enterprise_id: str
    n_trials: int
    horizon_ticks: int
    seed: int
    causal_mean_risk_reduction_pct: float
    foil_mean_risk_reduction_pct: float
    placebo_mean_risk_reduction_pct: float
    cbf_certification_rate_pct: float
    root_recall_pct: float
    elapsed_ms: float
    trials: list[StressTestTrialSummary] = Field(default_factory=list)


EnterpriseStressTestRequest = StressTestRequest
EnterpriseStressTestResponse = StressTestResponse
