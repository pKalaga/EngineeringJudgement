package main

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"sort"
	"strings"
	"time"

	"github.com/pKalaga/EngineeringJudgement/tools/go/internal/cli"
)

const usage = `Usage:
  go run ./tools/go/cmd/timeline validate <events.jsonl|json> [--map <map.json>] [--format json|markdown] [--output <file>] [--force] [--strict]
  go run ./tools/go/cmd/timeline timeline <events.jsonl|json> [--map <map.json>] [--format json|markdown] [--output <file>] [--force] [--strict]
  go run ./tools/go/cmd/timeline compare <events.jsonl|json> --hypotheses <hypotheses.json> [--map <map.json>] [--format json|markdown] [--output <file>] [--force] [--strict]

Deterministic failure-timeline reconstruction and hypothesis comparison.
Preserves per-clock domains and never infers cross-clock causality or root causes.

Exit codes:
  0  Completed cleanly (check JSON status: ok | incomplete | adverse)
  1  Anomalies, contradicted/unresolved hypotheses, or clock caveats under --strict
  2  Invalid input, malformed JSON/JSONL, or CLI usage error
  3  Refused to overwrite existing --output file without --force
`

var (
	completePhases = map[string]bool{"applied": true, "complete": true, "response": true}
	openPhases     = map[string]bool{"acquire": true, "open": true, "start": true, "subscribe": true}
	startPhases    = map[string]bool{"acquire": true, "open": true, "request": true, "start": true, "subscribe": true}
	closePhases    = map[string]bool{"close": true, "dispose": true, "end": true, "release": true, "unsubscribe": true}
)

type normEvent struct {
	Clock      string  `json:"clock"`
	Detail     any     `json:"detail"`
	Event      string  `json:"event"`
	InputIndex int     `json:"input_index"`
	Phase      *string `json:"phase"`
	RequestID  *string `json:"request_id"`
	ResourceID *string `json:"resource_id"`
	Seq        *int    `json:"seq"`
	Source     string  `json:"source"`
	Stream     *string `json:"stream"`
	Ts         any     `json:"ts"`
	TsMs       int64   `json:"ts_ms"`
}

func parseEventsText(text, label string) ([]map[string]any, error) {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return nil, cli.Invalid("Empty %s input", label)
	}
	if strings.HasPrefix(trimmed, "[") {
		var raw []any
		dec := json.NewDecoder(strings.NewReader(trimmed))
		dec.UseNumber()
		if err := dec.Decode(&raw); err != nil {
			return nil, cli.Invalid("Invalid JSON array in %s: %v", label, err)
		}
		if len(raw) == 0 {
			return nil, cli.Invalid("%s JSON array must be non-empty", label)
		}
		out := make([]map[string]any, 0, len(raw))
		for i, item := range raw {
			obj, ok := cli.AsObject(item)
			if !ok {
				return nil, cli.Invalid("Event #%d must be a JSON object", i+1)
			}
			out = append(out, obj)
		}
		return out, nil
	}

	out := []map[string]any{}
	lineIdx := 0
	for _, line := range strings.Split(trimmed, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		lineIdx++
		var v any
		dec := json.NewDecoder(strings.NewReader(line))
		dec.UseNumber()
		if err := dec.Decode(&v); err != nil {
			return nil, cli.Invalid("Invalid JSONL at line %d in %s: %v", lineIdx, label, err)
		}
		obj, ok := cli.AsObject(v)
		if !ok {
			return nil, cli.Invalid("Invalid JSONL at line %d in %s: expected JSON object", lineIdx, label)
		}
		out = append(out, obj)
	}
	if len(out) == 0 {
		return nil, cli.Invalid("%s contains no event records", label)
	}
	return out, nil
}

