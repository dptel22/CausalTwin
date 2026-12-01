"""Production FastAPI server with thread-safe per-session isolation, SSE stream, and factory/SOP import."""

from __future__ import annotations

import asyncio
import math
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
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from backend.agent import run_factory_analysis
from backend.causal import LagAlignedInvertibleSCM, discover_causal_dag
from backend.causal.recourse_optimizer import check_safety_violations
from backend.config import settings
from backend.ingestion import (
    LiveFactoryReplayer,
    LoadedFactory,
    get_factory_template,
    import_custom_factory,
    list_bundled_factories,
    load_bundled_factory,
)
from backend.models.schemas import CounterfactualResult, FactoryAnalysisReport, FactoryManifest, TelemetryTick
from backend.rag import HybridRagEngine, get_rag_engine

MAX_CSV_BYTES = 15 * 1024 * 1024
MAX_MANIFEST_BYTES = 1 * 1024 * 1024
MAX_SOP_BYTES = 15 * 1024 * 1024
_SAFE_ID_RE = re.compile(r"^[a-zA-Z0-9_-]+$")


@dataclass
class SessionContext:
    """Isolated per-judge state storing loaded factories, replayers, SCMs, and isolated RAG."""

    session_id: str
    lock: threading.RLock = field(default_factory=threading.RLock)
    factories: dict[str, LoadedFactory] = field(default_factory=dict)
    replayers: dict[str, LiveFactoryReplayer] = field(default_factory=dict)
    scms: dict[tuple[str, int, int], LagAlignedInvertibleSCM] = field(default_factory=dict)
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
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "X-Session-ID"],
    expose_headers=["X-Session-ID"],
    max_age=86400,
)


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


class AnalyzeRequest(BaseModel):
    factory_id: str = "multistage_line"
    tick_index: int | None = Field(default=None, ge=0)
    window_size: int = Field(default=260, ge=30, le=1000)


class WhatIfRequest(BaseModel):
    factory_id: str = "multistage_line"
    tick_index: int | None = Field(default=None, ge=0)
    window_size: int = Field(default=260, ge=30, le=1000)
    interventions: dict[str, float]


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
    x_session_id: str | None = Header(default=None, alias="X-Session-ID"),
) -> StreamingResponse:
    sid, ctx = _get_or_create_session(x_session_id)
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
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    fid = loaded.manifest.factory_id
    bundled_ids = {f["factory_id"] for f in list_bundled_factories()}
    if fid in bundled_ids:
        fid = f"{fid}_custom"
        loaded.manifest.factory_id = fid
    sop_chunks = 0
    if sop_bytes is not None:
        fname = sop_file.filename or "custom_sop.md"
        try:
            sop_chunks = await asyncio.to_thread(ctx.rag_engine.ingest_bytes, fid, fname, sop_bytes)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Invalid SOP document: {exc}") from exc
        loaded.manifest.sop_docs.append(fname)

    with ctx.lock:
        ctx.factories[fid] = loaded
        ctx.replayers[fid] = LiveFactoryReplayer(loaded)
        for key in [k for k in ctx.scms if k[0] == fid]:
            ctx.scms.pop(key, None)

    return {
        "session_id": sid,
        "factory_id": fid,
        "manifest": loaded.manifest.model_dump(),
        "total_ticks": len(loaded.df),
        "sop_chunks_indexed": sop_chunks,
    }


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
    try:
        chunks = await asyncio.to_thread(ctx.rag_engine.ingest_bytes, factory_id, fname, raw)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid SOP document: {exc}") from exc
    with ctx.lock:
        if fname not in loaded.manifest.sop_docs:
            loaded.manifest.sop_docs.append(fname)
    return {"session_id": sid, "factory_id": factory_id, "filename": fname, "chunks_indexed": chunks}


@app.post("/api/analyze", response_model=FactoryAnalysisReport)
def analyze_factory(
    req: AnalyzeRequest,
    response: Response,
    x_session_id: str | None = Header(default=None, alias="X-Session-ID"),
) -> FactoryAnalysisReport:
    _, ctx = _get_or_create_session(x_session_id, response)
    loaded, replayer = _ensure_factory_loaded(ctx, req.factory_id)

    with ctx.lock:
        if req.tick_index is not None:
            if req.tick_index >= replayer.total_ticks:
                raise HTTPException(status_code=400, detail="tick_index exceeds factory telemetry length.")
            replayer.seek(req.tick_index)
        tick_idx = replayer.tick_index
        fit_window, factual_row = _get_fit_window_and_factual(replayer, tick_idx, req.window_size)
        rag_engine = ctx.rag_engine

    report, scm = run_factory_analysis(
        loaded.manifest,
        fit_window,
        tick_index=tick_idx,
        rag_engine=rag_engine,
        factual_row=factual_row,
    )
    with ctx.lock:
        ctx.scms[(req.factory_id, tick_idx, req.window_size)] = scm
    return report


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
