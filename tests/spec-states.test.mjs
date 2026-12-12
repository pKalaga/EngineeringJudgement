import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { analyzeSpec, diffSpecs } from "../tools/spec-states.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOOL = path.join(ROOT, "tools", "spec-states.mjs");
const SAMPLE = path.join(ROOT, "examples", "spec-states", "filtered-list-bulk-archive.json");

function runTool(args) {
  return spawnSync(process.execPath, [TOOL, ...args], { cwd: ROOT, encoding: "utf8" });
}

test("sample specification passes strict validation, honors explicit not_applicable, and renders Mermaid", () => {
  const res = runTool(["validate", SAMPLE, "--strict"]);
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(res.stdout);
  assert.equal(report.status, "ok");
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.review_flags, []);
  assert.equal(
    report.category_coverage.find((c) => c.category === "post_success_navigation_failed").status,
    "not_applicable",
  );

  const md = runTool(["render", SAMPLE]);
  assert.equal(md.status, 0, md.stderr);
  assert.match(md.stdout, /```mermaid\nstateDiagram-v2/);
  assert.match(md.stdout, /confirming --> archiving: confirm_archive/);
});

test("checker catches dangling refs, unreachable states, unhandled failure exits, required/excluded conflicts, and mutation review flags", () => {
  const broken = {
    schema_version: 1,
    name: "broken-flow",
    initial_state: "idle",
    states: [
      { id: "idle", category: "ready", outcome: "Idle view" },
      { id: "orphan", category: "loading", outcome: "Never reached" },
      { id: "failed", category: "action_failed", failure: true, outcome: "Stuck failure" },
    ],
    transitions: [
      { id: "t1", from: "idle", to: "failed", event: "mutate", mutation: true },
      { id: "t2", from: "idle", to: "ghost", event: "bad_edge" },
    ],
    excluded_states: ["idle"],
    not_applicable: [{ category: "loading", reason: "Conflicting declaration" }],
  };

  const report = analyzeSpec(broken);
  assert.equal(report.status, "adverse");
  const codes = new Set(report.findings.map((f) => f.code));
  assert.ok(codes.has("dangling_transition_to"));
  assert.ok(codes.has("unreachable_state"));
  assert.ok(codes.has("unhandled_failure_state"));
  assert.ok(codes.has("required_excluded_conflict"));
  assert.ok(codes.has("missing_lifecycle_category"));
  assert.equal(report.review_flags.length, 1);
  assert.equal(report.review_flags[0].code, "mutation_without_idempotency_rule");
});

test("diff detects added/removed states and transitions", () => {
  const base = JSON.parse(fs.readFileSync(SAMPLE, "utf8"));
  const next = structuredClone(base);
  next.states.push({ id: "retrying", category: "retry", outcome: "Retry in flight" });
  next.transitions.push({ id: "t19", from: "action_failed", to: "retrying", event: "retry_click" });
  next.transitions.push({ id: "t20", from: "retrying", to: "ready", event: "retry_ok" });

  const diff = diffSpecs(base, next);
  assert.deepEqual(diff.added_states, ["retrying"]);
  assert.deepEqual(diff.added_transitions, ["t19", "t20"]);
  assert.deepEqual(diff.removed_states, []);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ej-spec-"));
  try {
    const nextFile = path.join(dir, "next.json");
    fs.writeFileSync(nextFile, JSON.stringify(next));
    const cli = runTool(["diff", "--before", SAMPLE, "--after", nextFile]);
    assert.equal(cli.status, 0, cli.stderr);
    assert.deepEqual(JSON.parse(cli.stdout).added_states, ["retrying"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
