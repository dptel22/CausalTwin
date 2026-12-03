# CausalTwin (`SNH-AI-01`) — Skills & MCP Servers Routing Playbook

This playbook audits **every installed skill and MCP server** in the active development environment and defines which exact skill + MCP pair fits each CausalTwin engineering task—and which tools are intentionally excluded to avoid bloat and context drift.

---

## 1. Per-Task Verdict: Best Skill + Best MCP

| Engineering Task | Best Skill(s) | Best MCP Server(s) | Why This Pairing Fits |
| :--- | :--- | :--- | :--- |
| **1. Architecture, Scope & Adversarial Design Critique** | `ponytail`<br>`hackathon-engineer`<br>`brainstorming` | *(Use EGM Subagents — no MCP needed)* | `ponytail` enforces the YAGNI Decision Ladder against over-engineering; `hackathon-engineer` runs the 5-Point Failure Analysis and aligns decisions with the SNH'26 AI Track rubric; `brainstorming` frames trade-offs before implementation. |
| **2. Fresh-Eyes Multi-Agent Specification & Code Audits** | **Elephant-Goldfish Model (`EGM`)** (`egm-design`, `egm-zoom-out`, `egm-inventive-catalyst`, `egm-codebase-details`, `egm-implementation-readiness`, `egm-structural`, `egm-style`, `egm-comprehension`)<br>`claude-code-review`<br>`requesting-code-review`<br>`receiving-code-review` | `gitnexus` (`impact`, `context`, `shape_check`) *(for large cross-module changes)* | Fresh-context Goldfish subagents catch hidden contradictions (like Three.js bloat or TF-IDF-vs-FastEmbed honesty gaps) without anchoring bias; `claude-code-review` + `requesting-code-review` act as mandatory milestone gates; `gitnexus` maps call-site blast radius across refactored Python modules. |
| **3. Backend Causal Discovery, SCM, Recourse & Ingestion (`M4B`)** | `ml-engineer` (`18-ml-engineer`)<br>`python-testing-patterns`<br>`test-driven-development`<br>`systematic-debugging`<br>`verification-before-completion` | `gitnexus` *(optional impact/shape check)* | `18-ml-engineer` keeps ML/statistical assumptions validated at every stage; `python-testing-patterns` & `test-driven-development` drive strict fixture/edge-case coverage in `pytest`; `verification-before-completion` blocks unverified success claims until `pytest` and the harness pass on final edits. |
| **4. GPU Preflight, `CausalTCN` & Colab T4 QLoRA Training (`M5B`)** | `ml-hardware-preflight`<br>`trl-training`<br>`hf-mem`<br>`huggingface-local-models`<br>`huggingface-datasets` | `colab-proxy-mcp` (`open_colab_browser_connection`)<br>`huggingface` (`hf_whoami`, `hub_repo_search`, `hub_repo_details`, `hf_fs`) | `ml-hardware-preflight` verifies free VRAM (`5498 MiB` on local RTX 4050) before running Track A `CausalTCN`; `colab-proxy-mcp` offloads Linux QLoRA (`Llama-3.2-3B-Instruct`, avoiding Windows `unsloth`/`triton` instability) to Colab T4 16 GB; `trl-training` governs `SFTTrainer` + `train_on_responses_only`; `huggingface-local-models` & `hf-mem` verify `Q4_K_M` GGUF sizing; `huggingface` MCP manages LoRA/GGUF Hub pushes. |
| **5. Inbuilt AI Eval, Schema Validation & Token Metering** | `ai-eval-and-schema-harness`<br>`verification-before-completion` | *(Optional LLM-as-a-Judge via Meta Llama API over `openai` SDK)* | `ai-eval-and-schema-harness` enforces deterministic Pydantic v2 schema validity, `TTFT`, `tok/s`, and regression gates across local GGUF and cloud Meta Llama endpoints (`docs/EVALUATION_SPEC.md`). |
| **6. 2D P&ID Causal Schematic Frontend (`M5` — `frontend/`)** | `hallmark` *(explicitly active)*<br>`frontend-design`<br>`react-best-practices`<br>`modern-web-guidance` | `playwright` (`browser_navigate`, `browser_snapshot`, `browser_take_screenshot`, `browser_console_messages`, `browser_network_requests`, `browser_click`) | `hallmark` supplies our approved `Rim: night` design language (`0px` radius, `1px` hairlines, Switzer + Geist Mono, orange/sky-blue signals) and `sloplint --scope app --render`; `frontend-design` maintains visual hierarchy for `/`, `/app`, `/about`; `react-best-practices` eliminates request waterfalls and slider re-render jank; `playwright` verifies live DOM state, console errors (`= 0`), network calls, and desktop/mobile layout visually. |
| **7. Live Web & API Documentation Research (Meta Llama API, Benchmarks)** | `keenable-web` | `keenable_keenable` (`search_web_pages`, `fetch_page_content`)<br>`parallel_parallel-search` (`web_search`, `web_fetch`) | `keenable_keenable` retrieves official API schemas and endpoints (e.g., `https://api.llama.com/compat/v1/`, `response_format: json_schema`, multimodal `image_url`); `parallel_parallel-search` synthesizes multi-paper and benchmark trade-offs (`fp16` + `PagedAdamW` QLoRA, quantization choices, vector DB footprints). |
| **8. Binary & PDF/Office Document Parsing** | `using-superpowers` | `markitdown` (`convert_to_markdown`) | Mandatory per global workspace rules whenever inspecting `.pdf`, `.docx`, `.pptx`, `.xlsx`, or `.zip` artifacts (including generated SNH'26 submission slides or PDF SOP test docs) before reading or summarizing. |
| **9. Container Packaging & Cloud Demo Hosting (`M6`)** | `deployments-cicd`<br>`env-vars`<br>`huggingface-spaces` *(if hosting a mirror)* | `railway_mcp` *(for single-worker Docker backend)* | `railway_mcp` inspects deployment logs, environment variables (`LLAMA_API_KEY`, `CAUSALTWIN_RAG_MODE=auto`), and RSS memory for `--workers 1` Dockerized FastAPI; `deployments-cicd` + `env-vars` handles static/SSR `frontend/` deployment on Vercel if split from backend. *(Local Docker + FastAPI static serving remains the primary zero-dependency demo path.)* |
| **10. Slide Deck Creation (`M6` — Final Pitch)** | `gslides` *(only if authoring in Google Slides)* | `markitdown` *(to inspect `.pptx` exports)* | Maps our verified scorecard from [SUBMISSION_DECK_GUIDE.md](SUBMISSION_DECK_GUIDE.md) directly into the 5-section SNH'26 PPT format. |

---

## 2. Parallel Agent Quick-Reference Routing

To keep **Backend Agent** and **Frontend Agent** focused during parallel execution:

| Agent Track | Mandatory Skills to Load First | Recommended MCPs | Must Avoid |
| :--- | :--- | :--- | :--- |
| **Backend Agent (`M4B` / `M5B`)** | `ponytail`, `ml-engineer`, `python-testing-patterns`, `ml-hardware-preflight`, `trl-training`, `ai-eval-and-schema-harness`, `verification-before-completion`, `claude-code-review`, `requesting-code-review` | `colab-proxy-mcp`, `huggingface`, `keenable_keenable`, `markitdown`, `gitnexus` | Editing `frontend/`; introducing `Three.js` helpers; using Windows local `unsloth` on 6 GB VRAM; letting an LLM alter `SLSQP` outputs. |
| **Frontend Agent (`M5`)** | `hallmark`, `frontend-design`, `react-best-practices`, `modern-web-guidance`, `verification-before-completion` | `playwright` | Editing `backend/`; installing `three`, `@react-three/fiber`, `@react-three/drei`, or GLB loaders; inventing numbers outside backend JSON responses; ignoring `X-Session-ID` or `?session_id=` on SSE. |

---

## 3. Secondary / Standby & Intentionally Excluded Tools

### Standby (Use Only If Explicitly Triggered)
- **`kaggle` MCP & `kaggle-cli` skill:** Backup cloud GPU option for QLoRA if Colab T4 hits session quota limits (currently blocked until Kaggle API token is configured; Colab T4 via `colab-proxy-mcp` is primary).
- **`run-workflow` / `dispatching-parallel-agents` / `subagent-driven-development`:** Use when executing independent multi-file verification sweeps; keep normal targeted implementation single-agent or paired across Backend vs. Frontend tracks.
- **`graphify`:** Optional codebase graph overview when onboarding a new contributor; `AGENTS.md` + `docs/ARCHITECTURE.md` already serve as exact repo maps.

### Intentionally Not Used for CausalTwin (`SNH-AI-01`)
- **`databricks-*` (23 skills):** Enterprise lakehouse/Spark/Lakeview stack does not match CausalTwin's single-container Python architecture (`370.07 MB` RSS in `bm25_tfidf` mode; ONNX RSS pending `M4B.1`).
- **`catalyst-*` (13 skills):** Zoho Catalyst serverless/NoSQL abstractions do not match CausalTwin's long-lived stateful `TTLCache` + SSE + NumPy/SLSQP engine.
- **`postgres` MCP & `databricks-lakebase`:** External relational databases are deferred to Enterprise Phase 2; hackathon state stays isolated per judge in `SESSION_STORE` (`TTLCache`).
- **`linear_linear`, `gmail`, `gdrive` MCPs:** Project management/email tooling adds zero value to the technical codebase or judging rubric.
- **`gemini-api-*`, `ai-sdk`, `chat-sdk`, `vercel-agent`, `vercel-sandbox`:** Superseded by our direct **OpenAI-compatible Meta Llama API** (`$147` credits, `Llama-4-Maverick-17B-128E-Instruct-FP8` + `Llama-3.3-8B/70B-Instruct`) + **Colab T4 QLoRA `Llama-3.2-3B-Instruct`**.
- **`transformers-js`:** Browser slider evaluation targets `<0.2 ms` (`M5`) via deterministic TypeScript `evaluateScmSnapshot()` (`<= 4e-07` Python parity verified in `M4`); running browser WebGPU transformers would consume RAM for zero accuracy gain.
- **`reverse-engineer-anything`, `tutor`, `tutor-setup`, `rederive`, `learn-from-code`, `vault-*`:** Educational/reverse-engineering workflows outside product delivery.

---

## 4. Permanent Project Verification Skills & Automated Harness (`v4.0`)

For all ongoing code review, regression triage, and bug-fixing sessions, pair the domain verification playbooks in [`docs/verification/`](verification/README.md) with the single-command automated runner:

| Verification Skill | Command / Gate | Primary Coverage |
| :--- | :--- | :--- |
| [SKILL_01_CAUSAL_MATH_AND_DT_CBF.md](verification/SKILL_01_CAUSAL_MATH_AND_DT_CBF.md) | `npm run test` (Gate 4) | `ScmSnapshot` `< 1e-4` parity, DT-CBF barrier margins, slew limits, healthy restraint (`< 0.15`), honest Foil |
| [SKILL_02_AGENTS_SHS_AND_RAG.md](verification/SKILL_02_AGENTS_SHS_AND_RAG.md) | `npm run verify:live` (Gate 7) | 5-plant enterprise (7 tie-lines), Wave 1/2/3 Blackboard, SHS `Auto-Pilot` / `AWAITING_LOTO`, Stress-Test bounds, `0%` cross-tenant RAG leak |
| [SKILL_03_API_PARITY_AND_SECURITY.md](verification/SKILL_03_API_PARITY_AND_SECURITY.md) | `python3 scripts/verify_python_parity.py` (Gate 1) | Stdlib Python `py_compile`, FastAPI ↔ Express AST route & Pydantic schema parity, upload/CSV caps, XSS & secret hygiene |
| [SKILL_04_UI_HALLMARK_2D_AND_3D.md](verification/SKILL_04_UI_HALLMARK_2D_AND_3D.md) | `npm run verify` (Gates 2, 5, 6) + `playwright-cli` | Hallmark `Rim: night` CSS tokens, lag-paced `+0/+1/+2` flows, sparkline bounds, lazy `three-vendor` isolation, 3D WebGL disposal & mobile layout |

