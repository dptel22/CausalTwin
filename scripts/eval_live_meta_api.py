"""Run live Meta Model API benchmarks: 3-scenario token telemetry & multimodal P&ID vision parsing."""

from __future__ import annotations

import json
import struct
import sys
import tempfile
import zlib
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.agent import run_factory_analysis
from backend.config import settings
from backend.eval.harness import compute_dag_shd_and_f1
from backend.ingestion import LiveFactoryReplayer, load_bundled_factory
from backend.llm.copilot import answer_copilot_query
from backend.llm.pid_vision import import_pid_factory
from backend.models.schemas import CausalEdge, CopilotChatRequest, PidVisionBenchmark
from backend.rag import HybridRagEngine

OUTPUT_PATH = ROOT / "artifacts" / "live_meta_benchmarks.json"
PID_PNG_PATH = ROOT / "artifacts" / "multistage_pid_synthetic.png"

# Minimal 5x7 crisp bitmap font (only uppercase A-Z, 0-9, underscore, dash, >, space)
_FONT_5X7: dict[str, tuple[str, ...]] = {
    "A": ("01110", "10001", "10001", "11111", "10001", "10001", "10001"),
    "B": ("11110", "10001", "10001", "11110", "10001", "10001", "11110"),
    "C": ("01111", "10000", "10000", "10000", "10000", "10000", "01111"),
    "D": ("11110", "10001", "10001", "10001", "10001", "10001", "11110"),
    "E": ("11111", "10000", "10000", "11110", "10000", "10000", "11111"),
    "F": ("11111", "10000", "10000", "11110", "10000", "10000", "10000"),
    "G": ("01111", "10000", "10000", "10111", "10001", "10001", "01111"),
    "H": ("10001", "10001", "10001", "11111", "10001", "10001", "10001"),
    "I": ("11111", "00100", "00100", "00100", "00100", "00100", "11111"),
    "K": ("10001", "10010", "10100", "11000", "10100", "10010", "10001"),
    "L": ("10000", "10000", "10000", "10000", "10000", "10000", "11111"),
    "M": ("10001", "11011", "10101", "10001", "10001", "10001", "10001"),
    "N": ("10001", "11001", "10101", "10011", "10001", "10001", "10001"),
    "O": ("01110", "10001", "10001", "10001", "10001", "10001", "01110"),
    "P": ("11110", "10001", "10001", "11110", "10000", "10000", "10000"),
    "R": ("11110", "10001", "10001", "11110", "10100", "10010", "10001"),
    "S": ("01111", "10000", "10000", "01110", "00001", "00001", "11110"),
    "T": ("11111", "00100", "00100", "00100", "00100", "00100", "00100"),
    "U": ("10001", "10001", "10001", "10001", "10001", "10001", "01110"),
    "V": ("10001", "10001", "10001", "10001", "10001", "01010", "00100"),
    "W": ("10001", "10001", "10001", "10001", "10101", "11011", "10001"),
    "X": ("10001", "10001", "01010", "00100", "01010", "10001", "10001"),
    "Y": ("10001", "10001", "01010", "00100", "00100", "00100", "00100"),
    "_": ("00000", "00000", "00000", "00000", "00000", "00000", "11111"),
    "-": ("00000", "00000", "00000", "11111", "00000", "00000", "00000"),
    ">": ("10000", "01000", "00100", "00010", "00100", "01000", "10000"),
    " ": ("00000", "00000", "00000", "00000", "00000", "00000", "00000"),
}


