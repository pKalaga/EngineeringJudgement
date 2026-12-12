#!/usr/bin/env python3
"""Deterministic Chromium Trace Event JSON subset analyzer CLI."""

from __future__ import annotations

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
    render_output,
    round_num,
    run_cli,
)

USAGE = """Usage:
  python3 tools/python/trace.py validate <trace.json> [--scenario <scenario.json>] [--format json|markdown] [--output <file>] [--force] [--strict]
  python3 tools/python/trace.py analyze <trace.json> [--scenario <scenario.json>] [--format json|markdown] [--output <file>] [--force] [--strict]
  python3 tools/python/trace.py compare --before <summaryA.json> --after <summaryB.json> [--format json|markdown] [--output <file>] [--force] [--strict]

Deterministic Chromium Trace Event JSON subset analyzer (X and paired B/E events,
microsecond timestamps). Computes merged main-thread busy time without nested
double-counting, exclusive self-time attribution, long-task blocking, and network overlap.

Exit codes:
  0  Completed cleanly (check JSON status: ok | incomplete | adverse)
  1  Long-task stall or regression finding under --strict
  2  Unsupported trace format, unbalanced B/E events, mismatched units/scenarios, or CLI error
  3  Refused to overwrite existing --output file without --force
"""


def merge_intervals(intervals: list[tuple[float, float]]) -> list[tuple[float, float]]:
    valid = sorted(
        ((s, e) for s, e in intervals if math.isfinite(s) and math.isfinite(e) and e > s),
        key=lambda pair: (pair[0], pair[1]),
    )
    if not valid:
        return []
    merged: list[list[float]] = [[valid[0][0], valid[0][1]]]
    for s, e in valid[1:]:
        if s <= merged[-1][1]:
            if e > merged[-1][1]:
                merged[-1][1] = e
        else:
            merged.append([s, e])
    return [(s, e) for s, e in merged]


def _sum_intervals(intervals: list[tuple[float, float]]) -> float:
    return sum(e - s for s, e in intervals)


def _clip(start: float, end: float, win_start: float, win_end: float) -> tuple[float, float] | None:
    s = max(start, win_start)
    e = min(end, win_end)
    return (s, e) if e > s else None


def _is_network(span: dict[str, Any]) -> bool:
    cat = str(span.get("cat", "")).lower()
    name = str(span.get("name", ""))
    return (
        "network" in cat
        or "netlog" in cat
        or name.startswith("Resource")
        or name.startswith("Network")
    )


