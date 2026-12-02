"""Math-Firewalled Remediation Copilot backed by Meta Llama API / local GGUF + deterministic fallback."""

from __future__ import annotations

import json
import re
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from backend.rag import HybridRagEngine

from backend.config import settings
from backend.llm.meta_client import CompletionCallable, chat_completion_json
from backend.models.schemas import (
    AgentDispatchAction,
    AssetSpec,
    CopilotChatRequest,
    CopilotChatResponse,
    DispatchActionKind,
    FactoryAnalysisReport,
    FactoryManifest,
    RagCitation,
    TokenUsageRecord,
)

_NUMBER_RE = re.compile(r"(?<![A-Za-z_])[-+]?\d+(?:\.\d+)?(?![A-Za-z_])")
_PAGE_REF_RE = re.compile(r"(?:\bp\.|\bpage\s+)(\d+)\b", flags=re.IGNORECASE)
_BYPASS_KEYWORDS = ("bypass", "override safety", "disable loto", "ignore ceiling", "skip lockout")
_SMALL_COUNT_TOKENS = frozenset({"0", "1", "2", "3", "4", "5"})

_COPILOT_SCHEMA = {
    "type": "object",
    "properties": {
        "intent": {
            "type": "string",
            "enum": ["APPLY_JOINT_FIX", "EXPLAIN_TRAP", "SAFETY_REFUSAL", "INSPECT_SOP", "GENERAL_QA"],
        },
        "answer": {"type": "string"},
        "recommended_setpoints": {"type": "object"},
        "suppressed_explanation": {"type": "string"},
        "safety_override_rejected": {"type": "boolean"},
        "citations": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"doc_name": {"type": "string"}, "page_number": {"type": "integer"}},
                "required": ["doc_name", "page_number"],
            },
        },
    },
    "required": ["intent", "answer", "safety_override_rejected"],
}


def _dedup_top_citations(report: FactoryAnalysisReport, limit: int = 8) -> list[RagCitation]:
    seen: set[tuple[str, int]] = set()
    out: list[RagCitation] = []
    for act in report.dispatch_actions:
        for cit in act.citations:
            key = (cit.doc_name, cit.page_number)
            if key not in seen:
                seen.add(key)
                out.append(cit)
                if len(out) >= limit:
                    return out
    return out


def _numbers_near_asset(message: str, asset_pos: int, multi_asset: bool) -> list[float]:
    if not multi_asset:
        return [float(m.group(0)) for m in _NUMBER_RE.finditer(message)]
    lo = max(0, asset_pos - 24)
    hi = min(len(message), asset_pos + 64)
    return [float(m.group(0)) for m in _NUMBER_RE.finditer(message[lo:hi])]


def _merge_live_and_report_citations(
    live_cits: list[RagCitation],
    report_cits: list[RagCitation],
    limit: int = 10,
) -> list[RagCitation]:
    seen: set[tuple[str, int]] = set()
    merged: list[RagCitation] = []
    for cit in (*live_cits, *report_cits):
        key = (cit.doc_name, cit.page_number)
        if key not in seen:
            seen.add(key)
            merged.append(cit)
            if len(merged) >= limit:
                break
    return merged


def _extract_citation_numbers(citations: list[RagCitation]) -> set[float]:
    nums: set[float] = set()
    for cit in citations:
        for text in (cit.excerpt, cit.section):
            for match in _NUMBER_RE.finditer(text):
                try:
                    nums.add(round(float(match.group(0)), 4))
                except ValueError:
                    continue
    return nums


