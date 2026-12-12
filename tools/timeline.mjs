#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import {
  CliError,
  EXIT,
  compareStrings,
  parseCliArgs,
  readJsonFile,
  readTextFile,
  renderOutput,
  runCli,
} from "./lib/cli.mjs";

const COMPLETE_PHASES = new Set(["applied", "complete", "response"]);
const OPEN_PHASES = new Set(["acquire", "open", "start", "subscribe"]);
const START_PHASES = new Set(["acquire", "open", "request", "start", "subscribe"]);
const CLOSE_PHASES = new Set(["close", "dispose", "end", "release", "unsubscribe"]);

const USAGE = `Usage:
  node tools/timeline.mjs validate <events.jsonl|json> [--map <map.json>] [--format json|markdown] [--output <file>] [--force] [--strict]
  node tools/timeline.mjs timeline <events.jsonl|json> [--map <map.json>] [--format json|markdown] [--output <file>] [--force] [--strict]
  node tools/timeline.mjs compare <events.jsonl|json> --hypotheses <hypotheses.json> [--map <map.json>] [--format json|markdown] [--output <file>] [--force] [--strict]

Deterministic failure-timeline reconstruction and hypothesis comparison.
Preserves per-clock domains and never infers cross-clock causality or root causes.

Exit codes:
  0  Completed cleanly (check JSON status: ok | incomplete | adverse)
  1  Anomalies, contradicted/unresolved hypotheses, or clock caveats under --strict
  2  Invalid input, malformed JSON/JSONL, or CLI usage error
  3  Refused to overwrite existing --output file without --force
`;

export function parseEventsText(text, label = "events") {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new CliError(`Empty ${label} input`);
  }
  if (trimmed.startsWith("[")) {
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      throw new CliError(`Invalid JSON array in ${label}: ${error.message}`);
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new CliError(`${label} JSON array must be non-empty`);
    }
    return parsed;
  }

  const lines = trimmed.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const rows = [];
  for (let i = 0; i < lines.length; i++) {
    try {
      const obj = JSON.parse(lines[i]);
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
        throw new Error("Expected JSON object per line");
      }
      rows.push(obj);
    } catch (error) {
      throw new CliError(`Invalid JSONL at line ${i + 1} in ${label}: ${error.message}`);
    }
  }
  if (rows.length === 0) {
    throw new CliError(`${label} contains no event records`);
  }
  return rows;
}

function parseTimestampMs(raw, index) {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) {
      throw new CliError(`Event #${index + 1} has non-finite numeric timestamp`);
    }
    return raw;
  }
  if (typeof raw === "string" && raw.trim()) {
    const ms = Date.parse(raw);
    if (!Number.isFinite(ms)) {
      throw new CliError(`Event #${index + 1} has unparseable timestamp "${raw}"`);
    }
    return ms;
  }
  throw new CliError(`Event #${index + 1} is missing a valid timestamp`);
}

export function normalizeEvents(rawEvents, fieldMap = {}) {
  if (!Array.isArray(rawEvents) || rawEvents.length === 0) {
    throw new CliError("Events input must be a non-empty array");
  }
  if (fieldMap && (typeof fieldMap !== "object" || Array.isArray(fieldMap))) {
    throw new CliError("Field map must be a JSON object");
  }
  const map = {
    clock: fieldMap.clock || "clock",
    detail: fieldMap.detail || "detail",
    event: fieldMap.event || "event",
    phase: fieldMap.phase || "phase",
    request_id: fieldMap.request_id || "request_id",
    resource_id: fieldMap.resource_id || "resource_id",
    seq: fieldMap.seq || "seq",
    source: fieldMap.source || "source",
    stream: fieldMap.stream || "stream",
    ts: fieldMap.ts || "ts",
  };

  const normalized = rawEvents.map((row, idx) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      throw new CliError(`Event #${idx + 1} must be a JSON object`);
    }
    const tsMs = parseTimestampMs(row[map.ts], idx);
    const eventName = row[map.event];
    if (typeof eventName !== "string" || !eventName.trim()) {
      throw new CliError(`Event #${idx + 1} is missing non-empty string field "${map.event}"`);
    }
    const clock = typeof row[map.clock] === "string" && row[map.clock].trim()
      ? row[map.clock].trim()
      : "default";
    const source = typeof row[map.source] === "string" && row[map.source].trim()
      ? row[map.source].trim()
      : clock;
    const seqVal = row[map.seq];
    let seq = null;
    if (seqVal !== undefined && seqVal !== null) {
      if (typeof seqVal !== "number" || !Number.isInteger(seqVal)) {
        throw new CliError(`Event #${idx + 1} field "${map.seq}" must be an integer when present`);
      }
      seq = seqVal;
    }
    const phase = typeof row[map.phase] === "string" && row[map.phase].trim()
      ? row[map.phase].trim().toLowerCase()
      : null;

    return {
      clock,
      detail: row[map.detail] ?? null,
      event: eventName.trim(),
      input_index: idx,
      phase,
      request_id: row[map.request_id] != null ? String(row[map.request_id]) : null,
      resource_id: row[map.resource_id] != null ? String(row[map.resource_id]) : null,
      seq,
      source,
      stream: row[map.stream] != null ? String(row[map.stream]) : null,
      ts: row[map.ts],
      ts_ms: tsMs,
    };
  });

  return normalized;
}

