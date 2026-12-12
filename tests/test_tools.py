"""Unit and behavioral tests for all nine Python deterministic CLIs."""

from __future__ import annotations

import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from tools.python.casebook import build_index, export_cases
from tools.python.experiment import analyze_experiment
from tools.python.impact import (
    analyze_affected,
    analyze_waves,
    check_semver_compatibility,
    load_workspace,
)
from tools.python.lib.cli import CliError
from tools.python.prose_lint import lint_markdown_text
from tools.python.regression import compare_regression_results, validate_matrix
from tools.python.spec_states import analyze_spec, diff_specs
from tools.python.timeline import build_timeline, compare_hypotheses, parse_events_text
from tools.python.trace import analyze_trace, compare_trace_summaries, merge_intervals
from tools.python.tradeoffs import analyze_portfolio, analyze_sensitivity


def run_py(rel_script: str, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(ROOT / rel_script), *args],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=False,
    )


class RegressionToolTests(unittest.TestCase):
    def test_synthetic_lab_kills_all_three_realistic_faults(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            res_file = Path(tmp) / "results.json"
            lab = run_py("examples/regression/run_matrix.py", "--output", str(res_file))
            self.assertEqual(lab.returncode, 0, lab.stderr)

            cmp_run = run_py(
                "tools/python/regression.py",
                "compare-results",
                "--matrix",
                "examples/regression/matrix.json",
                "--results",
                str(res_file),
                "--strict",
            )
            self.assertEqual(cmp_run.returncode, 0, cmp_run.stderr)
            report = json.loads(cmp_run.stdout)
            self.assertEqual(report["status"], "ok")
            self.assertEqual(report["summary"]["killed_count"], 3)
            self.assertEqual(report["summary"]["expected_target_hit_count"], 3)
            self.assertEqual(report["summary"]["detection_rate_total"], 1)

    def test_surviving_infra_error_not_executed_and_failing_baseline(self) -> None:
        matrix = json.loads((ROOT / "examples/regression/matrix.json").read_text())
        rep = compare_regression_results(
            matrix,
            {
                "schema_version": 1,
                "baseline": {"status": "pass", "failed_tests": []},
                "runs": [
                    {"variant_id": "stale-overwrite", "status": "pass", "failed_tests": []},
                    {"variant_id": "double-submit", "status": "infra_error", "failed_tests": []},
                ],
            },
        )
        self.assertEqual(rep["status"], "adverse")
        self.assertEqual(rep["summary"]["killed_count"], 0)
        self.assertEqual(rep["summary"]["survived_count"], 1)
        self.assertEqual(rep["summary"]["infra_error_count"], 1)
        self.assertEqual(rep["summary"]["not_executed_count"], 1)

        bad_base = compare_regression_results(
            matrix,
            {
                "schema_version": 1,
                "baseline": {"status": "fail", "failed_tests": ["setup"]},
                "runs": [
                    {
                        "variant_id": "stale-overwrite",
                        "status": "fail",
                        "failed_tests": ["test_latest_result_wins_ignores_slower_earlier_response"],
                    }
                ],
            },
        )
        self.assertFalse(bad_base["baseline"]["healthy"])
        self.assertEqual(bad_base["summary"]["killed_count"], 0)
        self.assertIsNone(bad_base["summary"]["detection_rate_total"])

    def test_incidental_kill_marks_incomplete(self) -> None:
        mat = {
            "schema_version": 1,
            "behaviors": [{"id": "b1", "invariant": "holds"}],
            "variants": [
                {
                    "id": "v1",
                    "behavior_id": "b1",
                    "fault": "missing guard",
                    "expected_failing_test": "target",
                }
            ],
        }
        self.assertEqual(validate_matrix(mat)["status"], "ok")
        rep = compare_regression_results(
            mat,
            {
                "schema_version": 1,
                "baseline": {"status": "pass"},
                "runs": [{"variant_id": "v1", "status": "fail", "failed_tests": ["other"]}],
            },
        )
        self.assertEqual(rep["status"], "incomplete")
        self.assertTrue(any(f["code"] == "incidental_kill" for f in rep["findings"]))


class TimelineToolTests(unittest.TestCase):
    def test_anomalies_and_hypothesis_comparison(self) -> None:
        raw = parse_events_text((ROOT / "examples/timeline/stale-response.jsonl").read_text())
        tl = build_timeline(raw)
        self.assertEqual(tl["status"], "adverse")
        self.assertTrue(tl["clock_uncertainty"])
        self.assertEqual(
            [f'{a["type"]}:{a["clock"]}' for a in tl["anomalies"]],
            [
                "reversed_async_response:client",
                "reversed_async_response:server",
                "unclosed_lifecycle:client",
            ],
        )

        hyps = json.loads((ROOT / "examples/timeline/hypotheses.json").read_text())
        cmp = compare_hypotheses(raw, hyps)
        by_id = {h["id"]: h for h in cmp["hypotheses"]}
        self.assertEqual(by_id["stale-response-overwrite"]["assessment"], "plausible")
        self.assertEqual(by_id["backend-500-failure"]["assessment"], "contradicted")
        self.assertEqual(by_id["cross-clock-skew-claim"]["assessment"], "unresolved")
        self.assertEqual(by_id["cross-clock-skew-claim"]["predictions"][0]["outcome"], "incomparable_clocks")

    def test_attempt_limit_reached_caveat(self) -> None:
        rep = compare_hypotheses(
            [{"ts": 100, "clock": "app", "event": "fail"}],
            {
                "schema_version": 1,
                "attempt_limit": 2,
                "attempts_used": 2,
                "hypotheses": [{"id": "h1", "predictions": [{"id": "p1", "type": "event_present", "event": "fail"}]}],
            },
        )
        self.assertTrue(rep["attempt_budget"]["attempt_limit_reached"])
        self.assertEqual(rep["status"], "adverse")


class ImpactToolTests(unittest.TestCase):
    def test_affected_cycles_semver_and_cochange_separation(self) -> None:
        ws = load_workspace(manifests_dir=str(ROOT / "examples/impact/packages"))
        co = json.loads((ROOT / "examples/impact/cochanges.json").read_text())
        rep = analyze_affected(ws, ["@demo/core"], {"@demo/core": "2.0.0"}, co)
        self.assertEqual(rep["status"], "adverse")
        self.assertEqual(rep["summary"]["incompatible_range_count"], 3)
        self.assertEqual(rep["cycles"], [["@demo/legacy-a", "@demo/legacy-b"]])
        self.assertEqual(rep["external_boundaries"], ["external-runtime"])
        self.assertEqual(len(rep["cochange_hints"]), 1)

        unknown = analyze_affected(ws, ["@demo/list-view"], {"@demo/list-view": "2.0.0"})
        self.assertEqual(unknown["status"], "incomplete")
        self.assertEqual(unknown["compatibility"][0]["compatibility"], "unknown")

    def test_semver_and_acyclic_waves(self) -> None:
        self.assertEqual(check_semver_compatibility("^1.2.0", "1.9.0")["compatibility"], "compatible")
        self.assertEqual(check_semver_compatibility("^1.2.0", "2.0.0")["compatibility"], "incompatible")
        self.assertEqual(check_semver_compatibility("~1.2.3", "1.3.0")["compatibility"], "incompatible")
        self.assertEqual(check_semver_compatibility("1.0.0 - 2.0.0", "1.5.0")["compatibility"], "unknown")

        ws = load_workspace(
            graph_doc={
                "schema_version": 1,
                "packages": [
                    {"name": "app", "version": "1.0.0", "dependencies": {"ui": "^1.0.0"}},
                    {"name": "ui", "version": "1.0.0", "dependencies": {"core": "^1.0.0"}},
                    {"name": "core", "version": "1.0.0"},
                ],
            }
        )
        waves = analyze_waves(ws)
        self.assertEqual(waves["status"], "ok")
        self.assertEqual([w["members"] for w in waves["waves"]], [["core"], ["ui"], ["app"]])


class TraceAndSpecTests(unittest.TestCase):
    def test_trace_merges_nested_spans_and_compares(self) -> None:
        scenario = json.loads((ROOT / "examples/trace/scenario.json").read_text())
        before = analyze_trace(json.loads((ROOT / "examples/trace/filter-list-before.json").read_text()), scenario)
        after = analyze_trace(json.loads((ROOT / "examples/trace/filter-list-after.json").read_text()), scenario)

        self.assertEqual(before["metrics"]["main_thread_busy_ms"], 150)
        self.assertEqual(before["metrics"]["total_blocking_time_ms"], 90)
        self.assertEqual(before["metrics"]["network_overlap_ms"], 60)
        self.assertEqual(
            {s["name"]: s["self_ms"] for s in before["self_time_attribution"]},
            {"EventDispatch": 5, "FilterRowsSync": 120, "Layout": 15, "Paint": 10},
        )
        cmp = compare_trace_summaries(before, after)
        self.assertEqual(cmp["status"], "ok")
        self.assertEqual(cmp["deltas"]["main_thread_busy_ms"]["delta"], -120)
        self.assertEqual(merge_intervals([(10, 20), (15, 30), (30, 35)]), [(10, 35)])

        no_net = analyze_trace({"traceEvents": [{"name": "W", "ph": "X", "ts": 0, "dur": 10000, "pid": 1, "tid": 1}]})
        self.assertIsNone(no_net["metrics"]["network_overlap_ms"])
        with self.assertRaises(CliError):
            compare_trace_summaries(before, no_net)

    def test_spec_states_validation_adverse_and_diff(self) -> None:
        sample = json.loads((ROOT / "examples/spec-states/filtered-list-bulk-archive.json").read_text())
        ok = analyze_spec(sample)
        self.assertEqual(ok["status"], "ok")

        broken = analyze_spec({
            "schema_version": 1,
            "name": "broken",
            "initial_state": "idle",
            "states": [
                {"id": "idle", "category": "ready", "outcome": "Idle"},
                {"id": "orphan", "category": "loading", "outcome": "Unreachable"},
                {"id": "fail", "category": "action_failed", "failure": True, "outcome": "Stuck"},
            ],
            "transitions": [
                {"id": "t1", "from": "idle", "to": "fail", "event": "go", "mutation": True},
                {"id": "t2", "from": "idle", "to": "ghost", "event": "bad"},
            ],
            "excluded_states": ["idle"],
            "not_applicable": [{"category": "loading", "reason": "Conflict"}],
        })
        codes = {f["code"] for f in broken["findings"]}
        self.assertTrue({"dangling_transition_to", "unreachable_state", "unhandled_failure_state", "required_excluded_conflict", "missing_lifecycle_category"}.issubset(codes))
        self.assertEqual(broken["review_flags"][0]["code"], "mutation_without_idempotency_rule")

        nxt = copy.deepcopy(sample)
        nxt["states"].append({"id": "retrying", "category": "retry", "outcome": "Retrying"})
        self.assertEqual(diff_specs(sample, nxt)["added_states"], ["retrying"])


class DecisionCasebookAndProseTests(unittest.TestCase):
    def test_tradeoffs_and_sensitivity(self) -> None:
        doc = json.loads((ROOT / "examples/tradeoffs/roadmap-options.json").read_text())
        rep = analyze_portfolio(doc)
        self.assertEqual(rep["status"], "ok")
        self.assertEqual(rep["priority_order"][0], "search-index-upgrade")
        self.assertEqual(rep["delivery_sequence"][0], "shared-query-contract")

        sens = analyze_sensitivity(doc)
        self.assertTrue(sens["rank_sensitive"])
        self.assertEqual(sens["scenarios"][1]["top_option_id"], "idempotent-bulk-actions")

    def test_experiment_guardrail_and_validation(self) -> None:
        doc = json.loads((ROOT / "examples/experiment/faster-search-higher-errors.json").read_text())
        rep = analyze_experiment(doc)
        self.assertEqual(rep["status"], "adverse")
        self.assertFalse(rep["guardrails_passed"])
        self.assertEqual(rep["breached_guardrails"], ["query_error_rate"])

        bad = copy.deepcopy(doc)
        bad["metrics"][1]["treatment"] = {"numerator": 6000, "denominator": 5000}
        with self.assertRaises(CliError):
            analyze_experiment(bad)

    def test_casebook_strips_spoilers(self) -> None:
        cases_dir = str(ROOT / "examples/casebook/cases")
        idx = build_index(cases_dir)
        self.assertEqual(idx["case_count"], 4)
        learner = export_cases(cases_dir, mode="learner")
        review = export_cases(cases_dir, mode="review")
        serialized = json.dumps(learner)
        for key in ("worked_explanation", "counterexample", "scope_limits", "rubric"):
            self.assertNotIn(f'"{key}"', serialized)
        for case in review["cases"]:
            self.assertNotIn(case["worked_explanation"], serialized)

    def test_prose_lint_skips_code_and_quotes(self) -> None:
        sample_text = (ROOT / "examples/prose-lint/draft-with-friction.md").read_text()
        findings = lint_markdown_text(sample_text, "draft.md")
        rules = {f["rule"] for f in findings}
        self.assertEqual(
            rules,
            {
                "ambiguous_and_or",
                "expletive_opening",
                "latin_abbreviation",
                "minimizer",
                "nominalization",
                "non_inclusive_term",
                "stacked_hedge",
                "stock_filler",
                "vague_link_text",
            },
        )
        self.assertTrue(all(8 <= f["line"] <= 10 for f in findings))


if __name__ == "__main__":
    unittest.main()