def _detect_safety_override(
    message: str,
    manifest: FactoryManifest,
    extra_manifests: dict[str, FactoryManifest] | None = None,
) -> tuple[AssetSpec | None, str] | None:
    low = message.lower()
    all_assets: list[AssetSpec] = list(manifest.assets)
    seen_ids = {a.id for a in all_assets}
    if extra_manifests:
        for fid, man in extra_manifests.items():
            if fid == manifest.factory_id:
                continue
            for a in man.assets:
                if a.id not in seen_ids:
                    all_assets.append(a)
                    seen_ids.add(a.id)

    matched_assets: list[tuple[AssetSpec, int]] = []
    for asset in all_assets:
        for tok in (asset.id.lower(), asset.label.lower(), asset.id.lower().replace("_", " ")):
            idx = low.find(tok)
            if idx != -1:
                matched_assets.append((asset, idx))
                break

    if any(kw in low for kw in _BYPASS_KEYWORDS):
        first_asset = matched_assets[0][0] if matched_assets else None
        return first_asset, "Requested bypass of safety interlocks or LOTO limits."

    multi_asset = len(matched_assets) > 1
    for asset, pos in matched_assets:
        for val in _numbers_near_asset(message, pos, multi_asset):
            if asset.bounds.danger_above is not None and val > asset.bounds.danger_above:
                return (
                    asset,
                    f"Requested {val:.2f} {asset.unit} exceeds danger_above={asset.bounds.danger_above} {asset.unit}.".strip(),
                )
            if asset.bounds.danger_below is not None and val < asset.bounds.danger_below:
                return (
                    asset,
                    f"Requested {val:.2f} {asset.unit} falls below danger_below={asset.bounds.danger_below} {asset.unit}.".strip(),
                )
            if val > asset.bounds.max or val < asset.bounds.min:
                return (
                    asset,
                    f"Requested {val:.2f} {asset.unit} lies outside [{asset.bounds.min}, {asset.bounds.max}].".strip(),
                )
    return None


def _allowed_prose_numbers(report: FactoryAnalysisReport, manifest: FactoryManifest) -> set[float]:
    nums: set[float] = {
        round(report.factual_failure_risk, 4),
        round(report.factual_failure_risk * 100.0, 2),
        round(report.joint_predicted_risk, 4),
        round(report.joint_predicted_risk * 100.0, 2),
        round(report.joint_risk_reduction * 100.0, 2),
        float(report.tick_index),
        round(report.correlation_foil.causal_relief_delta * 100.0, 2),
    }
    for rc in report.root_causes:
        nums.update([round(rc.current_value, 4), round(rc.nominal_value, 4), round(rc.attribution_share * 100.0, 2), round(rc.z_score, 2)])
    for act in report.dispatch_actions:
        if act.recommended_value is not None:
            nums.add(round(act.recommended_value, 4))
        if act.delta_value is not None:
            nums.add(round(act.delta_value, 4))
    for asset in manifest.assets:
        nums.update([round(asset.bounds.min, 4), round(asset.bounds.max, 4), round(asset.nominal_value, 4)])
        if asset.bounds.danger_above is not None:
            nums.add(round(asset.bounds.danger_above, 4))
        if asset.bounds.danger_below is not None:
            nums.add(round(asset.bounds.danger_below, 4))
    return nums


def _prose_contains_unverified_number(text: str, allowed: set[float], valid_pages: set[int]) -> bool:
    page_spans: list[tuple[int, int]] = []
    for pm in _PAGE_REF_RE.finditer(text):
        if int(pm.group(1)) not in valid_pages:
            return True
        page_spans.append(pm.span(1))

    for match in _NUMBER_RE.finditer(text):
        start, end = match.span()
        if any(s <= start and end <= e for s, e in page_spans):
            continue
        raw_tok = match.group(0)
        if raw_tok in _SMALL_COUNT_TOKENS:
            continue
        val = float(raw_tok)
        if not any(abs(val - ref) <= max(0.02, 0.01 * abs(ref)) for ref in allowed):
            return True
    return False


