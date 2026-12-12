#!/usr/bin/env python3
"""Deterministic experiment metric and guardrail outcome calculator CLI."""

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

VALID_MODES = {"controlled", "observational"}
VALID_ROLES = {"guardrail", "primary", "secondary"}
VALID_KINDS = {"mean", "rate"}
VALID_DIRECTIONS = {"higher_is_better", "lower_is_better"}

USAGE = """Usage:
  python3 tools/python/experiment.py validate <experiment.json> [--format json|markdown] [--output <file>] [--force] [--strict]
  python3 tools/python/experiment.py analyze <experiment.json> [--format json|markdown] [--output <file>] [--force] [--strict]

Deterministic experiment metric and guardrail calculator.
Rejects impossible denominators and incompatible populations, keeps breached
guardrails visible regardless of primary gains, separates controlled vs observational
modes, and leaves statistical confidence unassessed unless supplied.

Exit codes:
  0  Completed cleanly (check JSON status: ok | incomplete | adverse)
  1  Breached guardrail, primary regression, or missing required data under --strict
  2  Invalid input, impossible denominators, mixed units/populations, or CLI error
  3  Refused to overwrite existing --output file without --force
"""


def _is_num(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


def _compute_arm(metric: dict[str, Any], arm_name: str) -> dict[str, Any]:
    arm = metric.get(arm_name)
    if not isinstance(arm, dict) or arm.get("missing") is True:
        return {"missing": True, "n": None, "value": None}
    if metric["kind"] == "rate":
        num, den = arm.get("numerator"), arm.get("denominator")
        if not _is_num(num) or not _is_num(den):
            raise CliError(f'Metric "{metric["id"]}" ({arm_name}) requires finite numeric numerator and denominator')
        if num < 0 or den < 0:
            raise CliError(f'Metric "{metric["id"]}" ({arm_name}) cannot have negative counts')
        if num > den:
            raise CliError(f'Metric "{metric["id"]}" ({arm_name}) has impossible numerator ({num}) > denominator ({den})')
        if den == 0:
            return {"missing": True, "n": 0, "value": None}
        return {"missing": False, "n": int(den) if float(den).is_integer() else den, "value": round_num(num / den, 6)}

    val, n = arm.get("value"), arm.get("n")
    if not _is_num(val):
        raise CliError(f'Metric "{metric["id"]}" ({arm_name}) requires finite numeric value')
    if isinstance(n, bool) or not isinstance(n, int) or n < 0:
        raise CliError(f'Metric "{metric["id"]}" ({arm_name}) requires non-negative integer n')
    if n == 0:
        return {"missing": True, "n": 0, "value": None}
    return {"missing": False, "n": n, "value": round_num(val, 6)}


def analyze_experiment(doc: Any) -> dict[str, Any]:
    if not isinstance(doc, dict):
        raise CliError("Experiment input must be a JSON object")
    if doc.get("schema_version") != 1:
        raise CliError("Experiment schema_version must be 1")
    name = doc.get("name")
    if not isinstance(name, str) or not name.strip():
        raise CliError("Experiment must declare a non-empty string name")
    mode = doc.get("mode")
    if mode not in VALID_MODES:
        raise CliError(f'Experiment mode must be "controlled" or "observational" (got "{mode}")')
    assign_unit = doc.get("assignment_unit")
    if not isinstance(assign_unit, str) or not assign_unit.strip():
        raise CliError("Experiment must declare assignment_unit")
    variants = doc.get("variants")
    if not isinstance(variants, dict) or not isinstance(variants.get("control"), dict) or not isinstance(variants.get("treatment"), dict):
        raise CliError("Experiment must declare variants.control and variants.treatment")

    c_var, t_var = variants["control"], variants["treatment"]
    c_pop, t_pop = c_var.get("population"), t_var.get("population")
    if not isinstance(c_pop, str) or not isinstance(t_pop, str) or not c_pop.strip():
        raise CliError("Control and treatment variants must declare non-empty population identifiers")
    if c_pop != t_pop:
        raise CliError(f'Incompatible populations between control ("{c_pop}") and treatment ("{t_pop}")')
    if c_var.get("assignment_unit") and t_var.get("assignment_unit") and c_var["assignment_unit"] != t_var["assignment_unit"]:
        raise CliError(
            f'Mixed assignment units between control ("{c_var["assignment_unit"]}") and treatment ("{t_var["assignment_unit"]}")'
        )
    raw_metrics = doc.get("metrics")
    if not isinstance(raw_metrics, list) or not raw_metrics:
        raise CliError("Experiment must declare a non-empty metrics array")

    seen: set[str] = set()
    results: list[dict[str, Any]] = []
    findings: list[dict[str, str]] = []

    for metric in raw_metrics:
        if not isinstance(metric, dict) or not isinstance(metric.get("id"), str) or not metric["id"].strip():
            raise CliError("Each metric must have a non-empty string id")
        mid = metric["id"]
        if mid in seen:
            raise CliError(f'Duplicate metric id: "{mid}"')
        seen.add(mid)
        if metric.get("role") not in VALID_ROLES:
            raise CliError(f'Metric "{mid}" has invalid role "{metric.get("role")}"')
        if metric.get("kind") not in VALID_KINDS:
            raise CliError(f'Metric "{mid}" has invalid kind "{metric.get("kind")}"')
        if metric.get("direction") not in VALID_DIRECTIONS:
            raise CliError(f'Metric "{mid}" has invalid direction "{metric.get("direction")}"')
        c_arm = metric.get("control") if isinstance(metric.get("control"), dict) else {}
        t_arm = metric.get("treatment") if isinstance(metric.get("treatment"), dict) else {}
        if c_arm.get("unit") and t_arm.get("unit") and c_arm["unit"] != t_arm["unit"]:
            raise CliError(f'Mixed metric units for "{mid}": control="{c_arm["unit"]}" vs treatment="{t_arm["unit"]}"')

        ctrl = _compute_arm(metric, "control")
        trt = _compute_arm(metric, "treatment")
        unc = metric.get("uncertainty")
        has_unc = isinstance(unc, dict) and bool(unc)

        delta: int | float | None = None
        rel_pct: int | float | None = None
        outcome = "incomplete"

        if ctrl["missing"] or trt["missing"]:
            findings.append({
                "code": "missing_guardrail_data" if metric["role"] == "guardrail" else "missing_metric_data",
                "id": mid,
                "message": f'Metric "{mid}" ({metric["role"]}) has missing or zero-denominator data',
                "severity": "incomplete",
            })
        else:
            delta = round_num(trt["value"] - ctrl["value"], 6)
            rel_pct = (
                round_num(((trt["value"] - ctrl["value"]) / abs(ctrl["value"])) * 100.0, 2)
                if ctrl["value"] != 0
                else None
            )
            favorable = delta if metric["direction"] == "higher_is_better" else -delta

            if metric["role"] == "guardrail":
                tol = metric.get("max_regression_delta", 0)
                if not _is_num(tol) or tol < 0:
                    raise CliError(f'Guardrail "{mid}" max_regression_delta must be >= 0')
                regression = -favorable
                if regression > tol:
                    outcome = "breached"
                    findings.append({
                        "code": "guardrail_breached",
                        "id": mid,
                        "message": f'Guardrail "{mid}" regressed by {round_num(regression, 6)} (limit: {tol})',
                        "severity": "adverse",
                    })
                else:
                    outcome = "passed"
            else:
                min_prac = metric.get("min_practical_delta", 0)
                if not _is_num(min_prac) or min_prac < 0:
                    raise CliError(f'Metric "{mid}" min_practical_delta must be >= 0')
                if favorable < 0:
                    outcome = "regressed"
                    if metric["role"] == "primary":
                        findings.append({
                            "code": "primary_regressed",
                            "id": mid,
                            "message": f'Primary metric "{mid}" moved against target direction by {round_num(-favorable, 6)}',
                            "severity": "adverse",
                        })
                elif favorable >= min_prac:
                    outcome = "met_threshold"
                else:
                    outcome = "below_threshold"

        results.append({
            "control_n": ctrl["n"],
            "control_value": ctrl["value"],
            "delta": delta,
            "direction": metric["direction"],
            "id": mid,
            "kind": metric["kind"],
            "outcome": outcome,
            "relative_delta_pct": rel_pct,
            "role": metric["role"],
            "statistical_confidence": "supplied" if has_unc else "unassessed",
            "treatment_n": trt["n"],
            "treatment_value": trt["value"],
            "uncertainty": unc if has_unc else None,
            "unit": metric["unit"] if isinstance(metric.get("unit"), str) else None,
        })

    results.sort(key=lambda r: r["id"])
    findings.sort(key=lambda f: (f["code"], f["id"]))

    guardrails = [m for m in results if m["role"] == "guardrail"]
    breached = [m["id"] for m in guardrails if m["outcome"] == "breached"]
    incomplete_gr = [m["id"] for m in guardrails if m["outcome"] == "incomplete"]
    unassessed = sum(1 for m in results if m["statistical_confidence"] == "unassessed")

    caveats: list[str] = []
    if mode == "observational":
        caveats.append("Observational mode: deltas are descriptive only and do not support causal uplift claims.")
    if unassessed > 0:
        caveats.append(
            f"Statistical confidence is unassessed for {unassessed} metric(s); "
            "meeting a practical threshold does not prove statistical significance or rollout readiness."
        )
    if not guardrails:
        caveats.append("No guardrail metrics were declared.")

    has_adverse = any(f["severity"] == "adverse" for f in findings)
    has_incomplete = any(f["severity"] == "incomplete" for f in findings) or not guardrails
    status = "adverse" if has_adverse else ("incomplete" if has_incomplete else "ok")

    return {
        "assignment_unit": assign_unit.strip(),
        "breached_guardrails": breached,
        "causal_claim_allowed": mode == "controlled",
        "caveats": caveats,
        "findings": findings,
        "guardrails_passed": not breached and not incomplete_gr and bool(guardrails),
        "incomplete_guardrails": incomplete_gr,
        "metrics": results,
        "mode": mode,
        "name": name.strip(),
        "population": c_pop,
        "schema_version": 1,
        "status": status,
        "tool": "experiment",
    }


def render_markdown(report: dict[str, Any]) -> str:
    lines = [
        f'# Experiment outcome report: {report["name"]}',
        "",
        f'- Mode: `{report["mode"]}` (causal claim allowed: `{str(report["causal_claim_allowed"]).lower()}`)',
        f'- Population / assignment unit: `{report["population"]}` / `{report["assignment_unit"]}`',
        f'- Status: `{report["status"]}` (guardrails passed: `{str(report["guardrails_passed"]).lower()}`)',
        "",
        "| Metric | Role | Control | Treatment | Delta | Outcome | Confidence |",
        "|---|---|---|---|---|---|---|",
    ]
    for m in report["metrics"]:
        cval = "missing" if m["control_value"] is None else m["control_value"]
        tval = "missing" if m["treatment_value"] is None else m["treatment_value"]
        dval = "n/a" if m["delta"] is None else m["delta"]
        lines.append(
            f'| `{m["id"]}` | `{m["role"]}` | {cval} | {tval} | {dval} | `{m["outcome"]}` | `{m["statistical_confidence"]}` |'
        )
    if report["findings"]:
        lines.extend(["", "## Findings", ""])
        for f in report["findings"]:
            lines.append(f'- [`{f["code"]}`] {f["message"]}')
    if report["caveats"]:
        lines.extend(["", "## Caveats", ""])
        for c in report["caveats"]:
            lines.append(f"- {c}")
    return "\n".join(lines) + "\n"


def main() -> int:
    flags, positionals = parse_cli_args(sys.argv[1:])
    if flags["help"] or not positionals:
        sys.stdout.write(USAGE)
        return EXIT_OK if flags["help"] else EXIT_INVALID
    command = positionals[0]
    if command not in ("validate", "analyze"):
        raise CliError(f'Unknown subcommand: "{command}"')
    if len(positionals) < 2:
        raise CliError(f"{command} requires an experiment JSON file path")
    report = analyze_experiment(read_json_file(positionals[1], "experiment JSON"))
    render_output(report, render_markdown, flags)
    return EXIT_FINDING if flags["strict"] and report["status"] != "ok" else EXIT_OK


if __name__ == "__main__":
    run_cli(main, USAGE)
