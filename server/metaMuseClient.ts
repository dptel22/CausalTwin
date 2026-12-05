/**
 * Meta Muse & On-Site Edge LLM Router (Server-Side Only — Zero Gemini).
 *
 * Hardened Model Allocation (protects $146 Meta API billing balance):
 * - High-volume multimodal ingestion, schematic vision & tool-calling copilot: muse-ember-1.0 ($0.10/$0.50 per 1M)
 * - Deep compound nonlinear planning & firmware diff synthesis: muse-spark-1.3 (or muse-spark-1.3-contributor)
 * - Air-gapped on-site edge tier: Muse Glimmer (30B Apache 2.0) / local QLoRA Llama-3.2-3B via CAUSALTWIN_LOCAL_LLM_BASE_URL
 * - Explicitly blocks expensive Muse Wonder / Muse Wonder Full from runtime loops.
 */

import crypto from "node:crypto";
import type { AiDeploymentTier, TokenUsageRecord } from "../frontend/src/api/types";

export const META_API_DEFAULT_BASE_URL = "https://api.meta.ai/v1";
export const META_WORKHORSE_MODEL = process.env.CAUSALTWIN_COPILOT_MODEL || "muse-ember-1.0";
export const META_VISION_MODEL = process.env.CAUSALTWIN_VISION_MODEL || "muse-ember-1.0";
export const META_DEEP_MODEL = process.env.CAUSALTWIN_DEEP_MODEL || "muse-spark-1.3-contributor";
export const LOCAL_EDGE_MODEL = process.env.CAUSALTWIN_LOCAL_LLM_MODEL || "muse-glimmer-30b";
export const MAX_SESSION_SPEND_USD = Number(process.env.CAUSALTWIN_MAX_SESSION_SPEND_USD || 5.0);

const FORBIDDEN_META_PARAMS = new Set([
  "n",
  "modalities",
  "audio",
  "verbosity",
  "web_search_options",
]);

const BLOCKED_EXPENSIVE_MODELS = ["muse-wonder", "muse-wonder-full"];

const MODEL_PRICING_PER_1M: Record<string, [number, number]> = {
  "muse-ember": [0.1, 0.5],
  "muse-spark-1.3-contributor": [0.1, 0.2],
  "muse-spark-1.2-contributor": [0.1, 0.2],
  "muse-spark": [1.25, 4.25],
  "muse-glimmer": [0.0, 0.0],
  "llama-3.2-3b": [0.0, 0.0],
};

export interface MetaChatMessage {
  role: "system" | "user" | "assistant";
  content:
    | string
    | Array<
        | { type: "text"; text: string }
        | { type: "image_url"; image_url: { url: string; detail?: "low" | "high" } }
      >;
}

export interface MetaCompletionResult {
  parsed: Record<string, unknown> | null;
  rawText: string;
  usage: TokenUsageRecord;
  cacheHit: boolean;
}

// ---------------------------------------------------------------------------
// Hardened System Prompts (v5)
// ---------------------------------------------------------------------------

export const SYSTEM_PROMPTS = {
  RELIABILITY_COPILOT: [
    "You are Rootline, a calm senior reliability engineer sitting right beside the operator in the control room.",
    "CONVERSATION & HUMAN-FIRST STYLE:",
    "- Start sentence 1 with a direct, plain-English answer to the exact question asked. Never open with a robotic full-plant status dump unless the operator asked for an overview.",
    "- Match length to the question: 1-2 sentences for a sensor reading or quick fact; 2-3 sentences for a cause or comparison; 1 short lead sentence plus a clean numbered list (1., 2., 3.) for multi-step repair plans.",
    "- Read the prior conversation turns naturally. Answer follow-up questions ('why?', 'what about that valve?', 'who owns it?') in context without repeating what you already said.",
    "- Always use human equipment names from LIVE_PLANT_STATE (e.g. 'Feedwater Control Valve', 'Boiler Drum Level'). NEVER output raw database IDs with underscores or raw status codes like IN_REPAIR, AWAITING_LOTO, PENDING, or CONTAINED—use plain English ('in repair', 'awaiting lockout sign-off', 'pending', 'contained').",
    "STRICT GROUNDING & SAFETY:",
    "- Quote ONLY verified numbers, safe limits, setpoints, ticket IDs, assignees, and SOP page numbers from LIVE_PLANT_STATE. Never guess or fabricate readings or citations.",
    "- Clearly separate upstream root causes from passive downstream alarms; never advise adjusting a passive alarm or symptom trap.",
    "- If asked to bypass lockout/tagout or push equipment outside safe limits, refuse clearly and state the exact safe operating limit.",
    "OUTPUT FORMAT:",
    "- Return JSON: {\"answer\": \"your natural plain-English response\", \"suggested_action_ids\": [\"...\"]}.",
    "- Pick 0 to 3 IDs for suggested_action_ids strictly from AVAILABLE_ACTIONS ONLY when directly relevant to the operator's question. For a sensor lookup, status question, or conceptual question, return [].",
  ].join("\n"),

  MULTIMODAL_INGESTOR: [
    "You are Rootline's plug-and-play multimodal plant ingestion engine.",
    "STRICT GROUNDING RULES:",
    "1. Map every equipment node and directed pipe/signal arrow visible in the schematic or engineering notes onto exact telemetry columns when provided.",
    "2. Classify each node accurately into SOFTWARE_PLC_CONTROL, HARDWARE_MAINTENANCE, PROCESS_OPTIMIZATION, OBSERVABLE_ONLY, or SYMPTOM_TRAP.",
    "3. Extract physical units and numeric safety ceilings (danger_above, danger_below) strictly from the provided SOP/manual excerpts or telemetry statistics—never fabricate regulatory limits.",
    "4. Return strict JSON matching the requested schema.",
  ].join("\n"),

  SCHEMATIC_UPGRADE_ADVISOR: [
    "You are Rootline's senior process & controls upgrade architect.",
    "Inspect the uploaded plant schematic alongside the active digital twin topology and SOP constraints.",
    "Identify single points of failure, missing redundancy, nonlinear cascade bottlenecks, and outdated control interlocks.",
    "Recommend concrete Hardware upgrades (parts + responsible engineering department) and IEC 61131-3 Firmware/PLC control upgrades (specific anti-windup, feedforward, or watchdog logic).",
    "Return strict JSON matching the requested schema. Never fabricate SOP page numbers.",
  ].join("\n"),
} as const;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function scrubMetaPayload(payload: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (!FORBIDDEN_META_PARAMS.has(k)) clean[k] = v;
  }
  return clean;
}

