#!/usr/bin/env python3
"""Deterministic state-machine and failure-path specification checker CLI."""

from __future__ import annotations

from collections import deque
from pathlib import Path
import sys
from typing import Any

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tools.python.lib.cli import (
    CliError,
    EXIT_FINDING,
    EXIT_INVALID,
    EXIT_OK,
    parse_cli_args,
    read_json_file,
    render_output,
    run_cli,
)

DEFAULT_REQUIRED_CATEGORIES = [
    "action_failed",
    "cancelled",
    "empty",
    "loading",
    "partial",
    "permission_denied",
    "post_success_navigation_failed",
]

FAILURE_CATEGORIES = {
    "action_failed",
    "permission_denied",
    "post_success_navigation_failed",
}

USAGE = """Usage:
  python3 tools/python/spec_states.py validate <spec.json> [--format json|markdown] [--output <file>] [--force] [--strict]
  python3 tools/python/spec_states.py coverage <spec.json> [--format json|markdown] [--output <file>] [--force] [--strict]
  python3 tools/python/spec_states.py render <spec.json> [--output <file>] [--force]
  python3 tools/python/spec_states.py diff --before <specA.json> --after <specB.json> [--format json|markdown] [--output <file>] [--force]

Deterministic state-machine and failure-path specification checker.
Detects dangling references, unreachable states, unhandled declared failures,
required/excluded conflicts, and missing lifecycle categories (accepting explicit not_applicable).

Exit codes:
  0  Completed cleanly (check JSON status: ok | incomplete | adverse)
  1  Structural defect or incomplete coverage under --strict
  2  Invalid input, schema error, or CLI usage error
  3  Refused to overwrite existing --output file without --force
"""


