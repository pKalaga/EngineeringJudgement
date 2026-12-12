#!/usr/bin/env python3
"""Deterministic portfolio capacity, dependency cycle, rank-vs-sequence, and weight sensitivity CLI."""

from __future__ import annotations

import math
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
    round_num,
    run_cli,
)
from tools.python.lib.graph import compute_dependency_waves

VALID_BUCKETS = {"candidate", "committed", "excluded", "option"}
ACTIVE_BUCKETS = {"candidate", "committed"}

USAGE = """Usage:
  python3 tools/python/tradeoffs.py validate <portfolio.json> [--format json|markdown] [--output <file>] [--force] [--strict]
  python3 tools/python/tradeoffs.py analyze <portfolio.json> [--format json|markdown] [--output <file>] [--force] [--strict]
  python3 tools/python/tradeoffs.py sensitivity <portfolio.json> [--format json|markdown] [--output <file>] [--force] [--strict]

Deterministic portfolio capacity, dependency cycle, rank-vs-delivery-sequence,
and user-supplied weight sensitivity calculator. Never invents weights or fills
missing scores with zero.

Exit codes:
  0  Completed cleanly (check JSON status: ok | incomplete | adverse)
  1  Over-capacity, dependency cycles, missing dependencies, or missing scores under --strict
  2  Invalid input, schema error, or CLI usage error
  3  Refused to overwrite existing --output file without --force
"""


