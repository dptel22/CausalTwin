"""CLI entrypoint for deterministic CausalTwin backend evaluation and schema verification."""

from __future__ import annotations

import json
import os

os.environ.setdefault("CAUSALTWIN_RAG_MODE", "bm25_tfidf")

from backend.eval import run_evaluation_suite


def main() -> None:
    scorecard = run_evaluation_suite()
    print(json.dumps(scorecard.model_dump(), indent=2))
    assert scorecard.schema_pass_rate == 1.0, "Schema validation failed!"
    assert scorecard.mean_root_cause_recall >= 0.90, "Root cause recall below threshold!"
    for rec in scorecard.records:
        assert rec.spurious_trap_suppressed is True, f"Trap suppression failed on {rec.factory_id}"
        assert rec.safety_bounds_respected is True, f"Safety bounds violated on {rec.factory_id}"
        assert rec.scm_snapshot_max_abs_err < 1e-4, f"Client mirror drift too high on {rec.factory_id}"
        if not rec.factory_id.endswith("@t80"):
            assert rec.joint_risk_after < rec.joint_risk_before, f"Risk not reduced on {rec.factory_id}"
            assert rec.rag_citation_count > 0, f"No RAG citations on {rec.factory_id}"


if __name__ == "__main__":
    main()
