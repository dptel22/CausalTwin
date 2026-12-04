#!/usr/bin/env python3
"""CausalTwin v4.0 — Stdlib-only Python static syntax, AST contract parity, dataset & security auditor.

Runs cleanly inside containers that lack third-party Python wheels (FastAPI, NumPy, etc.)
while enforcing strict parity between backend/ (FastAPI + Pydantic) and server.ts (Express).
"""
from __future__ import annotations

import ast
import csv
import json
import py_compile
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ERRORS: list[str] = []
WARNINGS: list[str] = []


def normalize_route(path: str) -> str:
    # Convert FastAPI {param} and Express :param in one pass to canonical :param
    p = re.sub(r"\{[^}]+\}|:[A-Za-z_][A-Za-z0-9_]*", ":param", path)
    return p.rstrip("/") or "/"


def check_py_compile() -> int:
    count = 0
    for base in ("backend", "scripts", "tests"):
        base_dir = ROOT / base
        if not base_dir.exists():
            continue
        for py_file in sorted(base_dir.rglob("*.py")):
            if "__pycache__" in py_file.parts:
                continue
            count += 1
            try:
                py_compile.compile(str(py_file), doraise=True)
            except py_compile.PyCompileError as exc:
                ERRORS.append(f"[py_compile] {py_file.relative_to(ROOT)}: {exc}")
    return count


def extract_fastapi_routes(main_py: Path) -> tuple[set[tuple[str, str]], dict[str, ast.FunctionDef | ast.AsyncFunctionDef]]:
    tree = ast.parse(main_py.read_text(encoding="utf-8"), filename=str(main_py))
    routes: set[tuple[str, str]] = set()
    handlers: dict[str, ast.FunctionDef | ast.AsyncFunctionDef] = {}
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            for dec in node.decorator_list:
                if (
                    isinstance(dec, ast.Call)
                    and isinstance(dec.func, ast.Attribute)
                    and dec.func.attr in {"get", "post", "put", "delete", "patch"}
                    and dec.args
                    and isinstance(dec.args[0], ast.Constant)
                    and isinstance(dec.args[0].value, str)
                ):
                    method = dec.func.attr.upper()
                    raw_path = dec.args[0].value
                    norm = normalize_route(raw_path)
                    routes.add((method, norm))
                    handlers[f"{method} {norm}"] = node
    return routes, handlers


def extract_express_routes(server_ts: Path) -> set[tuple[str, str]]:
    text = server_ts.read_text(encoding="utf-8")
    routes: set[tuple[str, str]] = set()
    for match in re.finditer(r"""\bapp\.(get|post|put|delete|patch)\(\s*["'](/api/[^"']+)["']""", text):
        method = match.group(1).upper()
        norm = normalize_route(match.group(2))
        routes.add((method, norm))
    return routes


def extract_pydantic_fields(schemas_py: Path) -> dict[str, set[str]]:
    tree = ast.parse(schemas_py.read_text(encoding="utf-8"), filename=str(schemas_py))
    models: dict[str, set[str]] = {}
    for node in tree.body:
        if isinstance(node, ast.ClassDef):
            fields: set[str] = set()
            for stmt in node.body:
                if isinstance(stmt, ast.AnnAssign) and isinstance(stmt.target, ast.Name):
                    fields.add(stmt.target.id)
            models[node.name] = fields
    return models


