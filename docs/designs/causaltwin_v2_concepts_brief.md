# CausalTwin V2 (`SNH-AI-01`) — Core Upgrades, Custom Models & 2D P&ID Interface

* **Author:** Dhruv (`dptel22`)
* **Date:** 2026-12-01
* **Status:** Consensus Finalized (Post Goldfish Review)

---

## Overview

CausalTwin separates upstream causes of factory downtime from downstream sensor symptoms, computes safety-bounded control adjustments via **Sequential Least Squares Programming (`SLSQP`)**, and grounds maintenance actions in indexed PDF and Markdown Standard Operating Procedure (`SOP`) manuals. The core causal engine (`M0–M4` completed backend foundation) runs today and passes `11/11` backend tests.

To ship an end-to-end **SpectoV National Hackathon 2026 (`SNH'26`) AI Track** system before the December 6 submission deadline—while allowing one Backend Agent (`M4B` + `M5B`) and one Frontend Agent (`M5`) to work simultaneously—this V2 upgrade replaces the earlier 3D WebGL UI plan with a 2D interactive Piping and Instrumentation Diagram (`P&ID`) causal schematic, integrates the Meta Llama API (`$147` available credits), makes our temporal failure encoder work on arbitrary CSV column counts, moves Quantized Low-Rank Adaptation (`QLoRA`) fine-tuning to Google Colab T4 Linux, and exposes an automated 6-layer evaluation scorecard directly inside the UI.

Target consumers are:
1. Plant reliability and Programmable Logic Controller (`PLC`) control engineers diagnosing multi-stage line drops or onboarding custom plant CSVs and P&ID drawings.
2. Hackathon AI Track judges inspecting exact causal vs. correlation math, token telemetry, custom model ablations, and live UI-to-backend parity.

---

## Analysis

A multi-lens Goldfish audit (`egm-design` architecture critic, `egm-zoom-out` complexity minimizer, and `egm-inventive-catalyst` trade-off resolver) surfaced five concrete flaws in the earlier plan and resolved each:

