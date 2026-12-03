"""Hybrid Document RAG: PyPDF/Markdown ingestion, BM25 + dense RRF fusion, and Cross-Encoder reranking."""

from __future__ import annotations

import io
import logging
import os
import re
import socket
import tempfile
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
from pypdf import PdfReader
from rank_bm25 import BM25Okapi
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from backend.config import settings
from backend.models.schemas import RagCitation

logger = logging.getLogger(__name__)

_TOKEN_RE = re.compile(r"[a-zA-Z0-9_]+")


def _tokenize(text: str) -> list[str]:
    return [t.lower() for t in _TOKEN_RE.findall(text)]


@dataclass(frozen=True)
class _DocChunk:
    factory_id: str
    doc_name: str
    section: str
    page_number: int
    text: str
    tokens: tuple[str, ...]


class _NeuralBackend:
    """Thread-safe lazy singleton for FastEmbed dense embeddings and Cross-Encoder reranking."""

    _lock = threading.Lock()
    _embedder: Any = None
    _reranker: Any = None
    _checked: bool = False
    _available: bool = False

    @classmethod
    def is_available(cls, mode_override: str | None = None) -> bool:
        mode = (mode_override or os.environ.get("CAUSALTWIN_RAG_MODE", "auto")).lower()
        if mode == "bm25_tfidf":
            return False

        with cls._lock:
            if cls._checked:
                return cls._available

            cache_dir = os.environ.get(
                "FASTEMBED_CACHE_PATH",
                str(Path(tempfile.gettempdir()) / "causaltwin_fastembed_cache"),
            )
            Path(cache_dir).mkdir(parents=True, exist_ok=True)

            cache_has_models = any(Path(cache_dir).iterdir()) if Path(cache_dir).exists() else False
            if not cache_has_models and mode == "auto":
                try:
                    sock = socket.create_connection(("huggingface.co", 443), timeout=1.5)
                    sock.close()
                except OSError:
                    logger.warning("Offline environment and empty FastEmbed cache; using BM25+TF-IDF hybrid fallback.")
                    cls._available = False
                    cls._checked = True
                    return False

            try:
                from fastembed import TextEmbedding
                from fastembed.rerank.cross_encoder import TextCrossEncoder

                cls._embedder = TextEmbedding(model_name=settings.rag_embedding_model, cache_dir=cache_dir)
                cls._reranker = TextCrossEncoder(model_name=settings.rag_reranker_model, cache_dir=cache_dir)
                cls._available = True
            except Exception as exc:
                logger.warning("FastEmbed ONNX initialization skipped (%s); using BM25+TF-IDF hybrid fallback.", exc)
                cls._available = False
            cls._checked = True
            return cls._available

    @classmethod
    def embed(cls, texts: list[str]) -> np.ndarray:
        with cls._lock:
            vecs = list(cls._embedder.embed(texts))
            return np.asarray(vecs, dtype=float)

    @classmethod
    def rerank(cls, query: str, docs: list[str]) -> list[float]:
        with cls._lock:
            return [float(s) for s in cls._reranker.rerank(query, docs)]


