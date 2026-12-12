#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import {
  CliError,
  EXIT,
  compareStrings,
  parseCliArgs,
  readJsonFile,
  renderOutput,
  round,
  runCli,
} from "./lib/cli.mjs";

const USAGE = `Usage:
  node tools/trace.mjs validate <trace.json> [--scenario <scenario.json>] [--format json|markdown] [--output <file>] [--force] [--strict]
  node tools/trace.mjs analyze <trace.json> [--scenario <scenario.json>] [--format json|markdown] [--output <file>] [--force] [--strict]
  node tools/trace.mjs compare --before <summaryA.json> --after <summaryB.json> [--format json|markdown] [--output <file>] [--force] [--strict]

Deterministic Chromium Trace Event JSON subset analyzer (X and paired B/E events,
microsecond timestamps). Computes merged main-thread busy time without nested
double-counting, exclusive self-time attribution, long-task blocking, and network overlap.

Exit codes:
  0  Completed cleanly (check JSON status: ok | incomplete | adverse)
  1  Long-task stall or regression finding under --strict
  2  Unsupported trace format, unbalanced B/E events, mismatched units/scenarios, or CLI error
  3  Refused to overwrite existing --output file without --force
`;

export function mergeIntervals(intervals) {
  const valid = intervals
    .filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e) && e > s)
    .sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  if (valid.length === 0) return [];
  const merged = [valid[0].slice()];
  for (let i = 1; i < valid.length; i++) {
    const [s, e] = valid[i];
    const last = merged[merged.length - 1];
    if (s <= last[1]) {
      if (e > last[1]) last[1] = e;
    } else {
      merged.push([s, e]);
    }
  }
  return merged;
}

function sumIntervals(intervals) {
  return intervals.reduce((acc, [s, e]) => acc + (e - s), 0);
}

function clipInterval(start, end, winStart, winEnd) {
  const s = Math.max(start, winStart);
  const e = Math.min(end, winEnd);
  return e > s ? [s, e] : null;
}

function isNetworkEvent(ev) {
  const cat = String(ev.cat || "").toLowerCase();
  const name = String(ev.name || "");
  return (
    cat.includes("network") ||
    cat.includes("netlog") ||
    name.startsWith("Resource") ||
    name.startsWith("Network")
  );
}