1. **Visualization Contradiction (3D Cost vs. Rubric Weight):**
   Building a procedural/GLB Three.js factory floor eats the largest slice of remaining build hours while contributing zero points to the official 10-item [SNH'26 AI Track checklist](../SUBMISSION_DECK_GUIDE.md). Earlier [ARCHITECTURE.md](../ARCHITECTURE.md) sections even contradicted each other (`§4.0` mandated Three.js immediately while `§4.6` deferred it behind WebGL checks). Switching to a **2D Hallmark `Rim: night` Interactive Industrial P&ID / Causal Flow Schematic** (pure SVG + HTML + client-side `dagre` layout) gives operators immediate visual distinction—moving sky-blue causal pulses, lag badges, on-node counterfactual sliders (`<0.2 ms` browser drag target), and ruled-hatch suppressed alarms—without WebGL overhead or GLB asset dependencies.
2. **RAG Honesty & Docker Cold-Start Contradiction:**
   Earlier docs cited `FastEmbed` ONNX (`BAAI/bge-small-en-v1.5` + `Xenova/ms-marco-MiniLM-L-6-v2`) on the AI checklist while reporting `82.98 ms` latency measured under `CAUSALTWIN_RAG_MODE=bm25_tfidf` fallback mode. `Dockerfile` also left `/app/.fastembed_cache` empty, risking first-query model download stalls during live judging. Pre-baking ONNX weights during the Docker build and publishing side-by-side real-neural (`auto`) vs. offline (`bm25_tfidf`) benchmarks resolves both the operational stall and the reporting mismatch.
3. **Domain-Locked Temporal Encoder (`Conv1d(8)`) Contradiction:**
   A fixed 8-channel `CausalTCN` only runs on Skoltech `SKAB` (`C = 8` sensors) and fails when a user uploads a 4-column or 14-column CSV without a failure label column. Making the architecture **channel-independent and permutation-invariant**—shared dilated 1D convolutions over standardized sensor level and step delta `(z_t, Δz_t)` (`in_channels=2`) plus `[max_c, mean_c, std_c]` cross-channel pooling and validation temperature scaling clamped to `[0.01, 0.99]`—keeps an estimated `< 2 min` training target on local RTX 4050 across all 35 real `SKAB` files while supporting arbitrary factory CSV schemas (`C >= 2`).
4. **LLM Accuracy vs. Operational Grounding (Meta Llama API + Colab QLoRA):**
   Giving an LLM direct authority over causal edges or actuator setpoints violates plant safety. Keeping the **Deterministic Math Firewall** lets the Meta Llama API (`LLAMA_API_KEY`, estimated `< $5` spend across hackathon and judging) serve three industrial workflows without math drift: (a) multimodal P&ID diagram parsing (`Llama-4-Maverick-17B-128E-Instruct-FP8`) constrained strictly to uploaded CSV column headers, (b) natural-language operator copilot (`Llama-3.3-8B-Instruct` / `Cerebras-Llama-4-Scout-17B-16E-Instruct`) with deterministic fallback, and (c) prose diversity generation for 500 verified Supervised Fine-Tuning (`SFT`) rows distilled on **Google Colab T4 (16 GB Linux)** into `Llama-3.2-3B-Instruct` (`Q4_K_M` GGUF, for air-gapped factory environments without outbound internet access) and audited by `Llama-3.3-70B-Instruct` as LLM-as-a-Judge.
5. **Browser `EventSource` Header Limitation & Import Clarity:**
   Native browser `EventSource` cannot attach `X-Session-ID` headers, breaking per-judge isolation during SSE live playback. Adding a `?session_id=` query fallback, stateless `?preview=true` CSV import transparency (`"What we assumed"`), `DELETE /api/factories/{id}` cleanup for committed custom factories, explicit `50,000`-row / `64`-column CSV bounds, and 1-click Computerized Maintenance Management System (`CMMS`) work-order export creates an auditable plant engineering workflow.

---

## Goals vs. Non-Goals

* **In-Scope Goals:**
  * Ship a frozen contract enabling simultaneous **Backend Agent (`M4B`/`M5B`)** and **Frontend Agent (`M5`)** execution with zero overlapping file edits.
  * Ship a 3-page Hallmark `Rim: night` frontend (`/`, `/app`, `/about`) centered on an interactive 2D P&ID causal schematic, target `<0.2 ms` client `ScmSnapshot` sliders, recovery/copilot terminal, truthful import modal, and 1-click CMMS export.
  * Integrate Meta Llama API (`POST /api/copilot/chat`, `POST /api/factories/import-pid`, LLM-as-a-Judge) under deterministic schema and setpoint checks with offline fallbacks.
  * Train and benchmark the channel-independent `CausalTCN` (local RTX 4050, 35 SKAB files) and Colab T4 QLoRA `Llama-3.2-3B-Instruct` (`Q4_K_M` GGUF) with zero fabricated metrics.
  * Surface live automated evaluation telemetry (`GET /api/eval/summary`) directly in `/about`.
* **Out-of-Scope Non-Goals:**
  * Three.js, `@react-three/fiber`, GLB upload/parsing, or CAD/BIM/STEP/IFC rendering.
  * Replacing per-session `fork_for_session()` NumPy + `BM25Okapi` RAG with external vector databases (`LanceDB`, `Qdrant`, `sqlite-vec`) or external state stores (`Redis`, `Postgres`) during the Dec 1–6 hackathon build.
  * Running Windows local `unsloth`/`triton` QLoRA training inside 6 GB RTX 4050 VRAM.
  * Autonomous closed-loop PLC writes without human work-order approval.

---

## Alternatives Weighed

1. **Three.js / `@react-three/fiber` 3D Isometric Factory Floor:** Rejected by author: consumes the majority of remaining build time on geometry, camera controls, and WebGL disposal while adding zero AI-track rubric points compared to an interactive 2D P&ID schematic.
2. **Migrating In-Memory NumPy Vector Store to `LanceDB` / `sqlite-vec` / `Qdrant`:** Rejected by author: existing per-session `fork_for_session()` (copy-on-write index slice per judge session) NumPy + `BM25Okapi` RAG (`<= 1,000` SOP chunks per session) already achieves `0%` cross-session leaks inside a single container; external vector DBs add migration risk with no latency gain at hackathon SOP scale (`LanceDB` deferred to Enterprise Phase 2).
3. **Fixed 8-Channel `Conv1d(8)` `CausalTCN`:** Rejected by author: locks the trained ONNX model to Skoltech SKAB's 8 sensors and fails on arbitrary user-uploaded CSVs.
4. **Local Windows 6 GB RTX 4050 QLoRA Fine-Tuning (`Qwen3`):** Rejected by author: Windows `bitsandbytes`/`triton` fragility and tight 6 GB headroom create unnecessary environment risk when zero-cost Colab T4 Linux (16 GB VRAM) completes `Llama-3.2-3B-Instruct` QLoRA in an estimated ~25 minutes without local VRAM contention.
5. **Allowing LLMs to Infer Causal Edges or Override `SLSQP` Setpoints:** Rejected by author: violates industrial safety guarantees and risks invalid physics; deterministic Peter-Clark (`PC`) + Linear Non-Gaussian Acyclic Model (`DirectLiNGAM`) + `SLSQP` remains the single mathematical source of truth.

---

## Key Decisions & Staging for Next Steps

* **UI Architecture:** Hallmark `Rim: night` 2D Interactive P&ID Causal Schematic + `/`, `/app`, `/about`.
* **Telemetry Encoder:** Channel-Independent `CausalTCN` (`in_channels=2`, `[max, mean, std]`, temperature scaled `[0.01, 0.99]`), 3-way benchmarked on SKAB experiment-level splits.
* **Generative Stack:** Meta Llama API (`Llama-4-Maverick-17B-128E-Instruct-FP8`, `Llama-3.3-8B-Instruct` / `Cerebras-Llama-4-Scout-17B-16E-Instruct`, `Llama-3.3-70B-Instruct` judge) + Colab T4 QLoRA `Llama-3.2-3B-Instruct` (`Q4_K_M` GGUF + HF Hub).
* **API & Ops Upgrades:** SSE `?session_id=` query fallback, stateless `?preview=true` import transparency, `DELETE /api/factories/{id}` for committed custom factories, CSV `50k/64` caps, `POST /api/export/work-order`, `GET /api/eval/summary`, session-safe `LangGraph CachePolicy`, pre-baked `FastEmbed` ONNX weights.
* **Next Step:** Handed into formal technical design specification in [causaltwin_v2_design.md](causaltwin_v2_design.md).
