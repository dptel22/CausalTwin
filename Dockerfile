FROM python:3.12.8-slim

ARG PREBAKE_FASTEMBED=0

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    OMP_NUM_THREADS=1 \
    OPENBLAS_NUM_THREADS=1 \
    MKL_NUM_THREADS=1 \
    MALLOC_ARENA_MAX=2 \
    PORT=8000 \
    CAUSALTWIN_RAG_MODE=bm25_tfidf \
    FASTEMBED_CACHE_PATH=/app/.fastembed_cache

WORKDIR /app

COPY pyproject.toml README.md ./
RUN adduser --disabled-password --gecos "" appuser && \
    mkdir -p /app/.fastembed_cache /app/backend && \
    pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir . && \
    if [ "$PREBAKE_FASTEMBED" = "1" ]; then \
      python -c "from fastembed import TextEmbedding; from fastembed.rerank.cross_encoder import TextCrossEncoder; TextEmbedding('BAAI/bge-small-en-v1.5', cache_dir='/app/.fastembed_cache'); TextCrossEncoder('Xenova/ms-marco-MiniLM-L-6-v2', cache_dir='/app/.fastembed_cache')"; \
    fi

COPY backend ./backend
COPY scripts ./scripts
COPY artifacts ./artifacts

RUN pip install --no-cache-dir --no-deps . && \
    chown -R appuser:appuser /app

USER appuser

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import os, urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"PORT\", \"8000\")}/api/health', timeout=3)"

# Single-worker required while SESSION_STORE is process-local TTLCache
CMD ["sh", "-c", "uvicorn backend.main:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1"]
