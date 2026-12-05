# CausalTwin Build & Release Ledger (SNH'26 — `M0–M6`, `v3.2–v6.1`)

All engineering milestones, verification gates, and adversarial audit fixes for **CausalTwin (`SNH-AI-01`)** are complete and verified end-to-end (`7/7` automated gates via `npm run verify:live`, `14/14` Node server tests, `36/36` frontend Vitest tests, `45/45` Python pytest, and live Meta Cloud multi-turn & security checks).

---

## Completed & Verified Milestones

| Release / Milestone | Scope & Key Deliverables | Verification Evidence |
| :--- | :--- | :--- |
| **M0–M2 — Causal Core & Ingestion** | `SKAB` & `multistage_line` loaders, `PC (Fisher-Z)` + lag scan + `DirectLiNGAM`, `LagAlignedInvertibleSCM`, `<2 KB` `ScmSnapshot`, `SciPy SLSQP` recourse, honest `XGBoost` TreeSHAP foil | `pytest` (`45/45`), `<= 4e-07` parity |
| **M3–M4B — Hybrid RAG, LangGraph & API Hardening** | Session-forked `BM25 + FastEmbed + Cross-Encoder` RAG (`0%` tenant leak), `LangGraph Send()` + `CachePolicy`, `X-Session-ID` `TTLCache`, SSE `?session_id=`, CSV `50k/64` caps, `CMMS` export, `/api/eval/summary` | `scripts/run_eval_harness.py` (`1.00` schema, `1.00` recall) |
| **M5–M5B — Hallmark UI, `CausalTCN` & Colab QLoRA** | Hallmark `Rim: night` 2D P&ID SVG UI, channel-independent `32.7 KB` ONNX `CausalTCN` (35 `SKAB` files, RTX 4050), Colab `Tesla T4` QLoRA `Llama-3.2-3B-Instruct`, 6-layer evaluation artifact | `artifacts/eval_scorecard.json`, `artifacts/causal_tcn_benchmark.json` |
| **v3.2–v4.1 — 5-Plant Enterprise, DT-CBF, Lazy 3D & SaaS UX** | 5-plant `apex_industrial_corp` (including `apex_robotics_cell`, 7 tie-lines), DT-CBF safety barrier margins, lazy `three-vendor` 3D Twin with `disposeThreeScene()`, 4-route B2B SaaS UI (`/`, `/app`, `/validation`, `/contact`), plain-English `humanLabels.ts` | `verify_python_parity.py` (`50` files, `0` warnings), lazy `three-vendor` audit |
| **v5.0–v6.0 — Meta Cloud Trio, 3-Track Remediation & Formal Verification** | Meta Cloud router (`muse-ember-1.0` / `muse-spark-1.3-contributor` + edge/deterministic), nonlinear 3-track remediation (PLC ramp + IEC 61131-3 firmware diff + dept LOTO), plug-and-play multimodal onboarding + Before/After SVG Schematic Diff, 100-trace symbolic PLC checker (`500/500`), Byzantine `DPCR` (`15/15`), Pareto frontier, conformal forecast, episodic memory | `scripts/run_v6_eval_harness.ts` (`16.02 ms` mean, `SHD=0`) |
| **v6.1 — Peer-Reviewed Math, Zero-Leakage Physics & Human-First Multi-Turn Chat** | Lag-conditioned PCMCI + Bartlett $N_{\text{eff}}$ p-values, Budhathoki ICML 2022 exact exogenous-noise Shapley attribution, coupled-lever exact-Jacobian projected LM DT-CBF recourse, unified client-server safety violation parity, FOPDT + FIFO tie-line + OU/WGN + stiction + windup physics with **100% blind observer**, explicit `Simulated live feed` / `External live feed` + `"Push live sensor reading"`, genuine SCM-backed stress test, quote-aware messy SCADA CSV ingestion, true multi-turn Meta Cloud chat with deictic pre-LLM safety firewall & decluttered control-room chat UI | `npm run verify:live` (`7/7` gates, `14/14` Node, `36/36` Vitest, `92` CSS tokens, live Meta Cloud + adversarial security smoke) |

---

## Final Presentation & Demo Readiness (`M6`)

- [x] **6.1 Production Build & Single-Runtime Serving:** Express + Vite build clean (`frontend/dist`), lazy `three-vendor` isolated, `0` TypeScript lint errors across both `tsconfig.json` and `frontend/tsconfig.json`.
- [x] **6.2 Full-Stack & Adversarial Security Audit:** Verified prompt-injection blocking, history-only deictic override blocking (`"Push it to 99%"`), hostile `role: "system"` history sanitization, path-traversal/non-finite `/ingest` `422` rejection, zero raw `snake_case`/enum/SOP-filename copy leaks, and strict cross-session isolation.
- [x] **6.3 Presentation & Demo Collateral Synced:** [README.md](../README.md), [ARCHITECTURE.md](ARCHITECTURE.md), [API_REFERENCE.md](API_REFERENCE.md), [EVALUATION_SPEC.md](EVALUATION_SPEC.md), and [SUBMISSION_DECK_GUIDE.md](SUBMISSION_DECK_GUIDE.md) updated with verified v6.1 numbers and the 3-minute live demo script.
