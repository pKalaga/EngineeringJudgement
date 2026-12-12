#!/usr/bin/env python3
"""Deterministic regression-strength and fault-variant accounting CLI."""

from __future__ import annotations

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

VALID_RUN_STATUSES = {"pass", "fail", "infra_error", "skipped", "not_executed"}

USAGE = """Usage:
  python3 tools/python/regression.py validate <matrix.json> [--format json|markdown] [--output <file>] [--force] [--strict]
  python3 tools/python/regression.py compare-results --matrix <matrix.json> --results <results.json> [--format json|markdown] [--output <file>] [--force] [--strict]

Deterministic regression-strength and fault-variant accounting.
Never counts infra_error or not_executed variants as detected faults.

Exit codes:
  0  Completed cleanly (check JSON status: ok | incomplete | adverse)
  1  Analytical finding or incomplete coverage under --strict
  2  Invalid input, schema error, or CLI usage error
  3  Refused to overwrite existing --output file without --force
"""


def validate_matrix(matrix: Any) -> dict[str, Any]:
    if not isinstance(matrix, dict):
        raise CliError("Matrix must be a JSON object")
    if matrix.get("schema_version") != 1:
        raise CliError("Matrix schema_version must be 1")
    raw_behaviors = matrix.get("behaviors")
    raw_variants = matrix.get("variants")
    if not isinstance(raw_behaviors, list) or not raw_behaviors:
        raise CliError("Matrix must contain a non-empty behaviors array")
    if not isinstance(raw_variants, list) or not raw_variants:
        raise CliError("Matrix must contain a non-empty variants array")

    behavior_ids: set[str] = set()
    behaviors: list[dict[str, Any]] = []
    for item in raw_behaviors:
        if not isinstance(item, dict):
            raise CliError("Each behavior entry must be an object")
        bid = item.get("id")
        inv = item.get("invariant")
        if not isinstance(bid, str) or not bid.strip():
            raise CliError("Each behavior must have a non-empty string id")
        if bid in behavior_ids:
            raise CliError(f'Duplicate behavior id: "{bid}"')
        if not isinstance(inv, str) or not inv.strip():
            raise CliError(f'Behavior "{bid}" must declare a non-empty invariant')
        behavior_ids.add(bid)
        seam = item.get("seam")
        behaviors.append({
            "id": bid,
            "invariant": inv,
            "seam": seam if isinstance(seam, str) else None,
        })

    variant_ids: set[str] = set()
    covered: set[str] = set()
    variants: list[dict[str, Any]] = []
    findings: list[dict[str, Any]] = []
    for item in raw_variants:
        if not isinstance(item, dict):
            raise CliError("Each variant entry must be an object")
        vid = item.get("id")
        bid = item.get("behavior_id")
        fault = item.get("fault")
        expected = item.get("expected_failing_test")
        if not isinstance(vid, str) or not vid.strip():
            raise CliError("Each variant must have a non-empty string id")
        if vid in variant_ids:
            raise CliError(f'Duplicate variant id: "{vid}"')
        if not isinstance(bid, str) or bid not in behavior_ids:
            raise CliError(f'Variant "{vid}" references unknown behavior_id "{bid}"')
        if not isinstance(fault, str) or not fault.strip():
            raise CliError(f'Variant "{vid}" must describe its realistic fault')
        if not isinstance(expected, str) or not expected.strip():
            raise CliError(f'Variant "{vid}" must declare expected_failing_test')
        variant_ids.add(vid)
        covered.add(bid)
        variants.append({
            "behavior_id": bid,
            "expected_failing_test": expected,
            "fault": fault,
            "id": vid,
        })

    behaviors.sort(key=lambda b: b["id"])
    variants.sort(key=lambda v: v["id"])
    uncovered = [b["id"] for b in behaviors if b["id"] not in covered]
    for bid in uncovered:
        findings.append({
            "code": "uncovered_behavior",
            "id": bid,
            "message": f'Behavior "{bid}" has no declared faulty variant',
        })

    return {
        "behavior_count": len(behaviors),
        "behaviors": behaviors,
        "findings": findings,
        "schema_version": 1,
        "status": "incomplete" if uncovered else "ok",
        "tool": "regression",
        "uncovered_behaviors": uncovered,
        "variant_count": len(variants),
        "variants": variants,
    }


