import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { analyzeExperiment } from "../tools/experiment.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOOL = path.join(ROOT, "tools", "experiment.mjs");
const SAMPLE = path.join(ROOT, "examples", "experiment", "faster-search-higher-errors.json");

function runTool(args) {
  return spawnSync(process.execPath, [TOOL, ...args], { cwd: ROOT, encoding: "utf8" });
}

test("breached guardrail cannot hide behind a favorable primary metric and leaves confidence unassessed when omitted", () => {
  const res = runTool(["analyze", SAMPLE]);
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(res.stdout);

  assert.equal(report.status, "adverse");
  assert.equal(report.guardrails_passed, false);
  assert.deepEqual(report.breached_guardrails, ["query_error_rate"]);

  const byId = Object.fromEntries(report.metrics.map((m) => [m.id, m]));
  assert.equal(byId.p50_filter_latency_ms.outcome, "met_threshold");
  assert.equal(byId.p50_filter_latency_ms.delta, -85);
  assert.equal(byId.p50_filter_latency_ms.statistical_confidence, "unassessed");
  assert.equal(byId.query_error_rate.outcome, "breached");
  assert.equal(byId.query_error_rate.delta, 0.017);

  const strict = runTool(["analyze", SAMPLE, "--strict"]);
  assert.equal(strict.status, 1);
});

test("observational mode disallows causal uplift claims and missing guardrail data reports incomplete", () => {
  const obs = analyzeExperiment({
    schema_version: 1,
    name: "observational-check",
    mode: "observational",
    assignment_unit: "user",
    variants: {
      control: { population: "all-users" },
      treatment: { population: "all-users" },
    },
    metrics: [
      {
        id: "completion",
        role: "primary",
        kind: "rate",
        direction: "higher_is_better",
        control: { numerator: 70, denominator: 100 },
        treatment: { numerator: 80, denominator: 100 },
        min_practical_delta: 0.05,
      },
      {
        id: "crash_rate",
        role: "guardrail",
        kind: "rate",
        direction: "lower_is_better",
        control: { missing: true },
        treatment: { numerator: 1, denominator: 100 },
        max_regression_delta: 0.01,
      },
    ],
  });
  assert.equal(obs.causal_claim_allowed, false);
  assert.equal(obs.status, "incomplete");
  assert.equal(obs.guardrails_passed, false);
  assert.deepEqual(obs.incomplete_guardrails, ["crash_rate"]);
  assert.ok(obs.caveats.some((c) => c.includes("Observational mode")));
});

test("rejects impossible denominators, incompatible populations, and mixed metric units", () => {
  const base = JSON.parse(fs.readFileSync(SAMPLE, "utf8"));

  const badDenom = structuredClone(base);
  badDenom.metrics[1].treatment = { numerator: 6000, denominator: 5000 };
  assert.throws(() => analyzeExperiment(badDenom), /impossible numerator/i);

  const badPop = structuredClone(base);
  badPop.variants.treatment.population = "beta-users";
  assert.throws(() => analyzeExperiment(badPop), /Incompatible populations/i);

  const badUnit = structuredClone(base);
  badUnit.metrics[0].control.unit = "ms";
  badUnit.metrics[0].treatment.unit = "s";
  assert.throws(() => analyzeExperiment(badUnit), /Mixed metric units/i);
});
