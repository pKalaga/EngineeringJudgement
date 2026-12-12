import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { lintMarkdownText } from "../tools/prose-lint.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOOL = path.join(ROOT, "tools", "prose-lint.mjs");
const SAMPLE = path.join(ROOT, "examples", "prose-lint", "draft-with-friction.md");
const GLOSSARY = path.join(ROOT, "examples", "prose-lint", "glossary.json");

function runTool(args) {
  return spawnSync(process.execPath, [TOOL, ...args], { cwd: ROOT, encoding: "utf8" });
}

test("linter flags objective prose friction while skipping frontmatter, code blocks, inline code, and blockquotes", () => {
  const res = runTool(["check", SAMPLE]);
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(res.stdout);

  assert.equal(report.advisory, true);
  assert.equal(report.status, "adverse");
  const rules = new Set(report.findings.map((f) => f.rule));
  assert.deepEqual(
    [...rules].sort(),
    [
      "ambiguous_and_or",
      "expletive_opening",
      "latin_abbreviation",
      "minimizer",
      "nominalization",
      "non_inclusive_term",
      "stacked_hedge",
      "stock_filler",
      "vague_link_text",
    ],
  );
  // Every finding must come from prose lines 8-10, never frontmatter (1-4), code fence (12-15), quote (17), or inline code (19).
  assert.ok(report.findings.every((f) => f.line >= 8 && f.line <= 10));

  const strict = runTool(["check", SAMPLE, "--strict"]);
  assert.equal(strict.status, 1);
});

test("clean prose passes strictly with zero findings and supports optional glossary checks", () => {
  const clean = [
    "# Retry policy",
    "",
    "The client stops after three failed attempts.",
    "See the [determinism contract](docs/DETERMINISM.md) for exit codes.",
    "",
  ].join("\n");
  assert.deepEqual(lintMarkdownText(clean, "clean.md"), []);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ej-prose-"));
  try {
    const file = path.join(dir, "note.md");
    fs.writeFileSync(file, "We will ship out the update on Monday.\n");
    const res = runTool(["check", file, "--glossary", GLOSSARY, "--strict"]);
    assert.equal(res.status, 1);
    const report = JSON.parse(res.stdout);
    assert.equal(report.findings.length, 1);
    assert.equal(report.findings[0].rule, "glossary_term");
    assert.match(report.findings[0].suggestion, /"deploy"/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