def analyze_spec(spec: Any) -> dict[str, Any]:
    if not isinstance(spec, dict):
        raise CliError("Specification must be a JSON object")
    if spec.get("schema_version") != 1:
        raise CliError("Specification schema_version must be 1")
    name = spec.get("name")
    if not isinstance(name, str) or not name.strip():
        raise CliError("Specification must have a non-empty string name")
    initial_state = spec.get("initial_state")
    if not isinstance(initial_state, str) or not initial_state.strip():
        raise CliError("Specification must declare initial_state")
    raw_states = spec.get("states")
    raw_transitions = spec.get("transitions")
    if not isinstance(raw_states, list) or not raw_states:
        raise CliError("Specification must contain a non-empty states array")
    if not isinstance(raw_transitions, list):
        raise CliError("Specification must contain a transitions array")

    states: dict[str, dict[str, Any]] = {}
    for st in raw_states:
        if not isinstance(st, dict) or not isinstance(st.get("id"), str) or not st["id"].strip():
            raise CliError("Each state must be an object with a non-empty string id")
        sid = st["id"]
        if sid in states:
            raise CliError(f'Duplicate state id: "{sid}"')
        outcome = st.get("outcome")
        if not isinstance(outcome, str) or not outcome.strip():
            raise CliError(f'State "{sid}" must declare an observable outcome')
        cat = st["category"].strip() if isinstance(st.get("category"), str) else None
        states[sid] = {
            "actor": st["actor"] if isinstance(st.get("actor"), str) else None,
            "category": cat,
            "failure": bool(st.get("failure") or (cat in FAILURE_CATEGORIES)),
            "id": sid,
            "outcome": outcome.strip(),
            "terminal": bool(st.get("terminal")),
        }

    findings: list[dict[str, str]] = []
    review_flags: list[dict[str, str]] = []

    if initial_state not in states:
        findings.append({
            "code": "dangling_initial_state",
            "id": initial_state,
            "message": f'initial_state "{initial_state}" does not exist in states',
            "severity": "adverse",
        })

    transitions: list[dict[str, Any]] = []
    outgoing: dict[str, list[dict[str, Any]]] = {sid: [] for sid in states}
    seen_tr_ids: set[str] = set()

    for tr in raw_transitions:
        if not isinstance(tr, dict) or not isinstance(tr.get("id"), str) or not tr["id"].strip():
            raise CliError("Each transition must have a non-empty string id")
        tid = tr["id"]
        if tid in seen_tr_ids:
            raise CliError(f'Duplicate transition id: "{tid}"')
        seen_tr_ids.add(tid)
        frm, to, ev = tr.get("from"), tr.get("to"), tr.get("event")
        if not isinstance(frm, str) or not isinstance(to, str) or not isinstance(ev, str) or not ev.strip():
            raise CliError(f'Transition "{tid}" must declare string from, to, and event')

        if frm not in states:
            findings.append({
                "code": "dangling_transition_from",
                "id": tid,
                "message": f'Transition "{tid}" references unknown source state "{frm}"',
                "severity": "adverse",
            })
        if to not in states:
            findings.append({
                "code": "dangling_transition_to",
                "id": tid,
                "message": f'Transition "{tid}" references unknown target state "{to}"',
                "severity": "adverse",
            })

        idem = tr.get("idempotency")
        normalized = {
            "event": ev.strip(),
            "from": frm,
            "guard": tr["guard"] if isinstance(tr.get("guard"), str) else None,
            "id": tid,
            "idempotency": idem.strip() if isinstance(idem, str) and idem.strip() else None,
            "mutation": bool(tr.get("mutation")),
            "to": to,
        }
        transitions.append(normalized)
        if frm in states and to in states:
            outgoing[frm].append(normalized)
        if normalized["mutation"] and not normalized["idempotency"]:
            review_flags.append({
                "code": "mutation_without_idempotency_rule",
                "id": tid,
                "message": f'Mutation transition "{tid}" ({frm} -> {to}) has no declared idempotency rule; review duplicate-write behavior (not proof of a runtime defect).',
            })

    reachable: set[str] = set()
    if initial_state in states:
        queue: deque[str] = deque([initial_state])
        reachable.add(initial_state)
        while queue:
            curr = queue.popleft()
            for tr in outgoing[curr]:
                if tr["to"] not in reachable:
                    reachable.add(tr["to"])
                    queue.append(tr["to"])

    unreachable = sorted(sid for sid in states if sid not in reachable)
    for sid in unreachable:
        findings.append({
            "code": "unreachable_state",
            "id": sid,
            "message": f'State "{sid}" is unreachable from initial_state "{initial_state}"',
            "severity": "adverse",
        })

    unhandled_failures: list[str] = []
    for sid in sorted(states):
        st = states[sid]
        if st["failure"] and not st["terminal"] and not outgoing[sid]:
            unhandled_failures.append(sid)
            findings.append({
                "code": "unhandled_failure_state",
                "id": sid,
                "message": f'Non-terminal failure state "{sid}" has no outgoing recovery or exit transition',
                "severity": "adverse",
            })

    excluded = {str(s) for s in spec.get("excluded_states", [])} if isinstance(spec.get("excluded_states"), list) else set()
    for sid in sorted(excluded):
        if sid in states:
            findings.append({
                "code": "required_excluded_conflict",
                "id": sid,
                "message": f'State "{sid}" is declared active in states and also listed in excluded_states',
                "severity": "adverse",
            })

    not_applicable: dict[str, str] = {}
    if isinstance(spec.get("not_applicable"), list):
        for item in spec["not_applicable"]:
            if not isinstance(item, dict) or not isinstance(item.get("category"), str) or not item["category"].strip():
                raise CliError("Each not_applicable entry must specify a non-empty category")
            if not isinstance(item.get("reason"), str) or not item["reason"].strip():
                raise CliError(f'not_applicable category "{item["category"]}" must provide a non-empty reason')
            not_applicable[item["category"].strip()] = item["reason"].strip()

    declared_cats: dict[str, list[str]] = {}
    for st in states.values():
        if st["category"]:
            declared_cats.setdefault(st["category"], []).append(st["id"])

    for cat in sorted(not_applicable):
        if cat in declared_cats:
            joined = ", ".join(sorted(declared_cats[cat]))
            findings.append({
                "code": "required_excluded_conflict",
                "id": cat,
                "message": f'Category "{cat}" is both implemented by state(s) ({joined}) and marked not_applicable',
                "severity": "adverse",
            })

    req_cats = (
        sorted({str(c) for c in spec["required_categories"]})
        if isinstance(spec.get("required_categories"), list)
        else list(DEFAULT_REQUIRED_CATEGORIES)
    )
    category_coverage: list[dict[str, Any]] = []
    missing_categories: list[str] = []
    for cat in req_cats:
        if cat in declared_cats:
            category_coverage.append({
                "category": cat,
                "reason": None,
                "states": sorted(declared_cats[cat]),
                "status": "covered",
            })
        elif cat in not_applicable:
            category_coverage.append({
                "category": cat,
                "reason": not_applicable[cat],
                "states": [],
                "status": "not_applicable",
            })
        else:
            missing_categories.append(cat)
            category_coverage.append({
                "category": cat,
                "reason": None,
                "states": [],
                "status": "missing",
            })
            findings.append({
                "code": "missing_lifecycle_category",
                "id": cat,
                "message": f'Required category "{cat}" has neither a declared state nor an explicit not_applicable reason',
                "severity": "incomplete",
            })

    findings.sort(key=lambda f: (f["code"], f["id"]))
    review_flags.sort(key=lambda f: (f["code"], f["id"]))
    transitions.sort(key=lambda t: t["id"])

    has_adverse = any(f["severity"] == "adverse" for f in findings)
    has_incomplete = any(f["severity"] == "incomplete" for f in findings)
    status = "adverse" if has_adverse else ("incomplete" if has_incomplete else "ok")

    return {
        "category_coverage": category_coverage,
        "findings": findings,
        "initial_state": initial_state,
        "missing_categories": missing_categories,
        "name": name.strip(),
        "review_flags": review_flags,
        "schema_version": 1,
        "state_count": len(states),
        "states": [states[sid] for sid in sorted(states)],
        "status": status,
        "tool": "spec-states",
        "transition_count": len(transitions),
        "transitions": transitions,
        "unhandled_failures": unhandled_failures,
        "unreachable_states": unreachable,
    }


