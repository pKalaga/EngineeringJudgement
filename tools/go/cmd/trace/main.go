package main

import (
	"fmt"
	"math"
	"os"
	"sort"
	"strconv"
	"strings"

	"github.com/pKalaga/EngineeringJudgement/tools/go/internal/cli"
)

const usage = `Usage:
  go run ./tools/go/cmd/trace validate <trace.json> [--scenario <scenario.json>] [--format json|markdown] [--output <file>] [--force] [--strict]
  go run ./tools/go/cmd/trace analyze <trace.json> [--scenario <scenario.json>] [--format json|markdown] [--output <file>] [--force] [--strict]
  go run ./tools/go/cmd/trace compare --before <summaryA.json> --after <summaryB.json> [--format json|markdown] [--output <file>] [--force] [--strict]

Deterministic Chromium Trace Event JSON subset analyzer (X and paired B/E events,
microsecond timestamps). Computes merged main-thread busy time without nested
double-counting, exclusive self-time attribution, long-task blocking, and network overlap.

Exit codes:
  0  Completed cleanly (check JSON status: ok | incomplete | adverse)
  1  Long-task stall or regression finding under --strict
  2  Unsupported trace format, unbalanced B/E events, mismatched units/scenarios, or CLI error
  3  Refused to overwrite existing --output file without --force
`

type interval struct{ s, e float64 }

func mergeIntervals(items []interval) []interval {
	valid := []interval{}
	for _, iv := range items {
		if !math.IsNaN(iv.s) && !math.IsNaN(iv.e) && iv.e > iv.s {
			valid = append(valid, iv)
		}
	}
	if len(valid) == 0 {
		return []interval{}
	}
	sort.Slice(valid, func(i, j int) bool {
		if valid[i].s != valid[j].s {
			return valid[i].s < valid[j].s
		}
		return valid[i].e < valid[j].e
	})
	merged := []interval{valid[0]}
	for _, iv := range valid[1:] {
		last := &merged[len(merged)-1]
		if iv.s <= last.e {
			if iv.e > last.e {
				last.e = iv.e
			}
		} else {
			merged = append(merged, iv)
		}
	}
	return merged
}

func sumIntervals(items []interval) float64 {
	total := 0.0
	for _, iv := range items {
		total += iv.e - iv.s
	}
	return total
}

type span struct {
	name, cat  string
	pid, tid   int
	start, end float64
}

type instant struct {
	name, cat string
	pid, tid  int
	ts        float64
}

func isNetwork(s span) bool {
	cat := strings.ToLower(s.cat)
	return strings.Contains(cat, "network") || strings.Contains(cat, "netlog") ||
		strings.HasPrefix(s.name, "Resource") || strings.HasPrefix(s.name, "Network")
}