class HybridRagEngine:
    """Thread-safe hybrid document retriever scoped strictly by factory_id."""

    def __init__(self, preload_sops: bool = True, force_mode: str | None = None) -> None:
        self._lock = threading.RLock()
        self._force_mode = force_mode
        self._chunks: list[_DocChunk] = []
        self._bm25_by_scope: dict[str, BM25Okapi] = {}
        self._chunks_by_scope: dict[str, list[_DocChunk]] = {}
        self._dense_by_scope: dict[str, np.ndarray] = {}
        self._tfidf_by_scope: dict[str, tuple[TfidfVectorizer, Any]] = {}
        self._scope_neural: dict[str, bool] = {}
        self.neural_enabled: bool = False

        if preload_sops and settings.sops_dir.exists():
            self._preload_bundled_sops(settings.sops_dir)

    def fork_for_session(self) -> HybridRagEngine:
        """Create a lightweight session-isolated copy sharing immutable bundled chunks/indices."""
        with self._lock:
            clone = HybridRagEngine(preload_sops=False, force_mode=self._force_mode)
            clone._chunks = list(self._chunks)
            clone._chunks_by_scope = {k: list(v) for k, v in self._chunks_by_scope.items()}
            clone._bm25_by_scope = dict(self._bm25_by_scope)
            clone._dense_by_scope = dict(self._dense_by_scope)
            clone._tfidf_by_scope = dict(self._tfidf_by_scope)
            clone._scope_neural = dict(self._scope_neural)
            clone.neural_enabled = self.neural_enabled
            return clone

    def _preload_bundled_sops(self, sops_dir: Path) -> None:
        for fpath in sorted(sops_dir.glob("*_sop.md")):
            fid = fpath.stem.removesuffix("_sop")
            if fid:
                self.ingest_bytes(fid, fpath.name, fpath.read_bytes())

    def _parse_markdown_or_text(self, text: str) -> list[tuple[int, str, str]]:
        """Return list of (page_number, section_title, chunk_text) preserving line breaks."""
        entries: list[tuple[int, str, str]] = []
        current_page = 1
        current_section = "General"
        buf: list[str] = []

        for line in text.splitlines():
            m_page = re.match(r"^#+\s*Page\s+(\d+)\s*[:\-]?\s*(.*)$", line.strip(), flags=re.IGNORECASE)
            m_head = re.match(r"^#+\s+(.*)$", line.strip())
            if m_page:
                if buf:
                    entries.append((current_page, current_section, "\n".join(buf).strip()))
                    buf = []
                current_page = int(m_page.group(1))
                current_section = m_page.group(2).strip() or f"Page {current_page}"
            elif m_head:
                if buf:
                    entries.append((current_page, current_section, "\n".join(buf).strip()))
                    buf = []
                current_section = m_head.group(1).strip()
            else:
                buf.append(line)

        if buf:
            entries.append((current_page, current_section, "\n".join(buf).strip()))

        return [e for e in entries if e[2]]

    def _parse_pdf(self, raw_bytes: bytes) -> list[tuple[int, str, str]]:
        if not raw_bytes:
            raise ValueError("Uploaded PDF file is empty.")
        try:
            reader = PdfReader(io.BytesIO(raw_bytes))
            entries: list[tuple[int, str, str]] = []
            for idx, page in enumerate(reader.pages, start=1):
                txt = (page.extract_text() or "").strip()
                if txt:
                    entries.append((idx, f"Page {idx}", txt))
        except Exception as exc:
            raise ValueError(f"Failed to parse PDF document: {exc}") from exc
        if not entries:
            raise ValueError("Uploaded PDF contains no extractable text.")
        return entries

    def _chunk_text(self, text: str, max_words: int = 240) -> list[str]:
        """Split long sections by lines so newlines and safety rules remain intact."""
        if len(text.split()) <= max_words:
            return [text]
        chunks: list[str] = []
        cur_lines: list[str] = []
        cur_words = 0
        for line in text.splitlines():
            w_cnt = len(line.split())
            if cur_lines and cur_words + w_cnt > max_words:
                chunks.append("\n".join(cur_lines).strip())
                overlap_line = cur_lines[-1] if len(cur_lines) > 1 else ""
                cur_lines = [overlap_line] if overlap_line else []
                cur_words = len(overlap_line.split())
            cur_lines.append(line)
            cur_words += w_cnt
        if cur_lines:
            chunks.append("\n".join(cur_lines).strip())
        return [c for c in chunks if c]

    def ingest_bytes(self, factory_id: str, filename: str, raw_bytes: bytes) -> int:
        """Ingest or replace a PDF, Markdown, or text SOP document in a factory's RAG index."""
        lower = filename.lower()
        if lower.endswith(".pdf"):
            sections = self._parse_pdf(raw_bytes)
        else:
            text = raw_bytes.decode("utf-8-sig", errors="replace")
            sections = self._parse_markdown_or_text(text)

        new_chunks: list[_DocChunk] = []
        for page_num, sec, body in sections:
            for chunk_str in self._chunk_text(body):
                tokens = tuple(_tokenize(f"{sec} {chunk_str}"))
                if not tokens:
                    continue
                new_chunks.append(
                    _DocChunk(
                        factory_id=factory_id,
                        doc_name=filename,
                        section=sec,
                        page_number=max(1, page_num),
                        text=chunk_str,
                        tokens=tokens,
                    )
                )

        with self._lock:
            self._chunks = [c for c in self._chunks if not (c.factory_id == factory_id and c.doc_name == filename)]
            self._chunks.extend(new_chunks)
            self._rebuild_scope_locked(factory_id)
        return len(new_chunks)

    def remove_factory(self, factory_id: str) -> None:
        """Remove all SOP chunks and retrieval indices scoped to factory_id."""
        with self._lock:
            self._chunks = [c for c in self._chunks if c.factory_id != factory_id]
            self._rebuild_scope_locked(factory_id)

    def _rebuild_scope_locked(self, factory_id: str) -> None:
        scoped = [c for c in self._chunks if c.factory_id == factory_id]
        if not scoped:
            self._chunks_by_scope.pop(factory_id, None)
            self._bm25_by_scope.pop(factory_id, None)
            self._dense_by_scope.pop(factory_id, None)
            self._tfidf_by_scope.pop(factory_id, None)
            self._scope_neural.pop(factory_id, None)
            self.neural_enabled = any(self._scope_neural.values())
            return

        self._chunks_by_scope[factory_id] = scoped
        self._bm25_by_scope[factory_id] = BM25Okapi([list(c.tokens) for c in scoped])

        texts = [f"{c.section}\n{c.text}" for c in scoped]
        if _NeuralBackend.is_available(self._force_mode):
            self._scope_neural[factory_id] = True
            self._dense_by_scope[factory_id] = _NeuralBackend.embed(texts)
            self._tfidf_by_scope.pop(factory_id, None)
        else:
            self._scope_neural[factory_id] = False
            self._dense_by_scope.pop(factory_id, None)
            try:
                vec = TfidfVectorizer(ngram_range=(1, 2), stop_words="english")
                mat = vec.fit_transform(texts)
                self._tfidf_by_scope[factory_id] = (vec, mat)
            except ValueError:
                try:
                    vec = TfidfVectorizer(token_pattern=r"(?u)\b\w+\b")
                    mat = vec.fit_transform(texts)
                    self._tfidf_by_scope[factory_id] = (vec, mat)
                except ValueError:
                    self._tfidf_by_scope.pop(factory_id, None)
        self.neural_enabled = any(self._scope_neural.values())

    def query(self, factory_id: str, query_text: str, top_k: int = 3) -> list[RagCitation]:
        """Retrieve top_k page-cited SOP excerpts scoped strictly to factory_id."""
        if top_k <= 0 or not query_text.strip():
            return []

        with self._lock:
            scoped = list(self._chunks_by_scope.get(factory_id, []))
            if not scoped:
                return []
            bm25 = self._bm25_by_scope[factory_id]
            neural = self._scope_neural.get(factory_id, False) and factory_id in self._dense_by_scope
            dense_vecs = self._dense_by_scope.get(factory_id)
            tfidf_pair = self._tfidf_by_scope.get(factory_id)

        q_tokens = _tokenize(query_text)
        bm25_scores = bm25.get_scores(q_tokens) if q_tokens else np.zeros(len(scoped))
        bm25_order = np.argsort(-bm25_scores)

        if neural and dense_vecs is not None:
            q_vec = _NeuralBackend.embed([query_text])[0]
            norms = np.linalg.norm(dense_vecs, axis=1) * max(float(np.linalg.norm(q_vec)), 1e-8)
            dense_scores = (dense_vecs @ q_vec) / np.maximum(norms, 1e-8)
        elif tfidf_pair is not None:
            vec, mat = tfidf_pair
            q_mat = vec.transform([query_text])
            dense_scores = cosine_similarity(mat, q_mat).ravel()
        else:
            dense_scores = np.zeros(len(scoped))
        dense_order = np.argsort(-dense_scores)

        rrf_scores = np.zeros(len(scoped), dtype=float)
        for rank, idx in enumerate(bm25_order[:12]):
            if bm25_scores[idx] > 0.0:
                rrf_scores[idx] += 1.0 / (60.0 + rank + 1.0)
        for rank, idx in enumerate(dense_order[:12]):
            if dense_scores[idx] > 1e-6:
                rrf_scores[idx] += 1.0 / (60.0 + rank + 1.0)

        positive_indices = [int(i) for i in np.argsort(-rrf_scores) if rrf_scores[i] > 0.0][: min(12, len(scoped))]
        if not positive_indices:
            return []

        cand_texts = [f"{scoped[i].section}\n{scoped[i].text}" for i in positive_indices]
        if neural:
            rerank_scores = _NeuralBackend.rerank(query_text, cand_texts)
        else:
            q_set = set(q_tokens)
            rerank_scores = []
            for idx in positive_indices:
                overlap = len(q_set & set(scoped[idx].tokens)) / max(len(q_set), 1)
                rerank_scores.append(float(rrf_scores[idx] * 10.0 + 0.5 * overlap))

        ranked_cands = sorted(
            zip(positive_indices, rerank_scores),
            key=lambda pair: pair[1],
            reverse=True,
        )[:top_k]

        citations: list[RagCitation] = []
        for idx, score in ranked_cands:
            ch = scoped[idx]
            excerpt = ch.text if len(ch.text) <= 1200 else ch.text[:1197] + "..."
            citations.append(
                RagCitation(
                    doc_name=ch.doc_name,
                    section=ch.section,
                    page_number=ch.page_number,
                    score=round(float(score), 4),
                    excerpt=excerpt,
                )
            )
        return citations

    def query_plant_graph(
        self,
        factory_id: str,
        query_text: str,
        enterprise: Any,
        top_k: int = 3,
    ) -> list[RagCitation]:
        """Opt-in 1-hop Plant Graph-RAG spanning primary factory and directly linked neighbor plants."""
        primary_hits = self.query(factory_id, query_text, top_k=top_k)
        neighbors: list[str] = []
        for lnk in getattr(enterprise, "inter_system_links", []) or []:
            src = getattr(lnk, "source_factory_id", None)
            dst = getattr(lnk, "target_factory_id", None)
            if src == factory_id and dst and dst not in neighbors and dst != factory_id:
                neighbors.append(dst)
            elif dst == factory_id and src and src not in neighbors and src != factory_id:
                neighbors.append(src)

        combined: list[RagCitation] = list(primary_hits)
        seen: set[tuple[str, int]] = {(c.doc_name, c.page_number) for c in combined}
        for nf in neighbors[:2]:
            for cit in self.query(nf, query_text, top_k=1):
                key = (cit.doc_name, cit.page_number)
                if key not in seen:
                    seen.add(key)
                    combined.append(
                        cit.model_copy(update={"score": round(float(cit.score) * 0.85, 4)})
                    )
        combined.sort(key=lambda c: c.score, reverse=True)
        return combined[:top_k]


_SHARED_RAG_LOCK = threading.Lock()
_SHARED_RAG_ENGINE: HybridRagEngine | None = None


def get_rag_engine() -> HybridRagEngine:
    """Return thread-safe process-wide HybridRagEngine singleton."""
    global _SHARED_RAG_ENGINE
    with _SHARED_RAG_LOCK:
        if _SHARED_RAG_ENGINE is None:
            _SHARED_RAG_ENGINE = HybridRagEngine(preload_sops=True)
        return _SHARED_RAG_ENGINE
