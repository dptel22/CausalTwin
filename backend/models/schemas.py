"""Pydantic v2 domain contracts for CausalTwin (SNH-AI-01)."""

from __future__ import annotations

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
    """3-way Copilot evaluation entry across base, QLoRA distilled, and cloud Meta models."""

    variant: Literal["base_llama32_3b", "qlora_distilled_llama32_3b", "cloud_meta_api"]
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
