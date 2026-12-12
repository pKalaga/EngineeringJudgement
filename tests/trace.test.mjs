import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { analyzeTrace, compareTraceSummaries, mergeIntervals } from "../tools/trace.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOOL = path.join(ROOT, "tools", "trace.mjs");
const SCENARIO = path.join(ROOT, "examples", "trace", "scenario.json");
const BEFORE = path.join(ROOT, "examples", "trace", "filter-list-before.json");
const AFTER = path.join(ROOT, "examples", "trace", "filter-list-after.json");

function runTool(args) {
  return spawnSync(process.execPath, [TOOL, ...args], { cwd: ROOT, encoding: "utf8" });
}

test("analyze merges nested main-thread intervals without double-counting and computes self-time and long-task blocking", () => {
  const scenario = JSON.parse(fs.readFileSync(SCENARIO, "utf8"));
  const before = analyzeTrace(JSON.parse(fs.readFileSync(BEFORE, "utf8")), scenario);

  // EventDispatch [1005ms..1145ms] = 140ms (contains FilterRowsSync 120ms + Layout 15ms); Paint [1160..1170] = 10ms.
  // Merged busy time must be 140 + 10 = 150ms (NOT 140 + 120 + 15 + 10 = 285ms!).
  assert.equal(before.status, "adverse");
  assert.equal(before.metrics.interaction_duration_ms, 200);
  assert.equal(before.metrics.main_thread_busy_ms, 150);
  assert.equal(before.metrics.long_task_count, 1);
  assert.equal(before.metrics.max_task_ms, 140);
  assert.equal(before.metrics.total_blocking_time_ms, 90);
  assert.equal(before.metrics.network_overlap_ms, 60);
  assert.equal(before.network_present, true);

  const selfByName = Object.fromEntries(before.self_time_attribution.map((e) => [e.name, e.self_ms]));
  assert.deepEqual(selfByName, {
    EventDispatch: 5,
    FilterRowsSync: 120,
    Layout: 15,
    Paint: 10,
  });
});

test("missing network events report null rather than 0, and compare rejects mismatched scenarios/units", () => {
  const noNetTrace = {
    traceEvents: [
      { name: "Work", cat: "app", ph: "X", ts: 1000, dur: 20000, pid: 1, tid: 1 },
    ],
  };
  const summary = analyzeTrace(noNetTrace, { scenario: "only-main", units: "ms", long_task_ms: 50 });
  assert.equal(summary.status, "ok");
  assert.equal(summary.network_present, false);
  assert.equal(summary.metrics.network_overlap_ms, null);

  const other = analyzeTrace(noNetTrace, { scenario: "different", units: "ms", long_task_ms: 50 });
  assert.throws(() => compareTraceSummaries(summary, other), /mismatched scenarios/i);
});

test("CLI compare computes before/after deltas cleanly and rejects invalid traces with exit 2", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ej-tr-"));
  try {
    const bOut = path.join(dir, "before.json");
    const aOut = path.join(dir, "after.json");
    assert.equal(runTool(["analyze", BEFORE, "--scenario", SCENARIO, "--output", bOut]).status, 0);
    assert.equal(runTool(["analyze", AFTER, "--scenario", SCENARIO, "--output", aOut]).status, 0);

    const cmp = runTool(["compare", "--before", bOut, "--after", aOut, "--strict"]);
    assert.equal(cmp.status, 0, cmp.stderr);
    const report = JSON.parse(cmp.stdout);
    assert.equal(report.status, "ok");
    assert.equal(report.deltas.interaction_duration_ms.delta, -140);
    assert.equal(report.deltas.main_thread_busy_ms.delta, -120);
    assert.equal(report.deltas.total_blocking_time_ms.delta, -90);

    const badFile = path.join(dir, "unbalanced.json");
    fs.writeFileSync(badFile, JSON.stringify({ traceEvents: [{ name: "X", ph: "B", ts: 10, pid: 1, tid: 1 }] }));
    assert.equal(runTool(["validate", badFile]).status, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("mergeIntervals handles overlapping and adjacent spans accurately", () => {
  assert.deepEqual(mergeIntervals([[10, 20], [15, 30], [30, 35], [40, 50]]), [[10, 35], [40, 50]]);
});
