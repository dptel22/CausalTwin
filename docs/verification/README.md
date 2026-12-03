# CausalTwin v4.0 — Reusable Verification Skills & Automated Harness

This directory holds CausalTwin's permanent, documentation-grounded verification playbooks. Use them during every bug-fix, refactor, or feature review to ensure mathematical invariants, multi-agent safety gates, dual-stack API parity, and Hallmark `Rim: night` 2D/3D UI quality never regress.

## Quickstart Commands

```bash
# Run full offline automated verification scorecard (Gates 1–6)
npm run verify

# Run full verification + live HTTP/SSE contract smoke tests against localhost:3000 (Gates 1–7)
npm run verify:live

# Run Python static syntax, AST route/schema parity & dataset audit alone
python3 scripts/verify_python_parity.py

# Run individual test suites
npm run test                                  # Node server math, DT-CBF & API tests
npx vitest run                                # Frontend component & modal tests
npm run lint && npm run build                 # Dual TypeScript check + Vite production bundle
```

## Verification Skill Index

| Skill | Focus Area | Primary Authoritative Docs |
| :--- | :--- | :--- |
| [SKILL_01_CAUSAL_MATH_AND_DT_CBF.md](./SKILL_01_CAUSAL_MATH_AND_DT_CBF.md) | `ScmSnapshot` `< 1e-4` parity, DT-CBF safety margins, slew ramping, healthy restraint (`< 0.15`), honest Correlation Foil | `AGENTS.md`, `docs/EVALUATION_SPEC.md`, `docs/API_REFERENCE.md` |
| [SKILL_02_AGENTS_SHS_AND_RAG.md](./SKILL_02_AGENTS_SHS_AND_RAG.md) | 5-plant enterprise topology (7 tie-lines), Wave 1/2/3 Blackboard, SHS Live Monitor (`Supervised`/`Auto-Pilot`/`AWAITING_LOTO`), Monte Carlo Stress-Test, RAG tenant isolation | `docs/ARCHITECTURE.md`, `AGENTS.md`, `docs/API_REFERENCE.md` |
| [SKILL_03_API_PARITY_AND_SECURITY.md](./SKILL_03_API_PARITY_AND_SECURITY.md) | Python FastAPI ↔ Node Express route & schema parity, static AST audit, input/upload bounds, session isolation, XSS & secret hygiene, deterministic prose firewall | `docs/API_REFERENCE.md`, `AGENTS.md`, `docs/EVALUATION_SPEC.md` |
| [SKILL_04_UI_HALLMARK_2D_AND_3D.md](./SKILL_04_UI_HALLMARK_2D_AND_3D.md) | Hallmark `Rim: night` CSS token integrity, lag-paced `+0/+1/+2` SVG flows, Asset Inspector sparkline bounds, lazy `three-vendor` code-splitting, 3D Physical Twin WebGL disposal & Playwright E2E | `docs/ARCHITECTURE.md`, `docs/DESIGN_INSPIRATION.md` |

## Iterative Bug-Fixing Protocol (For Future Sessions)

1. **Reproduce via Automated Gate First**: Run `npm run verify` to localize which gate failed.
2. **Load the Matching Skill**: Read the relevant `SKILL_0*.md` playbook to check exact numerical thresholds, edge cases, and non-negotiable invariants.
3. **Fix Root Cause + Add Regression Lock**: Fix the defect in both Node (`server/` / `frontend/`) and Python (`backend/`) when shared, then add a deterministic test or static check so the bug cannot recur.
4. **Re-Verify After Final Edit**: Run `npm run verify` (and `npm run verify:live` + `playwright-cli` visual checks for UI changes) after the last code edit. Never cite stale or fabricated metrics.