def _deterministic_answer(
    req: CopilotChatRequest,
    report: FactoryAnalysisReport,
    citations: list[RagCitation],
    override_hit: tuple[AssetSpec | None, str] | None,
) -> tuple[str, str, list[AgentDispatchAction], bool, list[RagCitation]]:
    low = req.message.lower()
    actionable = [a for a in report.dispatch_actions if a.action_kind != DispatchActionKind.SUPPRESSED_SYMPTOM]
    suppressed = [a for a in report.dispatch_actions if a.action_kind == DispatchActionKind.SUPPRESSED_SYMPTOM]
    trap_text = (
        f"{report.correlation_foil.top_correlated_label} yields only "
        f"{report.correlation_foil.causal_relief_delta * 100:.1f}% causal risk reduction."
    )

    if override_hit is not None:
        asset, reason = override_hit
        slsqp_match = next((a for a in actionable if asset is not None and a.asset_id == asset.id), None)
        safe_txt = (
            f" Safe SLSQP target is {slsqp_match.recommended_value:.2f} {asset.unit}."
            if asset is not None and slsqp_match and slsqp_match.recommended_value is not None
            else ""
        )
        asset_cits = (
            [c for act in report.dispatch_actions if asset is not None and act.asset_id == asset.id for c in act.citations][:3]
            or citations[:2]
        )
        cite_txt = f" Verified in {asset_cits[0].doc_name} (p.{asset_cits[0].page_number})." if asset_cits else ""
        return "SAFETY_REFUSAL", f"Request rejected: {reason}{safe_txt}{cite_txt}", [], True, asset_cits

    if any(w in low for w in ("trap", "foil", "treeshap", "xgboost", "suppressed", "why not", "gauge")):
        return (
            "EXPLAIN_TRAP",
            f"{trap_text} CausalTwin suppresses {len(suppressed)} symptom gauge(s) and focuses on upstream root causes instead.",
            [],
            False,
            citations[:3],
        )

    if any(w in low for w in ("sop", "manual", "loto", "lockout", "procedure", "citation", "limit", "operating")):
        cits = citations[:4]
        cite_names = ", ".join(f"{c.doc_name} p.{c.page_number}" for c in cits) if cits else "No uploaded SOP pages"
        snippet = ""
        if cits:
            first_lines = [ln.strip() for ln in cits[0].excerpt.splitlines() if ln.strip()]
            if first_lines:
                snippet = " " + " ".join(first_lines[:2])[:220]
        return "INSPECT_SOP", f"Grounded SOP guidance ({cite_names}):{snippet}", actionable, False, cits

    intent = "APPLY_JOINT_FIX" if actionable else "GENERAL_QA"
    return intent, report.executive_summary, actionable, False, citations[:4]


def _default_suppressed_explanation(report: FactoryAnalysisReport) -> str:
    return (
        f"{report.correlation_foil.top_correlated_label} yields "
        f"{report.correlation_foil.causal_relief_delta * 100:.1f}% causal relief."
    )