def compare_regression_results(matrix_input: Any, results_input: Any) -> dict[str, Any]:
    validated = validate_matrix(matrix_input)
    if not isinstance(results_input, dict):
        raise CliError("Results must be a JSON object")
    if results_input.get("schema_version") != 1:
        raise CliError("Results schema_version must be 1")
    baseline = results_input.get("baseline")
    if not isinstance(baseline, dict):
        raise CliError("Results must include a baseline object")
    baseline_status = baseline.get("status")
    if baseline_status not in VALID_RUN_STATUSES:
        raise CliError(f'Invalid baseline status: "{baseline_status}"')
    raw_runs = results_input.get("runs")
    if not isinstance(raw_runs, list):
        raise CliError("Results must include a runs array")

    variant_map = {v["id"]: v for v in validated["variants"]}
    runs_by_variant: dict[str, dict[str, Any]] = {}
    for run in raw_runs:
        if not isinstance(run, dict):
            raise CliError("Each run entry must be an object")
        vid = run.get("variant_id")
        if not isinstance(vid, str) or not vid.strip():
            raise CliError("Each run must specify a non-empty string variant_id")
        if vid not in variant_map:
            raise CliError(f'Result references unknown variant_id: "{vid}"')
        if vid in runs_by_variant:
            raise CliError(f'Duplicate run entry for variant_id: "{vid}"')
        rstatus = run.get("status")
        if rstatus not in VALID_RUN_STATUSES:
            raise CliError(f'Invalid status "{rstatus}" for variant "{vid}"')
        failed = run.get("failed_tests")
        failed_tests = sorted({str(t) for t in failed}) if isinstance(failed, list) else []
        runs_by_variant[vid] = {"failed_tests": failed_tests, "status": rstatus}

    baseline_healthy = baseline_status == "pass"
    raw_base_failed = baseline.get("failed_tests")
    baseline_failed = sorted({str(t) for t in raw_base_failed}) if isinstance(raw_base_failed, list) else []

    killed_count = 0
    expected_hit_count = 0
    survived_count = 0
    infra_error_count = 0
    not_executed_count = 0

    variant_reports: list[dict[str, Any]] = []
    findings: list[dict[str, Any]] = list(validated["findings"])

    if not baseline_healthy:
        findings.append({
            "code": "invalid_baseline",
            "id": "baseline",
            "message": f'Baseline run status is "{baseline_status}"; fault detection cannot be credited on a failing baseline',
        })

    for variant in validated["variants"]:
        vid = variant["id"]
        run = runs_by_variant.get(vid)
        if not baseline_healthy:
            variant_reports.append({
                "behavior_id": variant["behavior_id"],
                "classification": "invalid_baseline",
                "expected_failing_test": variant["expected_failing_test"],
                "expected_target_hit": None,
                "failed_tests": run["failed_tests"] if run else [],
                "observed_status": run["status"] if run else "not_executed",
                "variant_id": vid,
            })
            continue

        if not run or run["status"] in ("skipped", "not_executed"):
            not_executed_count += 1
            findings.append({
                "code": "not_executed",
                "id": vid,
                "message": f'Variant "{vid}" was not executed and cannot be counted as detected',
            })
            variant_reports.append({
                "behavior_id": variant["behavior_id"],
                "classification": "not_executed",
                "expected_failing_test": variant["expected_failing_test"],
                "expected_target_hit": None,
                "failed_tests": [],
                "observed_status": run["status"] if run else "not_executed",
                "variant_id": vid,
            })
            continue

        if run["status"] == "infra_error":
            infra_error_count += 1
            findings.append({
                "code": "infra_error",
                "id": vid,
                "message": f'Variant "{vid}" failed with infra_error rather than a test assertion',
            })
            variant_reports.append({
                "behavior_id": variant["behavior_id"],
                "classification": "infra_error",
                "expected_failing_test": variant["expected_failing_test"],
                "expected_target_hit": False,
                "failed_tests": run["failed_tests"],
                "observed_status": run["status"],
                "variant_id": vid,
            })
            continue

        if run["status"] == "pass":
            survived_count += 1
            findings.append({
                "code": "survived_fault",
                "id": vid,
                "message": f'Tests passed despite fault "{vid}" ({variant["fault"]})',
            })
            variant_reports.append({
                "behavior_id": variant["behavior_id"],
                "classification": "survived",
                "expected_failing_test": variant["expected_failing_test"],
                "expected_target_hit": False,
                "failed_tests": run["failed_tests"],
                "observed_status": run["status"],
                "variant_id": vid,
            })
            continue

        killed_count += 1
        expected_hit = variant["expected_failing_test"] in run["failed_tests"]
        if expected_hit:
            expected_hit_count += 1
        else:
            findings.append({
                "code": "incidental_kill",
                "id": vid,
                "message": f'Variant "{vid}" failed, but expected test "{variant["expected_failing_test"]}" was not in failed_tests',
            })
        variant_reports.append({
            "behavior_id": variant["behavior_id"],
            "classification": "killed",
            "expected_failing_test": variant["expected_failing_test"],
            "expected_target_hit": expected_hit,
            "failed_tests": run["failed_tests"],
            "observed_status": run["status"],
            "variant_id": vid,
        })

    executed_count = killed_count + survived_count
    total_variants = len(validated["variants"])
    if not baseline_healthy or survived_count > 0 or infra_error_count > 0:
        status = "adverse"
    elif (
        not_executed_count > 0
        or validated["uncovered_behaviors"]
        or expected_hit_count < killed_count
    ):
        status = "incomplete"
    else:
        status = "ok"

    return {
        "baseline": {
            "failed_tests": baseline_failed,
            "healthy": baseline_healthy,
            "status": baseline_status,
        },
        "findings": findings,
        "schema_version": 1,
        "status": status,
        "summary": {
            "detection_rate_executed": (
                round_num(killed_count / executed_count, 4)
                if baseline_healthy and executed_count > 0
                else None
            ),
            "detection_rate_total": (
                round_num(killed_count / total_variants, 4)
                if baseline_healthy and total_variants > 0
                else None
            ),
            "executed_count": executed_count,
            "expected_target_hit_count": expected_hit_count,
            "infra_error_count": infra_error_count,
            "killed_count": killed_count,
            "not_executed_count": not_executed_count,
            "survived_count": survived_count,
            "total_variants": total_variants,
        },
        "tool": "regression",
        "uncovered_behaviors": validated["uncovered_behaviors"],
        "variants": variant_reports,
    }