function parseRawTrace(traceDoc) {
  let rawEvents;
  if (Array.isArray(traceDoc)) {
    rawEvents = traceDoc;
  } else if (traceDoc && typeof traceDoc === "object" && Array.isArray(traceDoc.traceEvents)) {
    rawEvents = traceDoc.traceEvents;
  } else {
    throw new CliError("Unsupported trace format: expected Chromium trace JSON array or { traceEvents: [...] }");
  }
  if (rawEvents.length === 0) {
    throw new CliError("Trace contains no events");
  }

  const spans = [];
  const instants = [];
  const threadNames = new Map();
  const openStacks = new Map();
  let ignoredCount = 0;

  // Preserve original index for stable ordering of B/E events with equal timestamps.
  const indexed = rawEvents.map((ev, idx) => {
    if (!ev || typeof ev !== "object" || Array.isArray(ev)) {
      throw new CliError(`Trace event #${idx + 1} must be an object`);
    }
    if (typeof ev.ph !== "string" || !ev.ph) {
      throw new CliError(`Trace event #${idx + 1} is missing phase field "ph"`);
    }
    if (ev.ph !== "M" && (typeof ev.ts !== "number" || !Number.isFinite(ev.ts) || ev.ts < 0)) {
      throw new CliError(`Trace event #${idx + 1} has invalid microsecond timestamp "ts"`);
    }
    return { ev, idx };
  });

  indexed.sort((a, b) => {
    const aTs = typeof a.ev.ts === "number" ? a.ev.ts : -1;
    const bTs = typeof b.ev.ts === "number" ? b.ev.ts : -1;
    if (aTs !== bTs) return aTs - bTs;
    return a.idx - b.idx;
  });

  for (const { ev, idx } of indexed) {
    const ph = ev.ph;
    if (ph === "M") {
      if (ev.name === "thread_name" && ev.args && typeof ev.args.name === "string") {
        threadNames.set(`${ev.pid ?? 0}:${ev.tid ?? 0}`, ev.args.name);
      }
      continue;
    }
    if (ph === "X") {
      if (typeof ev.dur !== "number" || !Number.isFinite(ev.dur) || ev.dur < 0) {
        throw new CliError(`Complete event #${idx + 1} ("${String(ev.name)}") has invalid "dur"`);
      }
      if (typeof ev.name !== "string" || !ev.name.trim()) {
        throw new CliError(`Complete event #${idx + 1} is missing string "name"`);
      }
      spans.push({
        cat: String(ev.cat || ""),
        end: ev.ts + ev.dur,
        name: ev.name,
        pid: ev.pid ?? 0,
        start: ev.ts,
        tid: ev.tid ?? 0,
      });
      continue;
    }
    if (ph === "B") {
      if (typeof ev.name !== "string" || !ev.name.trim()) {
        throw new CliError(`Begin event #${idx + 1} is missing string "name"`);
      }
      const key = `${ev.pid ?? 0}:${ev.tid ?? 0}`;
      if (!openStacks.has(key)) openStacks.set(key, []);
      openStacks.get(key).push({
        cat: String(ev.cat || ""),
        name: ev.name,
        pid: ev.pid ?? 0,
        start: ev.ts,
        tid: ev.tid ?? 0,
      });
      continue;
    }
    if (ph === "E") {
      const key = `${ev.pid ?? 0}:${ev.tid ?? 0}`;
      const stack = openStacks.get(key);
      if (!stack || stack.length === 0) {
        throw new CliError(`Unmatched End ("E") event for thread ${key} at ts=${ev.ts}`);
      }
      const opened = stack.pop();
      if (ev.name && ev.name !== opened.name) {
        throw new CliError(`Mismatched End ("E") event "${ev.name}" closing "${opened.name}" on thread ${key}`);
      }
      if (ev.ts < opened.start) {
        throw new CliError(`End ("E") timestamp precedes Begin ("B") for "${opened.name}"`);
      }
      spans.push({
        cat: opened.cat,
        end: ev.ts,
        name: opened.name,
        pid: opened.pid,
        start: opened.start,
        tid: opened.tid,
      });
      continue;
    }
    if (ph === "I" || ph === "i" || ph === "R") {
      if (typeof ev.name === "string" && ev.name.trim()) {
        instants.push({
          cat: String(ev.cat || ""),
          name: ev.name,
          pid: ev.pid ?? 0,
          tid: ev.tid ?? 0,
          ts: ev.ts,
        });
      }
      continue;
    }
    ignoredCount += 1;
  }

  for (const [key, stack] of openStacks.entries()) {
    if (stack.length > 0) {
      throw new CliError(`Unclosed Begin ("B") event "${stack[stack.length - 1].name}" on thread ${key}`);
    }
  }

  return { ignoredCount, instants, spans, threadNames };
}

function normalizeScenario(scenarioDoc) {
  if (!scenarioDoc) {
    return {
      build: null,
      end_marker: null,
      long_task_ms: 50,
      main_thread_tid: null,
      scenario: "default",
      start_marker: null,
      units: "ms",
    };
  }
  if (typeof scenarioDoc !== "object" || Array.isArray(scenarioDoc)) {
    throw new CliError("Scenario envelope must be a JSON object");
  }
  const units = scenarioDoc.units || "ms";
  if (units !== "ms") {
    throw new CliError(`Unsupported scenario units "${String(units)}"; only "ms" output is supported`);
  }
  const longTaskMs = scenarioDoc.long_task_ms ?? 50;
  if (typeof longTaskMs !== "number" || !Number.isFinite(longTaskMs) || longTaskMs <= 0) {
    throw new CliError("Scenario long_task_ms must be a positive finite number");
  }
  if (
    (scenarioDoc.start_marker && !scenarioDoc.end_marker) ||
    (!scenarioDoc.start_marker && scenarioDoc.end_marker)
  ) {
    throw new CliError("Scenario must specify both start_marker and end_marker, or neither");
  }
  return {
    build: typeof scenarioDoc.build === "string" ? scenarioDoc.build : null,
    end_marker: typeof scenarioDoc.end_marker === "string" ? scenarioDoc.end_marker : null,
    long_task_ms: longTaskMs,
    main_thread_tid: scenarioDoc.main_thread_tid ?? null,
    scenario: typeof scenarioDoc.scenario === "string" && scenarioDoc.scenario.trim()
      ? scenarioDoc.scenario.trim()
      : "default",
    start_marker: typeof scenarioDoc.start_marker === "string" ? scenarioDoc.start_marker : null,
    units,
  };
}

