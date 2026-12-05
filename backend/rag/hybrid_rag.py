"""Fast pre-indexed Hybrid Document RAG: pure-NumPy BM25 + TF-IDF RRF (zero sklearn), lazy PyPDF & opt-in FastEmbed."""

from __future__ import annotations

import io
import logging
import math
import os
import re
import socket
import tempfile
import threading
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
from rank_bm25 import BM25Okapi

from backend.config import settings
from backend.models.schemas import RagCitation

logger = logging.getLogger(__name__)

_TOKEN_RE = re.compile(r"[a-zA-Z0-9_]+")
_STOP_WORDS = frozenset(
    {
        "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "has", "he",
        "in", "is", "it", "its", "of", "on", "or", "that", "the", "to", "was", "were",
        "will", "with", "this", "these", "those", "not", "but", "if", "into", "than",
    }
)


def _tokenize(text: str) -> list[str]:
    return [t.lower() for t in _TOKEN_RE.findall(text)]


def _tfidf_terms(tokens: list[str], drop_stop: bool = True) -> list[str]:
    base = [t for t in tokens if (not drop_stop or t not in _STOP_WORDS)]
    if not base:
        base = tokens
    if not base:
        return []
    bigrams = [f"{base[i]}_{base[i + 1]}" for i in range(len(base) - 1)]
    return base + bigrams


@dataclass(frozen=True)
class _DocChunk:
    factory_id: str
    doc_name: str
    section: str
    page_number: int
    text: str
    tokens: tuple[str, ...]
    token_set: frozenset[str]


@dataclass(frozen=True)
class _PureTfidfIndex:
    vocab: dict[str, int]
    idf: np.ndarray
    doc_matrix: np.ndarray  # L2-normalized (N, V)
    drop_stop: bool


def _build_pure_tfidf(scoped: list[_DocChunk]) -> _PureTfidfIndex | None:
    """Build L2-normalized unigram+bigram TF-IDF matrix in pure NumPy (zero scikit-learn import)."""
    if not scoped:
        return None
    drop_stop = True
    doc_terms = [_tfidf_terms(list(c.tokens), drop_stop=True) for c in scoped]
    if not any(doc_terms):
        drop_stop = False
        doc_terms = [_tfidf_terms(list(c.tokens), drop_stop=False) for c in scoped]
    if not any(doc_terms):
        return None

    vocab: dict[str, int] = {}
    df: Counter[int] = Counter()
    term_counts: list[Counter[int]] = []
    for terms in doc_terms:
        counts: Counter[int] = Counter()
        for t in terms:
            idx = vocab.get(t)
            if idx is None:
                idx = len(vocab)
                vocab[t] = idx
            counts[idx] += 1
        for idx in counts:
            df[idx] += 1
        term_counts.append(counts)

    n_docs = len(scoped)
    n_vocab = len(vocab)
    idf = np.empty(n_vocab, dtype=np.float32)
    for idx in range(n_vocab):
        idf[idx] = math.log((1.0 + n_docs) / (1.0 + df[idx])) + 1.0

    mat = np.zeros((n_docs, n_vocab), dtype=np.float32)
    for row_i, counts in enumerate(term_counts):
        for idx, cnt in counts.items():
            mat[row_i, idx] = float(cnt) * idf[idx]
    norms = np.linalg.norm(mat, axis=1, keepdims=True)
    norms = np.where(norms > 1e-8, norms, 1.0)
    mat /= norms
    return _PureTfidfIndex(vocab=vocab, idf=idf, doc_matrix=mat, drop_stop=drop_stop)


def _score_pure_tfidf(index: _PureTfidfIndex, query_text: str) -> np.ndarray:
    q_terms = _tfidf_terms(_tokenize(query_text), drop_stop=index.drop_stop)
    if not q_terms:
        return np.zeros(index.doc_matrix.shape[0], dtype=float)
    q_vec = np.zeros(len(index.vocab), dtype=np.float32)
    counts = Counter(q_terms)
    for term, cnt in counts.items():
        idx = index.vocab.get(term)
        if idx is not None:
            q_vec[idx] = float(cnt) * index.idf[idx]
    q_norm = float(np.linalg.norm(q_vec))
    if q_norm <= 1e-8:
        return np.zeros(index.doc_matrix.shape[0], dtype=float)
    q_vec /= q_norm
    return (index.doc_matrix @ q_vec).astype(float)


