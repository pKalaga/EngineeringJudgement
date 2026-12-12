package main

import (
	"fmt"
	"os"
	"sort"
	"strings"

	"github.com/pKalaga/EngineeringJudgement/tools/go/internal/cli"
)

const usage = `Usage:
  go run ./tools/go/cmd/spec-states validate <spec.json> [--format json|markdown] [--output <file>] [--force] [--strict]
  go run ./tools/go/cmd/spec-states coverage <spec.json> [--format json|markdown] [--output <file>] [--force] [--strict]
  go run ./tools/go/cmd/spec-states render <spec.json> [--output <file>] [--force]
  go run ./tools/go/cmd/spec-states diff --before <specA.json> --after <specB.json> [--format json|markdown] [--output <file>] [--force]

Deterministic state-machine and failure-path specification checker.
Detects dangling references, unreachable states, unhandled declared failures,
required/excluded conflicts, and missing lifecycle categories (accepting explicit not_applicable).

Exit codes:
  0  Completed cleanly (check JSON status: ok | incomplete | adverse)
  1  Structural defect or incomplete coverage under --strict
  2  Invalid input, schema error, or CLI usage error
  3  Refused to overwrite existing --output file without --force
`

var (
	defaultReqCats = []string{
		"action_failed", "cancelled", "empty", "loading",
		"partial", "permission_denied", "post_success_navigation_failed",
	}
	failureCats = map[string]bool{
		"action_failed": true, "permission_denied": true, "post_success_navigation_failed": true,
	}
)

