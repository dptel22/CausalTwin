"""Hybrid Document RAG engine (BM25 + FastEmbed/TF-IDF + Cross-Encoder reranking)."""

from .hybrid_rag import HybridRagEngine, get_rag_engine

__all__ = ["HybridRagEngine", "get_rag_engine"]
