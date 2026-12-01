"""Deterministic 6-layer evaluation and Pydantic schema verification harness."""

from .harness import (
    GOLDEN_RAG_QUERIES,
    build_eval_summary_artifact,
    compute_dag_shd_and_f1,
    evaluate_golden_rag,
    run_evaluation_suite,
)

__all__ = [
    "GOLDEN_RAG_QUERIES",
    "build_eval_summary_artifact",
    "compute_dag_shd_and_f1",
    "evaluate_golden_rag",
    "run_evaluation_suite",
]