function sortClockEvents(events) {
  return [...events].sort((a, b) => {
    if (a.ts_ms !== b.ts_ms) return a.ts_ms - b.ts_ms;
    const aSeq = a.seq === null ? Number.POSITIVE_INFINITY : a.seq;
    const bSeq = b.seq === null ? Number.POSITIVE_INFINITY : b.seq;
    if (aSeq !== bSeq) return aSeq - bSeq;
    const evCmp = compareStrings(a.event, b.event);
    if (evCmp !== 0) return evCmp;
    return a.input_index - b.input_index;
  });
}

export function buildTimeline(rawEvents, fieldMap = {}) {
  const events = normalizeEvents(rawEvents, fieldMap);
  const byClock = new Map();
  for (const ev of events) {
    if (!byClock.has(ev.clock)) byClock.set(ev.clock, []);
    byClock.get(ev.clock).push(ev);
  }

  const clocks = [...byClock.keys()].sort(compareStrings);
  const timelinesByClock = {};
  const anomalies = [];

  for (const clock of clocks) {
    const ordered = sortClockEvents(byClock.get(clock));
    timelinesByClock[clock] = ordered;

    // 1. Reversed async responses per (clock, stream)
    const maxCompletedByStream = new Map();
    for (const ev of ordered) {
      if (ev.stream && ev.seq !== null && ev.phase && COMPLETE_PHASES.has(ev.phase)) {
        const seen = maxCompletedByStream.get(ev.stream);
        if (seen && ev.seq < seen.seq) {
          anomalies.push({
            clock,
            detail: `Stream "${ev.stream}" completed seq ${ev.seq} (${ev.event}) after newer seq ${seen.seq} (${seen.event})`,
            earlier_seq: ev.seq,
            newer_seq: seen.seq,
            stream: ev.stream,
            type: "reversed_async_response",
          });
        } else if (!seen || ev.seq > seen.seq) {
          maxCompletedByStream.set(ev.stream, ev);
        }
      }
    }

    // 2. Unclosed lifecycles per (clock, resource_id)
    const openResources = new Map();
    for (const ev of ordered) {
      if (!ev.resource_id || !ev.phase) continue;
      if (OPEN_PHASES.has(ev.phase)) {
        openResources.set(ev.resource_id, ev);
      } else if (CLOSE_PHASES.has(ev.phase)) {
        openResources.delete(ev.resource_id);
      }
    }
    for (const resourceId of [...openResources.keys()].sort(compareStrings)) {
      const opened = openResources.get(resourceId);
      anomalies.push({
        clock,
        detail: `Resource "${resourceId}" entered phase "${opened.phase}" (${opened.event}) without a matching close/dispose event`,
        opened_event: opened.event,
        resource_id: resourceId,
        type: "unclosed_lifecycle",
      });
    }

    // 3. Clock regression within same (clock, stream, initiating phase)
    const seqEvents = new Map();
    for (const ev of ordered) {
      if (!ev.stream || ev.seq === null || !ev.phase || !START_PHASES.has(ev.phase)) continue;
      const key = `${ev.stream}::${ev.phase}`;
      if (!seqEvents.has(key)) seqEvents.set(key, []);
      seqEvents.get(key).push(ev);
    }
    for (const [key, list] of [...seqEvents.entries()].sort((a, b) => compareStrings(a[0], b[0]))) {
      const bySeq = [...list].sort((a, b) => a.seq - b.seq);
      for (let i = 1; i < bySeq.length; i++) {
        if (bySeq[i].seq > bySeq[i - 1].seq && bySeq[i].ts_ms < bySeq[i - 1].ts_ms) {
          anomalies.push({
            clock,
            detail: `Within "${key}", higher seq ${bySeq[i].seq} has earlier timestamp than seq ${bySeq[i - 1].seq}`,
            earlier_seq: bySeq[i - 1].seq,
            higher_seq: bySeq[i].seq,
            stream: bySeq[i].stream,
            type: "clock_regression",
          });
        }
      }
    }
  }

  anomalies.sort((a, b) =>
    compareStrings(a.type, b.type) ||
    compareStrings(a.clock, b.clock) ||
    compareStrings(a.detail, b.detail),
  );

  const clockUncertainty = clocks.length > 1;
  const caveats = [];
  if (clockUncertainty) {
    caveats.push(
      `Events span ${clocks.length} distinct clocks (${clocks.join(", ")}); cross-clock causal ordering cannot be inferred from raw timestamps.`,
    );
  }

  let status = "ok";
  if (anomalies.length > 0) {
    status = "adverse";
  } else if (clockUncertainty) {
    status = "incomplete";
  }

  return {
    anomalies,
    caveats,
    clock_uncertainty: clockUncertainty,
    clocks,
    event_count: events.length,
    schema_version: 1,
    status,
    timelines_by_clock: timelinesByClock,
    tool: "timeline",
  };
}