func parseTsMs(raw any, idx int) (int64, error) {
	if f, ok := cli.AsFloat(raw); ok {
		return int64(math.Round(f)), nil
	}
	if s, ok := cli.AsString(raw); ok && strings.TrimSpace(s) != "" {
		s = strings.TrimSpace(s)
		formats := []string{
			time.RFC3339Nano,
			time.RFC3339,
			"2006-01-02T15:04:05.999999999",
			"2006-01-02T15:04:05",
		}
		for _, layout := range formats {
			if t, err := time.Parse(layout, s); err == nil {
				return t.UnixMilli(), nil
			}
		}
		return 0, cli.Invalid("Event #%d has unparseable timestamp %q", idx+1, s)
	}
	return 0, cli.Invalid("Event #%d is missing a valid timestamp", idx+1)
}

func strPtr(v any) *string {
	if v == nil {
		return nil
	}
	s := fmt.Sprint(v)
	return &s
}

func buildTimeline(rows []map[string]any, fieldMap map[string]string) (map[string]any, map[string][]normEvent, error) {
	key := func(name string) string {
		if v, ok := fieldMap[name]; ok && v != "" {
			return v
		}
		return name
	}

	events := make([]normEvent, 0, len(rows))
	for idx, row := range rows {
		tsRaw := row[key("ts")]
		tsMs, err := parseTsMs(tsRaw, idx)
		if err != nil {
			return nil, nil, err
		}
		evName, ok := cli.AsString(row[key("event")])
		if !ok || strings.TrimSpace(evName) == "" {
			return nil, nil, cli.Invalid("Event #%d is missing non-empty string field %q", idx+1, key("event"))
		}
		clock := "default"
		if s, ok := cli.AsString(row[key("clock")]); ok && strings.TrimSpace(s) != "" {
			clock = strings.TrimSpace(s)
		}
		source := clock
		if s, ok := cli.AsString(row[key("source")]); ok && strings.TrimSpace(s) != "" {
			source = strings.TrimSpace(s)
		}
		var seqPtr *int
		if seqRaw, exists := row[key("seq")]; exists && seqRaw != nil {
			n, ok := cli.AsInt(seqRaw)
			if !ok {
				return nil, nil, cli.Invalid("Event #%d field %q must be an integer when present", idx+1, key("seq"))
			}
			seqPtr = &n
		}
		var phasePtr *string
		if p, ok := cli.AsString(row[key("phase")]); ok && strings.TrimSpace(p) != "" {
			low := strings.ToLower(strings.TrimSpace(p))
			phasePtr = &low
		}
		events = append(events, normEvent{
			Clock:      clock,
			Detail:     row[key("detail")],
			Event:      strings.TrimSpace(evName),
			InputIndex: idx,
			Phase:      phasePtr,
			RequestID:  strPtr(row[key("request_id")]),
			ResourceID: strPtr(row[key("resource_id")]),
			Seq:        seqPtr,
			Source:     source,
			Stream:     strPtr(row[key("stream")]),
			Ts:         tsRaw,
			TsMs:       tsMs,
		})
	}

	byClock := map[string][]normEvent{}
	for _, ev := range events {
		byClock[ev.Clock] = append(byClock[ev.Clock], ev)
	}
	clocks := make([]string, 0, len(byClock))
	for c := range byClock {
		clocks = append(clocks, c)
	}
	sort.Strings(clocks)

	timelinesByClock := map[string][]normEvent{}
	anomalies := []map[string]any{}

	for _, clock := range clocks {
		ordered := append([]normEvent(nil), byClock[clock]...)
		sort.Slice(ordered, func(i, j int) bool {
			a, b := ordered[i], ordered[j]
			if a.TsMs != b.TsMs {
				return a.TsMs < b.TsMs
			}
			aSeq, bSeq := math.MaxInt, math.MaxInt
			if a.Seq != nil {
				aSeq = *a.Seq
			}
			if b.Seq != nil {
				bSeq = *b.Seq
			}
			if aSeq != bSeq {
				return aSeq < bSeq
			}
			if a.Event != b.Event {
				return a.Event < b.Event
			}
			return a.InputIndex < b.InputIndex
		})
		timelinesByClock[clock] = ordered

		maxCompleted := map[string]normEvent{}
		for _, ev := range ordered {
			if ev.Stream != nil && ev.Seq != nil && ev.Phase != nil && completePhases[*ev.Phase] {
				if seen, ok := maxCompleted[*ev.Stream]; ok && *ev.Seq < *seen.Seq {
					anomalies = append(anomalies, map[string]any{
						"clock":       clock,
						"detail":      fmt.Sprintf("Stream %q completed seq %d (%s) after newer seq %d (%s)", *ev.Stream, *ev.Seq, ev.Event, *seen.Seq, seen.Event),
						"earlier_seq": *ev.Seq,
						"newer_seq":   *seen.Seq,
						"stream":      *ev.Stream,
						"type":        "reversed_async_response",
					})
				} else if !ok || *ev.Seq > *seen.Seq {
					maxCompleted[*ev.Stream] = ev
				}
			}
		}

		openRes := map[string]normEvent{}
		for _, ev := range ordered {
			if ev.ResourceID == nil || ev.Phase == nil {
				continue
			}
			if openPhases[*ev.Phase] {
				openRes[*ev.ResourceID] = ev
			} else if closePhases[*ev.Phase] {
				delete(openRes, *ev.ResourceID)
			}
		}
		resIDs := make([]string, 0, len(openRes))
		for id := range openRes {
			resIDs = append(resIDs, id)
		}
		sort.Strings(resIDs)
		for _, id := range resIDs {
			opened := openRes[id]
			anomalies = append(anomalies, map[string]any{
				"clock":        clock,
				"detail":       fmt.Sprintf("Resource %q entered phase %q (%s) without a matching close/dispose event", id, *opened.Phase, opened.Event),
				"opened_event": opened.Event,
				"resource_id":  id,
				"type":         "unclosed_lifecycle",
			})
		}

		seqGroups := map[string][]normEvent{}
		for _, ev := range ordered {
			if ev.Stream != nil && ev.Seq != nil && ev.Phase != nil && startPhases[*ev.Phase] {
				k := *ev.Stream + "::" + *ev.Phase
				seqGroups[k] = append(seqGroups[k], ev)
			}
		}
		groupKeys := make([]string, 0, len(seqGroups))
		for k := range seqGroups {
			groupKeys = append(groupKeys, k)
		}
		sort.Strings(groupKeys)
		for _, k := range groupKeys {
			list := append([]normEvent(nil), seqGroups[k]...)
			sort.Slice(list, func(i, j int) bool { return *list[i].Seq < *list[j].Seq })
			for i := 1; i < len(list); i++ {
				if *list[i].Seq > *list[i-1].Seq && list[i].TsMs < list[i-1].TsMs {
					anomalies = append(anomalies, map[string]any{
						"clock":       clock,
						"detail":      fmt.Sprintf("Within %q, higher seq %d has earlier timestamp than seq %d", k, *list[i].Seq, *list[i-1].Seq),
						"earlier_seq": *list[i-1].Seq,
						"higher_seq":  *list[i].Seq,
						"stream":      *list[i].Stream,
						"type":        "clock_regression",
					})
				}
			}
		}
	}

	sort.Slice(anomalies, func(i, j int) bool {
		a, b := anomalies[i], anomalies[j]
		if a["type"].(string) != b["type"].(string) {
			return a["type"].(string) < b["type"].(string)
		}
		if a["clock"].(string) != b["clock"].(string) {
			return a["clock"].(string) < b["clock"].(string)
		}
		return a["detail"].(string) < b["detail"].(string)
	})

	clockUnc := len(clocks) > 1
	caveats := []string{}
	if clockUnc {
		caveats = append(caveats, fmt.Sprintf(
			"Events span %d distinct clocks (%s); cross-clock causal ordering cannot be inferred from raw timestamps.",
			len(clocks), strings.Join(clocks, ", "),
		))
	}
	status := "ok"
	if len(anomalies) > 0 {
		status = "adverse"
	} else if clockUnc {
		status = "incomplete"
	}

	return map[string]any{
		"anomalies":          anomalies,
		"caveats":            caveats,
		"clock_uncertainty":  clockUnc,
		"clocks":             clocks,
		"event_count":        len(events),
		"schema_version":     1,
		"status":             status,
		"timelines_by_clock": timelinesByClock,
		"tool":               "timeline",
	}, timelinesByClock, nil
}