func analyzeTrace(traceRaw, scenarioRaw any) (map[string]any, error) {
	// Normalize scenario
	scName, units := "default", "ms"
	var build, startMarker, endMarker *string
	var explicitTid *int
	longTaskMs := 50.0
	if scenarioRaw != nil {
		scObj, ok := cli.AsObject(scenarioRaw)
		if !ok {
			return nil, cli.Invalid("Scenario envelope must be a JSON object")
		}
		if u, ok := cli.AsString(scObj["units"]); ok && u != "" {
			units = u
		}
		if units != "ms" {
			return nil, cli.Invalid("Unsupported scenario units %q; only \"ms\" output is supported", units)
		}
		if scObj["long_task_ms"] != nil {
			f, ok := cli.AsFloat(scObj["long_task_ms"])
			if !ok || f <= 0 {
				return nil, cli.Invalid("Scenario long_task_ms must be a positive finite number")
			}
			longTaskMs = cli.Round(f, 3)
		}
		if s, ok := cli.AsString(scObj["scenario"]); ok && strings.TrimSpace(s) != "" {
			scName = strings.TrimSpace(s)
		}
		if s, ok := cli.AsString(scObj["build"]); ok {
			build = &s
		}
		if s, ok := cli.AsString(scObj["start_marker"]); ok && s != "" {
			startMarker = &s
		}
		if s, ok := cli.AsString(scObj["end_marker"]); ok && s != "" {
			endMarker = &s
		}
		if (startMarker != nil) != (endMarker != nil) {
			return nil, cli.Invalid("Scenario must specify both start_marker and end_marker, or neither")
		}
		if scObj["main_thread_tid"] != nil {
			n, ok := cli.AsInt(scObj["main_thread_tid"])
			if ok {
				explicitTid = &n
			}
		}
	}

	var rawEvents []any
	if arr, ok := cli.AsSlice(traceRaw); ok {
		rawEvents = arr
	} else if obj, ok := cli.AsObject(traceRaw); ok {
		if arr, ok := cli.AsSlice(obj["traceEvents"]); ok {
			rawEvents = arr
		}
	}
	if rawEvents == nil {
		return nil, cli.Invalid("Unsupported trace format: expected Chromium trace JSON array or { traceEvents: [...] }")
	}
	if len(rawEvents) == 0 {
		return nil, cli.Invalid("Trace contains no events")
	}

	type indexedEv struct {
		ev  map[string]any
		idx int
		ts  float64
	}
	indexed := make([]indexedEv, 0, len(rawEvents))
	for idx, item := range rawEvents {
		ev, ok := cli.AsObject(item)
		if !ok {
			return nil, cli.Invalid("Trace event #%d must be an object", idx+1)
		}
		ph, ok := cli.AsString(ev["ph"])
		if !ok || ph == "" {
			return nil, cli.Invalid("Trace event #%d is missing phase field \"ph\"", idx+1)
		}
		ts := -1.0
		if ph != "M" {
			f, ok := cli.AsFloat(ev["ts"])
			if !ok || f < 0 {
				return nil, cli.Invalid("Trace event #%d has invalid microsecond timestamp \"ts\"", idx+1)
			}
			ts = f
		}
		indexed = append(indexed, indexedEv{ev: ev, idx: idx, ts: ts})
	}
	sort.Slice(indexed, func(i, j int) bool {
		if indexed[i].ts != indexed[j].ts {
			return indexed[i].ts < indexed[j].ts
		}
		return indexed[i].idx < indexed[j].idx
	})

	spans := []span{}
	instants := []instant{}
	threadNames := map[string]string{}
	openStacks := map[string][]span{}
	ignored := 0

	for _, item := range indexed {
		ev := item.ev
		ph, _ := cli.AsString(ev["ph"])
		pid, _ := cli.AsInt(ev["pid"])
		tid, _ := cli.AsInt(ev["tid"])
		cat, _ := cli.AsString(ev["cat"])
		name, _ := cli.AsString(ev["name"])
		tkey := fmt.Sprintf("%d:%d", pid, tid)

		switch ph {
		case "M":
			if name == "thread_name" {
				if args, ok := cli.AsObject(ev["args"]); ok {
					if tn, ok := cli.AsString(args["name"]); ok {
						threadNames[tkey] = tn
					}
				}
			}
		case "X":
			dur, ok := cli.AsFloat(ev["dur"])
			if !ok || dur < 0 {
				return nil, cli.Invalid("Complete event #%d (%q) has invalid \"dur\"", item.idx+1, name)
			}
			if strings.TrimSpace(name) == "" {
				return nil, cli.Invalid("Complete event #%d is missing string \"name\"", item.idx+1)
			}
			spans = append(spans, span{name: name, cat: cat, pid: pid, tid: tid, start: item.ts, end: item.ts + dur})
		case "B":
			if strings.TrimSpace(name) == "" {
				return nil, cli.Invalid("Begin event #%d is missing string \"name\"", item.idx+1)
			}
			openStacks[tkey] = append(openStacks[tkey], span{name: name, cat: cat, pid: pid, tid: tid, start: item.ts})
		case "E":
			st := openStacks[tkey]
			if len(st) == 0 {
				return nil, cli.Invalid("Unmatched End (\"E\") event for thread %s at ts=%v", tkey, item.ts)
			}
			opened := st[len(st)-1]
			openStacks[tkey] = st[:len(st)-1]
			if name != "" && name != opened.name {
				return nil, cli.Invalid("Mismatched End (\"E\") event %q closing %q on thread %s", name, opened.name, tkey)
			}
			if item.ts < opened.start {
				return nil, cli.Invalid("End (\"E\") timestamp precedes Begin (\"B\") for %q", opened.name)
			}
			opened.end = item.ts
			spans = append(spans, opened)
		case "I", "i", "R":
			if strings.TrimSpace(name) != "" {
				instants = append(instants, instant{name: name, cat: cat, pid: pid, tid: tid, ts: item.ts})
			}
		default:
			ignored++
		}
	}

	stackKeys := make([]string, 0, len(openStacks))
	for k := range openStacks {
		stackKeys = append(stackKeys, k)
	}
	sort.Strings(stackKeys)
	for _, k := range stackKeys {
		if len(openStacks[k]) > 0 {
			top := openStacks[k][len(openStacks[k])-1]
			return nil, cli.Invalid("Unclosed Begin (\"B\") event %q on thread %s", top.name, k)
		}
	}

	mainTid := 0
	threadSel := "scenario_explicit"
	if explicitTid != nil {
		mainTid = *explicitTid
	} else {
		foundMeta := false
		tkeys := make([]string, 0, len(threadNames))
		for k := range threadNames {
			tkeys = append(tkeys, k)
		}
		sort.Strings(tkeys)
		for _, k := range tkeys {
			tn := threadNames[k]
			if tn == "CrRendererMain" || strings.ToLower(tn) == "main" {
				parts := strings.Split(k, ":")
				mainTid, _ = strconv.Atoi(parts[1])
				threadSel = "metadata_thread_name"
				foundMeta = true
				break
			}
		}
		if !foundMeta {
			tidSet := map[int]bool{}
			tids := []int{}
			for _, s := range spans {
				if !isNetwork(s) && !tidSet[s.tid] {
					tidSet[s.tid] = true
					tids = append(tids, s.tid)
				}
			}
			if len(tids) == 0 {
				return nil, cli.Invalid("Trace contains no non-network duration spans to select a main thread")
			}
			sort.Ints(tids)
			mainTid = tids[0]
			threadSel = "lowest_tid_fallback"
		}
	}

	var winStart, winEnd float64
	windowSource := "full_trace"
	if startMarker != nil && endMarker != nil {
		var sm, em *instant
		for i := range instants {
			if sm == nil && instants[i].name == *startMarker {
				sm = &instants[i]
			}
			if em == nil && instants[i].name == *endMarker {
				em = &instants[i]
			}
		}
		if sm == nil || em == nil {
			return nil, cli.Invalid("Missing required scenario marker(s): start=%q (%v), end=%q (%v)", *startMarker, sm != nil, *endMarker, em != nil)
		}
		if em.ts < sm.ts {
			return nil, cli.Invalid("Scenario end_marker timestamp precedes start_marker timestamp")
		}
		winStart, winEnd = sm.ts, em.ts
		windowSource = "scenario_markers"
	} else {
		if len(spans) == 0 {
			return nil, cli.Invalid("Trace contains no duration spans to determine window")
		}
		winStart, winEnd = spans[0].start, spans[0].end
		for _, s := range spans[1:] {
			if s.start < winStart {
				winStart = s.start
			}
			if s.end > winEnd {
				winEnd = s.end
			}
		}
	}

	mainSpans := []span{}
	netIntervals := []interval{}
	totalNetEvents := 0
	for _, s := range spans {
		if isNetwork(s) {
			totalNetEvents++
			cs, ce := math.Max(s.start, winStart), math.Min(s.end, winEnd)
			if ce > cs {
				netIntervals = append(netIntervals, interval{cs, ce})
			}
			continue
		}
		if s.tid != mainTid {
			continue
		}
		cs, ce := math.Max(s.start, winStart), math.Min(s.end, winEnd)
		if ce > cs {
			mainSpans = append(mainSpans, span{name: s.name, cat: s.cat, start: cs, end: ce})
		}
	}

	rawMainIv := make([]interval, len(mainSpans))
	for i, s := range mainSpans {
		rawMainIv[i] = interval{s.start, s.end}
	}
	mergedMain := mergeIntervals(rawMainIv)
	mainBusyUs := sumIntervals(mergedMain)
	threshUs := longTaskMs * 1000.0

	longTasks := []map[string]any{}
	maxTaskUs, totalBlockUs := 0.0, 0.0
	for _, iv := range mergedMain {
		d := iv.e - iv.s
		if d > maxTaskUs {
			maxTaskUs = d
		}
		if d >= threshUs {
			totalBlockUs += d - threshUs
			longTasks = append(longTasks, map[string]any{
				"blocking_ms":     cli.Round((d-threshUs)/1000.0, 3),
				"duration_ms":     cli.Round(d/1000.0, 3),
				"offset_start_ms": cli.Round((iv.s-winStart)/1000.0, 3),
			})
		}
	}

	// Self-time attribution
	ordered := append([]span(nil), mainSpans...)
	sort.Slice(ordered, func(i, j int) bool {
		if ordered[i].start != ordered[j].start {
			return ordered[i].start < ordered[j].start
		}
		if ordered[i].end != ordered[j].end {
			return ordered[i].end > ordered[j].end
		}
		return ordered[i].name < ordered[j].name
	})
	type attrRec struct {
		name, cat string
		count     int
		selfUs    float64
	}
	attrMap := map[string]*attrRec{}
	for i, parent := range ordered {
		children := []interval{}
		for j := i + 1; j < len(ordered); j++ {
			cand := ordered[j]
			if cand.start >= parent.end {
				break
			}
			if cand.end <= parent.end {
				children = append(children, interval{cand.start, cand.end})
			}
		}
		selfUs := math.Max(0, (parent.end-parent.start)-sumIntervals(mergeIntervals(children)))
		k := parent.name + "\x00" + parent.cat
		rec, ok := attrMap[k]
		if !ok {
			rec = &attrRec{name: parent.name, cat: parent.cat}
			attrMap[k] = rec
		}
		rec.count++
		rec.selfUs += selfUs
	}
	selfAttr := make([]map[string]any, 0, len(attrMap))
	for _, rec := range attrMap {
		selfAttr = append(selfAttr, map[string]any{
			"cat":     rec.cat,
			"count":   rec.count,
			"name":    rec.name,
			"self_ms": cli.Round(rec.selfUs/1000.0, 3),
		})
	}
	sort.Slice(selfAttr, func(i, j int) bool {
		a, b := selfAttr[i]["self_ms"].(float64), selfAttr[j]["self_ms"].(float64)
		if a != b {
			return a > b
		}
		return selfAttr[i]["name"].(string) < selfAttr[j]["name"].(string)
	})

	netPresent := totalNetEvents > 0
	var netOverlap any
	caveats := []string{}
	if netPresent {
		netOverlap = cli.Round(sumIntervals(mergeIntervals(netIntervals))/1000.0, 3)
		caveats = append(caveats, "Network overlap measures concurrent wall-clock intervals only, not demonstrated causality.")
	} else {
		caveats = append(caveats, "No network events were present in this trace; network_overlap_ms is null rather than 0.")
	}
	if ignored > 0 {
		caveats = append(caveats, fmt.Sprintf("Ignored %d trace event(s) with unsupported phases outside X/B/E/I/R/M.", ignored))
	}

	status := "ok"
	if len(longTasks) > 0 {
		status = "adverse"
	}

	return map[string]any{
		"build":                  build,
		"caveats":                caveats,
		"long_task_threshold_ms": longTaskMs,
		"long_tasks":             longTasks,
		"main_thread_tid":        mainTid,
		"metrics": map[string]any{
			"interaction_duration_ms": cli.Round((winEnd-winStart)/1000.0, 3),
			"long_task_count":         len(longTasks),
			"main_thread_busy_ms":     cli.Round(mainBusyUs/1000.0, 3),
			"max_task_ms":             cli.Round(maxTaskUs/1000.0, 3),
			"network_overlap_ms":      netOverlap,
			"total_blocking_time_ms":  cli.Round(totalBlockUs/1000.0, 3),
		},
		"network_present":       netPresent,
		"scenario":              scName,
		"schema_version":        1,
		"self_time_attribution": selfAttr,
		"span_count_in_window":  len(mainSpans),
		"status":                status,
		"thread_selection":      threadSel,
		"tool":                  "trace",
		"units":                 units,
		"window_source":         windowSource,
	}, nil
}