class _NeuralBackend:
    """Thread-safe lazy singleton for opt-in FastEmbed dense embeddings and Cross-Encoder reranking."""

    _lock = threading.Lock()
    _embedder: Any = None
    _reranker: Any = None
    _checked: bool = False
    _available: bool = False

    @classmethod
    def is_available(cls, mode_override: str | None = None) -> bool:
        # Fast deterministic lexical RAG is the default for instant local/cloud boot (zero 220 MB ONNX downloads).
        # Opt into neural ONNX reranking via CAUSALTWIN_RAG_MODE=auto or CAUSALTWIN_RAG_MODE=fastembed.
        mode = (mode_override or os.environ.get("CAUSALTWIN_RAG_MODE", "bm25_tfidf")).lower()
        if mode in ("bm25_tfidf", "lexical", "fast"):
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
    """Thread-safe pre-indexed hybrid document retriever scoped strictly by factory_id."""

    def __init__(self, preload_sops: bool = True, force_mode: str | None = None) -> None:
        self._lock = threading.RLock()
        self._force_mode = force_mode
        self._chunks: list[_DocChunk] = []
        self._bm25_by_scope: dict[str, BM25Okapi] = {}
        self._chunks_by_scope: dict[str, list[_DocChunk]] = {}
        self._dense_by_scope: dict[str, np.ndarray] = {}
        self._tfidf_by_scope: dict[str, _PureTfidfIndex] = {}
        self._scope_neural: dict[str, bool] = {}
        self._query_cache: dict[tuple[str, str, int], list[RagCitation]] = {}
        self.neural_enabled: bool = False

        if preload_sops and settings.sops_dir.exists():
            self._preload_bundled_sops(settings.sops_dir)

    def fork_for_session(self) -> HybridRagEngine:
        """Create a lightweight zero-copy session-isolated fork sharing immutable bundled indices."""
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
            from pypdf import PdfReader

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
                        token_set=frozenset(tokens),
                    )
                )

        with self._lock:
            self._chunks = [c for c in self._chunks if not (c.factory_id == factory_id and c.doc_name == filename)]
            self._chunks.extend(new_chunks)
            self._rebuild_scope_locked(factory_id)
            self._query_cache.clear()
        return len(new_chunks)

    def remove_factory(self, factory_id: str) -> None:
        """Remove all SOP chunks and retrieval indices scoped to factory_id."""
        with self._lock:
            self._chunks = [c for c in self._chunks if c.factory_id != factory_id]
            self._rebuild_scope_locked(factory_id)
            self._query_cache.clear()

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
            tfidf_idx = _build_pure_tfidf(scoped)
            if tfidf_idx is not None:
                self._tfidf_by_scope[factory_id] = tfidf_idx
            else:
                self._tfidf_by_scope.pop(factory_id, None)
        self.neural_enabled = any(self._scope_neural.values())

    def query(self, factory_id: str, query_text: str, top_k: int = 3) -> list[RagCitation]:
        """Retrieve top_k page-cited SOP excerpts scoped strictly to factory_id."""
        if top_k <= 0 or not query_text.strip():
            return []

        cache_key = (factory_id, query_text.strip().lower(), top_k)
        with self._lock:
            cached = self._query_cache.get(cache_key)
            if cached is not None:
                return list(cached)
            scoped = list(self._chunks_by_scope.get(factory_id, []))
            if not scoped:
                return []
            bm25 = self._bm25_by_scope[factory_id]
            neural = self._scope_neural.get(factory_id, False) and factory_id in self._dense_by_scope
            dense_vecs = self._dense_by_scope.get(factory_id)
            tfidf_idx = self._tfidf_by_scope.get(factory_id)

        q_tokens = _tokenize(query_text)
        bm25_scores = bm25.get_scores(q_tokens) if q_tokens else np.zeros(len(scoped))
        bm25_order = np.argsort(-bm25_scores)

        if neural and dense_vecs is not None:
            q_vec = _NeuralBackend.embed([query_text])[0]
            norms = np.linalg.norm(dense_vecs, axis=1) * max(float(np.linalg.norm(q_vec)), 1e-8)
            dense_scores = (dense_vecs @ q_vec) / np.maximum(norms, 1e-8)
        elif tfidf_idx is not None:
            dense_scores = _score_pure_tfidf(tfidf_idx, query_text)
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
                overlap = len(q_set & scoped[idx].token_set) / max(len(q_set), 1)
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
        with self._lock:
            if len(self._query_cache) >= 256:
                self._query_cache.clear()
            self._query_cache[cache_key] = list(citations)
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