func matchesFilter(ev normEvent, flt map[string]any) bool {
	if s, ok := cli.AsString(flt["event"]); ok && s != "" && ev.Event != s {
		return false
	}
	if s, ok := cli.AsString(flt["clock"]); ok && s != "" && ev.Clock != s {
		return false
	}
	if s, ok := cli.AsString(flt["source"]); ok && s != "" && ev.Source != s {
		return false
	}
	if s, ok := cli.AsString(flt["phase"]); ok && s != "" && (ev.Phase == nil || *ev.Phase != s) {
		return false
	}
	if s, ok := cli.AsString(flt["stream"]); ok && s != "" && (ev.Stream == nil || *ev.Stream != s) {
		return false
	}
	if s, ok := cli.AsString(flt["resource_id"]); ok && s != "" && (ev.ResourceID == nil || *ev.ResourceID != s) {
		return false
	}
	if flt["seq"] != nil {
		if n, ok := cli.AsInt(flt["seq"]); ok && (ev.Seq == nil || *ev.Seq != n) {
			return false
		}
	}
	return true
}

func compareHypotheses(rows []map[string]any, hypRaw any, fieldMap map[string]string) (map[string]any, error) {
	tl, byClock, err := buildTimeline(rows, fieldMap)
	if err != nil {
		return nil, err
	}
	hypDoc, ok := cli.AsObject(hypRaw)
	if !ok {
		return nil, cli.Invalid("Hypotheses input must be a JSON object")
	}
	if ver, ok := cli.AsInt(hypDoc["schema_version"]); !ok || ver != 1 {
		return nil, cli.Invalid("Hypotheses schema_version must be 1")
	}
	rawHyps, ok := cli.AsSlice(hypDoc["hypotheses"])
	if !ok || len(rawHyps) == 0 {
		return nil, cli.Invalid("Hypotheses input must contain a non-empty hypotheses array")
	}

	var attemptLimit any
	attemptLimitInt := 0
	hasLimit := false
	if hypDoc["attempt_limit"] != nil {
		n, ok := cli.AsInt(hypDoc["attempt_limit"])
		if !ok || n < 1 {
			return nil, cli.Invalid("attempt_limit must be a positive integer when provided")
		}
		attemptLimit = n
		attemptLimitInt = n
		hasLimit = true
	}
	attemptsUsed := 0
	if hypDoc["attempts_used"] != nil {
		n, ok := cli.AsInt(hypDoc["attempts_used"])
		if !ok || n < 0 {
			return nil, cli.Invalid("attempts_used must be a non-negative integer")
		}
		attemptsUsed = n
	}

	clocks := tl["clocks"].([]string)
	allEvents := []normEvent{}
	for _, c := range clocks {
		allEvents = append(allEvents, byClock[c]...)
	}
	anomalies := tl["anomalies"].([]map[string]any)

	seenIDs := map[string]bool{}
	evals := []map[string]any{}

	for _, item := range rawHyps {
		hObj, ok := cli.AsObject(item)
		if !ok {
			return nil, cli.Invalid("Each hypothesis must be an object")
		}
		hid, ok := cli.AsString(hObj["id"])
		if !ok || strings.TrimSpace(hid) == "" {
			return nil, cli.Invalid("Each hypothesis must have a non-empty string id")
		}
		if seenIDs[hid] {
			return nil, cli.Invalid("Duplicate hypothesis id: %q", hid)
		}
		seenIDs[hid] = true
		rawPreds, ok := cli.AsSlice(hObj["predictions"])
		if !ok || len(rawPreds) == 0 {
			return nil, cli.Invalid("Hypothesis %q must declare at least one prediction", hid)
		}

		preds := []map[string]any{}
		for _, pItem := range rawPreds {
			pObj, ok := cli.AsObject(pItem)
			if !ok {
				return nil, cli.Invalid("Each prediction must be an object")
			}
			pid, ok := cli.AsString(pObj["id"])
			if !ok || strings.TrimSpace(pid) == "" {
				return nil, cli.Invalid("Each hypothesis prediction must have a non-empty string id")
			}
			ptype, _ := cli.AsString(pObj["type"])
			expInLog, _ := cli.AsBool(pObj["expected_in_log"])

			switch ptype {
			case "event_present":
				cnt := 0
				for _, ev := range allEvents {
					if matchesFilter(ev, pObj) {
						cnt++
					}
				}
				evName, _ := cli.AsString(pObj["event"])
				if cnt > 0 {
					preds = append(preds, map[string]any{"id": pid, "outcome": "supported", "reason": fmt.Sprintf("Observed %d matching event(s)", cnt), "type": ptype})
				} else if expInLog {
					preds = append(preds, map[string]any{"id": pid, "outcome": "contradicted", "reason": fmt.Sprintf("Expected event %q was not observed in captured log", evName), "type": ptype})
				} else {
					preds = append(preds, map[string]any{"id": pid, "outcome": "unobserved", "reason": fmt.Sprintf("No matching %q event present in captured log", evName), "type": ptype})
				}
			case "event_absent":
				cnt := 0
				for _, ev := range allEvents {
					if matchesFilter(ev, pObj) {
						cnt++
					}
				}
				evName, _ := cli.AsString(pObj["event"])
				if cnt > 0 {
					preds = append(preds, map[string]any{"id": pid, "outcome": "contradicted", "reason": fmt.Sprintf("Forbidden event %q was observed %d time(s)", evName, cnt), "type": ptype})
				} else {
					preds = append(preds, map[string]any{"id": pid, "outcome": "supported", "reason": fmt.Sprintf("Event %q was not observed in captured log", evName), "type": ptype})
				}
			case "anomaly_present":
				aType, _ := cli.AsString(pObj["anomaly"])
				aClock, _ := cli.AsString(pObj["clock"])
				var found map[string]any
				for _, a := range anomalies {
					if a["type"].(string) == aType && (aClock == "" || a["clock"].(string) == aClock) {
						found = a
						break
					}
				}
				if found != nil {
					preds = append(preds, map[string]any{"id": pid, "outcome": "supported", "reason": found["detail"].(string), "type": ptype})
				} else if expInLog {
					preds = append(preds, map[string]any{"id": pid, "outcome": "contradicted", "reason": fmt.Sprintf("Expected anomaly %q was not detected", aType), "type": ptype})
				} else {
					preds = append(preds, map[string]any{"id": pid, "outcome": "unobserved", "reason": fmt.Sprintf("Anomaly %q was not detected in captured log", aType), "type": ptype})
				}
			case "order_before":
				f1, ok1 := cli.AsObject(pObj["first"])
				f2, ok2 := cli.AsObject(pObj["second"])
				if !ok1 || !ok2 {
					return nil, cli.Invalid("Prediction %q of type order_before requires first and second event filters", pid)
				}
				var m1, m2 *normEvent
				for i := range allEvents {
					if m1 == nil && matchesFilter(allEvents[i], f1) {
						m1 = &allEvents[i]
					}
					if m2 == nil && matchesFilter(allEvents[i], f2) {
						m2 = &allEvents[i]
					}
				}
				if m1 == nil || m2 == nil {
					preds = append(preds, map[string]any{"id": pid, "outcome": "unobserved", "reason": "One or both events for order_before were not observed", "type": ptype})
				} else if m1.Clock != m2.Clock {
					preds = append(preds, map[string]any{"id": pid, "outcome": "incomparable_clocks", "reason": fmt.Sprintf("Cannot compare order across distinct clocks %q and %q", m1.Clock, m2.Clock), "type": ptype})
				} else {
					cEvents := byClock[m1.Clock]
					i1, i2 := -1, -1
					for idx, e := range cEvents {
						if i1 == -1 && e.InputIndex == m1.InputIndex {
							i1 = idx
						}
						if i2 == -1 && e.InputIndex == m2.InputIndex {
							i2 = idx
						}
					}
					if i1 < i2 {
						preds = append(preds, map[string]any{"id": pid, "outcome": "supported", "reason": fmt.Sprintf("Observed in order on clock %q", m1.Clock), "type": ptype})
					} else {
						preds = append(preds, map[string]any{"id": pid, "outcome": "contradicted", "reason": fmt.Sprintf("Observed in reverse order on clock %q", m1.Clock), "type": ptype})
					}
				}
			default:
				return nil, cli.Invalid("Unsupported prediction type: %q", ptype)
			}
		}

		sort.Slice(preds, func(i, j int) bool { return preds[i]["id"].(string) < preds[j]["id"].(string) })
		hasCon, hasSup := false, false
		for _, p := range preds {
			if p["outcome"] == "contradicted" {
				hasCon = true
			}
			if p["outcome"] == "supported" {
				hasSup = true
			}
		}
		assessment := "unresolved"
		if hasCon {
			assessment = "contradicted"
		} else if hasSup {
			assessment = "plausible"
		}
		summary, _ := cli.AsString(hObj["summary"])
		evals = append(evals, map[string]any{
			"assessment":  assessment,
			"id":          hid,
			"predictions": preds,
			"summary":     summary,
		})
	}

	sort.Slice(evals, func(i, j int) bool { return evals[i]["id"].(string) < evals[j]["id"].(string) })
	remainingIDs := []string{}
	discChecks := []map[string]any{}
	for _, h := range evals {
		if h["assessment"] == "contradicted" {
			continue
		}
		remainingIDs = append(remainingIDs, h["id"].(string))
		for _, p := range h["predictions"].([]map[string]any) {
			if p["outcome"] == "unobserved" || p["outcome"] == "incomparable_clocks" {
				discChecks = append(discChecks, map[string]any{
					"hypothesis_id": h["id"],
					"prediction_id": p["id"],
					"reason":        p["reason"],
				})
			}
		}
	}

	limitReached := hasLimit && attemptsUsed >= attemptLimitInt
	caveats := append([]string{}, tl["caveats"].([]string)...)
	caveats = append(caveats, "Predictions matching captured logs mark a hypothesis plausible, never automatically proven.")
	if limitReached {
		caveats = append(caveats, fmt.Sprintf("Declared attempt limit reached (%d/%d); pause and review assumptions before another fix attempt.", attemptsUsed, attemptLimitInt))
	}

	status := "ok"
	if limitReached || len(remainingIDs) == 0 || len(anomalies) > 0 {
		status = "adverse"
	} else if len(remainingIDs) > 1 || len(discChecks) > 0 || tl["clock_uncertainty"].(bool) {
		status = "incomplete"
	}

	return map[string]any{
		"anomalies": anomalies,
		"attempt_budget": map[string]any{
			"attempt_limit":         attemptLimit,
			"attempt_limit_reached": limitReached,
			"attempts_used":         attemptsUsed,
		},
		"caveats":                  caveats,
		"clock_uncertainty":        tl["clock_uncertainty"],
		"clocks":                   clocks,
		"discriminating_checks":    discChecks,
		"event_count":              tl["event_count"],
		"hypotheses":               evals,
		"remaining_hypothesis_ids": remainingIDs,
		"schema_version":           1,
		"status":                   status,
		"tool":                     "timeline",
	}, nil
}

