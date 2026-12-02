"""Production FastAPI server with thread-safe per-session isolation, SSE stream, and factory/SOP import."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
import os
import re
import threading
import uuid
from dataclasses import dataclass, field
from typing import Any

import numpy as np
import pandas as pd
import psutil
from cachetools import TTLCache
from fastapi import FastAPI, File, Form, Header, HTTPException, Query, Request, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, PlainTextResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError

from backend.agent import run_factory_analysis
from backend.causal import LagAlignedInvertibleSCM, discover_causal_dag
from backend.causal.recourse_optimizer import check_safety_violations
from backend.config import settings
from backend.export import build_work_order
from backend.ingestion import (
    CsvLimitExceededError,
    CsvValidationError,
    LiveFactoryReplayer,
    LoadedFactory,
    get_factory_template,
    import_custom_factory,
    list_bundled_factories,
    load_bundled_factory,
)
from backend.llm import answer_copilot_query, import_pid_factory
from backend.models.schemas import (
    AnalyzeRequest,
    CausalTcnBenchmarkRow,
    CopilotAblationRow,
    CopilotChatRequest,
    CopilotChatResponse,
    CounterfactualResult,
    DeleteFactoryResponse,
    EvalScorecard,
    EvalSummaryResponse,
    FactoryAnalysisReport,
    FactoryManifest,
    ImportPreviewResponse,
    ModelBenchmarksBundle,
    PidImportResponse,
    PidVisionBenchmark,
    RagBenchmarkRow,
    SessionTokenTotals,
    TelemetryTick,
    TokenUsageRecord,
    WhatIfRequest,
    WorkOrderExportRequest,
)
from backend.rag import HybridRagEngine, get_rag_engine

logger = logging.getLogger(__name__)

MAX_CSV_BYTES = 15 * 1024 * 1024
MAX_MANIFEST_BYTES = 1 * 1024 * 1024
MAX_SOP_BYTES = 15 * 1024 * 1024
MAX_PID_IMAGE_BYTES = 10 * 1024 * 1024
_SAFE_ID_RE = re.compile(r"\A[a-zA-Z0-9_-]+\Z")


@dataclass
class SessionContext:
    """Isolated per-judge state storing loaded factories, replayers, SCMs, reports, and isolated RAG."""

    session_id: str
    lock: threading.RLock = field(default_factory=threading.RLock)
    factories: dict[str, LoadedFactory] = field(default_factory=dict)
    replayers: dict[str, LiveFactoryReplayer] = field(default_factory=dict)
    scms: dict[tuple[str, int, int], LagAlignedInvertibleSCM] = field(default_factory=dict)
    reports: dict[tuple[str, int, int], FactoryAnalysisReport] = field(default_factory=dict)
    data_fingerprints: dict[str, str] = field(default_factory=dict)
    token_totals: SessionTokenTotals = field(default_factory=SessionTokenTotals)
    rag_engine: HybridRagEngine = field(default_factory=lambda: get_rag_engine().fork_for_session())


_STORE_LOCK = threading.Lock()
SESSION_STORE: TTLCache[str, SessionContext] = TTLCache(
    maxsize=settings.session_cache_maxsize,
    ttl=settings.session_cache_ttl_sec,
)

app = FastAPI(
    title=settings.app_name,
    version=settings.app_version,
    description="CausalTwin (SNH-AI-01) Backend: Causal Discovery, Lag-Aligned SCM, SLSQP Recourse & Parallel Agent Dispatch",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "X-Session-ID"],
    expose_headers=["X-Session-ID"],
    max_age=86400,
)


def _get_existing_session(x_session_id: str | None) -> SessionContext | None:
    sid = (x_session_id or "").strip()
    if not sid:
        return None
    with _STORE_LOCK:
        return SESSION_STORE.get(sid)


def _default_model_benchmarks() -> ModelBenchmarksBundle:
    return ModelBenchmarksBundle(
        causal_tcn_skab=[
            CausalTcnBenchmarkRow(method="heuristic_mad_zscore"),
            CausalTcnBenchmarkRow(method="rolling_xgboost"),
            CausalTcnBenchmarkRow(method="causal_tcn_onnx"),
        ],
        copilot_ablation=[
            CopilotAblationRow(variant="base_llama32_3b"),
            CopilotAblationRow(variant="qlora_distilled_llama32_3b"),
            CopilotAblationRow(variant="cloud_meta_api"),
        ],
        pid_vision=PidVisionBenchmark(model=settings.causaltwin_vision_model),
    )


def _default_rag_benchmarks() -> list[RagBenchmarkRow]:
    return [
        RagBenchmarkRow(mode="bm25_tfidf"),
        RagBenchmarkRow(mode="auto_fastembed_onnx"),
    ]


def _get_or_create_session(x_session_id: str | None, response: Response | None = None) -> tuple[str, SessionContext]:
    sid = (x_session_id or "").strip() or str(uuid.uuid4())
    with _STORE_LOCK:
        ctx = SESSION_STORE.get(sid)
        if ctx is None:
            ctx = SessionContext(session_id=sid)
            SESSION_STORE[sid] = ctx
    if response is not None:
        response.headers["X-Session-ID"] = sid
    return sid, ctx


def _validate_factory_id(factory_id: str) -> str:
    if not _SAFE_ID_RE.match(factory_id):
        raise HTTPException(status_code=400, detail="Invalid factory_id format.")
    return factory_id


def _ensure_factory_loaded(ctx: SessionContext, factory_id: str) -> tuple[LoadedFactory, LiveFactoryReplayer]:
    _validate_factory_id(factory_id)
    with ctx.lock:
        if factory_id not in ctx.factories:
            try:
                loaded = load_bundled_factory(factory_id)
            except FileNotFoundError as exc:
                raise HTTPException(
                    status_code=404,
                    detail=f"Factory '{factory_id}' not found in session or bundled catalog.",
                ) from exc
            ctx.factories[factory_id] = loaded
            ctx.replayers[factory_id] = LiveFactoryReplayer(loaded)
        return ctx.factories[factory_id], ctx.replayers[factory_id]


async def _read_upload_bounded(upload: UploadFile, max_bytes: int, label: str) -> bytes:
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await upload.read(65536)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(
                status_code=413,
                detail=f"{label} exceeds maximum allowed size of {max_bytes // (1024 * 1024)} MB.",
            )
        chunks.append(chunk)
    return b"".join(chunks)


def _get_fit_window_and_factual(
    replayer: LiveFactoryReplayer,
    tick_index: int,
    window_size: int,
) -> tuple[pd.DataFrame, pd.Series]:
    """Ensure discovery/SCM always receives >= 25 rows even when evaluated at tick 0."""
    min_fit_end = min(replayer.total_ticks - 1, max(tick_index, 29))
    fit_window = replayer.get_window(end_tick=min_fit_end, window_size=window_size)
    row_window = replayer.get_window(end_tick=tick_index, window_size=1)
    factual_row = row_window.iloc[-1]
    return fit_window, factual_row


def _disambiguate_custom_id(loaded: LoadedFactory) -> str:
    fid = loaded.manifest.factory_id
    bundled_ids = {f["factory_id"] for f in list_bundled_factories()}
    if fid in bundled_ids:
        fid = f"{fid}_custom"
        loaded.manifest.factory_id = fid
    return fid


def _invalidate_factory_caches_locked(ctx: SessionContext, factory_id: str, clear_scms: bool = True) -> None:
    if clear_scms:
        for key in [k for k in ctx.scms if k[0] == factory_id]:
            ctx.scms.pop(key, None)
    for key in [k for k in ctx.reports if k[0] == factory_id]:
        ctx.reports.pop(key, None)


async def _ingest_sop_bytes_safe(ctx: SessionContext, factory_id: str, filename: str, sop_bytes: bytes) -> int:
    try:
        return await asyncio.to_thread(ctx.rag_engine.ingest_bytes, factory_id, filename, sop_bytes)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid SOP document: {exc}") from exc


async def _commit_custom_factory(
    ctx: SessionContext,
    loaded: LoadedFactory,
    fp: str,
    sop_file: UploadFile | None,
    sop_bytes: bytes | None,
) -> tuple[str, int]:
    fid = _disambiguate_custom_id(loaded)
    with ctx.lock:
        ctx.rag_engine.remove_factory(fid)
    sop_chunks = 0
    if sop_bytes is not None and sop_file is not None:
        fname = sop_file.filename or "custom_sop.md"
        sop_chunks = await _ingest_sop_bytes_safe(ctx, fid, fname, sop_bytes)
        if fname not in loaded.manifest.sop_docs:
            loaded.manifest.sop_docs.append(fname)
    with ctx.lock:
        ctx.factories[fid] = loaded
        ctx.replayers[fid] = LiveFactoryReplayer(loaded)
        ctx.data_fingerprints[fid] = fp
        _invalidate_factory_caches_locked(ctx, fid, clear_scms=True)
    return fid, sop_chunks


@app.get("/api/health")
def health() -> dict[str, Any]:
    rss_mb = psutil.Process().memory_info().rss / (1024 * 1024)
    with _STORE_LOCK:
        active = len(SESSION_STORE)
    return {
        "status": "ok",
        "version": settings.app_version,
        "process_rss_mb": round(rss_mb, 2),
        "active_sessions": active,
        "bundled_factories": [f["factory_id"] for f in list_bundled_factories()],
    }


@app.get("/api/factories")
def list_factories(
    response: Response,
    x_session_id: str | None = Header(default=None, alias="X-Session-ID"),
) -> dict[str, Any]:
    sid, ctx = _get_or_create_session(x_session_id, response)
    bundled = {f["factory_id"]: f for f in list_bundled_factories()}
    with ctx.lock:
        for fid, loaded in ctx.factories.items():
            if fid not in bundled:
                bundled[fid] = {
                    "factory_id": fid,
                    "factory_name": loaded.manifest.factory_name,
                    "description": loaded.manifest.description,
                    "asset_count": len(loaded.manifest.assets),
                    "target_metric": loaded.manifest.target_metric,
                    "is_custom": True,
                }
    return {"session_id": sid, "factories": list(bundled.values())}


@app.get("/api/factories/template")
def factory_template() -> dict[str, Any]:
    return get_factory_template()


@app.get("/api/factories/{factory_id}/manifest", response_model=FactoryManifest)
def get_factory_manifest(
    factory_id: str,
    response: Response,
    x_session_id: str | None = Header(default=None, alias="X-Session-ID"),
) -> FactoryManifest:
    _, ctx = _get_or_create_session(x_session_id, response)
    loaded, _ = _ensure_factory_loaded(ctx, factory_id)
    return loaded.manifest


@app.get("/api/factories/{factory_id}/tick", response_model=TelemetryTick)
def get_factory_tick(
    factory_id: str,
    response: Response,
    tick: int | None = Query(default=None, ge=0),
    step: int = Query(default=0, ge=0, le=50),
    x_session_id: str | None = Header(default=None, alias="X-Session-ID"),
) -> TelemetryTick:
    _, ctx = _get_or_create_session(x_session_id, response)
    _, replayer = _ensure_factory_loaded(ctx, factory_id)
    with ctx.lock:
        if tick is not None:
            if tick >= replayer.total_ticks:
                raise HTTPException(
                    status_code=400,
                    detail=f"tick ({tick}) exceeds factory telemetry length ({replayer.total_ticks}).",
                )
            return replayer.seek(tick)
        if step > 0:
            return replayer.step(step)
        return replayer.current_tick()


@app.get("/api/stream/{factory_id}")
async def stream_factory_ticks(
    request: Request,
    factory_id: str,
    start_tick: int = Query(default=0, ge=0),
    max_ticks: int = Query(default=20, ge=1, le=200),
    interval_ms: int = Query(default=250, ge=20, le=5000),
    session_id: str | None = Query(default=None),
    x_session_id: str | None = Header(default=None, alias="X-Session-ID"),
) -> StreamingResponse:
    resolved_sid = (x_session_id or "").strip() or (session_id or "").strip() or None
    sid, ctx = _get_or_create_session(resolved_sid)
    loaded, shared_replayer = _ensure_factory_loaded(ctx, factory_id)
    if start_tick >= shared_replayer.total_ticks:
        raise HTTPException(status_code=400, detail="start_tick exceeds telemetry length.")

    stream_replayer = LiveFactoryReplayer(loaded, initial_tick=start_tick)

    async def _event_gen():
        try:
            for i in range(max_ticks):
                if await request.is_disconnected():
                    break
                tick_data = stream_replayer.current_tick() if i == 0 else stream_replayer.step(1)
                yield f"data: {tick_data.model_dump_json()}\n\n"
                if stream_replayer.tick_index >= stream_replayer.total_ticks - 1:
                    break
                await asyncio.sleep(interval_ms / 1000.0)
            if not await request.is_disconnected():
                yield 'event: done\ndata: {"reason":"completed"}\n\n'
        except asyncio.CancelledError:
            return

    return StreamingResponse(
        _event_gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "X-Session-ID": sid,
        },
    )


@app.post("/api/factories/import")
async def import_factory(
    response: Response,
    preview: bool = Query(default=False),
    factory_name: str = Form(default="Custom Factory"),
    telemetry_csv: UploadFile = File(...),
    manifest_json: UploadFile | None = File(default=None),
    sop_file: UploadFile | None = File(default=None),
    x_session_id: str | None = Header(default=None, alias="X-Session-ID"),
) -> dict[str, Any]:
    sid, ctx = _get_or_create_session(x_session_id, response)
    csv_bytes = await _read_upload_bounded(telemetry_csv, MAX_CSV_BYTES, "telemetry_csv")
    manifest_bytes = (
        await _read_upload_bounded(manifest_json, MAX_MANIFEST_BYTES, "manifest_json")
        if manifest_json is not None
        else None
    )
    sop_bytes = (
        await _read_upload_bounded(sop_file, MAX_SOP_BYTES, "sop_file")
        if sop_file is not None
        else None
    )

    try:
        loaded = await asyncio.to_thread(
            import_custom_factory,
            csv_bytes,
            factory_name=factory_name,
            manifest_bytes=manifest_bytes,
        )
    except CsvLimitExceededError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except (CsvValidationError, ValidationError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if preview:
        fid = _disambiguate_custom_id(loaded)
        return ImportPreviewResponse(
            session_id=sid,
            factory_id=fid,
            manifest=loaded.manifest,
            total_ticks=len(loaded.df),
            sop_chunks_indexed=0,
            assumptions=loaded.assumptions,
        ).model_dump()

    fp = hashlib.sha256(csv_bytes + (manifest_bytes or b"")).hexdigest()[:16]
    fid, sop_chunks = await _commit_custom_factory(ctx, loaded, fp, sop_file, sop_bytes)

    return {
        "session_id": sid,
        "factory_id": fid,
        "manifest": loaded.manifest.model_dump(),
        "total_ticks": len(loaded.df),
        "sop_chunks_indexed": sop_chunks,
        "assumptions": loaded.assumptions.model_dump() if loaded.assumptions else None,
    }


@app.delete("/api/factories/{factory_id}", response_model=DeleteFactoryResponse)
def delete_custom_factory(
    factory_id: str,
    response: Response,
    x_session_id: str | None = Header(default=None, alias="X-Session-ID"),
) -> DeleteFactoryResponse:
    _validate_factory_id(factory_id)
    sid, ctx = _get_or_create_session(x_session_id, response)
    bundled_ids = {f["factory_id"] for f in list_bundled_factories()}
    if factory_id in bundled_ids:
        raise HTTPException(status_code=403, detail=f"Bundled preset '{factory_id}' cannot be deleted.")
    with ctx.lock:
        if factory_id not in ctx.factories:
            raise HTTPException(status_code=404, detail=f"Custom factory '{factory_id}' not found in session.")
        ctx.factories.pop(factory_id, None)
        ctx.replayers.pop(factory_id, None)
        ctx.data_fingerprints.pop(factory_id, None)
        _invalidate_factory_caches_locked(ctx, factory_id, clear_scms=True)
        ctx.rag_engine.remove_factory(factory_id)
    return DeleteFactoryResponse(session_id=sid, deleted=True, factory_id=factory_id)


@app.post("/api/docs/upload")
async def upload_sop_document(
    response: Response,
    factory_id: str = Form(...),
    sop_file: UploadFile = File(...),
    x_session_id: str | None = Header(default=None, alias="X-Session-ID"),
) -> dict[str, Any]:
    sid, ctx = _get_or_create_session(x_session_id, response)
    loaded, _ = _ensure_factory_loaded(ctx, factory_id)
    raw = await _read_upload_bounded(sop_file, MAX_SOP_BYTES, "sop_file")
    fname = sop_file.filename or "uploaded_manual.md"
    chunks = await _ingest_sop_bytes_safe(ctx, factory_id, fname, raw)
    with ctx.lock:
        if fname not in loaded.manifest.sop_docs:
            loaded.manifest.sop_docs.append(fname)
        _invalidate_factory_caches_locked(ctx, factory_id, clear_scms=False)
    return {"session_id": sid, "factory_id": factory_id, "filename": fname, "chunks_indexed": chunks}


def _record_token_usage(ctx: SessionContext, usage: TokenUsageRecord | None) -> None:
    if usage is None:
        return
    with ctx.lock:
        ctx.token_totals.requests += 1
        ctx.token_totals.prompt_tokens += usage.prompt_tokens
        ctx.token_totals.completion_tokens += usage.completion_tokens
        ctx.token_totals.total_tokens += usage.total_tokens
        ctx.token_totals.estimated_cost_usd = round(ctx.token_totals.estimated_cost_usd + usage.estimated_cost_usd, 6)


def _get_or_run_report(
    sid: str,
    ctx: SessionContext,
    factory_id: str,
    tick_index: int | None,
    window_size: int,
) -> tuple[FactoryAnalysisReport, LoadedFactory]:
    loaded, replayer = _ensure_factory_loaded(ctx, factory_id)
    with ctx.lock:
        if tick_index is not None:
            if tick_index >= replayer.total_ticks:
                raise HTTPException(status_code=400, detail="tick_index exceeds factory telemetry length.")
            replayer.seek(tick_index)
        tick_idx = replayer.tick_index
        cached = ctx.reports.get((factory_id, tick_idx, window_size))
        if cached is not None:
            return cached, loaded
        fit_window, factual_row = _get_fit_window_and_factual(replayer, tick_idx, window_size)
        rag_engine = ctx.rag_engine
        data_fp = ctx.data_fingerprints.get(factory_id, "bundled")

    report, scm = run_factory_analysis(
        loaded.manifest,
        fit_window,
        tick_index=tick_idx,
        rag_engine=rag_engine,
        factual_row=factual_row,
        session_id=sid,
        data_fingerprint=data_fp,
        window_size=window_size,
    )
    with ctx.lock:
        ctx.scms[(factory_id, tick_idx, window_size)] = scm
        ctx.reports[(factory_id, tick_idx, window_size)] = report
    return report, loaded


@app.post("/api/analyze", response_model=FactoryAnalysisReport)
def analyze_factory(
    req: AnalyzeRequest,
    response: Response,
    x_session_id: str | None = Header(default=None, alias="X-Session-ID"),
) -> FactoryAnalysisReport:
    sid, ctx = _get_or_create_session(x_session_id, response)
    report, _ = _get_or_run_report(sid, ctx, req.factory_id, req.tick_index, req.window_size)
    return report


@app.post("/api/factories/import-pid", response_model=PidImportResponse)
async def import_pid_diagram(
    response: Response,
    factory_name: str = Form(default="Custom Factory"),
    commit: bool = Form(default=False),
    pid_image: UploadFile = File(...),
    telemetry_csv: UploadFile = File(...),
    sop_file: UploadFile | None = File(default=None),
    x_session_id: str | None = Header(default=None, alias="X-Session-ID"),
) -> PidImportResponse:
    sid, ctx = _get_or_create_session(x_session_id, response)
    image_bytes = await _read_upload_bounded(pid_image, MAX_PID_IMAGE_BYTES, "pid_image")
    csv_bytes = await _read_upload_bounded(telemetry_csv, MAX_CSV_BYTES, "telemetry_csv")
    sop_bytes = (
        await _read_upload_bounded(sop_file, MAX_SOP_BYTES, "sop_file")
        if sop_file is not None
        else None
    )

    try:
        pid_resp, loaded = await asyncio.to_thread(
            import_pid_factory,
            image_bytes,
            pid_image.content_type,
            csv_bytes,
            factory_name,
            pid_image.filename,
        )
    except CsvLimitExceededError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except (CsvValidationError, ValidationError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    fid = _disambiguate_custom_id(loaded)
    pid_resp.factory_id = fid
    pid_resp.draft_manifest.factory_id = fid
    pid_resp.session_id = sid
    _record_token_usage(ctx, pid_resp.token_usage)

    if commit:
        fp = hashlib.sha256(csv_bytes + loaded.manifest.model_dump_json().encode("utf-8")).hexdigest()[:16]
        _, sop_chunks = await _commit_custom_factory(ctx, loaded, fp, sop_file, sop_bytes)
        pid_resp.committed = True
        pid_resp.sop_chunks_indexed = sop_chunks

    return pid_resp


@app.post("/api/copilot/chat", response_model=CopilotChatResponse)
async def copilot_chat(
    req: CopilotChatRequest,
    response: Response,
    x_session_id: str | None = Header(default=None, alias="X-Session-ID"),
) -> CopilotChatResponse:
    sid, ctx = _get_or_create_session(x_session_id, response)
    report, loaded = await asyncio.to_thread(_get_or_run_report, sid, ctx, req.factory_id, req.tick_index, req.window_size)
    reply = await asyncio.to_thread(answer_copilot_query, req, report, loaded.manifest)
    _record_token_usage(ctx, reply.token_usage)
    return reply


@app.post("/api/export/work-order", response_model=None)
def export_work_order(
    req: WorkOrderExportRequest,
    response: Response,
    x_session_id: str | None = Header(default=None, alias="X-Session-ID"),
) -> Response | dict[str, Any]:
    sid, ctx = _get_or_create_session(x_session_id, response)
    report, loaded = _get_or_run_report(sid, ctx, req.factory_id, req.tick_index, req.window_size)
    wo = build_work_order(report, loaded.manifest)
    if req.format == "markdown":
        return PlainTextResponse(
            content=wo.markdown_ticket,
            media_type="text/markdown; charset=utf-8",
            headers={
                "Content-Disposition": f'attachment; filename="{wo.work_order_id}.md"',
                "X-Session-ID": sid,
            },
        )
    return wo.model_dump()


@app.post("/api/what-if", response_model=CounterfactualResult)
def simulate_what_if(
    req: WhatIfRequest,
    response: Response,
    x_session_id: str | None = Header(default=None, alias="X-Session-ID"),
) -> CounterfactualResult:
    _, ctx = _get_or_create_session(x_session_id, response)
    loaded, replayer = _ensure_factory_loaded(ctx, req.factory_id)

    asset_ids = {a.id for a in loaded.manifest.assets}
    forbidden = {loaded.manifest.target_metric, loaded.manifest.yield_metric}
    for key, val in req.interventions.items():
        if key not in asset_ids:
            raise HTTPException(status_code=422, detail=f"Unknown asset_id in interventions: '{key}'.")
        if key in forbidden:
            raise HTTPException(status_code=422, detail=f"Cannot directly intervene on output metric '{key}'.")
        if not math.isfinite(float(val)):
            raise HTTPException(status_code=422, detail=f"Non-finite intervention value for '{key}'.")

    with ctx.lock:
        if req.tick_index is not None:
            if req.tick_index >= replayer.total_ticks:
                raise HTTPException(status_code=400, detail="tick_index exceeds factory telemetry length.")
            replayer.seek(req.tick_index)
        tick_idx = replayer.tick_index
        fit_window, factual_row = _get_fit_window_and_factual(replayer, tick_idx, req.window_size)
        cache_key = (req.factory_id, tick_idx, req.window_size)
        scm = ctx.scms.get(cache_key)

    if scm is None:
        dag, _, eff_lags = discover_causal_dag(fit_window, loaded.manifest, max_lag=2)
        scm = LagAlignedInvertibleSCM(loaded.manifest.target_metric, loaded.manifest.yield_metric)
        scm.fit(dag, fit_window, effective_lags=eff_lags)
        with ctx.lock:
            ctx.scms[cache_key] = scm

    cf_state = scm.evaluate_counterfactual(req.interventions, factual_row)

    target = loaded.manifest.target_metric
    ym = loaded.manifest.yield_metric
    base_risk = float(np.clip(factual_row[target], 0.0, 1.0))
    pred_risk = float(np.clip(cf_state[target], 0.0, 1.0))
    base_y = round(float(factual_row[ym]), 4) if ym and ym in factual_row else None
    pred_y = round(float(cf_state[ym]), 4) if ym and ym in cf_state else None

    return CounterfactualResult(
        interventions={k: round(float(v), 4) for k, v in req.interventions.items()},
        baseline_risk=round(base_risk, 4),
        predicted_risk=round(pred_risk, 4),
        risk_reduction=round(base_risk - pred_risk, 4),
        baseline_yield=base_y,
        predicted_yield=pred_y,
        predicted_state={k: round(float(v), 4) for k, v in cf_state.items()},
        safety_violations=check_safety_violations(cf_state, loaded.manifest),
    )


@app.get("/api/eval/summary", response_model=EvalSummaryResponse)
def get_eval_summary(
    x_session_id: str | None = Header(default=None, alias="X-Session-ID"),
) -> EvalSummaryResponse:
    ctx = _get_existing_session(x_session_id)
    totals = ctx.token_totals.model_copy() if ctx is not None else SessionTokenTotals()

    scorecard: EvalScorecard | None = None
    model_benchmarks = _default_model_benchmarks()
    rag_benchmarks = _default_rag_benchmarks()
    measured_at_iso: str | None = None

    artifact_path = settings.eval_scorecard_path
    if artifact_path.exists():
        try:
            raw = json.loads(artifact_path.read_text(encoding="utf-8"))
            if isinstance(raw, dict) and "eval_scorecard" in raw:
                parsed_sc = EvalScorecard.model_validate(raw["eval_scorecard"]) if raw.get("eval_scorecard") else None
                parsed_mb = (
                    ModelBenchmarksBundle.model_validate(raw["model_benchmarks"])
                    if raw.get("model_benchmarks")
                    else model_benchmarks
                )
                parsed_rb = (
                    [RagBenchmarkRow.model_validate(r) for r in raw["rag_benchmarks"]]
                    if raw.get("rag_benchmarks")
                    else rag_benchmarks
                )
                scorecard = parsed_sc
                model_benchmarks = parsed_mb
                rag_benchmarks = parsed_rb
                measured_at_iso = raw.get("measured_at_iso")
            elif isinstance(raw, dict) and "records" in raw:
                scorecard = EvalScorecard.model_validate(raw)
        except (OSError, json.JSONDecodeError, ValidationError) as exc:
            logger.warning("Failed to parse eval artifact %s: %s", artifact_path, exc)

    return EvalSummaryResponse(
        eval_scorecard=scorecard,
        model_benchmarks=model_benchmarks,
        rag_benchmarks=rag_benchmarks,
        session_token_totals=totals,
        measured_at_iso=measured_at_iso,
        rag_mode_active=os.environ.get("CAUSALTWIN_RAG_MODE", "auto").lower(),
    )


_FRONTEND_DIST = (settings.base_dir / "frontend" / "dist").resolve()
if (_FRONTEND_DIST / "index.html").is_file():
    _assets_dir = _FRONTEND_DIST / "assets"
    if _assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(_assets_dir)), name="frontend_assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    def serve_frontend_spa(full_path: str) -> FileResponse:
        if (
            full_path == "api"
            or full_path.startswith("api/")
            or full_path in ("docs", "redoc", "openapi.json")
            or full_path.startswith(("docs/", "redoc/"))
        ):
            raise HTTPException(status_code=404, detail="Not found.")
        if full_path:
            candidate = (_FRONTEND_DIST / full_path).resolve()
            if _FRONTEND_DIST in candidate.parents and candidate.is_file():
                return FileResponse(candidate)
        return FileResponse(_FRONTEND_DIST / "index.html")