func metricDelta(bVal, aVal any) map[string]any {
	if bVal == nil || aVal == nil {
		return map[string]any{"after": aVal, "before": bVal, "delta": nil, "pct_change": nil}
	}
	bf, ok1 := cli.AsFloat(bVal)
	af, ok2 := cli.AsFloat(aVal)
	if !ok1 || !ok2 {
		return map[string]any{"after": aVal, "before": bVal, "delta": nil, "pct_change": nil}
	}
	delta := cli.Round(af-bf, 3)
	var pct any
	if bf > 0 {
		pct = cli.Round(((af-bf)/bf)*100.0, 2)
	}
	return map[string]any{"after": af, "before": bf, "delta": delta, "pct_change": pct}
}

func compareTraces(bRaw, aRaw any) (map[string]any, error) {
	b, ok1 := cli.AsObject(bRaw)
	a, ok2 := cli.AsObject(aRaw)
	if !ok1 || b["tool"] != "trace" {
		return nil, cli.Invalid("Before input is not a valid trace summary JSON produced by trace analyze")
	}
	if !ok2 || a["tool"] != "trace" {
		return nil, cli.Invalid("After input is not a valid trace summary JSON produced by trace analyze")
	}
	bm, ok1 := cli.AsObject(b["metrics"])
	am, ok2 := cli.AsObject(a["metrics"])
	if !ok1 || !ok2 {
		return nil, cli.Invalid("Trace summary is missing metrics object")
	}
	if b["scenario"] != a["scenario"] {
		return nil, cli.Invalid("Cannot compare mismatched scenarios: %q vs %q", b["scenario"], a["scenario"])
	}
	if b["units"] != a["units"] {
		return nil, cli.Invalid("Cannot compare mismatched units: %q vs %q", b["units"], a["units"])
	}
	bt, _ := cli.AsFloat(b["long_task_threshold_ms"])
	at, _ := cli.AsFloat(a["long_task_threshold_ms"])
	if bt != at {
		return nil, cli.Invalid("Cannot compare mismatched long_task_threshold_ms: %v vs %v", bt, at)
	}

	keys := []string{
		"interaction_duration_ms", "long_task_count", "main_thread_busy_ms",
		"max_task_ms", "network_overlap_ms", "total_blocking_time_ms",
	}
	deltas := map[string]any{}
	for _, k := range keys {
		deltas[k] = metricDelta(bm[k], am[k])
	}
	regressed := false
	for _, k := range []string{"main_thread_busy_ms", "total_blocking_time_ms", "interaction_duration_ms"} {
		d := deltas[k].(map[string]any)["delta"]
		if f, ok := cli.AsFloat(d); ok && f > 0 {
			regressed = true
		}
	}
	status := "ok"
	if regressed {
		status = "adverse"
	}
	return map[string]any{
		"after_build":            a["build"],
		"before_build":           b["build"],
		"deltas":                 deltas,
		"long_task_threshold_ms": bt,
		"scenario":               b["scenario"],
		"schema_version":         1,
		"status":                 status,
		"tool":                   "trace",
		"units":                  b["units"],
	}, nil
}

