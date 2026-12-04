# Rootline Design System (`DESIGN.md`)

Canonical visual, typographic, surface, motion, and accessibility contract for **Rootline** across all four routes: **Home** (`/`), **Simulator** (`/app`), **Benchmarks** (`/validation`), and **Contact** (`/contact`).

---

## 1. Visual Posture & Brand Identity

- **Brand & Mark**: **Rootline** with a geometric converging-node SVG emblem (two upstream traces converging into one crisp origin node).
- **Design Language**: Linear precision + ISA-101 industrial control-room clarity.
- **Modes**:
  - **Dark Mode (*Obsidian Control Room*)**: Deep neutral obsidian-slate surfaces (`#0A0D12` canvas, `#10151D` workspace chrome, `#161D28` elevated cards) with subtle translucent hairlines, crisp off-white text (`#F2F5FA`), and calm muted secondary ink (`#94A3B8`).
  - **Light Mode (*Luminous Porcelain*)**: Pure crisp white cards (`#FFFFFF`) over a bright neutral architectural canvas (`#F5F7FA`) with clean `#E2E8F0` hairlines and high-contrast slate ink (`#0F172A`).
- **Route Mode Separation (`impeccable`)**:
  - `/` (**Persuade — Home**): Visual-first hero above the fold (1280×800), live interactive process-loop preview, 3-beat directional left-right scroll walkthrough, 5-plant quick-launch grid, quiet close. Zero pitch-deck essays or FAQ bloat.
  - `/app` (**Operate — Simulator**): High-readability control-room console with generous open edge-label corridors, unified bottom analytics tray (Safe Setpoint Simulator + Recharts Diagnostic Timeline), crisp single-shell divider Incident Drawer, and zero duplicate primary controls.
  - `/validation` (**Read — Benchmarks**): Relocated causal-vs-threshold proof, plain-English visual benchmark bars + optional raw telemetry ledger, and interactive Validation Lab (zero FAQ clutter).
  - `/contact` (**Read — Contact & FAQ**): 3-step "How to Use Rootline" quickstart, complete Operations & Technical FAQ (`/contact#faq`, `/faq`), and pilot inquiry form (`engineering@rootline.io`).

---

## 2. Typography

- **Display & UI Sans**: `"Plus Jakarta Sans", ui-sans-serif, system-ui, -apple-system, sans-serif` (loaded via Google Fonts in `frontend/index.html`, weights 400, 500, 600, 700).
- **Telemetry & Code Mono**: `"JetBrains Mono", ui-monospace, SFMono-Regular, monospace` (loaded via Google Fonts in `frontend/index.html`, weights 400, 500, 600).
- **Rules**:
  - Display headings use tight tracking (`-0.025em`) and `600–700` weight in `Plus Jakarta Sans`.
  - Labels, badges, table headers, navigation links, and metadata use **sentence case, untracked** `Plus Jakarta Sans` (never uppercase tracked eyebrows).
  - Numeric telemetry, risk percentages, setpoints, timestamps, and IEC 61131-3 firmware diffs use `JetBrains Mono` with `font-variant-numeric: tabular-nums`.

---

## 3. Color & Semantic Contrast Rules (WCAG 2.2 AA ≥ 4.5:1)

- **One Primary Accent per View**: Signal Flame/Amber (`#EA580C` in Light Mode with `#FFFFFF` ink = `4.54:1+` contrast; `#F97316` in Dark Mode with `#0B0E14` ink = `7.8:1` contrast) — reserved for the single primary action button per screen and active fault/causal path emphasis.
- **Secondary Accent (Process Telemetry / Selection)**: Precision Cobalt (`#3B82F6` dark / `#2563EB` light).
- **Semantic States**:
  - **Nominal / Safe**: Emerald (`#34D399` dark / `#059669` light).
  - **Fault / Runaway Alarm**: Signal Crimson (`#F87171` dark / `#DC2626` light).
- **Token Hygiene**: Zero raw hex or `rgba(...)` literals outside `:root` blocks in `tokens.css`.

---

## 4. Spacing, Radii & Surface Separation

- **Strict 4px Spacing Scale**: `--space-3xs: 2px` (hairline micro only), `--space-2xs: 4px`, `--space-xs: 8px`, `--space-sm: 12px`, `--space-md: 16px`, `--space-lg: 24px`, `--space-xl: 40px`, `--space-2xl: 64px`, `--space-3xl: 96px`. Zero arbitrary off-scale values (`3px`, `5px`, `6px`, `7px`, `10px`, `11px`, `18px`).
- **Role-Differentiated Containers**:
  - Primary Canvas Nodes & Preview Cards: `10px–12px` radius, crisp `1px` perimeter hairline, subtle surface lift.
  - Controls, Inputs & Segmented Tabs: `8px` radius, clear hover/focus-visible/active states.
  - Floating Overlays & Modals: `12px` radius, clean elevation shadow in Light mode / crisp perimeter border in Dark mode (never thick `border-left` accent stripes, never card-inside-card nesting).
- **Button Hierarchy**: Exactly **one** filled primary button recipe (`.btn--primary`). Secondary, ghost, and destructive actions use refined outline or tinted surfaces.

---

## 5. Motion & Micro-Interaction Contract (`emil-design-eng`)

- **Custom Easing Curves**:
  - `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)` (snappy UI reveals, popovers, button press release)
  - `--ease-in-out: cubic-bezier(0.77, 0, 0.175, 1)` (stateful transitions)
  - `--ease-drawer: cubic-bezier(0.32, 0.72, 0, 1)` (drawers & expandable panels)
- **Frequency Law**:
  - High-frequency operator actions (sidebar switching, inspector tabs, live tick numbers, slider scrubbing): `0ms` instant or `100ms` color-only feedback.
  - Buttons: `:active { transform: scale(0.97); }` (`100ms --ease-out`).
  - Modals, popovers & Floating Incident Card: enter from `opacity: 0; transform: scale(0.96) translateY(4px)` → `1` (`180ms --ease-out`), exit faster (`120ms`). Never `scale(0)`.
  - Progress/ramp indicators: GPU-only `transform: scaleX(...)` (`transform-origin: left`). Zero `transition: all`, zero layout-property (`width`/`height`/`top`/`left`) transitions.
  - Hover transitions gated behind `@media (hover: hover) and (pointer: fine)`.
  - `@media (prefers-reduced-motion: reduce)`: collapse transform/movement animations while preserving gentle opacity/color state cues.
