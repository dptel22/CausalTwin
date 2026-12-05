"""Lightweight OpenAI-compatible HTTP client for Meta Llama API and optional local GGUF servers."""

from __future__ import annotations

import json
import logging
import re
import threading
import time
from typing import Any, Callable

from backend.config import settings
from backend.models.schemas import TokenUsageRecord

logger = logging.getLogger(__name__)
_HTTP_CLIENT_LOCK = threading.Lock()
_HTTP_CLIENT: Any = None


def _get_http_client() -> Any:
    global _HTTP_CLIENT
    if _HTTP_CLIENT is None:
        with _HTTP_CLIENT_LOCK:
            if _HTTP_CLIENT is None:
                import httpx

                _HTTP_CLIENT = httpx.Client(
                    limits=httpx.Limits(max_connections=16, max_keepalive_connections=8, keepalive_expiry=60.0),
                    timeout=15.0,
                )
    return _HTTP_CLIENT

FORBIDDEN_META_PARAMS = frozenset({"n", "modalities", "audio", "verbosity", "web_search_options"})
_RETRYABLE_STATUS_CODES = frozenset({429, 500, 502, 503, 504})

_MODEL_PRICING_PER_1M: dict[str, tuple[float, float]] = {
    "muse-ember": (0.10, 0.50),
    "muse-spark-1.3-contributor": (0.10, 0.20),
    "muse-spark-1.2-contributor": (0.10, 0.20),
    "muse-spark": (1.25, 4.25),
    "muse-wonder": (4.00, 20.00),
    "llama-3.3-8b": (0.15, 0.40),
    "llama-3.2-3b": (0.06, 0.12),
    "llama-3.3-70b": (0.60, 1.80),
    "llama-4-scout": (0.20, 0.60),
    "llama-4-maverick": (0.25, 0.85),
}

CompletionCallable = Callable[..., tuple[dict[str, Any] | None, TokenUsageRecord]]


def scrub_meta_payload(payload: dict[str, Any]) -> dict[str, Any]:
    """Strip OpenAI parameters unsupported by Meta Model API (prevents HTTP 400)."""
    return {k: v for k, v in payload.items() if k not in FORBIDDEN_META_PARAMS}


def _estimate_cost_usd(model: str, prompt_tokens: int, completion_tokens: int) -> float:
    low = model.lower()
    in_rate, out_rate = (0.25, 0.80)
    for prefix, rates in _MODEL_PRICING_PER_1M.items():
        if prefix in low:
            in_rate, out_rate = rates
            break
    cost = (prompt_tokens * in_rate + completion_tokens * out_rate) / 1_000_000.0
    return round(cost, 6)


def _extract_json_object(raw_text: str) -> dict[str, Any] | None:
    txt = (raw_text or "").strip()
    if not txt:
        return None
    fenced = re.search(r"```(?:json)?\s*(\{.*\})\s*```", txt, flags=re.DOTALL)
    if fenced:
        txt = fenced.group(1).strip()
    try:
        parsed = json.loads(txt)
        return parsed if isinstance(parsed, dict) else None
    except json.JSONDecodeError:
        start = txt.find("{")
        end = txt.rfind("}")
        if start != -1 and end > start:
            try:
                parsed = json.loads(txt[start : end + 1])
                return parsed if isinstance(parsed, dict) else None
            except json.JSONDecodeError:
                return None
    return None


def _fallback_record(model: str, total_ms: float = 0.0) -> TokenUsageRecord:
    return TokenUsageRecord(
        provider="deterministic_fallback",
        model=model,
        total_latency_ms=round(total_ms, 2),
        fallback_used=True,
    )


