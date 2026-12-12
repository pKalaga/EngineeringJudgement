import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildIndex, exportCases } from "../tools/casebook.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOOL = path.join(ROOT, "tools", "casebook.mjs");
const CASES_DIR = path.join(ROOT, "examples", "casebook", "cases");

function runTool(args) {
  return spawnSync(process.execPath, [TOOL, ...args], { cwd: ROOT, encoding: "utf8" });
}

test("index validates all 4 cases and tracks companion exercises accurately", () => {
  const idx = buildIndex(CASES_DIR);
  assert.equal(idx.status, "ok");
  assert.equal(idx.case_count, 4);
  assert.deepEqual(
    idx.cases.map((c) => [c.id, c.has_companion_exercise]),
    [
      ["001-stale-async-response", true],
      ["002-mock-heavy-regression-test", true],
      ["003-client-gate-vs-server-auth", false],
      ["004-rank-vs-dependency-sequence", false],
    ],
  );
});

test("learner export strictly strips worked_explanation, counterexample, scope_limits, and rubric", () => {
  const learner = exportCases(CASES_DIR, { mode: "learner" });
  const review = exportCases(CASES_DIR, { mode: "review" });

  assert.equal(learner.spoilers_stripped, true);
  assert.equal(review.spoilers_stripped, false);

  const learnerSerialized = JSON.stringify(learner);
  for (const field of ["worked_explanation", "counterexample", "scope_limits", "rubric"]) {
    assert.equal(learnerSerialized.includes(`"${field}"`), false, `Learner packet leaked field ${field}`);
  }
  for (const c of review.cases) {
    assert.ok(c.worked_explanation.length > 20);
    assert.equal(learnerSerialized.includes(c.worked_explanation), false, `Learner packet leaked explanation of ${c.id}`);
    assert.equal(learnerSerialized.includes(c.rubric[0]), false, `Learner packet leaked rubric of ${c.id}`);
  }

  const cliLearner = runTool(["export", CASES_DIR, "--mode", "learner", "--case", "001-stale-async-response", "--format", "markdown"]);
  assert.equal(cliLearner.status, 0, cliLearner.stderr);
  assert.doesNotMatch(cliLearner.stdout, /Worked explanation|Review rubric|Counterexample/);
  assert.match(cliLearner.stdout, /001-stale-async-response/);

  const badCase = runTool(["export", CASES_DIR, "--mode", "learner", "--case", "unknown"]);
  assert.equal(badCase.status, 2);
});
