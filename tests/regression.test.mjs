import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { compareRegressionResults, validateMatrix } from "../tools/regression.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOOL = path.join(ROOT, "tools", "regression.mjs");
const LAB_RUNNER = path.join(ROOT, "examples", "regression", "run-matrix.mjs");
const LAB_MATRIX = path.join(ROOT, "examples", "regression", "matrix.json");

function runNode(script, args = []) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: ROOT,
    encoding: "utf8",
  });
}

test("synthetic regression lab proves baseline passes and all 3 realistic faults are killed by their target tests", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ej-reg-"));
  try {
    const resultsFile = path.join(dir, "results.json");
    const lab = runNode(LAB_RUNNER, ["--output", resultsFile]);
    assert.equal(lab.status, 0, lab.stderr);

    const reportRun = runNode(TOOL, [
      "compare-results",
      "--matrix",
      LAB_MATRIX,
      "--results",
      resultsFile,
      "--strict",
    ]);
    assert.equal(reportRun.status, 0, reportRun.stderr);
    const report = JSON.parse(reportRun.stdout);
    assert.equal(report.status, "ok");
    assert.equal(report.baseline.healthy, true);
    assert.equal(report.summary.killed_count, 3);
    assert.equal(report.summary.expected_target_hit_count, 3);
    assert.equal(report.summary.survived_count, 0);
    assert.equal(report.summary.infra_error_count, 0);
    assert.equal(report.summary.not_executed_count, 0);
    assert.equal(report.summary.detection_rate_executed, 1);
    assert.equal(report.summary.detection_rate_total, 1);

    const mdRun = runNode(TOOL, [
      "compare-results",
      "--matrix",
      LAB_MATRIX,
      "--results",
      resultsFile,
      "--format",
      "markdown",
    ]);
    assert.equal(mdRun.status, 0, mdRun.stderr);
    assert.match(mdRun.stdout, /# Regression strength report/);
    assert.match(mdRun.stdout, /3\/3 killed/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("surviving fault, infra_error, and not_executed are never credited as killed", () => {
  const matrix = JSON.parse(fs.readFileSync(LAB_MATRIX, "utf8"));
  const results = {
    schema_version: 1,
    baseline: { status: "pass", failed_tests: [] },
    runs: [
      { variant_id: "stale-overwrite", status: "pass", failed_tests: [] },
      { variant_id: "double-submit", status: "infra_error", failed_tests: [] },
    ],
  };

  const report = compareRegressionResults(matrix, results);
  assert.equal(report.status, "adverse");
  assert.equal(report.summary.killed_count, 0);
  assert.equal(report.summary.survived_count, 1);
  assert.equal(report.summary.infra_error_count, 1);
  assert.equal(report.summary.not_executed_count, 1);
  assert.equal(report.summary.executed_count, 1);
  assert.equal(report.summary.detection_rate_executed, 0);
  assert.equal(report.summary.detection_rate_total, 0);

  const byId = Object.fromEntries(report.variants.map((v) => [v.variant_id, v.classification]));
  assert.deepEqual(byId, {
    "double-submit": "infra_error",
    "leaked-listener": "not_executed",
    "stale-overwrite": "survived",
  });
});

test("failing baseline invalidates all variant detection claims", () => {
  const matrix = JSON.parse(fs.readFileSync(LAB_MATRIX, "utf8"));
  const results = {
    schema_version: 1,
    baseline: { status: "fail", failed_tests: ["broken setup"] },
    runs: [
      {
        variant_id: "stale-overwrite",
        status: "fail",
        failed_tests: ["latest-result-wins ignores slower earlier response"],
      },
    ],
  };

  const report = compareRegressionResults(matrix, results);
  assert.equal(report.status, "adverse");
  assert.equal(report.baseline.healthy, false);
  assert.equal(report.summary.killed_count, 0);
  assert.equal(report.summary.detection_rate_executed, null);
  assert.equal(report.summary.detection_rate_total, null);
  assert.ok(report.variants.every((v) => v.classification === "invalid_baseline"));
});

test("incidental failure without hitting expected target test marks status incomplete", () => {
  const matrix = validateMatrix({
    schema_version: 1,
    behaviors: [{ id: "b1", invariant: "invariants hold" }],
    variants: [
      {
        id: "v1",
        behavior_id: "b1",
        fault: "wrong guard",
        expected_failing_test: "target test",
      },
    ],
  });
  assert.equal(matrix.status, "ok");

  const report = compareRegressionResults(
    {
      schema_version: 1,
      behaviors: [{ id: "b1", invariant: "invariants hold" }],
      variants: [
        {
          id: "v1",
          behavior_id: "b1",
          fault: "wrong guard",
          expected_failing_test: "target test",
        },
      ],
    },
    {
      schema_version: 1,
      baseline: { status: "pass", failed_tests: [] },
      runs: [{ variant_id: "v1", status: "fail", failed_tests: ["unrelated test"] }],
    },
  );
  assert.equal(report.status, "incomplete");
  assert.equal(report.summary.killed_count, 1);
  assert.equal(report.summary.expected_target_hit_count, 0);
  assert.ok(report.findings.some((f) => f.code === "incidental_kill"));
});

test("CLI enforces determinism across reordered runs, --strict exit 1, --output guard exit 3, and invalid input exit 2", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ej-reg-cli-"));
  try {
    const r1 = path.join(dir, "r1.json");
    const r2 = path.join(dir, "r2.json");
    const outFile = path.join(dir, "out.json");
    const runA = {
      variant_id: "stale-overwrite",
      status: "fail",
      failed_tests: ["latest-result-wins ignores slower earlier response"],
    };
    const runB = {
      variant_id: "double-submit",
      status: "pass",
      failed_tests: [],
    };
    fs.writeFileSync(r1, JSON.stringify({ schema_version: 1, baseline: { status: "pass" }, runs: [runA, runB] }));
    fs.writeFileSync(r2, JSON.stringify({ schema_version: 1, baseline: { status: "pass" }, runs: [runB, runA] }));

    const out1 = runNode(TOOL, ["compare-results", "--matrix", LAB_MATRIX, "--results", r1]);
    const out2 = runNode(TOOL, ["compare-results", "--matrix", LAB_MATRIX, "--results", r2]);
    assert.equal(out1.status, 0);
    assert.equal(out1.stdout, out2.stdout);

    const strictRun = runNode(TOOL, ["compare-results", "--matrix", LAB_MATRIX, "--results", r1, "--strict"]);
    assert.equal(strictRun.status, 1);

    const writeFirst = runNode(TOOL, ["validate", LAB_MATRIX, "--output", outFile]);
    assert.equal(writeFirst.status, 0);
    const writeBlocked = runNode(TOOL, ["validate", LAB_MATRIX, "--output", outFile]);
    assert.equal(writeBlocked.status, 3);
    const writeForced = runNode(TOOL, ["validate", LAB_MATRIX, "--output", outFile, "--force"]);
    assert.equal(writeForced.status, 0);

    const bad = runNode(TOOL, ["validate", path.join(dir, "missing.json")]);
    assert.equal(bad.status, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