function matchesFilter(ev, filter) {
  if (filter.event && ev.event !== filter.event) return false;
  if (filter.clock && ev.clock !== filter.clock) return false;
  if (filter.source && ev.source !== filter.source) return false;
  if (filter.phase && ev.phase !== filter.phase) return false;
  if (filter.stream && ev.stream !== filter.stream) return false;
  if (filter.seq !== undefined && filter.seq !== null && ev.seq !== filter.seq) return false;
  if (filter.resource_id && ev.resource_id !== filter.resource_id) return false;
  return true;
}

function evaluatePrediction(pred, allEvents, timeline) {
  if (!pred || typeof pred !== "object" || typeof pred.id !== "string" || !pred.id.trim()) {
    throw new CliError("Each hypothesis prediction must have a non-empty string id");
  }
  const type = pred.type;
  if (type === "event_present") {
    const matched = allEvents.filter((ev) => matchesFilter(ev, pred));
    if (matched.length > 0) {
      return { id: pred.id, outcome: "supported", reason: `Observed ${matched.length} matching event(s)`, type };
    }
    if (pred.expected_in_log === true) {
      return { id: pred.id, outcome: "contradicted", reason: `Expected event "${pred.event}" was not observed in captured log`, type };
    }
    return { id: pred.id, outcome: "unobserved", reason: `No matching "${pred.event}" event present in captured log`, type };
  }

  if (type === "event_absent") {
    const matched = allEvents.filter((ev) => matchesFilter(ev, pred));
    if (matched.length > 0) {
      return { id: pred.id, outcome: "contradicted", reason: `Forbidden event "${pred.event}" was observed ${matched.length} time(s)`, type };
    }
    return { id: pred.id, outcome: "supported", reason: `Event "${pred.event}" was not observed in captured log`, type };
  }

  if (type === "anomaly_present") {
    const matched = timeline.anomalies.filter(
      (a) => a.type === pred.anomaly && (!pred.clock || a.clock === pred.clock),
    );
    if (matched.length > 0) {
      return { id: pred.id, outcome: "supported", reason: matched[0].detail, type };
    }
    if (pred.expected_in_log === true) {
      return { id: pred.id, outcome: "contradicted", reason: `Expected anomaly "${pred.anomaly}" was not detected`, type };
    }
    return { id: pred.id, outcome: "unobserved", reason: `Anomaly "${pred.anomaly}" was not detected in captured log`, type };
  }

  if (type === "order_before") {
    if (!pred.first || !pred.second || typeof pred.first !== "object" || typeof pred.second !== "object") {
      throw new CliError(`Prediction "${pred.id}" of type order_before requires first and second event filters`);
    }
    const firstMatches = allEvents.filter((ev) => matchesFilter(ev, pred.first));
    const secondMatches = allEvents.filter((ev) => matchesFilter(ev, pred.second));
    if (firstMatches.length === 0 || secondMatches.length === 0) {
      return { id: pred.id, outcome: "unobserved", reason: "One or both events for order_before were not observed", type };
    }
    const first = firstMatches[0];
    const second = secondMatches[0];
    if (first.clock !== second.clock) {
      return {
        id: pred.id,
        outcome: "incomparable_clocks",
        reason: `Cannot compare order across distinct clocks "${first.clock}" and "${second.clock}"`,
        type,
      };
    }
    const clockOrder = timeline.timelines_by_clock[first.clock];
    const i1 = clockOrder.indexOf(first);
    const i2 = clockOrder.indexOf(second);
    if (i1 < i2) {
      return { id: pred.id, outcome: "supported", reason: `Observed in order on clock "${first.clock}"`, type };
    }
    return { id: pred.id, outcome: "contradicted", reason: `Observed in reverse order on clock "${first.clock}"`, type };
  }

  throw new CliError(`Unsupported prediction type: "${String(type)}"`);
}

