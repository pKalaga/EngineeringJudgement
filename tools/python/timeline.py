#!/usr/bin/env python3
"""Deterministic failure-timeline reconstruction and hypothesis comparison CLI."""

from __future__ import annotations

from datetime import datetime, timezone
import json
import math
from pathlib import Path
import sys
from typing import Any

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tools.python.lib.cli import (
    CliError,
    EXIT_FINDING,
    EXIT_INVALID,
    EXIT_OK,
    parse_cli_args,
    read_json_file,
    read_text_file,
    render_output,
    run_cli,
)

COMPLETE_PHASES = {"applied", "complete", "response"}
OPEN_PHASES = {"acquire", "open", "start", "subscribe"}
START_PHASES = {"acquire", "open", "request", "start", "subscribe"}
CLOSE_PHASES = {"close", "dispose", "end", "release", "unsubscribe"}

USAGE = """Usage:
  python3 tools/python/timeline.py validate <events.jsonl|json> [--map <map.json>] [--format json|markdown] [--output <file>] [--force] [--strict]
  python3 tools/python/timeline.py timeline <events.jsonl|json> [--map <map.json>] [--format json|markdown] [--output <file>] [--force] [--strict]
  python3 tools/python/timeline.py compare <events.jsonl|json> --hypotheses <hypotheses.json> [--map <map.json>] [--format json|markdown] [--output <file>] [--force] [--strict]

Deterministic failure-timeline reconstruction and hypothesis comparison.
Preserves per-clock domains and never infers cross-clock causality or root causes.

Exit codes:
  0  Completed cleanly (check JSON status: ok | incomplete | adverse)
  1  Anomalies, contradicted/unresolved hypotheses, or clock caveats under --strict
  2  Invalid input, malformed JSON/JSONL, or CLI usage error
  3  Refused to overwrite existing --output file without --force
"""


def parse_events_text(text: str, label: str = "events") -> list[dict[str, Any]]:
    trimmed = text.strip()
    if not trimmed:
        raise CliError(f"Empty {label} input")
    if trimmed.startswith("["):
        try:
            parsed = json.loads(trimmed)
        except ValueError as exc:
            raise CliError(f"Invalid JSON array in {label}: {exc}") from exc
        if not isinstance(parsed, list) or not parsed:
            raise CliError(f"{label} JSON array must be non-empty")
        return parsed

    rows: list[dict[str, Any]] = []
    for idx, line in enumerate(l for l in trimmed.splitlines() if l.strip()):
        try:
            obj = json.loads(line)
        except ValueError as exc:
            raise CliError(f"Invalid JSONL at line {idx + 1} in {label}: {exc}") from exc
        if not isinstance(obj, dict):
            raise CliError(f"Invalid JSONL at line {idx + 1} in {label}: expected JSON object")
        rows.append(obj)
    if not rows:
        raise CliError(f"{label} contains no event records")
    return rows


def _parse_ts_ms(raw: Any, idx: int) -> int:
    if isinstance(raw, (int, float)) and not isinstance(raw, bool):
        if not math.isfinite(raw):
            raise CliError(f"Event #{idx + 1} has non-finite numeric timestamp")
        return int(round(raw))
    if isinstance(raw, str) and raw.strip():
        text = raw.strip()
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        try:
            dt = datetime.fromisoformat(text)
        except ValueError as exc:
            raise CliError(f'Event #{idx + 1} has unparseable timestamp "{raw}"') from exc
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return int(round(dt.timestamp() * 1000))
    raise CliError(f"Event #{idx + 1} is missing a valid timestamp")