function computeExclusiveAttribution(clippedSpans) {
  // Sort outer spans before inner spans; compute each span's exclusive duration
  // by subtracting the merged union of spans nested strictly inside it.
  const ordered = [...clippedSpans].sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    if (a.end !== b.end) return b.end - a.end;
    return compareStrings(a.name, b.name);
  });

  const totals = new Map();
  for (let i = 0; i < ordered.length; i++) {
    const parent = ordered[i];
    const children = [];
    for (let j = i + 1; j < ordered.length; j++) {
      const candidate = ordered[j];
      if (candidate.start >= parent.end) break;
      if (candidate.end <= parent.end) {
        children.push([candidate.start, candidate.end]);
      }
    }
    const coveredByChildren = sumIntervals(mergeIntervals(children));
    const selfUs = Math.max(0, (parent.end - parent.start) - coveredByChildren);
    const key = `${parent.name}\u0000${parent.cat}`;
    if (!totals.has(key)) {
      totals.set(key, { cat: parent.cat, count: 0, name: parent.name, self_us: 0 });
    }
    const entry = totals.get(key);
    entry.count += 1;
    entry.self_us += selfUs;
  }

  return [...totals.values()]
    .map((item) => ({
      cat: item.cat,
      count: item.count,
      name: item.name,
      self_ms: round(item.self_us / 1000, 3),
    }))
    .sort((a, b) =>
      (b.self_ms !== a.self_ms ? b.self_ms - a.self_ms : compareStrings(a.name, b.name)),
    );
}

export function analyzeTrace(traceDoc, scenarioDoc = null) {
  const scenario = normalizeScenario(scenarioDoc);
  const { ignoredCount, instants, spans, threadNames } = parseRawTrace(traceDoc);

  let mainTid = scenario.main_thread_tid;
  let threadSelection = "scenario_explicit";
  if (mainTid === null) {
    for (const [key, name] of [...threadNames.entries()].sort((a, b) => compareStrings(a[0], b[0]))) {
      if (name === "CrRendererMain" || name.toLowerCase() === "main") {
        mainTid = Number(key.split(":")[1]);
        threadSelection = "metadata_thread_name";
        break;
      }
    }
  }
  if (mainTid === null) {
    const nonNet = spans.filter((s) => !isNetworkEvent(s));
    const tids = [...new Set(nonNet.map((s) => s.tid))].sort((a, b) => a - b);
    if (tids.length === 0) {
      throw new CliError("Trace contains no non-network duration spans to select a main thread");
    }
    mainTid = tids[0];
    threadSelection = "lowest_tid_fallback";
  }

  let winStart;
  let winEnd;
  let windowSource;
  if (scenario.start_marker && scenario.end_marker) {
    const startMark = instants.find((i) => i.name === scenario.start_marker);
    const endMark = instants.find((i) => i.name === scenario.end_marker);
    if (!startMark || !endMark) {
      throw new CliError(
        `Missing required scenario marker(s): start="${scenario.start_marker}" (${Boolean(startMark)}), end="${scenario.end_marker}" (${Boolean(endMark)})`,
      );
    }
    if (endMark.ts < startMark.ts) {
      throw new CliError("Scenario end_marker timestamp precedes start_marker timestamp");
    }
    winStart = startMark.ts;
    winEnd = endMark.ts;
    windowSource = "scenario_markers";
  } else {
    const allStarts = spans.map((s) => s.start);
    const allEnds = spans.map((s) => s.end);
    if (allStarts.length === 0) {
      throw new CliError("Trace contains no duration spans to determine window");
    }
    winStart = Math.min(...allStarts);
    winEnd = Math.max(...allEnds);
    windowSource = "full_trace";
  }

  const mainSpans = [];
  const networkRawIntervals = [];
  let totalNetworkEventsInTrace = 0;

  for (const span of spans) {
    if (isNetworkEvent(span)) {
      totalNetworkEventsInTrace += 1;
      const clipped = clipInterval(span.start, span.end, winStart, winEnd);
      if (clipped) networkRawIntervals.push(clipped);
      continue;
    }
    if (span.tid !== mainTid) continue;
    const clipped = clipInterval(span.start, span.end, winStart, winEnd);
    if (clipped) {
      mainSpans.push({
        cat: span.cat,
        end: clipped[1],
        name: span.name,
        start: clipped[0],
      });
    }
  }

  const mergedMain = mergeIntervals(mainSpans.map((s) => [s.start, s.end]));
  const mainBusyUs = sumIntervals(mergedMain);
  const durationUs = winEnd - winStart;
  const longTaskThresholdUs = scenario.long_task_ms * 1000;

  const longTasks = mergedMain
    .filter(([s, e]) => e - s >= longTaskThresholdUs)
    .map(([s, e]) => ({
      blocking_ms: round((e - s - longTaskThresholdUs) / 1000, 3),
      duration_ms: round((e - s) / 1000, 3),
      offset_start_ms: round((s - winStart) / 1000, 3),
    }));

  const maxTaskUs = mergedMain.length > 0
    ? Math.max(...mergedMain.map(([s, e]) => e - s))
    : 0;
  const totalBlockingUs = mergedMain.reduce(
    (acc, [s, e]) => acc + Math.max(0, (e - s) - longTaskThresholdUs),
    0,
  );

  const networkPresent = totalNetworkEventsInTrace > 0;
  const networkOverlapMs = networkPresent
    ? round(sumIntervals(mergeIntervals(networkRawIntervals)) / 1000, 3)
    : null;

  const selfAttribution = computeExclusiveAttribution(mainSpans);
  const caveats = [];
  if (networkPresent) {
    caveats.push("Network overlap measures concurrent wall-clock intervals only, not demonstrated causality.");
  } else {
    caveats.push("No network events were present in this trace; network_overlap_ms is null rather than 0.");
  }
  if (ignoredCount > 0) {
    caveats.push(`Ignored ${ignoredCount} trace event(s) with unsupported phases outside X/B/E/I/R/M.`);
  }

  const status = longTasks.length > 0 ? "adverse" : "ok";

  return {
    build: scenario.build,
    caveats,
    long_task_threshold_ms: scenario.long_task_ms,
    long_tasks: longTasks,
    main_thread_tid: mainTid,
    metrics: {
      interaction_duration_ms: round(durationUs / 1000, 3),
      long_task_count: longTasks.length,
      main_thread_busy_ms: round(mainBusyUs / 1000, 3),
      max_task_ms: round(maxTaskUs / 1000, 3),
      network_overlap_ms: networkOverlapMs,
      total_blocking_time_ms: round(totalBlockingUs / 1000, 3),
    },
    network_present: networkPresent,
    scenario: scenario.scenario,
    schema_version: 1,
    self_time_attribution: selfAttribution,
    span_count_in_window: mainSpans.length,
    status,
    thread_selection: threadSelection,
    tool: "trace",
    units: scenario.units,
    window_source: windowSource,
  };
}