export function compareHypotheses(rawEvents, hypothesesDoc, fieldMap = {}) {
  const timeline = buildTimeline(rawEvents, fieldMap);
  if (!hypothesesDoc || typeof hypothesesDoc !== "object" || Array.isArray(hypothesesDoc)) {
    throw new CliError("Hypotheses input must be a JSON object");
  }
  if (hypothesesDoc.schema_version !== 1) {
    throw new CliError("Hypotheses schema_version must be 1");
  }
  if (!Array.isArray(hypothesesDoc.hypotheses) || hypothesesDoc.hypotheses.length === 0) {
    throw new CliError("Hypotheses input must contain a non-empty hypotheses array");
  }

  const attemptLimit = hypothesesDoc.attempt_limit ?? null;
  const attemptsUsed = hypothesesDoc.attempts_used ?? 0;
  if (attemptLimit !== null && (!Number.isInteger(attemptLimit) || attemptLimit < 1)) {
    throw new CliError("attempt_limit must be a positive integer when provided");
  }
  if (!Number.isInteger(attemptsUsed) || attemptsUsed < 0) {
    throw new CliError("attempts_used must be a non-negative integer");
  }

  const allEvents = timeline.clocks.flatMap((c) => timeline.timelines_by_clock[c]);
  const seenIds = new Set();
  const evaluations = [];

  for (const hyp of hypothesesDoc.hypotheses) {
    if (!hyp || typeof hyp !== "object" || typeof hyp.id !== "string" || !hyp.id.trim()) {
      throw new CliError("Each hypothesis must have a non-empty string id");
    }
    if (seenIds.has(hyp.id)) {
      throw new CliError(`Duplicate hypothesis id: "${hyp.id}"`);
    }
    seenIds.add(hyp.id);
    if (!Array.isArray(hyp.predictions) || hyp.predictions.length === 0) {
      throw new CliError(`Hypothesis "${hyp.id}" must declare at least one prediction`);
    }
    const preds = hyp.predictions
      .map((p) => evaluatePrediction(p, allEvents, timeline))
      .sort((a, b) => compareStrings(a.id, b.id));

    const hasContradicted = preds.some((p) => p.outcome === "contradicted");
    const hasSupported = preds.some((p) => p.outcome === "supported");
    const assessment = hasContradicted
      ? "contradicted"
      : hasSupported
        ? "plausible"
        : "unresolved";

    evaluations.push({
      assessment,
      id: hyp.id,
      predictions: preds,
      summary: typeof hyp.summary === "string" ? hyp.summary : "",
    });
  }

  evaluations.sort((a, b) => compareStrings(a.id, b.id));

  const remaining = evaluations.filter((h) => h.assessment !== "contradicted");
  const discriminatingChecks = [];
  for (const hyp of remaining) {
    for (const pred of hyp.predictions) {
      if (pred.outcome === "unobserved" || pred.outcome === "incomparable_clocks") {
        discriminatingChecks.push({
          hypothesis_id: hyp.id,
          prediction_id: pred.id,
          reason: pred.reason,
        });
      }
    }
  }

  const attemptLimitReached = attemptLimit !== null && attemptsUsed >= attemptLimit;
  const caveats = [...timeline.caveats];
  caveats.push("Predictions matching captured logs mark a hypothesis plausible, never automatically proven.");
  if (attemptLimitReached) {
    caveats.push(`Declared attempt limit reached (${attemptsUsed}/${attemptLimit}); pause and review assumptions before another fix attempt.`);
  }

  let status = "ok";
  if (attemptLimitReached || remaining.length === 0 || timeline.anomalies.length > 0) {
    status = "adverse";
  } else if (remaining.length > 1 || discriminatingChecks.length > 0 || timeline.clock_uncertainty) {
    status = "incomplete";
  }

  return {
    anomalies: timeline.anomalies,
    attempt_budget: {
      attempt_limit: attemptLimit,
      attempt_limit_reached: attemptLimitReached,
      attempts_used: attemptsUsed,
    },
    caveats,
    clock_uncertainty: timeline.clock_uncertainty,
    clocks: timeline.clocks,
    discriminating_checks: discriminatingChecks,
    event_count: timeline.event_count,
    hypotheses: evaluations,
    remaining_hypothesis_ids: remaining.map((h) => h.id),
    schema_version: 1,
    status,
    tool: "timeline",
  };
}