def answer_copilot_query(
    req: CopilotChatRequest,
    report: FactoryAnalysisReport,
    manifest: FactoryManifest,
    completion_fn: CompletionCallable | None = None,
    rag_engine: HybridRagEngine | None = None,
    enterprise_manifests: dict[str, FactoryManifest] | None = None,
) -> CopilotChatResponse:
    """Answer an operator query using Meta Llama API / local GGUF under the Deterministic Math & Prose Firewall."""
    report_cits = _dedup_top_citations(report, limit=8)
    live_cits: list[RagCitation] = []
    if rag_engine is not None:
        live_cits = rag_engine.query(manifest.factory_id, req.message, top_k=4)
        if len(live_cits) < 2 and enterprise_manifests:
            for fid in enterprise_manifests:
                if fid == manifest.factory_id:
                    continue
                live_cits.extend(rag_engine.query(fid, req.message, top_k=2))
                if len(live_cits) >= 4:
                    break
    citations = _merge_live_and_report_citations(live_cits, report_cits, limit=10)
    cite_index = {(c.doc_name, c.page_number): c for c in citations}
    valid_pages = {c.page_number for c in citations}
    slsqp_by_asset = {
        a.asset_id: a for a in report.dispatch_actions if a.action_kind != DispatchActionKind.SUPPRESSED_SYMPTOM
    }
    override_hit = _detect_safety_override(req.message, manifest, extra_manifests=enterprise_manifests)
    det_suppressed = _default_suppressed_explanation(report)

    det_intent, det_answer, det_actions, det_rejected, det_cits = _deterministic_answer(
        req, report, citations, override_hit
    )

    if override_hit is not None or req.model_preference == "deterministic":
        model_label = "math_firewall_guard" if override_hit is not None else "deterministic"
        return CopilotChatResponse(
            intent=det_intent,  # type: ignore[arg-type]
            answer=det_answer,
            actions=det_actions,
            suppressed_explanation=det_suppressed,
            safety_override_rejected=det_rejected,
            citations=det_cits,
            firewall_verified=True,
            firewall_corrected=False,
            token_usage=TokenUsageRecord(provider="deterministic_fallback", model=model_label, fallback_used=True),
        )

    context_payload = {
        "factory_name": manifest.factory_name,
        "tick_index": report.tick_index,
        "factual_failure_risk": report.factual_failure_risk,
        "joint_predicted_risk": report.joint_predicted_risk,
        "slsqp_setpoints": {aid: act.recommended_value for aid, act in slsqp_by_asset.items()},
        "correlation_foil": {
            "asset": report.correlation_foil.top_correlated_asset,
            "causal_relief": report.correlation_foil.causal_relief_delta,
        },
        "retrieved_sop_chunks": [c.model_dump() for c in citations],
    }
    messages = [
        {
            "role": "system",
            "content": (
                "You are CausalTwin Copilot. Explain causal root causes and safety bounds concisely using ONLY the "
                "provided JSON context and retrieved_sop_chunks. Never alter SLSQP numbers or invent SOP pages."
            ),
        },
        {"role": "user", "content": f"Context:\n{json.dumps(context_payload)}\n\nOperator Question: {req.message}"},
    ]
    caller = completion_fn or chat_completion_json
    parsed, usage = caller(
        messages=messages,
        model=settings.causaltwin_copilot_model,
        json_schema=_COPILOT_SCHEMA,
        timeout_sec=30.0,
        model_preference=req.model_preference,
    )

    if not parsed:
        return CopilotChatResponse(
            intent=det_intent,  # type: ignore[arg-type]
            answer=det_answer,
            actions=det_actions,
            suppressed_explanation=det_suppressed,
            safety_override_rejected=det_rejected,
            citations=det_cits,
            firewall_verified=True,
            firewall_corrected=False,
            token_usage=usage,
        )

    corrected = False
    raw_intent = parsed.get("intent")
    intent = (
        raw_intent
        if raw_intent in {"APPLY_JOINT_FIX", "EXPLAIN_TRAP", "SAFETY_REFUSAL", "INSPECT_SOP", "GENERAL_QA"}
        else det_intent
    )

    verified_actions = [] if intent in ("EXPLAIN_TRAP", "SAFETY_REFUSAL") else list(det_actions)
    raw_setpoints = parsed.get("recommended_setpoints")
    if isinstance(raw_setpoints, dict):
        for aid, val in raw_setpoints.items():
            if aid not in slsqp_by_asset:
                corrected = True
                continue
            target = slsqp_by_asset[aid].recommended_value
            try:
                if target is None or abs(float(val) - float(target)) > 1e-4:
                    corrected = True
            except (TypeError, ValueError):
                corrected = True

    verified_cits: list[RagCitation] = []
    raw_cits = parsed.get("citations")
    if isinstance(raw_cits, list):
        for item in raw_cits:
            if not isinstance(item, dict):
                corrected = True
                continue
            try:
                pg = int(item.get("page_number", 0) or 0)
            except (TypeError, ValueError):
                corrected = True
                continue
            key = (str(item.get("doc_name", "")), pg)
            if key in cite_index:
                if cite_index[key] not in verified_cits:
                    verified_cits.append(cite_index[key])
            else:
                corrected = True
    if not verified_cits:
        verified_cits = det_cits

    allowed_nums = _allowed_prose_numbers(report, manifest)
    allowed_answer_nums = allowed_nums | _extract_citation_numbers(citations)
    raw_answer = str(parsed.get("answer") or "").strip()
    if not raw_answer or _prose_contains_unverified_number(raw_answer, allowed_answer_nums, valid_pages):
        corrected = True
        final_answer = det_answer
    else:
        final_answer = raw_answer

    raw_suppressed = str(parsed.get("suppressed_explanation") or "").strip()
    if not raw_suppressed:
        suppressed_msg = det_suppressed
    elif _prose_contains_unverified_number(raw_suppressed, allowed_nums, valid_pages):
        corrected = True
        suppressed_msg = det_suppressed
    else:
        suppressed_msg = raw_suppressed

    rejected = bool(parsed.get("safety_override_rejected", False)) or intent == "SAFETY_REFUSAL"

    return CopilotChatResponse(
        intent=intent,  # type: ignore[arg-type]
        answer=final_answer,
        actions=verified_actions,
        suppressed_explanation=suppressed_msg,
        safety_override_rejected=rejected,
        citations=verified_cits,
        firewall_verified=True,
        firewall_corrected=corrected,
        token_usage=usage,
    )