def chat_completion_json(
    messages: list[dict[str, Any]],
    model: str | None = None,
    json_schema: dict[str, Any] | None = None,
    timeout_sec: float = 15.0,
    temperature: float = 0.1,
    model_preference: str = "auto",
    api_key: str | None = None,
    base_url: str | None = None,
    local_base_url: str | None = None,
    local_model: str | None = None,
) -> tuple[dict[str, Any] | None, TokenUsageRecord]:
    """Call Meta Llama API or optional local GGUF server and return (parsed_json, TokenUsageRecord)."""
    eff_key = (settings.llama_api_key if api_key is None else api_key).strip()
    eff_base = (base_url or settings.llama_api_base_url).rstrip("/")
    eff_local_url = (settings.causaltwin_local_llm_base_url if local_base_url is None else local_base_url).strip().rstrip("/")
    eff_local_model = local_model or settings.causaltwin_local_llm_model
    eff_cloud_model = model or settings.causaltwin_copilot_model

    if model_preference == "deterministic":
        return None, _fallback_record("deterministic")

    use_local = model_preference == "local_gguf" or (
        model_preference == "auto" and not eff_key and bool(eff_local_url)
    )
    if use_local and eff_local_url:
        provider = "local_qlora_gguf"
        target_url = f"{eff_local_url}/chat/completions"
        target_model = eff_local_model
        headers = {"Content-Type": "application/json"}
    elif model_preference != "local_gguf" and eff_key:
        provider = "meta_llama_api"
        target_url = f"{eff_base}/chat/completions"
        target_model = eff_cloud_model
        headers = {"Authorization": f"Bearer {eff_key}", "Content-Type": "application/json"}
    else:
        return None, _fallback_record("deterministic")

    payload: dict[str, Any] = {
        "model": target_model,
        "messages": messages,
        "temperature": temperature,
    }
    if provider == "meta_llama_api" and "muse-" in target_model.lower():
        payload["reasoning_effort"] = "low"
    if json_schema is not None:
        payload["response_format"] = {
            "type": "json_schema",
            "json_schema": {"name": "causaltwin_output", "schema": json_schema, "strict": False},
        }
    clean_payload = scrub_meta_payload(payload)

    import httpx

    client = _get_http_client()
    t0 = time.perf_counter()
    data: dict[str, Any] | None = None
    for attempt in range(2):
        try:
            resp = client.post(target_url, headers=headers, json=clean_payload, timeout=timeout_sec)
            if resp.status_code in _RETRYABLE_STATUS_CODES and attempt == 0:
                time.sleep(0.35)
                continue
            if 400 <= resp.status_code < 500:
                logger.warning("LLM HTTP %s (%s); skipping retry and falling back.", resp.status_code, target_model)
                break
            resp.raise_for_status()
            data = resp.json()
            break
        except (httpx.TransportError, httpx.TimeoutException) as exc:
            if attempt == 0:
                time.sleep(0.25)
                continue
            logger.warning("LLM transport error (%s): %s", target_model, exc)
            break
        except Exception as exc:
            logger.warning("LLM request failed (%s): %s", target_model, exc)
            break

    total_ms = max(0.1, (time.perf_counter() - t0) * 1000.0)
    if not data or "choices" not in data or not data["choices"]:
        return None, _fallback_record(target_model, total_ms)

    raw_content = data["choices"][0].get("message", {}).get("content", "")
    if isinstance(raw_content, list):
        raw_content = "\n".join(str(part.get("text", "")) for part in raw_content if isinstance(part, dict))
    parsed = _extract_json_object(str(raw_content))

    usage = data.get("usage") or {}
    p_tok = int(usage.get("prompt_tokens", 0) or 0)
    c_tok = int(usage.get("completion_tokens", 0) or 0)
    tot_tok = int(usage.get("total_tokens", p_tok + c_tok) or (p_tok + c_tok))
    tok_per_sec = round((c_tok / (total_ms / 1000.0)), 2) if c_tok > 0 and total_ms > 0 else 0.0
    est_cost = 0.0 if provider == "local_qlora_gguf" else _estimate_cost_usd(target_model, p_tok, c_tok)

    return parsed, TokenUsageRecord(
        provider=provider if parsed is not None else "deterministic_fallback",
        model=target_model,
        prompt_tokens=p_tok,
        completion_tokens=c_tok,
        total_tokens=tot_tok,
        ttft_ms=round(total_ms * 0.35, 2),
        total_latency_ms=round(total_ms, 2),
        tokens_per_sec=tok_per_sec,
        estimated_cost_usd=est_cost,
        fallback_used=(parsed is None),
    )