func renderMarkdown(v any) string {
	r := v.(map[string]any)
	clocks := r["clocks"].([]string)
	clockParts := make([]string, len(clocks))
	for i, c := range clocks {
		clockParts[i] = "`" + c + "`"
	}
	lines := []string{
		"# Failure timeline report", "",
		fmt.Sprintf("- Status: `%s`", r["status"]),
		fmt.Sprintf("- Events: %v across clocks: %s", r["event_count"], strings.Join(clockParts, ", ")),
		fmt.Sprintf("- Multi-clock uncertainty: `%v`", r["clock_uncertainty"]),
	}
	if anomalies, ok := r["anomalies"].([]map[string]any); ok && len(anomalies) > 0 {
		lines = append(lines, "", "## Detected anomalies", "")
		for _, a := range anomalies {
			lines = append(lines, fmt.Sprintf("- [`%s` / `%s`] %s", a["type"], a["clock"], a["detail"]))
		}
	}
	if hyps, ok := r["hypotheses"].([]map[string]any); ok {
		lines = append(lines, "", "## Hypothesis comparison", "", "| Hypothesis | Assessment | Supported | Contradicted | Unobserved/Incomparable |", "|---|---|---|---|---|")
		for _, h := range hyps {
			sup, con := 0, 0
			preds := h["predictions"].([]map[string]any)
			for _, p := range preds {
				if p["outcome"] == "supported" {
					sup++
				} else if p["outcome"] == "contradicted" {
					con++
				}
			}
			lines = append(lines, fmt.Sprintf("| `%s` | `%s` | %d | %d | %d |", h["id"], h["assessment"], sup, con, len(preds)-sup-con))
		}
	}
	if caveats, ok := r["caveats"].([]string); ok && len(caveats) > 0 {
		lines = append(lines, "", "## Caveats", "")
		for _, c := range caveats {
			lines = append(lines, "- "+c)
		}
	}
	return strings.Join(lines, "\n") + "\n"
}