def audit_routes_and_schemas() -> None:
    main_py = ROOT / "backend" / "main.py"
    schemas_py = ROOT / "backend" / "models" / "schemas.py"
    server_ts = ROOT / "server.ts"
    config_py = ROOT / "backend" / "config.py"

    py_routes, py_handlers = extract_fastapi_routes(main_py)
    node_routes = extract_express_routes(server_ts)

    # Required v4.0 endpoints across BOTH stacks
    required_routes = [
        ("GET", "/api/health"),
        ("GET", "/api/factories"),
        ("GET", "/api/enterprises"),
        ("GET", "/api/enterprises/:param"),
        ("POST", "/api/what-if"),
        ("POST", "/api/enterprises/:param/chaos/inject"),
        ("POST", "/api/enterprises/:param/chaos/clear"),
        ("POST", "/api/enterprises/:param/live/apply-fix"),
        ("POST", "/api/enterprises/:param/live/autonomy"),
        ("POST", "/api/enterprises/:param/live/stochastic"),
        ("POST", "/api/enterprises/:param/stress-test"),
    ]
    for route in required_routes:
        if route not in py_routes:
            ERRORS.append(f"[route-parity] Missing required route in backend/main.py: {route[0]} {route[1]}")
        if route not in node_routes:
            ERRORS.append(f"[route-parity] Missing required route in server.ts: {route[0]} {route[1]}")

    # Check every Node /api/* route exists in Python FastAPI
    for route in sorted(node_routes):
        if route not in py_routes:
            ERRORS.append(f"[route-drift] Express route missing from FastAPI: {route[0]} {route[1]}")

    # Check backend/main.py /api/what-if handler computes DT-CBF margins
    what_if_node = py_handlers.get("POST /api/what-if")
    if what_if_node is None:
        ERRORS.append("[what-if-cbf] Could not locate POST /api/what-if handler in backend/main.py")
    else:
        src = ast.get_source_segment(main_py.read_text(encoding="utf-8"), what_if_node) or ""
        for token in ("compute_cbf_margins", "cbf_certified", "min_cbf_margin", "cbf_warnings", "cbf_margins"):
            if token not in src:
                ERRORS.append(f"[what-if-cbf] backend/main.py POST /api/what-if is missing `{token}` parity with server.ts")

    # Check Pydantic schema fields
    models = extract_pydantic_fields(schemas_py)
    all_fields = set().union(*models.values()) if models else set()
    for required_field in (
        "autonomy_mode",
        "spontaneous_shocks",
        "n_trials",
        "horizon_ticks",
        "cbf_certified",
        "min_cbf_margin",
        "cbf_warnings",
        "cbf_margins",
        "blackboard_trace",
        "episode_ledger",
    ):
        if required_field not in all_fields:
            ERRORS.append(f"[schema-parity] Missing field `{required_field}` in backend/models/schemas.py")

    # Check CounterfactualResult specifically has DT-CBF fields
    cf_resp = models.get("CounterfactualResult", set())
    for cbf_field in ("cbf_certified", "min_cbf_margin", "cbf_warnings", "cbf_margins"):
        if cbf_field not in cf_resp:
            ERRORS.append(f"[schema-parity] CounterfactualResult in backend/models/schemas.py missing `{cbf_field}`")

    # Check backend/config.py app_version == 5.0.0
    cfg_text = config_py.read_text(encoding="utf-8")
    if "5.0.0" not in cfg_text:
        ERRORS.append("[version] backend/config.py does not declare version 5.0.0")


def audit_datasets_and_tests() -> None:
    ent_path = ROOT / "backend" / "datasets" / "enterprises" / "apex_industrial_corp.json"
    ent = json.loads(ent_path.read_text(encoding="utf-8"))
    factory_ids = list(ent.get("factory_ids", []))
    expected_factories = {
        "apex_utilities",
        "apex_chemical",
        "multistage_line",
        "skab_water_loop",
        "apex_robotics_cell",
    }
    if set(factory_ids) != expected_factories:
        ERRORS.append(f"[dataset] apex_industrial_corp.json factory_ids={factory_ids}, expected={sorted(expected_factories)}")
    links = ent.get("inter_system_links", [])
    if len(links) != 7:
        ERRORS.append(f"[dataset] apex_industrial_corp.json has {len(links)} inter_system_links, expected 7")

    rob_dir = ROOT / "backend" / "datasets" / "apex_robotics_cell"
    rob_factory = rob_dir / "factory.json"
    rob_csv = rob_dir / "telemetry.csv"
    rob_sop = ROOT / "backend" / "datasets" / "sops" / "apex_robotics_cell_sop.md"
    for p in (rob_factory, rob_csv, rob_sop):
        if not p.exists():
            ERRORS.append(f"[dataset] Missing required v4.0 robotics asset: {p.relative_to(ROOT)}")

    if rob_csv.exists():
        with rob_csv.open("r", encoding="utf-8") as fh:
            rows = list(csv.DictReader(fh))
        if len(rows) != 400:
            ERRORS.append(f"[dataset] apex_robotics_cell/telemetry.csv has {len(rows)} rows, expected 400")
        if rows and "Cycle_Vibration_Gauge" not in rows[0]:
            ERRORS.append("[dataset] apex_robotics_cell/telemetry.csv missing Cycle_Vibration_Gauge symptom trap")

    if rob_sop.exists():
        sop_text = rob_sop.read_text(encoding="utf-8")
        if "LOTO-ROB-J3" not in sop_text:
            ERRORS.append("[dataset] apex_robotics_cell_sop.md missing LOTO-ROB-J3 citation")

    # Audit Python enterprise tests for stale 4-factory assertions
    for test_name in ("test_enterprise_api.py", "test_enterprise_engine.py"):
        tp = ROOT / "tests" / test_name
        if not tp.exists():
            continue
        ttext = tp.read_text(encoding="utf-8")
        if "apex_robotics_cell" not in ttext:
            ERRORS.append(f"[stale-python-test] tests/{test_name} does not reference 5th plant `apex_robotics_cell`")
        if re.search(r"len\([^)]*(?:manifests|systems|system_reports)[^)]*\)\s*==\s*4|len\([^)]*active_cascades[^)]*\)\s*==\s*5", ttext):
            ERRORS.append(f"[stale-python-test] tests/{test_name} still asserts legacy 4-factory / 5-cascade count")