function metricDelta(beforeVal, afterVal) {
  if (beforeVal === null || afterVal === null || beforeVal === undefined || afterVal === undefined) {
    return { after: afterVal ?? null, before: beforeVal ?? null, delta: null, pct_change: null };
  }
  const delta = round(afterVal - beforeVal, 3);
  const pct = beforeVal > 0 ? round(((afterVal - beforeVal) / beforeVal) * 100, 2) : null;
  return { after: afterVal, before: beforeVal, delta, pct_change: pct };
}

export function compareTraceSummaries(before, after) {
  if (!before || before.tool !== "trace" || !before.metrics) {
    throw new CliError("Before input is not a valid trace summary JSON produced by tools/trace.mjs analyze");
  }
  if (!after || after.tool !== "trace" || !after.metrics) {
    throw new CliError("After input is not a valid trace summary JSON produced by tools/trace.mjs analyze");
  }
  if (before.scenario !== after.scenario) {
    throw new CliError(`Cannot compare mismatched scenarios: "${before.scenario}" vs "${after.scenario}"`);
  }
  if (before.units !== after.units) {
    throw new CliError(`Cannot compare mismatched units: "${before.units}" vs "${after.units}"`);
  }
  if (before.long_task_threshold_ms !== after.long_task_threshold_ms) {
    throw new CliError(
      `Cannot compare mismatched long_task_threshold_ms: ${before.long_task_threshold_ms} vs ${after.long_task_threshold_ms}`,
    );
  }

  const deltas = {
    interaction_duration_ms: metricDelta(
      before.metrics.interaction_duration_ms,
      after.metrics.interaction_duration_ms,
    ),
    long_task_count: metricDelta(before.metrics.long_task_count, after.metrics.long_task_count),
    main_thread_busy_ms: metricDelta(
      before.metrics.main_thread_busy_ms,
      after.metrics.main_thread_busy_ms,
    ),
    max_task_ms: metricDelta(before.metrics.max_task_ms, after.metrics.max_task_ms),
    network_overlap_ms: metricDelta(
      before.metrics.network_overlap_ms,
      after.metrics.network_overlap_ms,
    ),
    total_blocking_time_ms: metricDelta(
      before.metrics.total_blocking_time_ms,
      after.metrics.total_blocking_time_ms,
    ),
  };

  const regressed =
    deltas.main_thread_busy_ms.delta > 0 ||
    deltas.total_blocking_time_ms.delta > 0 ||
    deltas.interaction_duration_ms.delta > 0;

  return {
    after_build: after.build,
    before_build: before.build,
    deltas,
    long_task_threshold_ms: before.long_task_threshold_ms,
    scenario: before.scenario,
    schema_version: 1,
    status: regressed ? "adverse" : "ok",
    tool: "trace",
    units: before.units,
  };
}