def normalize_events(
    raw_events: list[Any],
    field_map: dict[str, str] | None = None,
) -> list[dict[str, Any]]:
    if not isinstance(raw_events, list) or not raw_events:
        raise CliError("Events input must be a non-empty array")
    if field_map is not None and not isinstance(field_map, dict):
        raise CliError("Field map must be a JSON object")
    fmap = field_map or {}
    keys = {
        k: fmap.get(k, k)
        for k in ("clock", "detail", "event", "phase", "request_id", "resource_id", "seq", "source", "stream", "ts")
    }

    normalized: list[dict[str, Any]] = []
    for idx, row in enumerate(raw_events):
        if not isinstance(row, dict):
            raise CliError(f"Event #{idx + 1} must be a JSON object")
        ts_raw = row.get(keys["ts"])
        ts_ms = _parse_ts_ms(ts_raw, idx)
        event_name = row.get(keys["event"])
        if not isinstance(event_name, str) or not event_name.strip():
            raise CliError(f'Event #{idx + 1} is missing non-empty string field "{keys["event"]}"')
        raw_clock = row.get(keys["clock"])
        clock = raw_clock.strip() if isinstance(raw_clock, str) and raw_clock.strip() else "default"
        raw_source = row.get(keys["source"])
        source = raw_source.strip() if isinstance(raw_source, str) and raw_source.strip() else clock

        seq_raw = row.get(keys["seq"])
        seq: int | None = None
        if seq_raw is not None:
            if isinstance(seq_raw, bool) or not isinstance(seq_raw, int):
                raise CliError(f'Event #{idx + 1} field "{keys["seq"]}" must be an integer when present')
            seq = seq_raw

        raw_phase = row.get(keys["phase"])
        phase = raw_phase.strip().lower() if isinstance(raw_phase, str) and raw_phase.strip() else None
        req_raw = row.get(keys["request_id"])
        res_raw = row.get(keys["resource_id"])
        stream_raw = row.get(keys["stream"])

        normalized.append({
            "clock": clock,
            "detail": row.get(keys["detail"]),
            "event": event_name.strip(),
            "input_index": idx,
            "phase": phase,
            "request_id": str(req_raw) if req_raw is not None else None,
            "resource_id": str(res_raw) if res_raw is not None else None,
            "seq": seq,
            "source": source,
            "stream": str(stream_raw) if stream_raw is not None else None,
            "ts": ts_raw,
            "ts_ms": ts_ms,
        })
    return normalized


