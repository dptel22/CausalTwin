"""Opt-in one-hop retrieval across explicitly supplied plant neighbors."""

import os

os.environ.setdefault("CAUSALTWIN_RAG_MODE", "bm25_tfidf")

from backend.rag import HybridRagEngine


def test_plant_graph_query_is_explicit_one_hop_and_session_isolated() -> None:
    rag = HybridRagEngine(preload_sops=False, force_mode="bm25_tfidf")
    rag.ingest_bytes("factory_a", "a_sop.md", b"## Pump seal\nUse torque sequence X17 and inspect gasket.")
    rag.ingest_bytes("factory_b", "b_sop.md", b"## Pump seal\nUse torque sequence X17 and inspect gasket.")
    rag.ingest_bytes("factory_c", "c_sop.md", b"## Pump seal\nUse torque sequence X17 and inspect gasket.")

    normal = rag.query("factory_a", "torque sequence X17 gasket", top_k=5)
    assert normal
    assert {citation.doc_name for citation in normal} == {"a_sop.md"}

    graph = rag.query_plant_graph(
        "factory_a", "torque sequence X17 gasket", neighbor_factory_ids=["factory_b"], top_k=5
    )
    assert {citation.doc_name for citation in graph} == {"a_sop.md", "b_sop.md"}
    assert len({(citation.doc_name, citation.section, citation.page_number) for citation in graph}) == len(graph)

    fork = rag.fork_for_session()
    fork.ingest_bytes("factory_b", "session_only.md", b"## Secret\nunique session-only datum ZQ9.")
    assert not any(c.doc_name == "session_only.md" for c in rag.query_plant_graph(
        "factory_a", "unique session-only datum ZQ9", ["factory_b"], top_k=5
    ))
    assert any(c.doc_name == "session_only.md" for c in fork.query_plant_graph(
        "factory_a", "unique session-only datum ZQ9", ["factory_b"], top_k=5
    ))


def test_plant_graph_query_limits_expansion_to_supplied_neighbors() -> None:
    rag = HybridRagEngine(preload_sops=False, force_mode="bm25_tfidf")
    for factory_id in ("factory_a", "factory_b", "factory_c"):
        rag.ingest_bytes(factory_id, f"{factory_id}.md", b"## Shared rule\nSpecial valve procedure KX88.")

    citations = rag.query_plant_graph("factory_a", "special valve procedure KX88", ["factory_b"], top_k=5)
    assert {citation.doc_name for citation in citations} == {"factory_a.md", "factory_b.md"}