function renderMarkdown(report) {
  const lines = ["# Interaction trace diagnostics", ""];
  lines.push(`- Scenario: \`${report.scenario}\` (${report.units})`);
  lines.push(`- Status: \`${report.status}\``);
  if (report.metrics) {
    const m = report.metrics;
    lines.push(`- Interaction duration: ${m.interaction_duration_ms} ms (\`${report.window_source}\`)`);
    lines.push(`- Main-thread busy (merged): ${m.main_thread_busy_ms} ms (tid ${report.main_thread_tid})`);
    lines.push(`- Long tasks (>= ${report.long_task_threshold_ms} ms): ${m.long_task_count} (max ${m.max_task_ms} ms, blocking ${m.total_blocking_time_ms} ms)`);
    lines.push(`- Network overlap: ${m.network_overlap_ms === null ? "not present in trace" : `${m.network_overlap_ms} ms`}`);
    if (report.self_time_attribution.length > 0) {
      lines.push("", "## Main-thread self-time attribution", "");
      lines.push("| Event | Category | Count | Self time (ms) |");
      lines.push("|---|---|---|---|");
      for (const s of report.self_time_attribution) {
        lines.push(`| \`${s.name}\` | \`${s.cat}\` | ${s.count} | ${s.self_ms} |`);
      }
    }
    if (report.caveats.length > 0) {
      lines.push("", "## Caveats", "");
      for (const c of report.caveats) {
        lines.push(`- ${c}`);
      }
    }
  } else if (report.deltas) {
    lines.push("", "## Before vs after comparison", "");
    lines.push("| Metric | Before | After | Delta | % Change |");
    lines.push("|---|---|---|---|---|");
    for (const key of Object.keys(report.deltas).sort(compareStrings)) {
      const d = report.deltas[key];
      lines.push(
        `| \`${key}\` | ${d.before ?? "n/a"} | ${d.after ?? "n/a"} | ${d.delta ?? "n/a"} | ${d.pct_change === null ? "n/a" : `${d.pct_change}%`} |`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

function main() {
  const { flags, positionals } = parseCliArgs(process.argv.slice(2), {
    valueFlags: ["after", "before", "scenario"],
  });
  if (flags.help || positionals.length === 0) {
    process.stdout.write(USAGE);
    return flags.help ? EXIT.OK : EXIT.INVALID;
  }

  const command = positionals[0];
  if (command === "validate" || command === "analyze") {
    const tracePath = positionals[1];
    if (!tracePath) {
      throw new CliError(`${command} requires a trace JSON file path`);
    }
    const traceDoc = readJsonFile(tracePath, "trace JSON");
    const scenarioDoc = flags.scenario ? readJsonFile(flags.scenario, "scenario JSON") : null;
    const report = analyzeTrace(traceDoc, scenarioDoc);
    renderOutput(report, renderMarkdown, flags);
    return flags.strict && report.status !== "ok" ? EXIT.FINDING : EXIT.OK;
  }

  if (command === "compare") {
    if (!flags.before || !flags.after) {
      throw new CliError("compare requires --before <summaryA.json> and --after <summaryB.json>");
    }
    const report = compareTraceSummaries(
      readJsonFile(flags.before, "before summary JSON"),
      readJsonFile(flags.after, "after summary JSON"),
    );
    renderOutput(report, renderMarkdown, flags);
    return flags.strict && report.status !== "ok" ? EXIT.FINDING : EXIT.OK;
  }

  throw new CliError(`Unknown subcommand: "${command}"`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(main, USAGE);
}