def _sort_clock_events(events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return sorted(
        events,
        key=lambda e: (
            e["ts_ms"],
            e["seq"] if e["seq"] is not None else float("inf"),
            e["event"],
            e["input_index"],
        ),
    )


def build_timeline(
    raw_events: list[Any],
    field_map: dict[str, str] | None = None,
) -> dict[str, Any]:
    events = normalize_events(raw_events, field_map)
    by_clock: dict[str, list[dict[str, Any]]] = {}
    for ev in events:
        by_clock.setdefault(ev["clock"], []).append(ev)

    clocks = sorted(by_clock)
    timelines_by_clock: dict[str, list[dict[str, Any]]] = {}
    anomalies: list[dict[str, Any]] = []

    for clock in clocks:
        ordered = _sort_clock_events(by_clock[clock])
        timelines_by_clock[clock] = ordered

        max_completed: dict[str, dict[str, Any]] = {}
        for ev in ordered:
            if ev["stream"] and ev["seq"] is not None and ev["phase"] in COMPLETE_PHASES:
                seen = max_completed.get(ev["stream"])
                if seen and ev["seq"] < seen["seq"]:
                    anomalies.append({
                        "clock": clock,
                        "detail": f'Stream "{ev["stream"]}" completed seq {ev["seq"]} ({ev["event"]}) after newer seq {seen["seq"]} ({seen["event"]})',
                        "earlier_seq": ev["seq"],
                        "newer_seq": seen["seq"],
                        "stream": ev["stream"],
                        "type": "reversed_async_response",
                    })
                elif not seen or ev["seq"] > seen["seq"]:
                    max_completed[ev["stream"]] = ev

        open_resources: dict[str, dict[str, Any]] = {}
        for ev in ordered:
            if not ev["resource_id"] or not ev["phase"]:
                continue
            if ev["phase"] in OPEN_PHASES:
                open_resources[ev["resource_id"]] = ev
            elif ev["phase"] in CLOSE_PHASES:
                open_resources.pop(ev["resource_id"], None)
        for resource_id in sorted(open_resources):
            opened = open_resources[resource_id]
            anomalies.append({
                "clock": clock,
                "detail": f'Resource "{resource_id}" entered phase "{opened["phase"]}" ({opened["event"]}) without a matching close/dispose event',
                "opened_event": opened["event"],
                "resource_id": resource_id,
                "type": "unclosed_lifecycle",
            })

        seq_groups: dict[str, list[dict[str, Any]]] = {}
        for ev in ordered:
            if ev["stream"] and ev["seq"] is not None and ev["phase"] in START_PHASES:
                seq_groups.setdefault(f'{ev["stream"]}::{ev["phase"]}', []).append(ev)
        for key in sorted(seq_groups):
            by_seq = sorted(seq_groups[key], key=lambda e: e["seq"])
            for idx in range(1, len(by_seq)):
                prev, curr = by_seq[idx - 1], by_seq[idx]
                if curr["seq"] > prev["seq"] and curr["ts_ms"] < prev["ts_ms"]:
                    anomalies.append({
                        "clock": clock,
                        "detail": f'Within "{key}", higher seq {curr["seq"]} has earlier timestamp than seq {prev["seq"]}',
                        "earlier_seq": prev["seq"],
                        "higher_seq": curr["seq"],
                        "stream": curr["stream"],
                        "type": "clock_regression",
                    })

    anomalies.sort(key=lambda a: (a["type"], a["clock"], a["detail"]))
    clock_uncertainty = len(clocks) > 1
    caveats: list[str] = []
    if clock_uncertainty:
        caveats.append(
            f"Events span {len(clocks)} distinct clocks ({', '.join(clocks)}); "
            "cross-clock causal ordering cannot be inferred from raw timestamps."
        )

    status = "adverse" if anomalies else ("incomplete" if clock_uncertainty else "ok")
    return {
        "anomalies": anomalies,
        "caveats": caveats,
        "clock_uncertainty": clock_uncertainty,
        "clocks": clocks,
        "event_count": len(events),
        "schema_version": 1,
        "status": status,
        "timelines_by_clock": timelines_by_clock,
        "tool": "timeline",
    }


def _matches(ev: dict[str, Any], flt: dict[str, Any]) -> bool:
    for field in ("event", "clock", "source", "phase", "stream", "resource_id"):
        if flt.get(field) and ev[field] != flt[field]:
            return False
    if flt.get("seq") is not None and ev["seq"] != flt["seq"]:
        return False
    return True


def _eval_prediction(
    pred: Any,
    all_events: list[dict[str, Any]],
    timeline: dict[str, Any],
) -> dict[str, Any]:
    if not isinstance(pred, dict) or not isinstance(pred.get("id"), str) or not pred["id"].strip():
        raise CliError("Each hypothesis prediction must have a non-empty string id")
    pid = pred["id"]
    ptype = pred.get("type")

    if ptype == "event_present":
        matched = [ev for ev in all_events if _matches(ev, pred)]
        if matched:
            return {"id": pid, "outcome": "supported", "reason": f"Observed {len(matched)} matching event(s)", "type": ptype}
        if pred.get("expected_in_log") is True:
            return {"id": pid, "outcome": "contradicted", "reason": f'Expected event "{pred.get("event")}" was not observed in captured log', "type": ptype}
        return {"id": pid, "outcome": "unobserved", "reason": f'No matching "{pred.get("event")}" event present in captured log', "type": ptype}

    if ptype == "event_absent":
        matched = [ev for ev in all_events if _matches(ev, pred)]
        if matched:
            return {"id": pid, "outcome": "contradicted", "reason": f'Forbidden event "{pred.get("event")}" was observed {len(matched)} time(s)', "type": ptype}
        return {"id": pid, "outcome": "supported", "reason": f'Event "{pred.get("event")}" was not observed in captured log', "type": ptype}

    if ptype == "anomaly_present":
        matched = [
            a for a in timeline["anomalies"]
            if a["type"] == pred.get("anomaly") and (not pred.get("clock") or a["clock"] == pred["clock"])
        ]
        if matched:
            return {"id": pid, "outcome": "supported", "reason": matched[0]["detail"], "type": ptype}
        if pred.get("expected_in_log") is True:
            return {"id": pid, "outcome": "contradicted", "reason": f'Expected anomaly "{pred.get("anomaly")}" was not detected', "type": ptype}
        return {"id": pid, "outcome": "unobserved", "reason": f'Anomaly "{pred.get("anomaly")}" was not detected in captured log', "type": ptype}

    if ptype == "order_before":
        first_flt = pred.get("first")
        second_flt = pred.get("second")
        if not isinstance(first_flt, dict) or not isinstance(second_flt, dict):
            raise CliError(f'Prediction "{pid}" of type order_before requires first and second event filters')
        first_matches = [ev for ev in all_events if _matches(ev, first_flt)]
        second_matches = [ev for ev in all_events if _matches(ev, second_flt)]
        if not first_matches or not second_matches:
            return {"id": pid, "outcome": "unobserved", "reason": "One or both events for order_before were not observed", "type": ptype}
        first, second = first_matches[0], second_matches[0]
        if first["clock"] != second["clock"]:
            return {
                "id": pid,
                "outcome": "incomparable_clocks",
                "reason": f'Cannot compare order across distinct clocks "{first["clock"]}" and "{second["clock"]}"',
                "type": ptype,
            }
        clock_order = timeline["timelines_by_clock"][first["clock"]]
        if clock_order.index(first) < clock_order.index(second):
            return {"id": pid, "outcome": "supported", "reason": f'Observed in order on clock "{first["clock"]}"', "type": ptype}
        return {"id": pid, "outcome": "contradicted", "reason": f'Observed in reverse order on clock "{first["clock"]}"', "type": ptype}

    raise CliError(f'Unsupported prediction type: "{ptype}"')


def compare_hypotheses(
    raw_events: list[Any],
    hypotheses_doc: Any,
    field_map: dict[str, str] | None = None,
) -> dict[str, Any]:
    timeline = build_timeline(raw_events, field_map)
    if not isinstance(hypotheses_doc, dict):
        raise CliError("Hypotheses input must be a JSON object")
    if hypotheses_doc.get("schema_version") != 1:
        raise CliError("Hypotheses schema_version must be 1")
    raw_hyps = hypotheses_doc.get("hypotheses")
    if not isinstance(raw_hyps, list) or not raw_hyps:
        raise CliError("Hypotheses input must contain a non-empty hypotheses array")

    attempt_limit = hypotheses_doc.get("attempt_limit")
    attempts_used = hypotheses_doc.get("attempts_used", 0)
    if attempt_limit is not None and (isinstance(attempt_limit, bool) or not isinstance(attempt_limit, int) or attempt_limit < 1):
        raise CliError("attempt_limit must be a positive integer when provided")
    if isinstance(attempts_used, bool) or not isinstance(attempts_used, int) or attempts_used < 0:
        raise CliError("attempts_used must be a non-negative integer")

    all_events = [ev for clock in timeline["clocks"] for ev in timeline["timelines_by_clock"][clock]]
    seen_ids: set[str] = set()
    evaluations: list[dict[str, Any]] = []

    for hyp in raw_hyps:
        if not isinstance(hyp, dict) or not isinstance(hyp.get("id"), str) or not hyp["id"].strip():
            raise CliError("Each hypothesis must have a non-empty string id")
        hid = hyp["id"]
        if hid in seen_ids:
            raise CliError(f'Duplicate hypothesis id: "{hid}"')
        seen_ids.add(hid)
        raw_preds = hyp.get("predictions")
        if not isinstance(raw_preds, list) or not raw_preds:
            raise CliError(f'Hypothesis "{hid}" must declare at least one prediction')
        preds = sorted(
            (_eval_prediction(p, all_events, timeline) for p in raw_preds),
            key=lambda p: p["id"],
        )
        if any(p["outcome"] == "contradicted" for p in preds):
            assessment = "contradicted"
        elif any(p["outcome"] == "supported" for p in preds):
            assessment = "plausible"
        else:
            assessment = "unresolved"
        evaluations.append({
            "assessment": assessment,
            "id": hid,
            "predictions": preds,
            "summary": hyp["summary"] if isinstance(hyp.get("summary"), str) else "",
        })

    evaluations.sort(key=lambda h: h["id"])
    remaining = [h for h in evaluations if h["assessment"] != "contradicted"]
    discriminating_checks = [
        {
            "hypothesis_id": h["id"],
            "prediction_id": p["id"],
            "reason": p["reason"],
        }
        for h in remaining
        for p in h["predictions"]
        if p["outcome"] in ("unobserved", "incomparable_clocks")
    ]

    limit_reached = attempt_limit is not None and attempts_used >= attempt_limit
    caveats = list(timeline["caveats"])
    caveats.append("Predictions matching captured logs mark a hypothesis plausible, never automatically proven.")
    if limit_reached:
        caveats.append(
            f"Declared attempt limit reached ({attempts_used}/{attempt_limit}); "
            "pause and review assumptions before another fix attempt."
        )

    if limit_reached or not remaining or timeline["anomalies"]:
        status = "adverse"
    elif len(remaining) > 1 or discriminating_checks or timeline["clock_uncertainty"]:
        status = "incomplete"
    else:
        status = "ok"

    return {
        "anomalies": timeline["anomalies"],
        "attempt_budget": {
            "attempt_limit": attempt_limit,
            "attempt_limit_reached": limit_reached,
            "attempts_used": attempts_used,
        },
        "caveats": caveats,
        "clock_uncertainty": timeline["clock_uncertainty"],
        "clocks": timeline["clocks"],
        "discriminating_checks": discriminating_checks,
        "event_count": timeline["event_count"],
        "hypotheses": evaluations,
        "remaining_hypothesis_ids": [h["id"] for h in remaining],
        "schema_version": 1,
        "status": status,
        "tool": "timeline",
    }


def render_markdown(report: dict[str, Any]) -> str:
    lines = [
        "# Failure timeline report",
        "",
        f'- Status: `{report["status"]}`',
        f'- Events: {report["event_count"]} across clocks: {", ".join(f"`{c}`" for c in report["clocks"])}',
        f'- Multi-clock uncertainty: `{str(report["clock_uncertainty"]).lower()}`',
    ]
    if report["anomalies"]:
        lines.extend(["", "## Detected anomalies", ""])
        for a in report["anomalies"]:
            lines.append(f'- [`{a["type"]}` / `{a["clock"]}`] {a["detail"]}')
    if "hypotheses" in report:
        lines.extend([
            "",
            "## Hypothesis comparison",
            "",
            "| Hypothesis | Assessment | Supported | Contradicted | Unobserved/Incomparable |",
            "|---|---|---|---|---|",
        ])
        for h in report["hypotheses"]:
            sup = sum(1 for p in h["predictions"] if p["outcome"] == "supported")
            con = sum(1 for p in h["predictions"] if p["outcome"] == "contradicted")
            un = len(h["predictions"]) - sup - con
            lines.append(f'| `{h["id"]}` | `{h["assessment"]}` | {sup} | {con} | {un} |')
        if report["discriminating_checks"]:
            lines.extend(["", "## Next discriminating checks", ""])
            for c in report["discriminating_checks"]:
                lines.append(f'- `{c["hypothesis_id"]}` (`{c["prediction_id"]}`): {c["reason"]}')
    if report["caveats"]:
        lines.extend(["", "## Caveats", ""])
        for c in report["caveats"]:
            lines.append(f"- {c}")
    return "\n".join(lines) + "\n"


def main() -> int:
    flags, positionals = parse_cli_args(sys.argv[1:], value_flags=("hypotheses", "map"))
    if flags["help"] or not positionals:
        sys.stdout.write(USAGE)
        return EXIT_OK if flags["help"] else EXIT_INVALID

    command = positionals[0]
    if len(positionals) < 2:
        raise CliError(f'Subcommand "{command}" requires an events JSON or JSONL file')
    events_path = positionals[1]
    field_map = read_json_file(flags["map"], "field map JSON") if flags.get("map") else {}
    raw_events = parse_events_text(read_text_file(events_path, "events"), events_path)

    if command in ("validate", "timeline"):
        report = build_timeline(raw_events, field_map)
        render_output(report, render_markdown, flags)
        return EXIT_FINDING if flags["strict"] and report["status"] != "ok" else EXIT_OK

    if command == "compare":
        if not flags.get("hypotheses"):
            raise CliError("compare requires --hypotheses <file>")
        report = compare_hypotheses(
            raw_events,
            read_json_file(flags["hypotheses"], "hypotheses JSON"),
            field_map,
        )
        render_output(report, render_markdown, flags)
        return EXIT_FINDING if flags["strict"] and report["status"] != "ok" else EXIT_OK

    raise CliError(f'Unknown subcommand: "{command}"')


if __name__ == "__main__":
    run_cli(main, USAGE)