function renderMarkdown(report) {
  const lines = ["# Failure timeline report", ""];
  lines.push(`- Status: \`${report.status}\``);
  lines.push(`- Events: ${report.event_count} across clocks: ${report.clocks.map((c) => `\`${c}\``).join(", ")}`);
  lines.push(`- Multi-clock uncertainty: \`${report.clock_uncertainty}\``);

  if (report.anomalies.length > 0) {
    lines.push("", "## Detected anomalies", "");
    for (const a of report.anomalies) {
      lines.push(`- [\`${a.type}\` / \`${a.clock}\`] ${a.detail}`);
    }
  }

  if (report.hypotheses) {
    lines.push("", "## Hypothesis comparison", "");
    lines.push("| Hypothesis | Assessment | Supported | Contradicted | Unobserved/Incomparable |");
    lines.push("|---|---|---|---|---|");
    for (const h of report.hypotheses) {
      const sup = h.predictions.filter((p) => p.outcome === "supported").length;
      const con = h.predictions.filter((p) => p.outcome === "contradicted").length;
      const un = h.predictions.length - sup - con;
      lines.push(`| \`${h.id}\` | \`${h.assessment}\` | ${sup} | ${con} | ${un} |`);
    }
    if (report.discriminating_checks.length > 0) {
      lines.push("", "## Next discriminating checks", "");
      for (const c of report.discriminating_checks) {
        lines.push(`- \`${c.hypothesis_id}\` (\`${c.prediction_id}\`): ${c.reason}`);
      }
    }
  }

  if (report.caveats.length > 0) {
    lines.push("", "## Caveats", "");
    for (const caveat of report.caveats) {
      lines.push(`- ${caveat}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function main() {
  const { flags, positionals } = parseCliArgs(process.argv.slice(2), {
    valueFlags: ["hypotheses", "map"],
  });
  if (flags.help || positionals.length === 0) {
    process.stdout.write(USAGE);
    return flags.help ? EXIT.OK : EXIT.INVALID;
  }

  const command = positionals[0];
  const eventsPath = positionals[1];
  if (!eventsPath) {
    throw new CliError(`Subcommand "${command}" requires an events JSON or JSONL file`);
  }
  const fieldMap = flags.map ? readJsonFile(flags.map, "field map JSON") : {};
  const rawEvents = parseEventsText(readTextFile(eventsPath, "events"), eventsPath);

  if (command === "validate" || command === "timeline") {
    const report = buildTimeline(rawEvents, fieldMap);
    renderOutput(report, renderMarkdown, flags);
    return flags.strict && report.status !== "ok" ? EXIT.FINDING : EXIT.OK;
  }

  if (command === "compare") {
    if (!flags.hypotheses) {
      throw new CliError("compare requires --hypotheses <file>");
    }
    const hypothesesDoc = readJsonFile(flags.hypotheses, "hypotheses JSON");
    const report = compareHypotheses(rawEvents, hypothesesDoc, fieldMap);
    renderOutput(report, renderMarkdown, flags);
    return flags.strict && report.status !== "ok" ? EXIT.FINDING : EXIT.OK;
  }

  throw new CliError(`Unknown subcommand: "${command}"`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(main, USAGE);
}
