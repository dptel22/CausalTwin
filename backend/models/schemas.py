"""Pydantic v2 domain contracts for CausalTwin (SNH-AI-01)."""

from __future__ import annotations

from enum import Enum
from typing import Any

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

    factory_id: str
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


class EvalScorecard(BaseModel):
    """Aggregate benchmark & production readiness scorecard."""

    records: list[EvalMetricRecord]
    schema_pass_rate: float = Field(ge=0.0, le=1.0)
    mean_root_cause_recall: float = Field(ge=0.0, le=1.0)
    mean_latency_ms: float
    process_rss_mb: float