def diff_specs(before_spec: Any, after_spec: Any) -> dict[str, Any]:
    before = analyze_spec(before_spec)
    after = analyze_spec(after_spec)
    bs = {s["id"] for s in before["states"]}
    as_ = {s["id"] for s in after["states"]}
    bt = {t["id"] for t in before["transitions"]}
    at = {t["id"] for t in after["transitions"]}
    return {
        "added_states": sorted(as_ - bs),
        "added_transitions": sorted(at - bt),
        "after_status": after["status"],
        "before_status": before["status"],
        "name": after["name"],
        "removed_states": sorted(bs - as_),
        "removed_transitions": sorted(bt - at),
        "schema_version": 1,
        "status": after["status"],
        "tool": "spec-states",
    }


def render_markdown(report: dict[str, Any]) -> str:
    lines = [f'# State specification: {report["name"]}', "", f'- Status: `{report["status"]}`']
    if "states" in report:
        lines.append(f'- Initial state: `{report["initial_state"]}`')
        lines.append(f'- States: {report["state_count"]}, transitions: {report["transition_count"]}')
        lines.extend(["", "## State diagram", "", "```mermaid", "stateDiagram-v2", f'  [*] --> {report["initial_state"]}'])
        for tr in report["transitions"]:
            label = f'{tr["event"]} [{tr["guard"]}]' if tr["guard"] else tr["event"]
            lines.append(f'  {tr["from"]} --> {tr["to"]}: {label}')
        for st in report["states"]:
            if st["terminal"]:
                lines.append(f'  {st["id"]} --> [*]')
        lines.extend(["```", "", "## Lifecycle category coverage", "", "| Category | Status | States / Reason |", "|---|---|---|"])
        for c in report["category_coverage"]:
            detail = ", ".join(f"`{s}`" for s in c["states"]) if c["status"] == "covered" else (c["reason"] or "missing")
            lines.append(f'| `{c["category"]}` | `{c["status"]}` | {detail} |')
        lines.extend(["", "## Scenario transition matrix", "", "| ID | From | Event | To | Mutation | Idempotency |", "|---|---|---|---|---|---|"])
        for tr in report["transitions"]:
            idem = f'`{tr["idempotency"]}`' if tr["idempotency"] else "none"
            lines.append(
                f'| `{tr["id"]}` | `{tr["from"]}` | {tr["event"]} | `{tr["to"]}` | `{str(tr["mutation"]).lower()}` | {idem} |'
            )
        if report["findings"]:
            lines.extend(["", "## Findings", ""])
            for f in report["findings"]:
                lines.append(f'- [`{f["code"]}`] {f["message"]}')
        if report["review_flags"]:
            lines.extend(["", "## Review flags", ""])
            for r in report["review_flags"]:
                lines.append(f'- [`{r["code"]}`] {r["message"]}')
    else:
        lines.append(f'- Added states: {", ".join(report["added_states"]) or "none"}')
        lines.append(f'- Removed states: {", ".join(report["removed_states"]) or "none"}')
        lines.append(f'- Added transitions: {", ".join(report["added_transitions"]) or "none"}')
        lines.append(f'- Removed transitions: {", ".join(report["removed_transitions"]) or "none"}')
    return "\n".join(lines) + "\n"


def main() -> int:
    flags, positionals = parse_cli_args(sys.argv[1:], value_flags=("after", "before"))
    if flags["help"] or not positionals:
        sys.stdout.write(USAGE)
        return EXIT_OK if flags["help"] else EXIT_INVALID

    command = positionals[0]
    if command in ("validate", "coverage", "render"):
        if len(positionals) < 2:
            raise CliError(f"{command} requires a specification JSON file path")
        report = analyze_spec(read_json_file(positionals[1], "specification JSON"))
        effective = {**flags, "format": "markdown"} if command == "render" else flags
        render_output(report, render_markdown, effective)
        return EXIT_FINDING if flags["strict"] and report["status"] != "ok" else EXIT_OK

    if command == "diff":
        if not flags.get("before") or not flags.get("after"):
            raise CliError("diff requires --before <specA.json> and --after <specB.json>")
        report = diff_specs(
            read_json_file(flags["before"], "before spec JSON"),
            read_json_file(flags["after"], "after spec JSON"),
        )
        render_output(report, render_markdown, flags)
        return EXIT_FINDING if flags["strict"] and report["status"] != "ok" else EXIT_OK

    raise CliError(f'Unknown subcommand: "{command}"')


if __name__ == "__main__":
    run_cli(main, USAGE)
