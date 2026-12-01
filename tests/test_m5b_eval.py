"""Tests for M5B 6-layer evaluation upgrades: DAG SHD/F1, golden 16-query RAG eval, and scorecard export."""

from __future__ import annotations

import json

from backend.eval.harness import (
    GOLDEN_RAG_QUERIES,
    build_eval_summary_artifact,
    compute_dag_shd_and_f1,
    evaluate_golden_rag,
    run_evaluation_suite,
)
from backend.models.schemas import CausalEdge, EvalSummaryResponse


def test_compute_dag_shd_and_f1_exact_reversed_and_missing_edges() -> None:
    true_edges = [("A", "B"), ("B", "C"), ("C", "D")]

    # Exact recovery
    disc_exact = [CausalEdge(source=s, target=t, weight=0.6, lag=0) for s, t in true_edges]
    shd_exact, f1_exact = compute_dag_shd_and_f1(disc_exact, true_edges)
    assert shd_exact == 0
    assert f1_exact == 1.0

    # Reversed edge counts as 1 SHD (standard CPDAG/DAG reversal penalty) and drops precision/recall
    disc_rev = [
        CausalEdge(source="B", target="A", weight=0.6, lag=0),
        CausalEdge(source="B", target="C", weight=0.6, lag=0),
        CausalEdge(source="C", target="D", weight=0.6, lag=0),
    ]
    shd_rev, f1_rev = compute_dag_shd_and_f1(disc_rev, true_edges)
    assert shd_rev == 1
    assert abs(f1_rev - (2.0 / 3.0)) < 1e-4

    # Missing edge + spurious extra edge => SHD == 2
    disc_err = [
        CausalEdge(source="A", target="B", weight=0.6, lag=0),
        CausalEdge(source="B", target="C", weight=0.6, lag=0),
        CausalEdge(source="A", target="D", weight=0.6, lag=0),
    ]
    shd_err, f1_err = compute_dag_shd_and_f1(disc_err, true_edges)
    assert shd_err == 2
    assert abs(f1_err - (2.0 / 3.0)) < 1e-4


def test_evaluate_golden_rag_has_16_queries_and_zero_cross_tenant_leak() -> None:
    assert len(GOLDEN_RAG_QUERIES) >= 16
    rows = evaluate_golden_rag(include_neural=False)
    assert len(rows) == 1
    row = rows[0]
    assert row.mode == "bm25_tfidf"
    assert 0.5 <= row.hit_at_1 <= 1.0
    assert 0.7 <= row.hit_at_3 <= 1.0
    assert 0.5 <= row.mrr_at_3 <= 1.0
    assert row.cross_tenant_leak_rate == 0.0
    assert row.mean_query_latency_ms >= 0.0


def test_run_evaluation_suite_records_shd_and_validates_eval_summary_schema() -> None:
    scorecard = run_evaluation_suite()
    by_id = {r.factory_id: r for r in scorecard.records}
    multi_fault = by_id["multistage_line@t350"]
    assert multi_fault.shd is not None and multi_fault.shd >= 0
    assert multi_fault.edge_f1 is not None and 0.0 < multi_fault.edge_f1 <= 1.0

    summary = build_eval_summary_artifact(include_neural=False)
    validated = EvalSummaryResponse.model_validate_json(json.dumps(summary.model_dump()))
    assert validated.eval_scorecard.schema_pass_rate == 1.0
    assert len(validated.rag_benchmarks) >= 1