func analyzeSpec(raw any) (map[string]any, error) {
	spec, ok := cli.AsObject(raw)
	if !ok {
		return nil, cli.Invalid("Specification must be a JSON object")
	}
	if ver, ok := cli.AsInt(spec["schema_version"]); !ok || ver != 1 {
		return nil, cli.Invalid("Specification schema_version must be 1")
	}
	name, ok := cli.AsString(spec["name"])
	if !ok || strings.TrimSpace(name) == "" {
		return nil, cli.Invalid("Specification must have a non-empty string name")
	}
	initState, ok := cli.AsString(spec["initial_state"])
	if !ok || strings.TrimSpace(initState) == "" {
		return nil, cli.Invalid("Specification must declare initial_state")
	}
	rawStates, ok := cli.AsSlice(spec["states"])
	if !ok || len(rawStates) == 0 {
		return nil, cli.Invalid("Specification must contain a non-empty states array")
	}
	rawTrs, ok := cli.AsSlice(spec["transitions"])
	if !ok {
		return nil, cli.Invalid("Specification must contain a transitions array")
	}

	states := map[string]map[string]any{}
	for _, item := range rawStates {
		st, ok := cli.AsObject(item)
		if !ok {
			return nil, cli.Invalid("Each state must be an object with a non-empty string id")
		}
		sid, ok := cli.AsString(st["id"])
		if !ok || strings.TrimSpace(sid) == "" {
			return nil, cli.Invalid("Each state must be an object with a non-empty string id")
		}
		if _, dup := states[sid]; dup {
			return nil, cli.Invalid("Duplicate state id: %q", sid)
		}
		outcome, ok := cli.AsString(st["outcome"])
		if !ok || strings.TrimSpace(outcome) == "" {
			return nil, cli.Invalid("State %q must declare an observable outcome", sid)
		}
		var actor, cat any
		catStr := ""
		if a, ok := cli.AsString(st["actor"]); ok {
			actor = a
		}
		if c, ok := cli.AsString(st["category"]); ok {
			catStr = strings.TrimSpace(c)
			cat = catStr
		}
		failFlag, _ := cli.AsBool(st["failure"])
		termFlag, _ := cli.AsBool(st["terminal"])
		states[sid] = map[string]any{
			"actor":    actor,
			"category": cat,
			"failure":  failFlag || failureCats[catStr],
			"id":       sid,
			"outcome":  strings.TrimSpace(outcome),
			"terminal": termFlag,
		}
	}

	findings := []map[string]any{}
	reviewFlags := []map[string]any{}
	if _, ok := states[initState]; !ok {
		findings = append(findings, map[string]any{
			"code": "dangling_initial_state", "id": initState, "severity": "adverse",
			"message": fmt.Sprintf("initial_state %q does not exist in states", initState),
		})
	}

	transitions := []map[string]any{}
	outgoing := map[string][]map[string]any{}
	seenTr := map[string]bool{}
	for _, item := range rawTrs {
		tr, ok := cli.AsObject(item)
		if !ok {
			return nil, cli.Invalid("Each transition must be an object")
		}
		tid, ok := cli.AsString(tr["id"])
		if !ok || strings.TrimSpace(tid) == "" {
			return nil, cli.Invalid("Each transition must have a non-empty string id")
		}
		if seenTr[tid] {
			return nil, cli.Invalid("Duplicate transition id: %q", tid)
		}
		seenTr[tid] = true
		frm, ok1 := cli.AsString(tr["from"])
		to, ok2 := cli.AsString(tr["to"])
		ev, ok3 := cli.AsString(tr["event"])
		if !ok1 || !ok2 || !ok3 || strings.TrimSpace(ev) == "" {
			return nil, cli.Invalid("Transition %q must declare string from, to, and event", tid)
		}
		_, fromOK := states[frm]
		_, toOK := states[to]
		if !fromOK {
			findings = append(findings, map[string]any{
				"code": "dangling_transition_from", "id": tid, "severity": "adverse",
				"message": fmt.Sprintf("Transition %q references unknown source state %q", tid, frm),
			})
		}
		if !toOK {
			findings = append(findings, map[string]any{
				"code": "dangling_transition_to", "id": tid, "severity": "adverse",
				"message": fmt.Sprintf("Transition %q references unknown target state %q", tid, to),
			})
		}
		var guard, idem any
		if g, ok := cli.AsString(tr["guard"]); ok {
			guard = g
		}
		if idm, ok := cli.AsString(tr["idempotency"]); ok && strings.TrimSpace(idm) != "" {
			idem = strings.TrimSpace(idm)
		}
		mut, _ := cli.AsBool(tr["mutation"])
		norm := map[string]any{
			"event": strings.TrimSpace(ev), "from": frm, "guard": guard,
			"id": tid, "idempotency": idem, "mutation": mut, "to": to,
		}
		transitions = append(transitions, norm)
		if fromOK && toOK {
			outgoing[frm] = append(outgoing[frm], norm)
		}
		if mut && idem == nil {
			reviewFlags = append(reviewFlags, map[string]any{
				"code":    "mutation_without_idempotency_rule",
				"id":      tid,
				"message": fmt.Sprintf("Mutation transition %q (%s -> %s) has no declared idempotency rule; review duplicate-write behavior (not proof of a runtime defect).", tid, frm, to),
			})
		}
	}

	reachable := map[string]bool{}
	if _, ok := states[initState]; ok {
		q := []string{initState}
		reachable[initState] = true
		for len(q) > 0 {
			curr := q[0]
			q = q[1:]
			for _, tr := range outgoing[curr] {
				nxt := tr["to"].(string)
				if !reachable[nxt] {
					reachable[nxt] = true
					q = append(q, nxt)
				}
			}
		}
	}

	stateIDs := make([]string, 0, len(states))
	for id := range states {
		stateIDs = append(stateIDs, id)
	}
	sort.Strings(stateIDs)

	unreachable := []string{}
	unhandled := []string{}
	for _, id := range stateIDs {
		if !reachable[id] {
			unreachable = append(unreachable, id)
			findings = append(findings, map[string]any{
				"code": "unreachable_state", "id": id, "severity": "adverse",
				"message": fmt.Sprintf("State %q is unreachable from initial_state %q", id, initState),
			})
		}
		st := states[id]
		if st["failure"].(bool) && !st["terminal"].(bool) && len(outgoing[id]) == 0 {
			unhandled = append(unhandled, id)
			findings = append(findings, map[string]any{
				"code": "unhandled_failure_state", "id": id, "severity": "adverse",
				"message": fmt.Sprintf("Non-terminal failure state %q has no outgoing recovery or exit transition", id),
			})
		}
	}

	if exclArr, ok := cli.AsSlice(spec["excluded_states"]); ok {
		seen := map[string]bool{}
		excl := []string{}
		for _, x := range exclArr {
			s := fmt.Sprint(x)
			if !seen[s] {
				seen[s] = true
				excl = append(excl, s)
			}
		}
		sort.Strings(excl)
		for _, id := range excl {
			if _, ok := states[id]; ok {
				findings = append(findings, map[string]any{
					"code": "required_excluded_conflict", "id": id, "severity": "adverse",
					"message": fmt.Sprintf("State %q is declared active in states and also listed in excluded_states", id),
				})
			}
		}
	}

	naMap := map[string]string{}
	if naArr, ok := cli.AsSlice(spec["not_applicable"]); ok {
		for _, item := range naArr {
			obj, ok := cli.AsObject(item)
			if !ok {
				return nil, cli.Invalid("Each not_applicable entry must specify a non-empty category")
			}
			cat, ok := cli.AsString(obj["category"])
			if !ok || strings.TrimSpace(cat) == "" {
				return nil, cli.Invalid("Each not_applicable entry must specify a non-empty category")
			}
			reason, ok := cli.AsString(obj["reason"])
			if !ok || strings.TrimSpace(reason) == "" {
				return nil, cli.Invalid("not_applicable category %q must provide a non-empty reason", cat)
			}
			naMap[strings.TrimSpace(cat)] = strings.TrimSpace(reason)
		}
	}

	declCats := map[string][]string{}
	for _, id := range stateIDs {
		if c, ok := states[id]["category"].(string); ok && c != "" {
			declCats[c] = append(declCats[c], id)
		}
	}
	naKeys := make([]string, 0, len(naMap))
	for k := range naMap {
		naKeys = append(naKeys, k)
	}
	sort.Strings(naKeys)
	for _, cat := range naKeys {
		if list, ok := declCats[cat]; ok {
			sort.Strings(list)
			findings = append(findings, map[string]any{
				"code": "required_excluded_conflict", "id": cat, "severity": "adverse",
				"message": fmt.Sprintf("Category %q is both implemented by state(s) (%s) and marked not_applicable", cat, strings.Join(list, ", ")),
			})
		}
	}

	reqCats := append([]string(nil), defaultReqCats...)
	if rcArr, ok := cli.AsSlice(spec["required_categories"]); ok {
		seen := map[string]bool{}
		reqCats = []string{}
		for _, x := range rcArr {
			s := fmt.Sprint(x)
			if !seen[s] {
				seen[s] = true
				reqCats = append(reqCats, s)
			}
		}
		sort.Strings(reqCats)
	}

	catCov := []map[string]any{}
	missingCats := []string{}
	for _, cat := range reqCats {
		if list, ok := declCats[cat]; ok {
			sort.Strings(list)
			catCov = append(catCov, map[string]any{"category": cat, "reason": nil, "states": list, "status": "covered"})
		} else if reason, ok := naMap[cat]; ok {
			catCov = append(catCov, map[string]any{"category": cat, "reason": reason, "states": []string{}, "status": "not_applicable"})
		} else {
			missingCats = append(missingCats, cat)
			catCov = append(catCov, map[string]any{"category": cat, "reason": nil, "states": []string{}, "status": "missing"})
			findings = append(findings, map[string]any{
				"code": "missing_lifecycle_category", "id": cat, "severity": "incomplete",
				"message": fmt.Sprintf("Required category %q has neither a declared state nor an explicit not_applicable reason", cat),
			})
		}
	}

	sort.Slice(findings, func(i, j int) bool {
		if findings[i]["code"].(string) != findings[j]["code"].(string) {
			return findings[i]["code"].(string) < findings[j]["code"].(string)
		}
		return findings[i]["id"].(string) < findings[j]["id"].(string)
	})
	sort.Slice(reviewFlags, func(i, j int) bool {
		if reviewFlags[i]["code"].(string) != reviewFlags[j]["code"].(string) {
			return reviewFlags[i]["code"].(string) < reviewFlags[j]["code"].(string)
		}
		return reviewFlags[i]["id"].(string) < reviewFlags[j]["id"].(string)
	})
	sort.Slice(transitions, func(i, j int) bool { return transitions[i]["id"].(string) < transitions[j]["id"].(string) })

	hasAdv, hasInc := false, false
	for _, f := range findings {
		if f["severity"] == "adverse" {
			hasAdv = true
		} else if f["severity"] == "incomplete" {
			hasInc = true
		}
	}
	status := "ok"
	if hasAdv {
		status = "adverse"
	} else if hasInc {
		status = "incomplete"
	}

	sortedStates := make([]map[string]any, 0, len(stateIDs))
	for _, id := range stateIDs {
		sortedStates = append(sortedStates, states[id])
	}
	return map[string]any{
		"category_coverage":  catCov,
		"findings":           findings,
		"initial_state":      initState,
		"missing_categories": missingCats,
		"name":               strings.TrimSpace(name),
		"review_flags":       reviewFlags,
		"schema_version":     1,
		"state_count":        len(states),
		"states":             sortedStates,
		"status":             status,
		"tool":               "spec-states",
		"transition_count":   len(transitions),
		"transitions":        transitions,
		"unhandled_failures": unhandled,
		"unreachable_states": unreachable,
	}, nil
}

