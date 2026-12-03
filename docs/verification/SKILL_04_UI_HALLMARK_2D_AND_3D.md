# Verification Skill 04 — Hallmark `Rim: night` 2D Control Room, Lag Flows & Lazy 3D Twin

**Scope:** `frontend/src/styles/rim-night.css`, `frontend/src/pages/TwinWorkspacePage.tsx`, `frontend/src/pages/LandingPage.tsx`, `frontend/src/pages/AboutEvalPage.tsx`, `frontend/src/components/PidCausalSchematic.tsx`, `frontend/src/components/EnterpriseTopologyCanvas.tsx`, `frontend/src/components/AssetInspector.tsx`, `frontend/src/components/ControlDock.tsx`, `frontend/src/components/LiveDemoStageBar.tsx`, `frontend/src/components/StressTestModal.tsx`, `frontend/src/components/FactoryTwin3D.tsx`, `frontend/vite.config.ts`.

---

## Authoritative Invariants

1. **Hallmark `Rim: night` Design Token & Copy Hygiene:**
   - Zero undefined CSS custom properties (`var(--*)` used in CSS MUST be defined in `:root` or locally scoped).
   - Zero legacy `·` middot glitches in page headers/badges; use structured badges, slash/pipe dividers, or flex spacing.
   - Zero stale "4 factories" / "4 plants" marketing or telemetry copy — all routes reflect the 5-plant v4.0 enterprise (`apex_robotics_cell` included).
2. **2D P&ID Lag-Paced Directional Flows & Sparkline Integrity:**
   - SVG causal edges MUST encode lag buckets (`data-lag="0"`, `data-lag="1"`, `data-lag="2"`) with distinct animation speeds (`0.85s`, `1.55s`, `2.40s`), directional arrowheads, hover causal-chain isolation, and `prefers-reduced-motion: reduce` pause rules.
   - Compact bottom-left flow legend MUST not overlap canvas nodes or controls.
   - Asset Inspector `Trend` sparkline MUST stay strictly inside its container (`width="100%"`, `preserveAspectRatio="none"`, padded polyline coordinates) alongside live DT-CBF safety barrier margin readout.
3. **Lazy Three.js `three-vendor` Bundle Isolation:**
   - `frontend/vite.config.ts` MUST split `node_modules/three` into an isolated `three-vendor` chunk.
   - Neither `frontend/dist/index.html` nor the landing `/` or 2D `/app` initial render may fetch `three-vendor*.js`. It MUST download strictly on demand when the user selects `3D Twin`.
4. **3D Physical Twin Rendering, Interaction & GPU Disposal:**
   - `FactoryTwin3D.tsx` uses raw `three` (`OrbitControls`, `RoomEnvironment`, procedural multi-part PBR assemblies, articulated 6-axis `CTRL_*` robot rig with `THREE.MathUtils.damp`, single-draw-call `InstancedMesh` lag-paced particles, DT-CBF halos, cyan wireframe counterfactual ghosts).
   - Software-GL / headless Chromium path caps `dpr = 1` and paces frames cleanly so Chromium never stalls.
   - Supports raycast selection, collapsible bottom HUD dock, `webglcontextlost` graceful fallback card, and full geometry/material/renderer `.dispose()` when toggling back to `2D P&ID`.
5. **Live Browser E2E & Responsive Zero-Error Gate:**
   - Zero uncaught `console.error` or failed API requests (`>= 400`) during normal journeys.
   - Desktop (`1440×900`) and mobile (`390×844`) viewports have zero horizontal page overflow (`document.documentElement.scrollWidth <= window.innerWidth + 2`) and zero clipped/overlapping primary controls.

---

## Live Headless Chromium E2E Checklist (`playwright-cli`)

1. Open `/` (`1440×900`): verify zero `three-vendor` network request, 5-plant copy, zero console errors, capture screenshot.
2. Navigate to `/app`: verify 5-plant Factory Tab Strip, collapsible tie-line ribbons, 2D P&ID lag-paced SVG arrows (`[data-lag]`), Asset Inspector sparkline bounding box inside parent, zero `three-vendor` request.
3. Trigger Chaos → verify Blackboard Wave 1/2/3 trace, toggle `Auto-Pilot` + `Stochastic Shocks`, approve LOTO if `AWAITING_LOTO`, open `Stress-Test` modal and run a bounded trial (`n_trials = 3`).
4. Click `3D Twin`: verify `three-vendor` loads on demand, `<canvas>` mounts with non-zero size, inspect screenshot, toggle back to `2D P&ID` and verify clean unmount with zero WebGL errors.
5. Resize to `390×844` mobile viewport: verify zero horizontal overflow and usable controls.

## Verification Commands

```bash
npx vitest run
npm run verify
```
