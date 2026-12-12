import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { analyzePortfolio, analyzeSensitivity } from "../tools/tradeoffs.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOOL = path.join(ROOT, "tools", "tradeoffs.mjs");
const SAMPLE = path.join(ROOT, "examples", "tradeoffs", "roadmap-options.json");

function runTool(args) {
  return spawnSync(process.execPath, [TOOL, ...args], { cwd: ROOT, encoding: "utf8" });
}

test("sample portfolio separates priority rank from dependency-driven delivery sequence and preserves excluded work", () => {
  const res = runTool(["analyze", SAMPLE, "--strict"]);
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(res.stdout);

  assert.equal(report.status, "ok");
  assert.equal(report.capacity.selected_total, 10);
  assert.equal(report.capacity.remaining, 0);
  assert.equal(report.capacity.over_capacity, false);
  assert.deepEqual(report.priority_order, [
    "search-index-upgrade",
    "shared-query-contract",
    "idempotent-bulk-actions",
  ]);
  assert.deepEqual(report.delivery_sequence, [
    "shared-query-contract",
    "idempotent-bulk-actions",
    "search-index-upgrade",
  ]);
  assert.ok(report.sequence_divergences.some((d) => d.id === "shared-query-contract" && d.delivery_position === 1));
  assert.equal(report.displaced_options.length, 1);
  assert.equal(report.displaced_options[0].id, "visual-theme-refresh");
});

test("sensitivity recalculates rankings under user-supplied weight scenarios", () => {
  const res = runTool(["sensitivity", SAMPLE]);
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(res.stdout);
  assert.equal(report.rank_sensitive, true);
  assert.equal(report.scenarios[0].top_option_id, "search-index-upgrade");
  assert.equal(report.scenarios[1].top_option_id, "idempotent-bulk-actions");
});

test("cycles, over-capacity, and missing scores are surfaced honestly without filling zeros or inventing weights", () => {
  const adverse = analyzePortfolio({
    schema_version: 1,
    name: "cyclic-over-capacity",
    capacity_limit: 5,
    weights: { impact: 0.5, risk: 0.5 },
    options: [
      { id: "a", bucket: "committed", capacity: 4, depends_on: ["b"], scores: { impact: 5 } },
      { id: "b", bucket: "committed", capacity: 3, depends_on: ["a"], scores: { impact: 4, risk: 4 } },
    ],
  });
  assert.equal(adverse.status, "adverse");
  assert.equal(adverse.capacity.over_capacity, true);
  assert.deepEqual(adverse.all_cycles, [["a", "b"]]);
  assert.equal(adverse.options.find((o) => o.id === "a").weighted_score, null);
  assert.equal(adverse.missing_scores.length, 1);

  const qualitative = analyzePortfolio({
    schema_version: 1,
    name: "no-weights",
    options: [{ id: "only", bucket: "committed", capacity: 2 }],
  });
  assert.equal(qualitative.status, "ok");
  assert.equal(qualitative.scoring_mode, "qualitative_only");
  assert.throws(() => analyzeSensitivity({
    schema_version: 1,
    name: "no-weights",
    options: [{ id: "only", bucket: "committed" }],
  }), /requires user-supplied weights/);
});