func diffSpecs(bRaw, aRaw any) (map[string]any, error) {
	b, err := analyzeSpec(bRaw)
	if err != nil {
		return nil, err
	}
	a, err := analyzeSpec(aRaw)
	if err != nil {
		return nil, err
	}
	idSet := func(list []map[string]any) map[string]bool {
		m := map[string]bool{}
		for _, item := range list {
			m[item["id"].(string)] = true
		}
		return m
	}
	diffSet := func(left, right map[string]bool) []string {
		out := []string{}
		for k := range left {
			if !right[k] {
				out = append(out, k)
			}
		}
		sort.Strings(out)
		return out
	}
	bs, as := idSet(b["states"].([]map[string]any)), idSet(a["states"].([]map[string]any))
	bt, at := idSet(b["transitions"].([]map[string]any)), idSet(a["transitions"].([]map[string]any))
	return map[string]any{
		"added_states":        diffSet(as, bs),
		"added_transitions":   diffSet(at, bt),
		"after_status":        a["status"],
		"before_status":       b["status"],
		"name":                a["name"],
		"removed_states":      diffSet(bs, as),
		"removed_transitions": diffSet(bt, at),
		"schema_version":      1,
		"status":              a["status"],
		"tool":                "spec-states",
	}, nil
}

func renderMarkdown(v any) string {
	r := v.(map[string]any)
	lines := []string{fmt.Sprintf("# State specification: %s", r["name"]), "", fmt.Sprintf("- Status: `%s`", r["status"])}
	if trs, ok := r["transitions"].([]map[string]any); ok {
		lines = append(lines,
			fmt.Sprintf("- Initial state: `%s`", r["initial_state"]),
			fmt.Sprintf("- States: %v, transitions: %v", r["state_count"], r["transition_count"]),
			"", "## State diagram", "", "```mermaid", "stateDiagram-v2",
			fmt.Sprintf("  [*] --> %s", r["initial_state"]),
		)
		for _, tr := range trs {
			lbl := tr["event"].(string)
			if g, ok := tr["guard"].(string); ok && g != "" {
				lbl = fmt.Sprintf("%s [%s]", lbl, g)
			}
			lines = append(lines, fmt.Sprintf("  %s --> %s: %s", tr["from"], tr["to"], lbl))
		}
		for _, st := range r["states"].([]map[string]any) {
			if st["terminal"].(bool) {
				lines = append(lines, fmt.Sprintf("  %s --> [*]", st["id"]))
			}
		}
		lines = append(lines, "```")
	}
	return strings.Join(lines, "\n") + "\n"
}