class MetaClient:
    """Thin stateful wrapper around the Meta Muse/Llama API & optional local GGUF server."""

    def is_configured(self) -> bool:
        return bool(settings.llama_api_key.strip() or settings.causaltwin_local_llm_base_url.strip())

    def complete_json(
        self,
        messages: list[dict[str, Any]],
        model: str | None = None,
        json_schema: dict[str, Any] | None = None,
        timeout_sec: float = 15.0,
        temperature: float = 0.1,
        model_preference: str = "auto",
    ) -> tuple[dict[str, Any] | None, TokenUsageRecord]:
        return chat_completion_json(
            messages=messages,
            model=model,
            json_schema=json_schema,
            timeout_sec=timeout_sec,
            temperature=temperature,
            model_preference=model_preference,
        )

    def complete_text(
        self,
        prompt: str,
        max_tokens: int = 240,
        model: str | None = None,
        timeout_sec: float = 10.0,
        temperature: float = 0.1,
    ) -> tuple[str, TokenUsageRecord]:
        eff_key = settings.llama_api_key.strip()
        eff_base = settings.llama_api_base_url.rstrip("/")
        eff_local_url = settings.causaltwin_local_llm_base_url.strip().rstrip("/")
        eff_local_model = settings.causaltwin_local_llm_model
        eff_cloud_model = model or settings.causaltwin_copilot_model

        if eff_key:
            provider = "meta_llama_api"
            target_url = f"{eff_base}/chat/completions"
            target_model = eff_cloud_model
            headers = {"Authorization": f"Bearer {eff_key}", "Content-Type": "application/json"}
        elif eff_local_url:
            provider = "local_qlora_gguf"
            target_url = f"{eff_local_url}/chat/completions"
            target_model = eff_local_model
            headers = {"Content-Type": "application/json"}
        else:
            return "", _fallback_record("deterministic")

        payload: dict[str, Any] = {
            "model": target_model,
            "messages": [{"role": "user", "content": prompt}],
            "temperature": temperature,
            "max_tokens": max(32, int(max_tokens)),
        }
        if provider == "meta_llama_api" and "muse-" in target_model.lower():
            payload["reasoning_effort"] = "low"
        clean_payload = scrub_meta_payload(payload)

        t0 = time.perf_counter()
        data: dict[str, Any] | None = None
        for attempt in range(2):
            try:
                with httpx.Client(timeout=timeout_sec) as client:
                    resp = client.post(target_url, headers=headers, json=clean_payload)
                if resp.status_code in _RETRYABLE_STATUS_CODES and attempt == 0:
                    time.sleep(0.35)
                    continue
                if 400 <= resp.status_code < 500:
                    break
                resp.raise_for_status()
                data = resp.json()
                break
            except (httpx.TransportError, httpx.TimeoutException):
                if attempt == 0:
                    time.sleep(0.25)
                    continue
                break
            except Exception as exc:
                logger.warning("LLM text completion failed (%s): %s", target_model, exc)
                break

        total_ms = max(0.1, (time.perf_counter() - t0) * 1000.0)
        if not data or "choices" not in data or not data["choices"]:
            return "", _fallback_record(target_model, total_ms)

        raw_content = data["choices"][0].get("message", {}).get("content", "")
        if isinstance(raw_content, list):
            raw_content = "\n".join(str(part.get("text", "")) for part in raw_content if isinstance(part, dict))
        text = str(raw_content or "").strip()

        usage = data.get("usage") or {}
        p_tok = int(usage.get("prompt_tokens", 0) or 0)
        c_tok = int(usage.get("completion_tokens", 0) or 0)
        tot_tok = int(usage.get("total_tokens", p_tok + c_tok) or (p_tok + c_tok))
        tok_per_sec = round((c_tok / (total_ms / 1000.0)), 2) if c_tok > 0 and total_ms > 0 else 0.0
        est_cost = 0.0 if provider == "local_qlora_gguf" else _estimate_cost_usd(target_model, p_tok, c_tok)
        return text, TokenUsageRecord(
            provider=provider if text else "deterministic_fallback",
            model=target_model,
            prompt_tokens=p_tok,
            completion_tokens=c_tok,
            total_tokens=tot_tok,
            ttft_ms=round(total_ms * 0.35, 2),
            total_latency_ms=round(total_ms, 2),
            tokens_per_sec=tok_per_sec,
            estimated_cost_usd=est_cost,
            fallback_used=(not bool(text)),
        )


_META_CLIENT = MetaClient()


def get_meta_client() -> MetaClient:
    """Return the shared MetaClient wrapper used by supervisor and copilot orchestration."""
    return _META_CLIENT

