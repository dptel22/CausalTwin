# CausalTwin FastAPI & Client Mirror Reference

Base URL (local development): `http://127.0.0.1:8000`
Interactive Swagger UI: `http://127.0.0.1:8000/docs`

---

## 1. Session Isolation Header (`X-Session-ID`)

Every stateful endpoint isolates factories, replay ticks, fitted SCM caches, and uploaded SOP chunks per browser session via the `X-Session-ID` header (`TTLCache`, max 32 sessions, 15-minute idle TTL):
- **Client sends:** `X-Session-ID: <uuid>` (generate once in `sessionStorage` on page load). If omitted, the server generates a new UUID and echoes `X-Session-ID` in the response headers.
- **Note on Uvicorn workers:** Keep `--workers 1` while `SESSION_STORE` is process-local.

---

## 2. REST & SSE Endpoints (`backend/main.py`)

| Method | Path | Purpose | Key Params / Body | Errors |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Runtime health, process RSS MB, active session count, bundled IDs | None | `200` |
| `GET` | `/api/factories` | List bundled factories + any custom factories imported in this session | Header `X-Session-ID` | `200` |
| `GET` | `/api/factories/template` | Starter `manifest_template` JSON + `sample_csv` for onboarding | None | `200` |
| `GET` | `/api/factories/{factory_id}/manifest` | Return full `FactoryManifest` (assets, units, bounds, `position_3d`, `pipes`) | Path `factory_id` | `400`, `404` |
| `GET` | `/api/factories/{factory_id}/tick` | Seek or step replay cursor; returns `TelemetryTick` | Query `tick` (`ge=0`) or `step` (`0..50`) | `400`, `404` |
| `GET` | `/api/stream/{factory_id}` | Server-Sent Events (`text/event-stream`) emitting `TelemetryTick` JSON without mutating cursor | Query `start_tick`, `max_ticks` (`1..200`), `interval_ms` (`20..5000`) | `400`, `404` |
| `POST` | `/api/factories/import` | Multipart upload of `telemetry_csv` + optional `manifest_json` + optional `sop_file` (PDF/MD) | Form `factory_name`; Files (`<=15 MB` CSV/SOP, `<=1 MB` JSON) | `400`, `413` |
| `POST` | `/api/docs/upload` | Upload/replace a PDF or Markdown SOP manual scoped to `(session_id, factory_id)` | Form `factory_id`; File `sop_file` (`<=15 MB`) | `400`, `404`, `413` |
| `POST` | `/api/analyze` | Run full LangGraph `Send()` causal discovery, TreeSHAP foil, SLSQP & Hybrid RAG dispatch | JSON `AnalyzeRequest` | `400`, `404`, `422` |
| `POST` | `/api/what-if` | Server-verified counterfactual pass using cached or self-healing fitted SCM | JSON `WhatIfRequest` | `400`, `404`, `422` |

### Request Payloads
- **`AnalyzeRequest`:**
  ```json
  {
    "factory_id": "multistage_line",
    "tick_index": 350,
    "window_size": 260
  }
  ```
- **`WhatIfRequest`:**
  ```json
  {
    "factory_id": "multistage_line",
    "tick_index": 350,
    "window_size": 260,
    "interventions": {
      "Inlet_PID_Setpoint": 50.0,
      "Pump_Bearing_Wear": 0.2,
      "Curing_Oven_Feed_Rate": 100.0
    }
  }
  ```
  *Validation rule:* Intervening on unknown asset IDs, non-finite numbers, or output metrics (`target_metric` / `yield_metric`) returns HTTP `422`.

---

## 3. Key Response Contracts (`backend/models/schemas.py`)

- **`FactoryAnalysisReport`:** Returned by `POST /api/analyze`. Contains:
  - `factual_failure_risk`, `factual_yield`
  - `causal_graph`: list of `CausalEdge` (`source`, `target`, `weight`, `lag`, `p_value`, `status`, `plain_explanation`)
  - `root_causes`: sorted `RootCauseItem` list (`asset_id`, `attribution_share`, `predicted_risk_if_fixed_alone`, `plain_reason`)
  - `correlation_foil`: `CorrelationFoilReport` (`top_correlated_asset`, `pearson_correlation`, `treeshap_score`, `predicted_risk_after_foil`, `causal_relief_delta`, `explanation`)
  - `dispatch_actions`: parallel worker actions (`SOFTWARE_PATCH`, `PROCESS_ADJUSTMENT`, `HARDWARE_WORK_ORDER`, `SUPPRESSED_SYMPTOM`) with `safety_warnings` and page-cited `RagCitation` entries
  - `joint_predicted_risk`, `joint_predicted_yield`, `joint_risk_reduction`
  - `scm_snapshot`: `<2 KB` `ScmSnapshot` for exact client-side 60-FPS slider evaluation
  - `node_latencies_ms`, `total_latency_ms`, `executive_summary`

---

## 4. Reference Client-Side `ScmSnapshot` Evaluator (TypeScript)

Evaluating `scm_snapshot` directly in the browser guarantees `<0.2 ms` 60-FPS slider updates matching Python `LagAlignedInvertibleSCM.evaluate_counterfactual()` within `<= 4e-07`:

```typescript
export interface ScmMechanismSpec {
  gamma: number;
  is_logit: boolean;
  weights: Record<string, number>;
}

export interface ScmSnapshot {
  topo_order: string[];
  factual_values: Record<string, number>;
  mechanisms: Record<string, ScmMechanismSpec>;
}

function logit(p: number): number {
  const c = Math.min(Math.max(p, 1e-4), 1.0 - 1e-4);
  return Math.log(c / (1.0 - c));
}

function sigmoid(z: number): number {
  const zc = Math.min(Math.max(z, -30.0), 30.0);
  return 1.0 / (1.0 + Math.exp(-zc));
}

export function evaluateScmSnapshot(
  snapshot: ScmSnapshot,
  interventions: Record<string, number>
): Record<string, number> {
  const deltas: Record<string, number> = {};
  const cf: Record<string, number> = {};

  for (const node of snapshot.topo_order) {
    const fVal = snapshot.factual_values[node] ?? 0.0;
    const mech = snapshot.mechanisms[node];
    if (!mech) {
      cf[node] = fVal;
      deltas[node] = 0.0;
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(interventions, node)) {
      const nVal = interventions[node];
      cf[node] = nVal;
      deltas[node] = mech.is_logit ? logit(nVal) - logit(fVal) : nVal - fVal;
      continue;
    }
    const entries = Object.entries(mech.weights);
    if (entries.length === 0) {
      cf[node] = fVal;
      deltas[node] = 0.0;
      continue;
    }
    const weightedSum = entries.reduce(
      (acc, [parentId, weight]) => acc + weight * (deltas[parentId] ?? 0.0),
      0.0
    );
    const lin = mech.gamma * weightedSum;
    deltas[node] = lin;
    cf[node] = mech.is_logit ? sigmoid(logit(fVal) + lin) : fVal + lin;
  }

  return cf;
}
```