def audit_python_security() -> None:
    main_text = (ROOT / "backend" / "main.py").read_text(encoding="utf-8")
    if "_SAFE_ID_RE" not in main_text:
        ERRORS.append("[security] backend/main.py missing _SAFE_ID_RE path-traversal validation")
    combined_cfg = (
        (ROOT / "backend" / "ingestion" / "factory_loader.py").read_text(encoding="utf-8")
        + (ROOT / "backend" / "config.py").read_text(encoding="utf-8")
    ).lower()
    for cap in ("max_csv_rows", "max_csv_cols"):
        if cap not in combined_cfg:
            ERRORS.append(f"[security] Missing CSV cap setting `{cap}` in backend/")

    for py_file in sorted((ROOT / "backend").rglob("*.py")):
        if "__pycache__" in py_file.parts:
            continue
        txt = py_file.read_text(encoding="utf-8")
        if re.search(r"\b(eval|exec)\s*\(", txt):
            ERRORS.append(f"[security] Unsafe dynamic eval/exec found in {py_file.relative_to(ROOT)}")
        if re.search(r"""(LLAMA_API_KEY|API_KEY)\s*=\s*["'][A-Za-z0-9_\-]{16,}["']""", txt):
            ERRORS.append(f"[security] Potential hardcoded API key in {py_file.relative_to(ROOT)}")


def audit_python_imports() -> None:
    """Verify internal backend.* symbol imports exist and backend.ingestion.__init__ stays cycle-free."""
    defs: dict[str, set[str]] = {}
    for py_file in sorted((ROOT / "backend").rglob("*.py")):
        if "__pycache__" in py_file.parts:
            continue
        rel = py_file.relative_to(ROOT).with_suffix("")
        mod = ".".join(rel.parts)
        if mod.endswith(".__init__"):
            mod = mod[: -len(".__init__")]
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        names: set[str] = set()
        for node in tree.body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                names.add(node.name)
            elif isinstance(node, ast.Assign):
                for target in node.targets:
                    if isinstance(target, ast.Name):
                        names.add(target.id)
                        if target.id == "__all__" and isinstance(node.value, (ast.List, ast.Tuple)):
                            for elt in node.value.elts:
                                if isinstance(elt, ast.Constant) and isinstance(elt.value, str):
                                    names.add(elt.value)
            elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
                names.add(node.target.id)
            elif isinstance(node, (ast.Import, ast.ImportFrom)):
                for alias in node.names:
                    names.add(alias.asname or alias.name.split(".")[0])
        defs[mod] = names

    for base in ("backend", "scripts", "tests"):
        base_dir = ROOT / base
        if not base_dir.exists():
            continue
        for py_file in sorted(base_dir.rglob("*.py")):
            if "__pycache__" in py_file.parts:
                continue
            tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
            for node in ast.walk(tree):
                if isinstance(node, ast.ImportFrom) and node.module and node.module.startswith("backend"):
                    if node.module not in defs:
                        ERRORS.append(
                            f"[import-symbol] {py_file.relative_to(ROOT)}:{node.lineno} imports unknown module `{node.module}`"
                        )
                        continue
                    for alias in node.names:
                        if alias.name != "*" and alias.name not in defs[node.module]:
                            ERRORS.append(
                                f"[import-symbol] {py_file.relative_to(ROOT)}:{node.lineno} imports missing symbol `{alias.name}` from `{node.module}`"
                            )

    # Guard against regression of backend.ingestion.__init__ eagerly importing live_signal
    init_tree = ast.parse((ROOT / "backend" / "ingestion" / "__init__.py").read_text(encoding="utf-8"))
    for node in init_tree.body:
        if isinstance(node, ast.ImportFrom) and node.module == "live_signal":
            ERRORS.append(
                "[circular-import] backend/ingestion/__init__.py must lazily import LiveEnterpriseSimulator via __getattr__"
            )


def main() -> int:
    compiled = check_py_compile()
    audit_python_imports()
    audit_routes_and_schemas()
    audit_datasets_and_tests()
    audit_python_security()

    print(f"Python Static Parity Audit: compiled={compiled} files, warnings={len(WARNINGS)}, errors={len(ERRORS)}")
    for w in WARNINGS:
        print(f"  WARN: {w}")
    for e in ERRORS:
        print(f"  FAIL: {e}")
    return 1 if ERRORS else 0


if __name__ == "__main__":
    sys.exit(main())