func main() {
	cli.Run(func() (int, error) {
		flags, pos, err := cli.ParseArgs(os.Args[1:], cli.Spec{ValueFlags: []string{"after", "before"}})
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
		case "validate", "coverage", "render":
			if len(pos) < 2 {
				return cli.ExitInvalid, cli.Invalid("%s requires a specification JSON file path", cmd)
			}
			raw, err := cli.ReadJSONFile(pos[1], "specification JSON")
			if err != nil {
				return cli.ExitInvalid, err
			}
			report, err := analyzeSpec(raw)
			if err != nil {
				return cli.ExitInvalid, err
			}
			eff := flags
			if cmd == "render" {
				eff.Format = "markdown"
			}
			if err := cli.RenderOutput(report, renderMarkdown, eff); err != nil {
				return cli.ExitInvalid, err
			}
			if flags.Strict && report["status"] != "ok" {
				return cli.ExitFinding, nil
			}
			return cli.ExitOK, nil
		case "diff":
			if flags.Values["before"] == "" || flags.Values["after"] == "" {
				return cli.ExitInvalid, cli.Invalid("diff requires --before <specA.json> and --after <specB.json>")
			}
			bRaw, err := cli.ReadJSONFile(flags.Values["before"], "before spec JSON")
			if err != nil {
				return cli.ExitInvalid, err
			}
			aRaw, err := cli.ReadJSONFile(flags.Values["after"], "after spec JSON")
			if err != nil {
				return cli.ExitInvalid, err
			}
			report, err := diffSpecs(bRaw, aRaw)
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