func main() {
	cli.Run(func() (int, error) {
		flags, pos, err := cli.ParseArgs(os.Args[1:], cli.Spec{ValueFlags: []string{"hypotheses", "map"}})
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
		if len(pos) < 2 {
			return cli.ExitInvalid, cli.Invalid("Subcommand %q requires an events JSON or JSONL file", cmd)
		}
		fieldMap := map[string]string{}
		if flags.Values["map"] != "" {
			rawMap, err := cli.ReadJSONFile(flags.Values["map"], "field map JSON")
			if err != nil {
				return cli.ExitInvalid, err
			}
			obj, ok := cli.AsObject(rawMap)
			if !ok {
				return cli.ExitInvalid, cli.Invalid("Field map must be a JSON object")
			}
			for k, v := range obj {
				if s, ok := cli.AsString(v); ok {
					fieldMap[k] = s
				}
			}
		}
		text, err := cli.ReadTextFile(pos[1], "events")
		if err != nil {
			return cli.ExitInvalid, err
		}
		rows, err := parseEventsText(text, pos[1])
		if err != nil {
			return cli.ExitInvalid, err
		}

		switch cmd {
		case "validate", "timeline":
			report, _, err := buildTimeline(rows, fieldMap)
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
			if flags.Values["hypotheses"] == "" {
				return cli.ExitInvalid, cli.Invalid("compare requires --hypotheses <file>")
			}
			hypRaw, err := cli.ReadJSONFile(flags.Values["hypotheses"], "hypotheses JSON")
			if err != nil {
				return cli.ExitInvalid, err
			}
			report, err := compareHypotheses(rows, hypRaw, fieldMap)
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
