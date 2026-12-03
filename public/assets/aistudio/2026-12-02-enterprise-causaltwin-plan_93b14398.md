# CausalTwin v3.2 — Enterprise Multi-System Twin & Human-First Control Room Plan

**Status:** Executed & Verified  
**Spec:** [docs/superpowers/specs/2026-12-02-enterprise-multi-system-design.md](../specs/2026-12-02-enterprise-multi-system-design.md)

## Implemented Tasks
- [x] **Task 1:** Enterprise schemas (`EnterpriseManifest`, `InterSystemLink`, `EnterpriseTick`, `EnterpriseAnalysisReport`, `EnterpriseWhatIfResult`, `AttachSystemRequest`), `settings.enterprises_dir`, read-only `_BUNDLED_CACHE` with per-session deep-copy, `LiveFactoryReplayer.get_recent_values()`.
- [x] **Task 2:** `apex_utilities` & `apex_chemical` calibrated datasets + `apex_utilities_sop.md` & `apex_chemical_sop.md`, dynamic `*_sop.md` discovery in `HybridRagEngine._preload_bundled_sops()`, `apex_industrial_corp.json` (with `tick_offsets: {"skab_water_loop": 353}`), and `backend/ingestion/enterprise_loader.py`.
- [x] **Task 3:** Root-node-aware `exogenous_offsets` + `evaluate_scm_snapshot()` in `backend/causal/scm_engine.py`, `backend/causal/enterprise_scm.py`, and `tests/test_enterprise_engine.py`.
- [x] **Task 4:** 7 `/api/enterprises/*` FastAPI endpoints (including multiplexed SSE stream with `?session_id=` and `event: done`, `?history=15` on ticks, and `DELETE /api/factories/{id}` enterprise pruning) + `tests/test_enterprise_api.py`.
- [x] **Task 5:** Obsidian Dark Mode tokens (`#0f1115`/`#16191f`/`#1e222a`, `--color-muted: #8b95a8`, `6px`/`4px` radii), `stripMarkdownFormatting()`, `evaluateEnterpriseSnapshots()`, clean safety limit labels (`below low limit` / `above high limit`).
- [x] **Task 6:** Enterprise TypeScript contracts (`types.ts`) and REST/SSE API client (`client.ts`).
- [x] **Task 7:** ISA-101 Operator Faceplate (`AssetInspector.tsx`: MAI bar, 15-tick SVG sparkline, Fault Sandbox inject, Live Downstream Impact list, collapsed Safety & SOP Reference) + honest Correlation ML foil card (`ControlDock.tsx`).
- [x] **Task 8:** `0.15x–2.50x` native `{ passive: false }` trackpad pinch-to-zoom, deadband-filtered (`>= 1%` span) live `±Δ` ripple badges, `pid-edge--ripple`, and clickable off-page tie-line exit badges (`PidCausalSchematic.tsx`).
- [x] **Task 9:** Antigravity-style `EnterpriseSidebar.tsx`, `EnterpriseTopologyCanvas.tsx` (explicit drill-down), 3-pane `TwinWorkspacePage.tsx` (with `Fault Sandbox` toggle, multiplexed SSE, and import attachment), and tokenized styles in `rim-night.css`.
- [x] **Task 10:** All 6 eval layers open by default on `AboutEvalPage.tsx`, honest foil wording on `LandingPage.tsx`, and full verification gates.
