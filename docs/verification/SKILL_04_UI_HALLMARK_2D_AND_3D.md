# Verification Skill 04 — Hallmark `Rim: night` 2D Control Room, Human-First SaaS UX & Lazy 3D Twin

**Scope:** `frontend/src/styles/rim-night.css`, `frontend/src/pages/LandingPage.tsx`, `frontend/src/pages/TwinWorkspacePage.tsx`, `frontend/src/pages/AboutEvalPage.tsx`, `frontend/src/pages/ContactPage.tsx`, `frontend/src/components/TopNav.tsx`, `frontend/src/components/EnterpriseSidebar.tsx`, `frontend/src/components/EnterpriseTopologyCanvas.tsx`, `frontend/src/components/PidCausalSchematic.tsx`, `frontend/src/components/AssetInspector.tsx`, `frontend/src/components/ControlDock.tsx`, `frontend/src/components/LiveDemoStageBar.tsx`, `frontend/src/components/StressTestModal.tsx`, `frontend/src/components/FactoryTwin3D.tsx`, `frontend/src/lib/humanLabels.ts`, `frontend/src/lib/threeDispose.ts`, `frontend/vite.config.ts`.

---

## Authoritative Invariants

1. **Human-First B2B SaaS Copy & Hallmark Token Hygiene:**
   - Zero undefined CSS custom properties (`var(--*)` used in CSS MUST be defined in `:root` or locally scoped).
   - Zero legacy `·` middot glitches in page headers/badges; use structured badges, slash/pipe dividers, or flex spacing.
   - Zero raw backend IDs (`apex_chemical`, `causal_tcn_onnx`), hackathon placeholders (`[Pending M5B run]`), or academic jargon (`DT-CBF`, `SLSQP`, `Blackboard wave`, `Chaos Ground Truth`) exposed in operator UI — translate via `frontend/src/lib/humanLabels.ts`.
   - Zero benchmark runners, stress tests, or foil comparisons inside `/app` — all validation tooling lives exclusively on `/validation` (`AboutEvalPage.tsx`).
2. **Single-Purpose Control Room Zones (`/app`) & 4-Route Navigation:**
   - Public nav exposes 4 routes: `/` (Overview), `/app` (Simulator), `/validation` (Validation & FAQ, with `/about` redirecting here), and `/contact` (Plant Pilot & Engineering Contact).
   - `/app` top bar stays on 1 clean row (zero duplicate top factory tab strip, zero simulation controls).
   - Left sidebar nests all 5 plant units inside expandable `Plant Overview` (with vertical guide line & compact `ROOT` badge) and docks collapsible `Simulation Tools` at the bottom.
   - `LiveDemoStageBar.tsx` returns `null` during nominal operation and surfaces plain-English alert/LOTO banners only when active.
   - Unified single-row `.canvas-bottom-bar` places data-flow legend, `2D P&ID | 3D Twin | Table` view switcher, and zoom controls on one horizontal row (and mirrors the view switcher inside the 3D dock).
3. **2D P&ID Lag-Paced Directional Flows, Connection Ports & Zero Card Overflow:**
   - SVG causal edges encode lag buckets (`data-lag="0"`, `data-lag="1"`, `data-lag="2"`) with CSS flow dashes (`0.85s`, `1.55s`, `2.40s`), circular `.pid-port` endpoint transitions, hover causal-chain isolation, and `prefers-reduced-motion: reduce` pause rules.
   - `EnterpriseTopologyCanvas.tsx` cards (`minHeight` layout) keep all text and `Open P&ID` buttons strictly inside card borders with tie-line labels centered on longest open edge segments.
   - `AssetInspector.tsx` sparkline stays strictly inside its container alongside plain-English `Safe operating margin` headroom.
4. **Lazy Three.js `three-vendor` Isolation & Exhaustive WebGL `.dispose()`:**
   - `frontend/vite.config.ts` splits `node_modules/three` into an isolated `three-vendor` chunk loaded strictly on demand when selecting `3D Twin` (zero Three.js bytes on `/` or 2D `/app`).
   - `FactoryTwin3D.tsx` releases its WebGL capability probe via `WEBGL_lose_context` and runs `disposeThreeScene()` (`frontend/src/lib/threeDispose.ts`) on unmount to dispose every `Mesh`, `InstancedMesh`, `LineSegments`/`GridHelper`, texture, PMREM `envTarget`, `OrbitControls`, `renderer.renderLists`, and `renderer` exactly once (`uiHelpers.test.ts` unit-tested).
5. **Live Browser E2E & Zero-Error Gate:**
   - Zero uncaught `console.error` or failed API requests (`>= 400`) during normal journeys across Dark & Light themes.
   - Desktop (`1440×900`) and mobile (`390×844`) viewports have zero horizontal page overflow and zero clipped or overlapping primary controls.

---

## Live Headless Chromium E2E Checklist (`playwright-cli`)

1. Open `/` (`1440×900`): verify 4-route top nav, interactive animated mini-P&ID, 1-line aligned proof headers, zero `three-vendor` fetch, zero console errors.
2. Navigate to `/app`: verify 1-row top bar, nested `Plant Overview` sidebar + collapsible `Simulation Tools`, zero card overflow on `EnterpriseTopologyCanvas`, visible animated tie-line flow & connection ports in Dark & Light modes.
3. Open `/app?factory=apex_chemical`: verify collapsed tie-line ribbon, single-row bottom toolbar (`2D P&ID | 3D Twin | Table`), plain-English `Controls`, `Actions`, and `Assistant` tabs (zero benchmark/foil clutter).
4. Click `3D Twin` → verify `three-vendor` lazy loads, `<canvas>` renders cleanly with bottom view switcher → click `2D P&ID` → verify clean WebGL disposal with zero console errors.
5. Open `/validation` (test `Run SOP & Safety Check`, FAQ accordion, `Open Stress-Test Runner`, benchmark disclosure) and `/contact` (validate & submit engineering inquiry form).

## Verification Commands

```bash
npx vitest run --root frontend --config vite.config.ts
npm run verify
npm run verify:live
```