func renderMarkdown(v any) string {
	r := v.(map[string]any)
	lines := []string{
		"# Interaction trace diagnostics", "",
		fmt.Sprintf("- Scenario: `%s` (%s)", r["scenario"], r["units"]),
		fmt.Sprintf("- Status: `%s`", r["status"]),
	}
	if m, ok := r["metrics"].(map[string]any); ok {
		lines = append(lines,
			fmt.Sprintf("- Interaction duration: %v ms (`%s`)", m["interaction_duration_ms"], r["window_source"]),
			fmt.Sprintf("- Main-thread busy (merged): %v ms (tid %v)", m["main_thread_busy_ms"], r["main_thread_tid"]),
			fmt.Sprintf("- Long tasks (>= %v ms): %v (max %v ms, blocking %v ms)", r["long_task_threshold_ms"], m["long_task_count"], m["max_task_ms"], m["total_blocking_time_ms"]),
		)
	}
	return strings.Join(lines, "\n") + "\n"
}

func main() {
	cli.Run(func() (int, error) {
		flags, pos, err := cli.ParseArgs(os.Args[1:], cli.Spec{ValueFlags: []string{"after", "before", "scenario"}})
		if err != nil {
			return cli.ExitInvalid, err
		}
		if flags.Help || len(pos) == 0 {
			fmt.Print(usage)
			if flags.Help {
				return cli.ExitOK, nil
			}
			return cli.ExitInvalid, nil
		}
		cmd := pos[0]
		switch cmd {
		case "validate", "analyze":
			if len(pos) < 2 {
				return cli.ExitInvalid, cli.Invalid("%s requires a trace JSON file path", cmd)
			}
			tRaw, err := cli.ReadJSONFile(pos[1], "trace JSON")
			if err != nil {
				return cli.ExitInvalid, err
			}
			var sRaw any
			if flags.Values["scenario"] != "" {
				sRaw, err = cli.ReadJSONFile(flags.Values["scenario"], "scenario JSON")
				if err != nil {
					return cli.ExitInvalid, err
				}
			}
			report, err := analyzeTrace(tRaw, sRaw)
			if err != nil {
				return cli.ExitInvalid, err
			}
			if err := cli.RenderOutput(report, renderMarkdown, flags); err != nil {
				return cli.ExitInvalid, err
			}
			if flags.Strict && report["status"] != "ok" {
				return cli.ExitFinding, nil
			}
			return cli.ExitOK, nil
		case "compare":
			if flags.Values["before"] == "" || flags.Values["after"] == "" {
				return cli.ExitInvalid, cli.Invalid("compare requires --before <summaryA.json> and --after <summaryB.json>")
			}
			bRaw, err := cli.ReadJSONFile(flags.Values["before"], "before summary JSON")
			if err != nil {
				return cli.ExitInvalid, err
			}
			aRaw, err := cli.ReadJSONFile(flags.Values["after"], "after summary JSON")
			if err != nil {
				return cli.ExitInvalid, err
			}
			report, err := compareTraces(bRaw, aRaw)
			if err != nil {
				return cli.ExitInvalid, err
			}
			if err := cli.RenderOutput(report, renderMarkdown, flags); err != nil {
				return cli.ExitInvalid, err
			}
			if flags.Strict && report["status"] != "ok" {
				return cli.ExitFinding, nil
			}
			return cli.ExitOK, nil
		default:
			return cli.ExitInvalid, cli.Invalid("Unknown subcommand: %q", cmd)
		}
	}, usage)
}
