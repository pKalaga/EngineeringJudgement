#!/usr/bin/env python3
"""Deterministic engineering-judgment casebook validator, indexer, and exporter CLI."""

from __future__ import annotations

from pathlib import Path, PurePosixPath
import sys
from typing import Any

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tools.python.lib.cli import (
    CliError,
    EXIT_INVALID,
    EXIT_OK,
    parse_cli_args,
    read_json_file,
    render_output,
    run_cli,
)

LEARNER_FIELDS = (
    "companion_exercise",
    "difficulty",
    "domain",
    "id",
    "permitted_context",
    "scenario",
    "task",
    "title",
)

SPOILER_FIELDS = (
    "counterexample",
    "rubric",
    "scope_limits",
    "worked_explanation",
)

USAGE = """Usage:
  python3 tools/python/casebook.py validate <cases-dir> [--format json|markdown] [--output <file>] [--force] [--strict]
  python3 tools/python/casebook.py index <cases-dir> [--format json|markdown] [--output <file>] [--force]
  python3 tools/python/casebook.py export <cases-dir> --mode learner|review [--case <id>] [--format json|markdown] [--output <file>] [--force]

Deterministic engineering-judgment casebook validator, indexer, and exporter.
Learner exports strictly strip worked_explanation, counterexample, scope_limits, and rubric.
Companion exercises are standard runnable tests executed explicitly via unittest.

Exit codes:
  0  Completed cleanly
  1  Validation finding under --strict
  2  Invalid input, missing companion exercise, unknown case id, or CLI usage error
  3  Refused to overwrite existing --output file without --force
"""


def load_cases(cases_dir: str) -> list[dict[str, Any]]:
    abs_dir = Path(cases_dir).resolve()
    if not abs_dir.exists() or not abs_dir.is_dir():
        raise CliError(f'Cases directory does not exist: "{cases_dir}"')
    base_root = abs_dir.parent
    files = sorted(p for p in abs_dir.iterdir() if p.is_file() and p.suffix == ".json")
    if not files:
        raise CliError(f'No case JSON files found in "{cases_dir}"')

    seen_ids: set[str] = set()
    cases: list[dict[str, Any]] = []

    for file_path in files:
        raw = read_json_file(str(file_path), f'case "{file_path.name}"')
        if not isinstance(raw, dict):
            raise CliError(f'Case file "{file_path.name}" must contain a JSON object')
        if raw.get("schema_version") != 1:
            raise CliError(f'Case "{file_path.name}" must declare schema_version: 1')
        for req in ("id", "title", "domain", "difficulty", "scenario", "task", "worked_explanation"):
            val = raw.get(req)
            if not isinstance(val, str) or not val.strip():
                raise CliError(f'Case "{file_path.name}" is missing non-empty string field "{req}"')
        cid = raw["id"].strip()
        if cid in seen_ids:
            raise CliError(f'Duplicate case id: "{cid}"')
        seen_ids.add(cid)

        companion: str | None = None
        raw_comp = raw.get("companion_exercise")
        if raw_comp is not None:
            if not isinstance(raw_comp, str) or not raw_comp.strip():
                raise CliError(f'Case "{cid}" companion_exercise must be a non-empty relative path or null')
            posix = PurePosixPath(raw_comp)
            if posix.is_absolute() or ".." in posix.parts or "\\" in raw_comp:
                raise CliError(f'Case "{cid}" companion_exercise must stay within the casebook root')
            resolved = (base_root / raw_comp).resolve()
            if not resolved.is_relative_to(base_root) or not resolved.exists():
                raise CliError(f'Case "{cid}" references missing companion_exercise "{raw_comp}"')
            companion = posix.as_posix()

        permitted = [str(x) for x in raw["permitted_context"]] if isinstance(raw.get("permitted_context"), list) else []
        rubric = [str(x) for x in raw["rubric"]] if isinstance(raw.get("rubric"), list) else []
        if not rubric:
            raise CliError(f'Case "{cid}" must declare at least one rubric item')

        cases.append({
            "companion_exercise": companion,
            "counterexample": raw["counterexample"].strip() if isinstance(raw.get("counterexample"), str) else "",
            "difficulty": raw["difficulty"].strip(),
            "domain": raw["domain"].strip(),
            "id": cid,
            "permitted_context": permitted,
            "rubric": rubric,
            "scenario": raw["scenario"].strip(),
            "scope_limits": raw["scope_limits"].strip() if isinstance(raw.get("scope_limits"), str) else "",
            "task": raw["task"].strip(),
            "title": raw["title"].strip(),
            "worked_explanation": raw["worked_explanation"].strip(),
        })

    cases.sort(key=lambda c: c["id"])
    return cases


