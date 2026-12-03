# Verification Skill 03 — Dual-Stack API Parity, Security & Static Python Audit

**Scope:** `backend/main.py`, `backend/models/schemas.py`, `backend/config.py`, `backend/ingestion/factory_loader.py`, `backend/llm/`, `server.ts`, `frontend/src/api/types.ts`, `frontend/src/api/client.ts`, `docs/API_REFERENCE.md`.

---

## Authoritative Invariants

1. **Dual-Stack Route & Schema Parity (Python FastAPI ↔ Node Express):**
   - Every core and v4.0 API route exposed by `server.ts` MUST exist with matching HTTP method, path parameters, request body field names, and response shape in `backend/main.py` and `backend/models/schemas.py`.
   - Both stacks MUST report consistent version metadata (`4.0.0`) on `/api/health`.
   - All Python modules (`backend/**/*.py`, `scripts/*.py`, `tests/*.py`) MUST pass `python3 -m py_compile` with zero syntax errors.
2. **Input Validation, Path Confinement & Upload Caps:**
   - Factory, enterprise, and session IDs MUST be strictly validated against safe alphanumeric/underscore/hyphen patterns (`_SAFE_ID_RE`), rejecting path traversal (`..`, `/`, `\`) with `400`.
   - Uploads MUST enforce hard limits: `15 MB` CSV/SOP, `1 MB` JSON, `10 MB` P&ID image, and CSV dimension caps (`MAX_CSV_ROWS = 50_000`, `MAX_CSV_COLS = 64`).
   - Out-of-bounds parameters (`n_trials`, `horizon_ticks`, invalid `action`, invalid `autonomy_mode`) MUST return `400` or `422` — never `500` and never silently coerce unsafe inputs.
3. **Deterministic Math & Prose Firewall:**
   - LLM layers (`backend/llm/`) MUST NEVER invent causal edges, modify optimizer setpoints, or fabricate `(doc_name, page_number)` SOP citations. Unverified claims MUST be stripped or overwritten (`firewall_corrected = true`) with deterministic offline fallback.
4. **Frontend XSS & Secret Hygiene:**
   - Zero occurrences of `dangerouslySetInnerHTML`, `innerHTML`, `eval(`, or `new Function(` in `frontend/src/` or `server/`.
   - Zero hardcoded API keys, tokens, or logged `LLAMA_API_KEY` values anywhere in source code or logs.
5. **Evidence Integrity:**
   - Never fabricate or edit `artifacts/eval_scorecard.json` without an actual Python harness run; document static-only vs. live-verified boundaries transparently.

---

## Triage & Bug-Hunting Checklist

- [ ] Run `python3 scripts/verify_python_parity.py` and confirm zero route or schema mismatches between `backend/main.py` and `server.ts`.
- [ ] Check `backend/main.py` `/api/what-if` for `compute_cbf_margins` fields (`cbf_certified`, `min_cbf_margin`, `cbf_warnings`, `cbf_margins`).
- [ ] Verify `docs/API_REFERENCE.md` documents all v4.0 endpoints (`/live/autonomy`, `/live/stochastic`, `/live/apply-fix` with `loto_approve`, `/stress-test`, `/api/what-if` DT-CBF fields).
- [ ] Verify invalid IDs (`../etc/passwd`), out-of-range stress-test params (`n_trials: 999`), and unknown factory IDs return `400`/`404`/`422` cleanly on live server.

## Verification Commands

```bash
python3 scripts/verify_python_parity.py
npm run verify
```
