import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildTimeline, compareHypotheses, parseEventsText } from "../tools/timeline.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOOL = path.join(ROOT, "tools", "timeline.mjs");
const SAMPLE_EVENTS = path.join(ROOT, "examples", "timeline", "stale-response.jsonl");
const SAMPLE_HYPOTHESES = path.join(ROOT, "examples", "timeline", "hypotheses.json");

function runTool(args) {
  return spawnSync(process.execPath, [TOOL, ...args], { cwd: ROOT, encoding: "utf8" });
}

test("timeline detects reversed async responses, unclosed lifecycles, and multi-clock uncertainty", () => {
  const raw = parseEventsText(fs.readFileSync(SAMPLE_EVENTS, "utf8"));
  const report = buildTimeline(raw);

  assert.equal(report.status, "adverse");
  assert.equal(report.clock_uncertainty, true);
  assert.deepEqual(report.clocks, ["client", "server"]);
  assert.equal(report.event_count, 9);

  const anomalyKeys = report.anomalies.map((a) => `${a.type}:${a.clock}`);
  assert.deepEqual(anomalyKeys, [
    "reversed_async_response:client",
    "reversed_async_response:server",
    "unclosed_lifecycle:client",
  ]);
  assert.equal(report.timelines_by_clock.client[0].event, "subscription_opened");
});

test("compare separates plausible vs contradicted vs incomparable-clock hypotheses without auto-confirming", () => {
  const res = runTool(["compare", SAMPLE_EVENTS, "--hypotheses", SAMPLE_HYPOTHESES]);
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(res.stdout);

  const byId = Object.fromEntries(report.hypotheses.map((h) => [h.id, h]));
  assert.equal(byId["stale-response-overwrite"].assessment, "plausible");
  assert.equal(byId["backend-500-failure"].assessment, "contradicted");
  assert.equal(byId["cross-clock-skew-claim"].assessment, "unresolved");
  assert.equal(
    byId["cross-clock-skew-claim"].predictions[0].outcome,
    "incomparable_clocks",
  );
  assert.deepEqual(report.remaining_hypothesis_ids, [
    "cross-clock-skew-claim",
    "stale-response-overwrite",
  ]);
  assert.equal(report.attempt_budget.attempt_limit_reached, false);
  assert.ok(report.caveats.some((c) => c.includes("never automatically proven")));
});

test("attempt limit reached surfaces explicit stop caveat without claiming architectural failure", () => {
  const events = [
    { ts: 100, clock: "app", event: "fail" },
  ];
  const hyp = {
    schema_version: 1,
    attempt_limit: 2,
    attempts_used: 2,
    hypotheses: [
      { id: "h1", predictions: [{ id: "p1", type: "event_present", event: "fail" }] },
    ],
  };
  const report = compareHypotheses(events, hyp);
  assert.equal(report.attempt_budget.attempt_limit_reached, true);
  assert.equal(report.status, "adverse");
  assert.ok(report.caveats.some((c) => c.includes("attempt limit reached (2/2)")));
});

test("field mapping, shuffled input determinism, markdown rendering, and invalid input exit 2", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ej-tl-"));
  try {
    const mapFile = path.join(dir, "map.json");
    const ev1 = path.join(dir, "ev1.json");
    const ev2 = path.join(dir, "ev2.json");
    fs.writeFileSync(mapFile, JSON.stringify({ ts: "time", event: "kind", clock: "node" }));
    const a = { time: 10, kind: "a", node: "n1" };
    const b = { time: 20, kind: "b", node: "n1" };
    fs.writeFileSync(ev1, JSON.stringify([a, b]));
    fs.writeFileSync(ev2, JSON.stringify([b, a]));

    const r1 = runTool(["timeline", ev1, "--map", mapFile]);
    const r2 = runTool(["timeline", ev2, "--map", mapFile]);
    assert.equal(r1.status, 0, r1.stderr);
    // Input indexes differ when input order changes; compare timeline structure without input_index.
    const p1 = JSON.parse(r1.stdout);
    const p2 = JSON.parse(r2.stdout);
    assert.deepEqual(
      p1.timelines_by_clock.n1.map((e) => [e.ts_ms, e.event]),
      p2.timelines_by_clock.n1.map((e) => [e.ts_ms, e.event]),
    );

    const md = runTool(["compare", SAMPLE_EVENTS, "--hypotheses", SAMPLE_HYPOTHESES, "--format", "markdown"]);
    assert.equal(md.status, 0, md.stderr);
    assert.match(md.stdout, /# Failure timeline report/);
    assert.match(md.stdout, /reversed_async_response/);

    const bad = runTool(["validate", path.join(dir, "bad.jsonl")]);
    assert.equal(bad.status, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