def render_markdown(report: dict[str, Any]) -> str:
    lines = ["# Regression strength report", "", f'- Status: `{report["status"]}`']
    if "summary" in report:
        s = report["summary"]
        lines.append(
            f'- Baseline: `{report["baseline"]["status"]}` '
            f'(healthy: `{str(report["baseline"]["healthy"]).lower()}`)'
        )
        lines.append(
            f'- Variants: {s["killed_count"]}/{s["total_variants"]} killed '
            f'({s["expected_target_hit_count"]} hit expected test), '
            f'{s["survived_count"]} survived, {s["infra_error_count"]} infra errors, '
            f'{s["not_executed_count"]} not executed'
        )
        lines.append(
            f'- Detection rate (executed): '
            f'{"n/a" if s["detection_rate_executed"] is None else s["detection_rate_executed"]}'
        )
        lines.append(
            f'- Detection rate (total): '
            f'{"n/a" if s["detection_rate_total"] is None else s["detection_rate_total"]}'
        )
        lines.extend(["", "| Variant | Behavior | Classification | Expected test hit |", "|---|---|---|---|"])
        for v in report["variants"]:
            hit = "n/a" if v["expected_target_hit"] is None else str(v["expected_target_hit"]).lower()
            lines.append(f'| `{v["variant_id"]}` | `{v["behavior_id"]}` | `{v["classification"]}` | {hit} |')
    else:
        lines.append(f'- Behaviors: {report["behavior_count"]}')
        lines.append(f'- Variants: {report["variant_count"]}')
    if report["findings"]:
        lines.extend(["", "## Findings", ""])
        for f in report["findings"]:
            lines.append(f'- [`{f["code"]}`] {f["message"]}')
    return "\n".join(lines) + "\n"


def main() -> int:
    flags, positionals = parse_cli_args(sys.argv[1:], value_flags=("matrix", "results"))
    if flags["help"] or not positionals:
        sys.stdout.write(USAGE)
        return EXIT_OK if flags["help"] else EXIT_INVALID

    command = positionals[0]
    if command == "validate":
        matrix_path = flags.get("matrix") or (positionals[1] if len(positionals) > 1 else None)
        report = validate_matrix(read_json_file(matrix_path, "matrix JSON"))
        render_output(report, render_markdown, flags)
        return EXIT_FINDING if flags["strict"] and report["status"] != "ok" else EXIT_OK

    if command == "compare-results":
        matrix_path = flags.get("matrix")
        results_path = flags.get("results")
        if not matrix_path or not results_path:
            raise CliError("compare-results requires --matrix <file> and --results <file>")
        report = compare_regression_results(
            read_json_file(matrix_path, "matrix JSON"),
            read_json_file(results_path, "results JSON"),
        )
        render_output(report, render_markdown, flags)
        return EXIT_FINDING if flags["strict"] and report["status"] != "ok" else EXIT_OK

    raise CliError(f'Unknown subcommand: "{command}"')


if __name__ == "__main__":
    run_cli(main, USAGE)