def build_index(cases_dir: str) -> dict[str, Any]:
    cases = load_cases(cases_dir)
    return {
        "case_count": len(cases),
        "cases": [
            {
                "companion_exercise": c["companion_exercise"],
                "difficulty": c["difficulty"],
                "domain": c["domain"],
                "has_companion_exercise": c["companion_exercise"] is not None,
                "id": c["id"],
                "title": c["title"],
            }
            for c in cases
        ],
        "schema_version": 1,
        "status": "ok",
        "tool": "casebook",
    }


def export_cases(cases_dir: str, *, mode: str | None, case_id: str | None = None) -> dict[str, Any]:
    if mode not in ("learner", "review"):
        raise CliError(f'export requires --mode learner or --mode review (got "{mode}")')
    all_cases = load_cases(cases_dir)
    selected = [c for c in all_cases if c["id"] == case_id] if case_id else all_cases
    if case_id and not selected:
        raise CliError(f'Unknown case id: "{case_id}"')

    allowed = LEARNER_FIELDS if mode == "learner" else tuple(sorted((*LEARNER_FIELDS, *SPOILER_FIELDS)))
    packet_cases = [{k: c[k] for k in allowed} for c in selected]
    return {
        "case_count": len(packet_cases),
        "cases": packet_cases,
        "mode": mode,
        "schema_version": 1,
        "spoilers_stripped": mode == "learner",
        "status": "ok",
        "tool": "casebook",
    }


def render_markdown(report: dict[str, Any]) -> str:
    lines = ["# Engineering judgment casebook", ""]
    if "mode" in report:
        lines.append(f'- Export mode: `{report["mode"]}` (spoilers stripped: `{str(report["spoilers_stripped"]).lower()}`)')
        lines.append(f'- Cases: {report["case_count"]}')
        for c in report["cases"]:
            lines.extend(["", f'## {c["id"]}: {c["title"]}', ""])
            lines.append(f'- Domain: `{c["domain"]}` | Difficulty: `{c["difficulty"]}`')
            if c["companion_exercise"]:
                lines.append(f'- Companion exercise: `{c["companion_exercise"]}`')
            lines.extend(["", "### Scenario", "", c["scenario"]])
            if c["permitted_context"]:
                lines.extend(["", "### Permitted context", ""])
                for item in c["permitted_context"]:
                    lines.append(f"- {item}")
            lines.extend(["", "### Task", "", c["task"]])
            if report["mode"] == "review":
                lines.extend(["", "### Worked explanation", "", c["worked_explanation"]])
                if c["counterexample"]:
                    lines.extend(["", "### Counterexample", "", c["counterexample"]])
                if c["scope_limits"]:
                    lines.extend(["", "### Scope limits", "", c["scope_limits"]])
                lines.extend(["", "### Review rubric", ""])
                for item in c["rubric"]:
                    lines.append(f"- {item}")
    else:
        lines.append(f'- Cases: {report["case_count"]}')
        lines.extend(["", "| ID | Title | Domain | Difficulty | Companion exercise |", "|---|---|---|---|---|"])
        for c in report["cases"]:
            ex = f'`{c["companion_exercise"]}`' if c["companion_exercise"] else "prose review"
            lines.append(f'| `{c["id"]}` | {c["title"]} | `{c["domain"]}` | `{c["difficulty"]}` | {ex} |')
    return "\n".join(lines) + "\n"


def main() -> int:
    flags, positionals = parse_cli_args(sys.argv[1:], value_flags=("case", "mode"))
    if flags["help"] or not positionals:
        sys.stdout.write(USAGE)
        return EXIT_OK if flags["help"] else EXIT_INVALID
    command = positionals[0]
    if len(positionals) < 2:
        raise CliError(f"{command} requires a cases directory path")
    dir_path = positionals[1]

    if command in ("validate", "index"):
        report = build_index(dir_path)
        render_output(report, render_markdown, flags)
        return EXIT_OK
    if command == "export":
        report = export_cases(dir_path, mode=flags.get("mode"), case_id=flags.get("case"))
        render_output(report, render_markdown, flags)
        return EXIT_OK

    raise CliError(f'Unknown subcommand: "{command}"')


if __name__ == "__main__":
    run_cli(main, USAGE)