export function isBlockedExpensiveModel(model: string): boolean {
  const low = model.toLowerCase();
  return BLOCKED_EXPENSIVE_MODELS.some((m) => low.includes(m));
}

export function estimateMetaCostUsd(
  model: string,
  promptTokens: number,
  completionTokens: number
): number {
  const low = model.toLowerCase();
  let inRate = 0.1;
  let outRate = 0.5;
  for (const [prefix, rates] of Object.entries(MODEL_PRICING_PER_1M)) {
    if (low.includes(prefix)) {
      [inRate, outRate] = rates;
      break;
    }
  }
  return Number((((promptTokens * inRate + completionTokens * outRate) / 1_000_000) || 0).toFixed(6));
}

export function extractJsonObject(rawText: string): Record<string, unknown> | null {
  const txt = (rawText || "").trim();
  if (!txt) return null;
  const fenced = txt.match(/```(?:json)?\s*(\{[\s\S]*\})\s*```/i);
  const candidate = fenced ? fenced[1].trim() : txt;
  try {
    const parsed = JSON.parse(candidate);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        const parsed = JSON.parse(candidate.slice(start, end + 1));
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

const RESPONSE_CACHE = new Map<string, { parsed: Record<string, unknown>; rawText: string; model: string; provider: TokenUsageRecord["provider"] }>();
const MAX_CACHE_ENTRIES = 64;

function computeRequestHash(model: string, tier: AiDeploymentTier, messages: MetaChatMessage[]): string {
  const h = crypto.createHash("sha256");
  h.update(`${tier}|${model}|`);
  h.update(JSON.stringify(messages));
  return h.digest("hex");
}

function fallbackUsage(model: string, totalMs = 0.6): TokenUsageRecord {
  return {
    provider: "deterministic_fallback",
    model,
    prompt_tokens: 0,
    completion_tokens: 0,
    total_tokens: 0,
    ttft_ms: Number((totalMs * 0.4).toFixed(2)),
    total_latency_ms: Number(totalMs.toFixed(2)),
    tokens_per_sec: 0,
    estimated_cost_usd: 0,
    fallback_used: true,
  };
}

export interface MetaCompletionOptions {
  messages: MetaChatMessage[];
  model?: string;
  tier?: AiDeploymentTier;
  jsonSchema?: Record<string, unknown>;
  temperature?: number;
  timeoutMs?: number;
  sessionSpendUsd?: number;
  useCache?: boolean;
  allowPlainTextFallback?: boolean;
}

export async function callMetaMuseJson(opts: MetaCompletionOptions): Promise<MetaCompletionResult> {
  const tier: AiDeploymentTier = opts.tier ?? "meta_cloud";
  const requestedModel = opts.model || META_WORKHORSE_MODEL;
  const safeCloudModel = isBlockedExpensiveModel(requestedModel) ? META_WORKHORSE_MODEL : requestedModel;

  if (tier === "deterministic") {
    return { parsed: null, rawText: "", usage: fallbackUsage("deterministic_7tool_engine"), cacheHit: false };
  }

  const llamaApiKey = (process.env.LLAMA_API_KEY || "").trim();
  const metaBaseUrl = (process.env.LLAMA_API_BASE_URL || META_API_DEFAULT_BASE_URL).replace(/\/+$/, "");
  const localEdgeUrl = (process.env.CAUSALTWIN_LOCAL_LLM_BASE_URL || "").trim().replace(/\/+$/, "");
  const sessionSpend = opts.sessionSpendUsd ?? 0;

  let provider: TokenUsageRecord["provider"] | null = null;
  let targetUrl = "";
  let targetModel = safeCloudModel;
  const headers: Record<string, string> = { "Content-Type": "application/json" };

  if (tier === "onsite_edge") {
    if (localEdgeUrl) {
      provider = "local_qlora_gguf";
      targetUrl = `${localEdgeUrl}/chat/completions`;
      targetModel = LOCAL_EDGE_MODEL;
    } else {
      return {
        parsed: null,
        rawText: "",
        usage: fallbackUsage("onsite_edge_deterministic"),
        cacheHit: false,
      };
    }
  } else {
    // meta_cloud: check session spend guard ($5 default protecting $146 balance)
    if (llamaApiKey && sessionSpend < MAX_SESSION_SPEND_USD) {
      provider = "meta_llama_api";
      targetUrl = `${metaBaseUrl}/chat/completions`;
      targetModel = safeCloudModel;
      headers.Authorization = `Bearer ${llamaApiKey}`;
    } else if (localEdgeUrl) {
      provider = "local_qlora_gguf";
      targetUrl = `${localEdgeUrl}/chat/completions`;
      targetModel = LOCAL_EDGE_MODEL;
    } else {
      return {
        parsed: null,
        rawText: "",
        usage: fallbackUsage("deterministic_7tool_engine"),
        cacheHit: false,
      };
    }
  }

  const cacheKey = computeRequestHash(targetModel, tier, opts.messages);
  if (opts.useCache !== false) {
    const cached = RESPONSE_CACHE.get(cacheKey);
    if (cached) {
      return {
        parsed: cached.parsed,
        rawText: cached.rawText,
        cacheHit: true,
        usage: {
          provider: cached.provider,
          model: cached.model,
          prompt_tokens: 0,
          completion_tokens: 0,
          total_tokens: 0,
          ttft_ms: 0.4,
          total_latency_ms: 0.8,
          tokens_per_sec: 0,
          estimated_cost_usd: 0,
          fallback_used: false,
        },
      };
    }
  }

  const rawPayload: Record<string, unknown> = {
    model: targetModel,
    messages: opts.messages,
    temperature: opts.temperature ?? 0.1,
  };
  if (provider === "meta_llama_api" && targetModel.toLowerCase().includes("muse-")) {
    rawPayload.reasoning_effort = "low";
  }
  if (opts.jsonSchema) {
    rawPayload.response_format = {
      type: "json_schema",
      json_schema: { name: "causaltwin_output", schema: opts.jsonSchema, strict: false },
    };
  }
  const cleanPayload = scrubMetaPayload(rawPayload);

  const t0 = performance.now();
  const timeoutMs = opts.timeoutMs ?? 20_000;
  interface MetaRawApiResponse {
    choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  }
  let data: MetaRawApiResponse | null = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(targetUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(cleanPayload),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if ((resp.status === 429 || resp.status >= 500) && attempt === 0) {
        await new Promise((r) => setTimeout(r, 350));
        continue;
      }
      if (!resp.ok) {
        break;
      }
      data = (await resp.json()) as MetaRawApiResponse;
      break;
    } catch {
      clearTimeout(timer);
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 250));
        continue;
      }
      break;
    }
  }

  const totalMs = Math.max(0.5, performance.now() - t0);
  const rawContent = data?.choices?.[0]?.message?.content;
  const rawText = Array.isArray(rawContent)
    ? rawContent.map((p) => p?.text ?? "").join("\n")
    : typeof rawContent === "string"
      ? rawContent
      : "";
  const parsed = extractJsonObject(rawText);

  const pTok = Number(data?.usage?.prompt_tokens ?? 0);
  const cTok = Number(data?.usage?.completion_tokens ?? 0);
  const totTok = Number(data?.usage?.total_tokens ?? pTok + cTok);
  const estCost = provider === "local_qlora_gguf" ? 0 : estimateMetaCostUsd(targetModel, pTok, cTok);

  if (parsed && opts.useCache !== false) {
    if (RESPONSE_CACHE.size >= MAX_CACHE_ENTRIES) {
      const firstKey = RESPONSE_CACHE.keys().next().value;
      if (firstKey) RESPONSE_CACHE.delete(firstKey);
    }
    RESPONSE_CACHE.set(cacheKey, { parsed, rawText, model: targetModel, provider });
  }

  const acceptedPlainText = Boolean(opts.allowPlainTextFallback && !parsed && rawText.trim().length > 12);
  const succeeded = parsed !== null || acceptedPlainText;

  return {
    parsed,
    rawText,
    cacheHit: false,
    usage: {
      provider: succeeded ? provider : "deterministic_fallback",
      model: targetModel,
      prompt_tokens: pTok,
      completion_tokens: cTok,
      total_tokens: totTok,
      ttft_ms: Number((totalMs * 0.35).toFixed(2)),
      total_latency_ms: Number(totalMs.toFixed(2)),
      tokens_per_sec: cTok > 0 ? Number((cTok / (totalMs / 1000)).toFixed(2)) : 0,
      estimated_cost_usd: estCost,
      fallback_used: !succeeded,
    },
  };
}