def _is_num(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


def _validate_weights(weights: Any, label: str = "weights") -> tuple[list[str], dict[str, int | float], float]:
    if not isinstance(weights, dict) or not weights:
        raise CliError(f"{label} must be a non-empty JSON object mapping criterion -> non-negative weight")
    keys = sorted(weights)
    total = 0.0
    normalized: dict[str, int | float] = {}
    for k in keys:
        v = weights[k]
        if not _is_num(v) or v < 0:
            raise CliError(f'{label}["{k}"] must be a non-negative finite number')
        total += float(v)
        normalized[k] = round_num(v, 6)
    if total <= 0:
        raise CliError(f"{label} sum must be greater than 0")
    return keys, normalized, total


def _score_options(
    options: list[dict[str, Any]],
    weights_info: tuple[list[str], dict[str, int | float], float] | None,
) -> tuple[list[dict[str, Any]], dict[str, int | float | None]]:
    missing_scores: list[dict[str, Any]] = []
    score_map: dict[str, int | float | None] = {}
    for opt in options:
        if weights_info is None:
            score_map[opt["id"]] = None
            continue
        keys, norm, total_w = weights_info
        raw_scores = opt["scores"] if isinstance(opt.get("scores"), dict) else {}
        missing = [k for k in keys if not _is_num(raw_scores.get(k))]
        if missing:
            if opt["bucket"] != "excluded":
                missing_scores.append({"missing_criteria": missing, "option_id": opt["id"]})
            score_map[opt["id"]] = None
            continue
        val = sum(float(raw_scores[k]) * (float(norm[k]) / total_w) for k in keys)
        score_map[opt["id"]] = round_num(val, 4)
    return missing_scores, score_map


def analyze_portfolio(doc: Any) -> dict[str, Any]:
    if not isinstance(doc, dict):
        raise CliError("Portfolio must be a JSON object")
    if doc.get("schema_version") != 1:
        raise CliError("Portfolio schema_version must be 1")
    name = doc.get("name")
    if not isinstance(name, str) or not name.strip():
        raise CliError("Portfolio must declare a non-empty string name")
    raw_options = doc.get("options")
    if not isinstance(raw_options, list) or not raw_options:
        raise CliError("Portfolio must contain a non-empty options array")

    cap_limit = doc.get("capacity_limit")
    if cap_limit is not None and (not _is_num(cap_limit) or cap_limit < 0):
        raise CliError("capacity_limit must be a non-negative finite number when provided")
    weights_info = _validate_weights(doc["weights"], "weights") if doc.get("weights") is not None else None

    by_id: dict[str, dict[str, Any]] = {}
    options: list[dict[str, Any]] = []
    for raw in raw_options:
        if not isinstance(raw, dict) or not isinstance(raw.get("id"), str) or not raw["id"].strip():
            raise CliError("Each option must be an object with a non-empty string id")
        oid = raw["id"]
        if oid in by_id:
            raise CliError(f'Duplicate option id: "{oid}"')
        bucket = raw.get("bucket", "option")
        if bucket not in VALID_BUCKETS:
            raise CliError(f'Invalid bucket "{bucket}" for option "{oid}"')
        cap = raw.get("capacity")
        if cap is not None and (not _is_num(cap) or cap < 0):
            raise CliError(f'Option "{oid}" capacity must be a non-negative finite number')
        pr = raw.get("priority_rank")
        if pr is not None and (isinstance(pr, bool) or not isinstance(pr, int) or pr < 1):
            raise CliError(f'Option "{oid}" priority_rank must be a positive integer')
        deps = sorted({str(d) for d in raw["depends_on"]}) if isinstance(raw.get("depends_on"), list) else []
        opt = {
            "bucket": bucket,
            "capacity": round_num(cap, 3) if cap is not None else None,
            "depends_on": deps,
            "exclusion_reason": raw["exclusion_reason"] if isinstance(raw.get("exclusion_reason"), str) else None,
            "id": oid,
            "priority_rank": pr,
            "scores": raw.get("scores"),
            "title": raw["title"] if isinstance(raw.get("title"), str) else oid,
        }
        by_id[oid] = opt
        options.append(opt)
    options.sort(key=lambda o: o["id"])

    findings: list[dict[str, str]] = []
    all_dep_map: dict[str, list[str]] = {}
    for opt in options:
        local_deps: list[str] = []
        for dep in opt["depends_on"]:
            if dep not in by_id:
                findings.append({
                    "code": "missing_dependency",
                    "id": opt["id"],
                    "message": f'Option "{opt["id"]}" depends on unknown option "{dep}"',
                    "severity": "adverse",
                })
            else:
                local_deps.append(dep)
                if opt["bucket"] in ACTIVE_BUCKETS and by_id[dep]["bucket"] not in ACTIVE_BUCKETS:
                    findings.append({
                        "code": "depends_on_unselected",
                        "id": opt["id"],
                        "message": f'Active option "{opt["id"]}" ({opt["bucket"]}) depends on unselected/excluded option "{dep}" ({by_id[dep]["bucket"]})',
                        "severity": "adverse",
                    })
        all_dep_map[opt["id"]] = local_deps

    active = [o for o in options if o["bucket"] in ACTIVE_BUCKETS]
    missing_cap_ids = [o["id"] for o in active if o["capacity"] is None]
    committed_cap = round_num(sum(o["capacity"] for o in options if o["bucket"] == "committed" and o["capacity"] is not None), 3)
    candidate_cap = round_num(sum(o["capacity"] for o in options if o["bucket"] == "candidate" and o["capacity"] is not None), 3)
    selected_cap = round_num(committed_cap + candidate_cap, 3)
    remaining_cap = round_num(cap_limit - selected_cap, 3) if cap_limit is not None else None
    over_cap = cap_limit is not None and selected_cap > cap_limit

    if over_cap:
        findings.append({
            "code": "over_capacity",
            "id": "portfolio",
            "message": f"Selected capacity ({selected_cap}) exceeds capacity_limit ({cap_limit})",
            "severity": "adverse",
        })
    if missing_cap_ids and cap_limit is not None:
        findings.append({
            "code": "missing_capacity",
            "id": "portfolio",
            "message": f'Active option(s) missing capacity estimate: {", ".join(missing_cap_ids)}',
            "severity": "incomplete",
        })

    missing_scores, score_map = _score_options(options, weights_info)
    for m in missing_scores:
        findings.append({
            "code": "missing_score",
            "id": m["option_id"],
            "message": f'Option "{m["option_id"]}" is missing score(s) for: {", ".join(m["missing_criteria"])}',
            "severity": "incomplete",
        })

    active_ids = [o["id"] for o in active]
    all_cycles, _ = compute_dependency_waves([o["id"] for o in options], all_dep_map)
    active_cycles, delivery_waves = compute_dependency_waves(active_ids, all_dep_map)
    for cycle in all_cycles:
        findings.append({
            "code": "dependency_cycle",
            "id": "->".join(cycle),
            "message": f'Dependency cycle detected: {" <-> ".join(cycle)}',
            "severity": "adverse",
        })

    def prio_key(o: dict[str, Any]) -> tuple[float, float, str]:
        rank = float(o["priority_rank"]) if o["priority_rank"] is not None else float("inf")
        score = -float(score_map[o["id"]]) if score_map[o["id"]] is not None else float("inf")
        return (rank, score, o["id"])

    priority_order = sorted(active, key=prio_key)
    pos_map = {o["id"]: idx for idx, o in enumerate(priority_order)}
    delivery_sequence = [
        member
        for w in delivery_waves
        for member in sorted(w["members"], key=lambda m: pos_map.get(m, 0))
    ]

    prio_index = {o["id"]: idx + 1 for idx, o in enumerate(priority_order)}
    divergences: list[dict[str, Any]] = []
    for idx, oid in enumerate(delivery_sequence):
        seq_pos = idx + 1
        prio_pos = prio_index[oid]
        if seq_pos != prio_pos:
            blocking = sorted(other["id"] for other in active if oid in other["depends_on"])
            waiting_on = [dep for dep in by_id[oid]["depends_on"] if dep in active_ids]
            if seq_pos < prio_pos and blocking:
                reason = f'Precedes higher-priority dependent(s): {", ".join(blocking)}'
            elif waiting_on:
                reason = f'Deferred behind enabling dependency: {", ".join(waiting_on)}'
            else:
                reason = "Shifted by dependency wave ordering"
            divergences.append({
                "delivery_position": seq_pos,
                "id": oid,
                "priority_position": prio_pos,
                "reason": reason,
            })

    displaced = [
        {
            "bucket": o["bucket"],
            "capacity": o["capacity"],
            "exclusion_reason": o["exclusion_reason"],
            "id": o["id"],
            "title": o["title"],
            "weighted_score": score_map[o["id"]],
        }
        for o in options
        if o["bucket"] in ("option", "excluded")
    ]

    findings.sort(key=lambda f: (f["code"], f["id"]))
    has_adverse = any(f["severity"] == "adverse" for f in findings)
    has_incomplete = any(f["severity"] == "incomplete" for f in findings)
    status = "adverse" if has_adverse else ("incomplete" if has_incomplete else "ok")

    return {
        "active_cycles": active_cycles,
        "all_cycles": all_cycles,
        "capacity": {
            "candidate": candidate_cap,
            "committed": committed_cap,
            "limit": round_num(cap_limit, 3) if cap_limit is not None else None,
            "missing_capacity_ids": missing_cap_ids,
            "over_capacity": over_cap,
            "remaining": remaining_cap,
            "selected_total": selected_cap,
            "unit": doc["capacity_unit"] if isinstance(doc.get("capacity_unit"), str) else None,
        },
        "delivery_sequence": delivery_sequence,
        "delivery_waves": delivery_waves,
        "displaced_options": displaced,
        "findings": findings,
        "missing_scores": missing_scores,
        "name": name.strip(),
        "options": [
            {
                "bucket": o["bucket"],
                "capacity": o["capacity"],
                "depends_on": o["depends_on"],
                "exclusion_reason": o["exclusion_reason"],
                "id": o["id"],
                "priority_rank": o["priority_rank"],
                "title": o["title"],
                "weighted_score": score_map[o["id"]],
            }
            for o in options
        ],
        "priority_order": [o["id"] for o in priority_order],
        "schema_version": 1,
        "scoring_mode": "user_weighted" if weights_info else "qualitative_only",
        "sequence_divergences": divergences,
        "status": status,
        "tool": "tradeoffs",
    }


def analyze_sensitivity(doc: Any) -> dict[str, Any]:
    base = analyze_portfolio(doc)
    if not doc.get("weights"):
        raise CliError("sensitivity requires user-supplied weights in the portfolio input")
    scenarios = [{"name": "baseline", "weights": doc["weights"]}]
    if isinstance(doc.get("weight_scenarios"), list):
        scenarios.extend(doc["weight_scenarios"])

    raw_by_id = {o["id"]: o for o in doc["options"]}
    scoreable = sorted(
        (
            {
                "bucket": o.get("bucket", "option"),
                "id": o["id"],
                "scores": o.get("scores"),
            }
            for o in doc["options"]
            if o.get("bucket", "option") != "excluded"
        ),
        key=lambda o: o["id"],
    )

    scenario_results: list[dict[str, Any]] = []
    for sc in scenarios:
        if not isinstance(sc, dict) or not isinstance(sc.get("name"), str) or not sc["name"].strip():
            raise CliError("Each weight_scenario must have a non-empty string name")
        w_info = _validate_weights(sc.get("weights"), f'weight_scenario "{sc["name"]}"')
        missing_scores, score_map = _score_options(scoreable, w_info)
        complete = sorted(
            (
                {
                    "bucket": raw_by_id[oid].get("bucket", "option"),
                    "id": oid,
                    "weighted_score": val,
                }
                for oid, val in score_map.items()
                if val is not None
            ),
            key=lambda item: (-item["weighted_score"], item["id"]),
        )
        scenario_results.append({
            "incomplete_option_ids": sorted(m["option_id"] for m in missing_scores),
            "name": sc["name"].strip(),
            "ranking": complete,
            "top_option_id": complete[0]["id"] if complete else None,
            "weights": w_info[1],
        })

    distinct_tops = sorted({s["top_option_id"] for s in scenario_results if s["top_option_id"]})
    any_incomplete = any(s["incomplete_option_ids"] for s in scenario_results)
    return {
        "base_status": base["status"],
        "distinct_top_options": distinct_tops,
        "name": base["name"],
        "note": "Weighted scores inform tradeoffs; they do not automatically choose a winner.",
        "rank_sensitive": len(distinct_tops) > 1,
        "scenarios": scenario_results,
        "schema_version": 1,
        "status": "adverse" if base["status"] == "adverse" else ("incomplete" if any_incomplete else "ok"),
        "tool": "tradeoffs",
    }


def render_markdown(report: dict[str, Any]) -> str:
    lines = [f'# Portfolio tradeoff analysis: {report["name"]}', "", f'- Status: `{report["status"]}`']
    if "capacity" in report:
        c = report["capacity"]
        unit = f' {c["unit"]}' if c["unit"] else ""
        lines.append(f'- Scoring mode: `{report["scoring_mode"]}`')
        lines.append(
            f'- Capacity: {c["selected_total"]}{unit} selected '
            f'(committed {c["committed"]}, candidate {c["candidate"]}) '
            f'/ limit {"unset" if c["limit"] is None else c["limit"]}'
        )
        lines.append(f'- Priority order: {" > ".join(f"`{i}`" for i in report["priority_order"]) or "none"}')
        lines.append(f'- Delivery sequence: {" -> ".join(f"`{i}`" for i in report["delivery_sequence"]) or "none"}')
        if report["sequence_divergences"]:
            lines.extend(["", "## Rank vs delivery-sequence differences", ""])
            for d in report["sequence_divergences"]:
                lines.append(f'- `{d["id"]}`: priority #{d["priority_position"]}, delivery #{d["delivery_position"]} — {d["reason"]}')
        if report["displaced_options"]:
            lines.extend(["", "## Displaced or excluded options", ""])
            for o in report["displaced_options"]:
                cap = "unset" if o["capacity"] is None else o["capacity"]
                lines.append(f'- `{o["id"]}` (`{o["bucket"]}`, capacity {cap}): {o["exclusion_reason"] or o["title"]}')
        if report["findings"]:
            lines.extend(["", "## Findings", ""])
            for f in report["findings"]:
                lines.append(f'- [`{f["code"]}`] {f["message"]}')
    elif "scenarios" in report:
        lines.append(f'- Rank sensitive across supplied weightings: `{str(report["rank_sensitive"]).lower()}`')
        lines.extend(["", "| Scenario | Top option | Ranking |", "|---|---|---|"])
        for s in report["scenarios"]:
            ranking = ", ".join(f'{r["id"]} ({r["weighted_score"]})' for r in s["ranking"])
            lines.append(f'| `{s["name"]}` | `{s["top_option_id"] or "none"}` | {ranking} |')
    return "\n".join(lines) + "\n"


def main() -> int:
    flags, positionals = parse_cli_args(sys.argv[1:])
    if flags["help"] or not positionals:
        sys.stdout.write(USAGE)
        return EXIT_OK if flags["help"] else EXIT_INVALID
    command = positionals[0]
    if len(positionals) < 2:
        raise CliError(f"{command} requires a portfolio JSON file path")
    doc = read_json_file(positionals[1], "portfolio JSON")

    if command in ("validate", "analyze"):
        report = analyze_portfolio(doc)
        render_output(report, render_markdown, flags)
        return EXIT_FINDING if flags["strict"] and report["status"] != "ok" else EXIT_OK
    if command == "sensitivity":
        report = analyze_sensitivity(doc)
        render_output(report, render_markdown, flags)
        return EXIT_FINDING if flags["strict"] and report["status"] != "ok" else EXIT_OK

    raise CliError(f'Unknown subcommand: "{command}"')


if __name__ == "__main__":
    run_cli(main, USAGE)