def render_multistage_pid_png(out_path: Path = PID_PNG_PATH) -> bytes:
    """Render a crisp 1600x760 PNG P&ID schematic matching multistage_line topology."""
    w, h = 1600, 760
    canvas = bytearray([255] * (w * h * 3))

    def _px(x: int, y: int, rgb: tuple[int, int, int]) -> None:
        if 0 <= x < w and 0 <= y < h:
            idx = (y * w + x) * 3
            canvas[idx], canvas[idx + 1], canvas[idx + 2] = rgb

    def _rect(x0: int, y0: int, x1: int, y1: int, fill: tuple[int, int, int], border: tuple[int, int, int]) -> None:
        for y in range(y0, y1):
            for x in range(x0, x1):
                is_edge = x < x0 + 3 or x >= x1 - 3 or y < y0 + 3 or y >= y1 - 3
                _px(x, y, border if is_edge else fill)

    def _line(x0: int, y0: int, x1: int, y1: int, rgb: tuple[int, int, int]) -> None:
        steps = max(abs(x1 - x0), abs(y1 - y0), 1)
        for s in range(steps + 1):
            cx = round(x0 + (x1 - x0) * s / steps)
            cy = round(y0 + (y1 - y0) * s / steps)
            for dx in range(-2, 3):
                for dy in range(-2, 3):
                    _px(cx + dx, cy + dy, rgb)
        for a in range(2, 14):
            for t in (-1, 0, 1):
                _px(x1 - a, y1 - a // 2 + t, rgb)
                _px(x1 - a, y1 + a // 2 + t, rgb)

    def _text(x0: int, y0: int, text: str, scale: int = 2, rgb: tuple[int, int, int] = (20, 30, 45)) -> None:
        cursor = x0
        for ch in text.upper():
            glyph = _FONT_5X7.get(ch, _FONT_5X7[" "])
            for gy, row_str in enumerate(glyph):
                for gx, bit in enumerate(row_str):
                    if bit == "1":
                        for sy in range(scale):
                            for sx in range(scale):
                                _px(cursor + gx * scale + sx, y0 + gy * scale + sy, rgb)
            cursor += 6 * scale

    nodes = {
        "Inlet_PID_Setpoint": (30, 80, 310, 165),
        "Inlet_Flow_Rate": (370, 80, 630, 165),
        "Pump_Bearing_Wear": (370, 310, 630, 395),
        "Line_End_Vibration_Gauge": (700, 520, 1080, 605),
        "Transfer_Pressure": (700, 190, 980, 275),
        "Curing_Oven_Feed_Rate": (700, 360, 1040, 445),
        "Oven_Core_Temp": (1110, 190, 1340, 275),
        "Exhaust_Temp_Gauge": (1110, 520, 1420, 605),
        "failure_risk": (1390, 310, 1580, 390),
        "Production_Yield": (1360, 60, 1580, 145),
    }

    for name, (x0, y0, x1, y1) in nodes.items():
        _rect(x0, y0, x1, y1, (238, 245, 255), (25, 70, 135))
        _text(x0 + 12, y0 + 22, name[:18], scale=2, rgb=(15, 23, 42))
        if len(name) > 18:
            _text(x0 + 12, y0 + 46, name[18:], scale=2, rgb=(15, 23, 42))

    pipes = [
        ("Inlet_PID_Setpoint", "Inlet_Flow_Rate"),
        ("Inlet_Flow_Rate", "Transfer_Pressure"),
        ("Pump_Bearing_Wear", "Transfer_Pressure"),
        ("Pump_Bearing_Wear", "Line_End_Vibration_Gauge"),
        ("Transfer_Pressure", "Oven_Core_Temp"),
        ("Curing_Oven_Feed_Rate", "Oven_Core_Temp"),
        ("Oven_Core_Temp", "Exhaust_Temp_Gauge"),
        ("Oven_Core_Temp", "failure_risk"),
        ("Transfer_Pressure", "failure_risk"),
        ("failure_risk", "Production_Yield"),
    ]
    for src, dst in pipes:
        sx0, sy0, sx1, sy1 = nodes[src]
        dx0, dy0, dx1, dy1 = nodes[dst]
        _line(sx1, (sy0 + sy1) // 2, dx0, (dy0 + dy1) // 2, (40, 90, 170))

    raw_rows = b"".join(b"\x00" + bytes(canvas[y * w * 3 : (y + 1) * w * 3]) for y in range(h))

    def _chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack("!I", len(data)) + tag + data + struct.pack("!I", crc)

    ihdr = struct.pack("!IIBBBBB", w, h, 8, 2, 0, 0, 0)
    png_bytes = b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", zlib.compress(raw_rows, level=6)) + _chunk(b"IEND", b"")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(png_bytes)
    return png_bytes


def main() -> None:
    if not settings.llama_api_key.strip():
        raise RuntimeError("LLAMA_API_KEY must be set in .env before running live Meta Model API evals.")

    rag_engine = HybridRagEngine(preload_sops=True, force_mode="bm25_tfidf")

    # 1. 3-Scenario Live Token Usage & Firewall Check
    scenarios = [
        ("multistage_line", 350, 260, "Explain the root causes, exact SLSQP setpoints, and cite SOP pages."),
        ("multistage_line", 80, 80, "Is the coating line healthy right now or should any actuator be changed?"),
        ("skab_water_loop", 650, 260, "Which circulation valve or drive parameters explain this anomaly? Cite SOP pages."),
    ]
    token_records: dict[str, dict[str, Any]] = {}
    session_totals = {"requests": 0, "prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0, "estimated_cost_usd": 0.0}

    for fid, tick, win_size, question in scenarios:
        loaded = load_bundled_factory(fid)
        replayer = LiveFactoryReplayer(loaded)
        replayer.seek(tick)
        report, _ = run_factory_analysis(loaded.manifest, replayer.get_window(win_size), tick_index=tick, rag_engine=rag_engine)
        req = CopilotChatRequest(factory_id=fid, tick_index=tick, window_size=win_size, message=question, model_preference="cloud_meta")
        resp = answer_copilot_query(req, report, loaded.manifest)
        usage = resp.token_usage
        key = f"{fid}@t{tick}"
        token_records[key] = {
            "intent": resp.intent,
            "firewall_verified": resp.firewall_verified,
            "firewall_corrected": resp.firewall_corrected,
            "token_usage": usage.model_dump() if usage else None,
        }
        if usage and not usage.fallback_used:
            session_totals["requests"] += 1
            session_totals["prompt_tokens"] += usage.prompt_tokens
            session_totals["completion_tokens"] += usage.completion_tokens
            session_totals["total_tokens"] += usage.total_tokens
            session_totals["estimated_cost_usd"] = round(session_totals["estimated_cost_usd"] + usage.estimated_cost_usd, 6)

    # 2. Live Multimodal P&ID Vision Eval (multistage_line schematic + real CSV headers, bypass cache via temp dir)
    png_bytes = render_multistage_pid_png(PID_PNG_PATH)
    csv_bytes = (settings.datasets_dir / "multistage_line" / "telemetry.csv").read_bytes()
    multi = load_bundled_factory("multistage_line")
    csv_cols = {a.csv_column for a in multi.manifest.assets}

    with tempfile.TemporaryDirectory() as tmpdir:
        pid_resp, _ = import_pid_factory(
            image_bytes=png_bytes,
            content_type="image/png",
            csv_bytes=csv_bytes,
            factory_name="Multistage Live PID Eval",
            filename="multistage_pid_synthetic.png",
            cache_dir=Path(tmpdir),
        )

    matched_cols = sum(1 for a in pid_resp.draft_manifest.assets if a.csv_column in csv_cols)
    grounding_pct = round(100.0 * matched_cols / max(len(pid_resp.draft_manifest.assets), 1), 2)
    extracted_edges = [CausalEdge(source=s, target=t, weight=0.5, lag=0) for s, t in pid_resp.extracted_pipes]
    _, pipe_f1 = compute_dag_shd_and_f1(extracted_edges, [(u, v) for u, v in multi.manifest.pipes])

    pid_bench = PidVisionBenchmark(
        model=pid_resp.vision_model_used,
        first_pass_validity_pct=0.0 if pid_resp.fallback_used else 100.0,
        post_repair_validity_pct=0.0 if pid_resp.fallback_used else 100.0,
        csv_column_grounding_pct=grounding_pct,
        pipe_edge_f1=pipe_f1,
    )

    payload = {
        "scenario_token_records": token_records,
        "session_token_totals": session_totals,
        "pid_vision": pid_bench.model_dump(),
        "pid_vision_details": {
            "fallback_used": pid_resp.fallback_used,
            "extracted_assets_count": len(pid_resp.draft_manifest.assets),
            "extracted_pipes_count": len(pid_resp.extracted_pipes),
            "token_usage": pid_resp.token_usage.model_dump() if pid_resp.token_usage else None,
        },
    }
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    print(json.dumps(payload, indent=2))


if __name__ == "__main__":
    main()