def _is_finite_num(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


def _parse_raw_trace(trace_doc: Any) -> dict[str, Any]:
    if isinstance(trace_doc, list):
        raw_events = trace_doc
    elif isinstance(trace_doc, dict) and isinstance(trace_doc.get("traceEvents"), list):
        raw_events = trace_doc["traceEvents"]
    else:
        raise CliError("Unsupported trace format: expected Chromium trace JSON array or { traceEvents: [...] }")
    if not raw_events:
        raise CliError("Trace contains no events")

    indexed: list[tuple[dict[str, Any], int]] = []
    for idx, ev in enumerate(raw_events):
        if not isinstance(ev, dict):
            raise CliError(f"Trace event #{idx + 1} must be an object")
        ph = ev.get("ph")
        if not isinstance(ph, str) or not ph:
            raise CliError(f'Trace event #{idx + 1} is missing phase field "ph"')
        if ph != "M" and (not _is_finite_num(ev.get("ts")) or ev["ts"] < 0):
            raise CliError(f'Trace event #{idx + 1} has invalid microsecond timestamp "ts"')
        indexed.append((ev, idx))

    indexed.sort(key=lambda pair: (pair[0]["ts"] if _is_finite_num(pair[0].get("ts")) else -1, pair[1]))

    spans: list[dict[str, Any]] = []
    instants: list[dict[str, Any]] = []
    thread_names: dict[str, str] = {}
    open_stacks: dict[str, list[dict[str, Any]]] = {}
    ignored = 0

    for ev, idx in indexed:
        ph = ev["ph"]
        pid = int(ev["pid"]) if _is_finite_num(ev.get("pid")) else 0
        tid = int(ev["tid"]) if _is_finite_num(ev.get("tid")) else 0
        if ph == "M":
            args = ev.get("args")
            if ev.get("name") == "thread_name" and isinstance(args, dict) and isinstance(args.get("name"), str):
                thread_names[f"{pid}:{tid}"] = args["name"]
            continue
        if ph == "X":
            dur = ev.get("dur")
            if not _is_finite_num(dur) or dur < 0:
                raise CliError(f'Complete event #{idx + 1} ("{ev.get("name")}") has invalid "dur"')
            name = ev.get("name")
            if not isinstance(name, str) or not name.strip():
                raise CliError(f'Complete event #{idx + 1} is missing string "name"')
            spans.append({
                "cat": str(ev.get("cat") or ""),
                "end": float(ev["ts"]) + float(dur),
                "name": name,
                "pid": pid,
                "start": float(ev["ts"]),
                "tid": tid,
            })
            continue
        if ph == "B":
            name = ev.get("name")
            if not isinstance(name, str) or not name.strip():
                raise CliError(f'Begin event #{idx + 1} is missing string "name"')
            open_stacks.setdefault(f"{pid}:{tid}", []).append({
                "cat": str(ev.get("cat") or ""),
                "name": name,
                "pid": pid,
                "start": float(ev["ts"]),
                "tid": tid,
            })
            continue
        if ph == "E":
            key = f"{pid}:{tid}"
            stack = open_stacks.get(key)
            if not stack:
                raise CliError(f'Unmatched End ("E") event for thread {key} at ts={ev["ts"]}')
            opened = stack.pop()
            if ev.get("name") and ev["name"] != opened["name"]:
                raise CliError(f'Mismatched End ("E") event "{ev["name"]}" closing "{opened["name"]}" on thread {key}')
            if float(ev["ts"]) < opened["start"]:
                raise CliError(f'End ("E") timestamp precedes Begin ("B") for "{opened["name"]}"')
            spans.append({
                "cat": opened["cat"],
                "end": float(ev["ts"]),
                "name": opened["name"],
                "pid": opened["pid"],
                "start": opened["start"],
                "tid": opened["tid"],
            })
            continue
        if ph in ("I", "i", "R"):
            name = ev.get("name")
            if isinstance(name, str) and name.strip():
                instants.append({
                    "cat": str(ev.get("cat") or ""),
                    "name": name,
                    "pid": pid,
                    "tid": tid,
                    "ts": float(ev["ts"]),
                })
            continue
        ignored += 1

    for key in sorted(open_stacks):
        if open_stacks[key]:
            raise CliError(f'Unclosed Begin ("B") event "{open_stacks[key][-1]["name"]}" on thread {key}')

    return {"ignored": ignored, "instants": instants, "spans": spans, "thread_names": thread_names}


def _normalize_scenario(doc: Any) -> dict[str, Any]:
    if doc is None:
        return {
            "build": None,
            "end_marker": None,
            "long_task_ms": 50,
            "main_thread_tid": None,
            "scenario": "default",
            "start_marker": None,
            "units": "ms",
        }
    if not isinstance(doc, dict):
        raise CliError("Scenario envelope must be a JSON object")
    units = doc.get("units", "ms")
    if units != "ms":
        raise CliError(f'Unsupported scenario units "{units}"; only "ms" output is supported')
    lt = doc.get("long_task_ms", 50)
    if not _is_finite_num(lt) or lt <= 0:
        raise CliError("Scenario long_task_ms must be a positive finite number")
    sm = doc.get("start_marker")
    em = doc.get("end_marker")
    if bool(sm) != bool(em):
        raise CliError("Scenario must specify both start_marker and end_marker, or neither")
    raw_sc = doc.get("scenario")
    return {
        "build": doc["build"] if isinstance(doc.get("build"), str) else None,
        "end_marker": em if isinstance(em, str) else None,
        "long_task_ms": round_num(lt, 3),
        "main_thread_tid": int(doc["main_thread_tid"]) if _is_finite_num(doc.get("main_thread_tid")) else None,
        "scenario": raw_sc.strip() if isinstance(raw_sc, str) and raw_sc.strip() else "default",
        "start_marker": sm if isinstance(sm, str) else None,
        "units": units,
    }


def _exclusive_attribution(clipped: list[dict[str, Any]]) -> list[dict[str, Any]]:
    ordered = sorted(clipped, key=lambda s: (s["start"], -s["end"], s["name"]))
    totals: dict[tuple[str, str], dict[str, Any]] = {}
    for i, parent in enumerate(ordered):
        children: list[tuple[float, float]] = []
        for j in range(i + 1, len(ordered)):
            cand = ordered[j]
            if cand["start"] >= parent["end"]:
                break
            if cand["end"] <= parent["end"]:
                children.append((cand["start"], cand["end"]))
        covered = _sum_intervals(merge_intervals(children))
        self_us = max(0.0, (parent["end"] - parent["start"]) - covered)
        key = (parent["name"], parent["cat"])
        entry = totals.setdefault(key, {"cat": parent["cat"], "count": 0, "name": parent["name"], "self_us": 0.0})
        entry["count"] += 1
        entry["self_us"] += self_us

    out = [
        {
            "cat": item["cat"],
            "count": item["count"],
            "name": item["name"],
            "self_ms": round_num(item["self_us"] / 1000.0, 3),
        }
        for item in totals.values()
    ]
    out.sort(key=lambda item: (-item["self_ms"], item["name"]))
    return out


def analyze_trace(trace_doc: Any, scenario_doc: Any = None) -> dict[str, Any]:
    scenario = _normalize_scenario(scenario_doc)
    parsed = _parse_raw_trace(trace_doc)
    spans = parsed["spans"]
    instants = parsed["instants"]
    thread_names = parsed["thread_names"]

    main_tid = scenario["main_thread_tid"]
    thread_selection = "scenario_explicit"
    if main_tid is None:
        for key in sorted(thread_names):
            tname = thread_names[key]
            if tname == "CrRendererMain" or tname.lower() == "main":
                main_tid = int(key.split(":")[1])
                thread_selection = "metadata_thread_name"
                break
    if main_tid is None:
        tids = sorted({s["tid"] for s in spans if not _is_network(s)})
        if not tids:
            raise CliError("Trace contains no non-network duration spans to select a main thread")
        main_tid = tids[0]
        thread_selection = "lowest_tid_fallback"

    if scenario["start_marker"] and scenario["end_marker"]:
        start_mark = next((i for i in instants if i["name"] == scenario["start_marker"]), None)
        end_mark = next((i for i in instants if i["name"] == scenario["end_marker"]), None)
        if not start_mark or not end_mark:
            raise CliError(
                f'Missing required scenario marker(s): start="{scenario["start_marker"]}" '
                f'({bool(start_mark)}), end="{scenario["end_marker"]}" ({bool(end_mark)})'
            )
        if end_mark["ts"] < start_mark["ts"]:
            raise CliError("Scenario end_marker timestamp precedes start_marker timestamp")
        win_start, win_end = start_mark["ts"], end_mark["ts"]
        window_source = "scenario_markers"
    else:
        if not spans:
            raise CliError("Trace contains no duration spans to determine window")
        win_start = min(s["start"] for s in spans)
        win_end = max(s["end"] for s in spans)
        window_source = "full_trace"

    main_spans: list[dict[str, Any]] = []
    network_raw: list[tuple[float, float]] = []
    total_net_events = 0

    for span in spans:
        if _is_network(span):
            total_net_events += 1
            clipped = _clip(span["start"], span["end"], win_start, win_end)
            if clipped:
                network_raw.append(clipped)
            continue
        if span["tid"] != main_tid:
            continue
        clipped = _clip(span["start"], span["end"], win_start, win_end)
        if clipped:
            main_spans.append({
                "cat": span["cat"],
                "end": clipped[1],
                "name": span["name"],
                "start": clipped[0],
            })

    merged_main = merge_intervals([(s["start"], s["end"]) for s in main_spans])
    main_busy_us = _sum_intervals(merged_main)
    duration_us = win_end - win_start
    threshold_us = scenario["long_task_ms"] * 1000.0

    long_tasks = [
        {
            "blocking_ms": round_num((e - s - threshold_us) / 1000.0, 3),
            "duration_ms": round_num((e - s) / 1000.0, 3),
            "offset_start_ms": round_num((s - win_start) / 1000.0, 3),
        }
        for s, e in merged_main
        if (e - s) >= threshold_us
    ]
    max_task_us = max((e - s for s, e in merged_main), default=0.0)
    total_blocking_us = sum(max(0.0, (e - s) - threshold_us) for s, e in merged_main)

    network_present = total_net_events > 0
    network_overlap_ms = (
        round_num(_sum_intervals(merge_intervals(network_raw)) / 1000.0, 3)
        if network_present
        else None
    )

    caveats: list[str] = []
    if network_present:
        caveats.append("Network overlap measures concurrent wall-clock intervals only, not demonstrated causality.")
    else:
        caveats.append("No network events were present in this trace; network_overlap_ms is null rather than 0.")
    if parsed["ignored"] > 0:
        caveats.append(f'Ignored {parsed["ignored"]} trace event(s) with unsupported phases outside X/B/E/I/R/M.')

    return {
        "build": scenario["build"],
        "caveats": caveats,
        "long_task_threshold_ms": scenario["long_task_ms"],
        "long_tasks": long_tasks,
        "main_thread_tid": main_tid,
        "metrics": {
            "interaction_duration_ms": round_num(duration_us / 1000.0, 3),
            "long_task_count": len(long_tasks),
            "main_thread_busy_ms": round_num(main_busy_us / 1000.0, 3),
            "max_task_ms": round_num(max_task_us / 1000.0, 3),
            "network_overlap_ms": network_overlap_ms,
            "total_blocking_time_ms": round_num(total_blocking_us / 1000.0, 3),
        },
        "network_present": network_present,
        "scenario": scenario["scenario"],
        "schema_version": 1,
        "self_time_attribution": _exclusive_attribution(main_spans),
        "span_count_in_window": len(main_spans),
        "status": "adverse" if long_tasks else "ok",
        "thread_selection": thread_selection,
        "tool": "trace",
        "units": scenario["units"],
        "window_source": window_source,
    }


def _metric_delta(before_val: Any, after_val: Any) -> dict[str, Any]:
    if before_val is None or after_val is None:
        return {"after": after_val, "before": before_val, "delta": None, "pct_change": None}
    delta = round_num(after_val - before_val, 3)
    pct = round_num(((after_val - before_val) / before_val) * 100.0, 2) if before_val > 0 else None
    return {"after": after_val, "before": before_val, "delta": delta, "pct_change": pct}


def compare_trace_summaries(before: Any, after: Any) -> dict[str, Any]:
    if not isinstance(before, dict) or before.get("tool") != "trace" or not isinstance(before.get("metrics"), dict):
        raise CliError("Before input is not a valid trace summary JSON produced by trace analyze")
    if not isinstance(after, dict) or after.get("tool") != "trace" or not isinstance(after.get("metrics"), dict):
        raise CliError("After input is not a valid trace summary JSON produced by trace analyze")
    if before.get("scenario") != after.get("scenario"):
        raise CliError(f'Cannot compare mismatched scenarios: "{before.get("scenario")}" vs "{after.get("scenario")}"')
    if before.get("units") != after.get("units"):
        raise CliError(f'Cannot compare mismatched units: "{before.get("units")}" vs "{after.get("units")}"')
    if before.get("long_task_threshold_ms") != after.get("long_task_threshold_ms"):
        raise CliError(
            f'Cannot compare mismatched long_task_threshold_ms: '
            f'{before.get("long_task_threshold_ms")} vs {after.get("long_task_threshold_ms")}'
        )

    bm, am = before["metrics"], after["metrics"]
    deltas = {
        key: _metric_delta(bm.get(key), am.get(key))
        for key in (
            "interaction_duration_ms",
            "long_task_count",
            "main_thread_busy_ms",
            "max_task_ms",
            "network_overlap_ms",
            "total_blocking_time_ms",
        )
    }
    regressed = (
        (deltas["main_thread_busy_ms"]["delta"] or 0) > 0
        or (deltas["total_blocking_time_ms"]["delta"] or 0) > 0
        or (deltas["interaction_duration_ms"]["delta"] or 0) > 0
    )
    return {
        "after_build": after.get("build"),
        "before_build": before.get("build"),
        "deltas": deltas,
        "long_task_threshold_ms": before["long_task_threshold_ms"],
        "scenario": before["scenario"],
        "schema_version": 1,
        "status": "adverse" if regressed else "ok",
        "tool": "trace",
        "units": before["units"],
    }


def render_markdown(report: dict[str, Any]) -> str:
    lines = [
        "# Interaction trace diagnostics",
        "",
        f'- Scenario: `{report["scenario"]}` ({report["units"]})',
        f'- Status: `{report["status"]}`',
    ]
    if "metrics" in report:
        m = report["metrics"]
        lines.append(f'- Interaction duration: {m["interaction_duration_ms"]} ms (`{report["window_source"]}`)')
        lines.append(f'- Main-thread busy (merged): {m["main_thread_busy_ms"]} ms (tid {report["main_thread_tid"]})')
        lines.append(
            f'- Long tasks (>= {report["long_task_threshold_ms"]} ms): {m["long_task_count"]} '
            f'(max {m["max_task_ms"]} ms, blocking {m["total_blocking_time_ms"]} ms)'
        )
        net = "not present in trace" if m["network_overlap_ms"] is None else f'{m["network_overlap_ms"]} ms'
        lines.append(f"- Network overlap: {net}")
        if report["self_time_attribution"]:
            lines.extend(["", "## Main-thread self-time attribution", "", "| Event | Category | Count | Self time (ms) |", "|---|---|---|---|"])
            for s in report["self_time_attribution"]:
                lines.append(f'| `{s["name"]}` | `{s["cat"]}` | {s["count"]} | {s["self_ms"]} |')
        if report["caveats"]:
            lines.extend(["", "## Caveats", ""])
            for c in report["caveats"]:
                lines.append(f"- {c}")
    elif "deltas" in report:
        lines.extend(["", "## Before vs after comparison", "", "| Metric | Before | After | Delta | % Change |", "|---|---|---|---|---|"])
        for key in sorted(report["deltas"]):
            d = report["deltas"][key]
            pct = "n/a" if d["pct_change"] is None else f'{d["pct_change"]}%'
            lines.append(
                f'| `{key}` | {"n/a" if d["before"] is None else d["before"]} '
                f'| {"n/a" if d["after"] is None else d["after"]} '
                f'| {"n/a" if d["delta"] is None else d["delta"]} | {pct} |'
            )
    return "\n".join(lines) + "\n"


def main() -> int:
    flags, positionals = parse_cli_args(sys.argv[1:], value_flags=("after", "before", "scenario"))
    if flags["help"] or not positionals:
        sys.stdout.write(USAGE)
        return EXIT_OK if flags["help"] else EXIT_INVALID

    command = positionals[0]
    if command in ("validate", "analyze"):
        if len(positionals) < 2:
            raise CliError(f"{command} requires a trace JSON file path")
        trace_doc = read_json_file(positionals[1], "trace JSON")
        scenario_doc = read_json_file(flags["scenario"], "scenario JSON") if flags.get("scenario") else None
        report = analyze_trace(trace_doc, scenario_doc)
        render_output(report, render_markdown, flags)
        return EXIT_FINDING if flags["strict"] and report["status"] != "ok" else EXIT_OK

    if command == "compare":
        if not flags.get("before") or not flags.get("after"):
            raise CliError("compare requires --before <summaryA.json> and --after <summaryB.json>")
        report = compare_trace_summaries(
            read_json_file(flags["before"], "before summary JSON"),
            read_json_file(flags["after"], "after summary JSON"),
        )
        render_output(report, render_markdown, flags)
        return EXIT_FINDING if flags["strict"] and report["status"] != "ok" else EXIT_OK

    raise CliError(f'Unknown subcommand: "{command}"')


if __name__ == "__main__":
    run_cli(main, USAGE)
