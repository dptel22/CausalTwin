# CausalTwin (`SNH-AI-01`) — Active Causal Root-Cause & Counterfactual Recourse Engine

CausalTwin discovers *why* industrial lines fail rather than merely predicting *that* they will fail—separating correlated downstream symptoms from true upstream causal drivers, solving safety-bounded minimum interventions via **SciPy SLSQP**, and fanning out parallel **LangGraph** agents grounded in **Hybrid Document RAG** (`BM25 + FastEmbed + Cross-Encoder`).

## Core Backend Capabilities

1. **Real-Life Factory Failure Replay + Universal Onboarding (`backend/ingestion/`)**
   - **Skoltech SKAB Water-Circulation Loop (`skab_water_loop`)**: Real physical IIoT sensor traces (vibration accelerometers, motor amperage/voltage, pressure, fluid temperature, circulation flow).
   - **3-Stage Precision Coating & Curing Line (`multistage_line`)**: Concurrent multi-level faults (Start PLC setpoint drift + Middle pump bearing wear + End curing oven overload) paired with correlated symptom traps.
   - **Import Your Own Factory**: Upload raw CSV telemetry (zero-config auto-inference of Top-N sensors, bounds, and 3D positions) or a structured `factory.json` + CSV + PDF/Markdown SOP manual bundle (`GET /api/factories/template`).
2. **Causal Discovery, Lag-Aligned SCM & SLSQP Recourse (`backend/causal/`)**
   - `causal-learn` `PC (Fisher-Z)` + time-lagged correlation scan + `DirectLiNGAM` tie-breaker (`discovery.py`).
   - Standardized `LagAlignedInvertibleSCM` with steady-state equilibrium gain and binary-target `LogisticRegression` support (`scm_engine.py`).
   - Slack-regularized `SciPy SLSQP` single & joint multi-lever optimizer respecting hard physical safety bounds (`recourse_optimizer.py`).
   - Honest `XGBoost` + native C++ `TreeSHAP` (`pred_contribs=True`) correlation foil proving why fixing correlated symptom gauges yields `~0%` relief (`correlation_foil.py`).
3. **Hybrid Document RAG + LangGraph `Send()` Parallel Dispatch (`backend/rag/`, `backend/agent/`)**
   - Page-aware `pypdf` & Markdown SOP ingestion, `BM25Okapi` + `FastEmbed` (`BAAI/bge-small-en-v1.5`) RRF fusion + `TextCrossEncoder` reranking (with fast offline BM25+TF-IDF fallback).
   - Parallel `LangGraph` `Send()` fan-out dispatching `SOFTWARE_PATCH`, `PROCESS_ADJUSTMENT`, `HARDWARE_WORK_ORDER` (with LOTO citations), and `SUPPRESSED_SYMPTOM` simultaneously.
4. **Session-Isolated FastAPI Server & Deterministic Eval Harness (`backend/main.py`, `backend/eval/`)**
   - Per-judge `X-Session-ID` `TTLCache` isolation, SSE live tick streaming, self-healing `/api/what-if` rehydration, and Pydantic v2 schema + recall + latency evaluation (`scripts/run_eval_harness.py`).

## Quickstart (Local Python 3.12)

```bash
uv run --python 3.12 pytest -v
uv run --python 3.12 python -m scripts.run_eval_harness
uv run --python 3.12 uvicorn backend.main:app --host 0.0.0.0 --port 8000 --workers 1
```
