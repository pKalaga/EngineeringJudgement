package main

import (
	"fmt"
	"math"
	"os"
	"sort"
	"strings"

	"github.com/pKalaga/EngineeringJudgement/tools/go/internal/cli"
	"github.com/pKalaga/EngineeringJudgement/tools/go/internal/graph"
)

const usage = `Usage:
  go run ./tools/go/cmd/tradeoffs validate <portfolio.json> [--format json|markdown] [--output <file>] [--force] [--strict]
  go run ./tools/go/cmd/tradeoffs analyze <portfolio.json> [--format json|markdown] [--output <file>] [--force] [--strict]
  go run ./tools/go/cmd/tradeoffs sensitivity <portfolio.json> [--format json|markdown] [--output <file>] [--force] [--strict]

Deterministic portfolio capacity, dependency cycle, rank-vs-delivery-sequence,
and user-supplied weight sensitivity calculator. Never invents weights or fills
missing scores with zero.

Exit codes:
  0  Completed cleanly (check JSON status: ok | incomplete | adverse)
  1  Over-capacity, dependency cycles, missing dependencies, or missing scores under --strict
  2  Invalid input, schema error, or CLI usage error
  3  Refused to overwrite existing --output file without --force
`

var (
	validBuckets  = map[string]bool{"candidate": true, "committed": true, "excluded": true, "option": true}
	activeBuckets = map[string]bool{"candidate": true, "committed": true}
)

type weightInfo struct {
	keys       []string
	normalized map[string]float64
	sum        float64
}

func validateWeights(raw any, label string) (*weightInfo, error) {
	obj, ok := cli.AsObject(raw)
	if !ok || len(obj) == 0 {
		return nil, cli.Invalid("%s must be a non-empty JSON object mapping criterion -> non-negative weight", label)
	}
	keys := make([]string, 0, len(obj))
	for k := range obj {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	norm := map[string]float64{}
	sum := 0.0
	for _, k := range keys {
		v, ok := cli.AsFloat(obj[k])
		if !ok || v < 0 {
			return nil, cli.Invalid("%s[%q] must be a non-negative finite number", label, k)
		}
		sum += v
		norm[k] = cli.Round(v, 6)
	}
	if sum <= 0 {
		return nil, cli.Invalid("%s sum must be greater than 0", label)
	}
	return &weightInfo{keys: keys, normalized: norm, sum: sum}, nil
}

type optRec struct {
	id              string
	title           string
	bucket          string
	capacity        *float64
	dependsOn       []string
	exclusionReason *string
	priorityRank    *int
	scores          map[string]any
}

func scoreOptions(opts []optRec, w *weightInfo) ([]map[string]any, map[string]*float64) {
	missingList := []map[string]any{}
	scores := map[string]*float64{}
	for _, opt := range opts {
		if w == nil {
			scores[opt.id] = nil
			continue
		}
		missing := []string{}
		total := 0.0
		for _, k := range w.keys {
			var v float64
			var ok bool
			if opt.scores != nil {
				v, ok = cli.AsFloat(opt.scores[k])
			}
			if !ok {
				missing = append(missing, k)
			} else {
				total += v * (w.normalized[k] / w.sum)
			}
		}
		if len(missing) > 0 {
			if opt.bucket != "excluded" {
				missingList = append(missingList, map[string]any{"missing_criteria": missing, "option_id": opt.id})
			}
			scores[opt.id] = nil
			continue
		}
		r := cli.Round(total, 4)
		scores[opt.id] = &r
	}
	return missingList, scores
}

func analyzePortfolio(raw any) (map[string]any, []optRec, *weightInfo, error) {
	doc, ok := cli.AsObject(raw)
	if !ok {
		return nil, nil, nil, cli.Invalid("Portfolio must be a JSON object")
	}
	if ver, ok := cli.AsInt(doc["schema_version"]); !ok || ver != 1 {
		return nil, nil, nil, cli.Invalid("Portfolio schema_version must be 1")
	}
	name, ok := cli.AsString(doc["name"])
	if !ok || strings.TrimSpace(name) == "" {
		return nil, nil, nil, cli.Invalid("Portfolio must declare a non-empty string name")
	}
	rawOpts, ok := cli.AsSlice(doc["options"])
	if !ok || len(rawOpts) == 0 {
		return nil, nil, nil, cli.Invalid("Portfolio must contain a non-empty options array")
	}

	var capLimit *float64
	if doc["capacity_limit"] != nil {
		f, ok := cli.AsFloat(doc["capacity_limit"])
		if !ok || f < 0 {
			return nil, nil, nil, cli.Invalid("capacity_limit must be a non-negative finite number when provided")
		}
		r := cli.Round(f, 3)
		capLimit = &r
	}
	var wInfo *weightInfo
	if doc["weights"] != nil {
		var err error
		wInfo, err = validateWeights(doc["weights"], "weights")
		if err != nil {
			return nil, nil, nil, err
		}
	}

	byID := map[string]optRec{}
	opts := make([]optRec, 0, len(rawOpts))
	for _, item := range rawOpts {
		o, ok := cli.AsObject(item)
		if !ok {
			return nil, nil, nil, cli.Invalid("Each option must be an object with a non-empty string id")
		}
		id, ok := cli.AsString(o["id"])
		if !ok || strings.TrimSpace(id) == "" {
			return nil, nil, nil, cli.Invalid("Each option must be an object with a non-empty string id")
		}
		if _, dup := byID[id]; dup {
			return nil, nil, nil, cli.Invalid("Duplicate option id: %q", id)
		}
		bucket := "option"
		if b, ok := cli.AsString(o["bucket"]); ok && b != "" {
			bucket = b
		}
		if !validBuckets[bucket] {
			return nil, nil, nil, cli.Invalid("Invalid bucket %q for option %q", bucket, id)
		}
		var capPtr *float64
		if o["capacity"] != nil {
			f, ok := cli.AsFloat(o["capacity"])
			if !ok || f < 0 {
				return nil, nil, nil, cli.Invalid("Option %q capacity must be a non-negative finite number", id)
			}
			r := cli.Round(f, 3)
			capPtr = &r
		}
		var prPtr *int
		if o["priority_rank"] != nil {
			n, ok := cli.AsInt(o["priority_rank"])
			if !ok || n < 1 {
				return nil, nil, nil, cli.Invalid("Option %q priority_rank must be a positive integer", id)
			}
			prPtr = &n
		}
		deps := []string{}
		if depArr, ok := cli.AsSlice(o["depends_on"]); ok {
			seen := map[string]bool{}
			for _, d := range depArr {
				s := fmt.Sprint(d)
				if !seen[s] {
					seen[s] = true
					deps = append(deps, s)
				}
			}
			sort.Strings(deps)
		}
		title := id
		if t, ok := cli.AsString(o["title"]); ok {
			title = t
		}
		var excl *string
		if e, ok := cli.AsString(o["exclusion_reason"]); ok {
			excl = &e
		}
		scObj, _ := cli.AsObject(o["scores"])
		rec := optRec{
			id: id, title: title, bucket: bucket, capacity: capPtr,
			dependsOn: deps, exclusionReason: excl, priorityRank: prPtr, scores: scObj,
		}
		byID[id] = rec
		opts = append(opts, rec)
	}
	sort.Slice(opts, func(i, j int) bool { return opts[i].id < opts[j].id })

	findings := []map[string]any{}
	allDepMap := map[string][]string{}
	allIDs := make([]string, 0, len(opts))
	for _, o := range opts {
		allIDs = append(allIDs, o.id)
		localDeps := []string{}
		for _, dep := range o.dependsOn {
			target, exists := byID[dep]
			if !exists {
				findings = append(findings, map[string]any{
					"code": "missing_dependency", "id": o.id, "severity": "adverse",
					"message": fmt.Sprintf("Option %q depends on unknown option %q", o.id, dep),
				})
			} else {
				localDeps = append(localDeps, dep)
				if activeBuckets[o.bucket] && !activeBuckets[target.bucket] {
					findings = append(findings, map[string]any{
						"code": "depends_on_unselected", "id": o.id, "severity": "adverse",
						"message": fmt.Sprintf("Active option %q (%s) depends on unselected/excluded option %q (%s)", o.id, o.bucket, dep, target.bucket),
					})
				}
			}
		}
		allDepMap[o.id] = localDeps
	}

	active := []optRec{}
	activeIDs := []string{}
	activeSet := map[string]bool{}
	missingCapIDs := []string{}
	commCap, candCap := 0.0, 0.0
	for _, o := range opts {
		if activeBuckets[o.bucket] {
			active = append(active, o)
			activeIDs = append(activeIDs, o.id)
			activeSet[o.id] = true
			if o.capacity == nil {
				missingCapIDs = append(missingCapIDs, o.id)
			} else if o.bucket == "committed" {
				commCap += *o.capacity
			} else {
				candCap += *o.capacity
			}
		}
	}
	commCap = cli.Round(commCap, 3)
	candCap = cli.Round(candCap, 3)
	selCap := cli.Round(commCap+candCap, 3)
	var remCap *float64
	overCap := false
	if capLimit != nil {
		r := cli.Round(*capLimit-selCap, 3)
		remCap = &r
		overCap = selCap > *capLimit
	}
	if overCap {
		findings = append(findings, map[string]any{
			"code": "over_capacity", "id": "portfolio", "severity": "adverse",
			"message": fmt.Sprintf("Selected capacity (%v) exceeds capacity_limit (%v)", selCap, *capLimit),
		})
	}
	if len(missingCapIDs) > 0 && capLimit != nil {
		findings = append(findings, map[string]any{
			"code": "missing_capacity", "id": "portfolio", "severity": "incomplete",
			"message": fmt.Sprintf("Active option(s) missing capacity estimate: %s", strings.Join(missingCapIDs, ", ")),
		})
	}

	missingScores, scoreMap := scoreOptions(opts, wInfo)
	for _, m := range missingScores {
		findings = append(findings, map[string]any{
			"code": "missing_score", "id": m["option_id"], "severity": "incomplete",
			"message": fmt.Sprintf("Option %q is missing score(s) for: %s", m["option_id"], strings.Join(m["missing_criteria"].([]string), ", ")),
		})
	}

	allCycles, _ := graph.ComputeDependencyWaves(allIDs, allDepMap)
	activeCycles, deliveryWaves := graph.ComputeDependencyWaves(activeIDs, allDepMap)
	for _, cycle := range allCycles {
		findings = append(findings, map[string]any{
			"code": "dependency_cycle", "id": strings.Join(cycle, "->"), "severity": "adverse",
			"message": fmt.Sprintf("Dependency cycle detected: %s", strings.Join(cycle, " <-> ")),
		})
	}

	prioOrder := append([]optRec(nil), active...)
	sort.Slice(prioOrder, func(i, j int) bool {
		a, b := prioOrder[i], prioOrder[j]
		ar, br := math.MaxInt, math.MaxInt
		if a.priorityRank != nil {
			ar = *a.priorityRank
		}
		if b.priorityRank != nil {
			br = *b.priorityRank
		}
		if ar != br {
			return ar < br
		}
		as, bs := scoreMap[a.id], scoreMap[b.id]
		if as != nil && bs != nil && *as != *bs {
			return *as > *bs
		}
		return a.id < b.id
	})

	posMap := map[string]int{}
	prioIDs := make([]string, len(prioOrder))
	for idx, o := range prioOrder {
		posMap[o.id] = idx
		prioIDs[idx] = o.id
	}

	deliverySeq := []string{}
	for _, w := range deliveryWaves {
		members := append([]string(nil), w.Members...)
		sort.Slice(members, func(i, j int) bool { return posMap[members[i]] < posMap[members[j]] })
		deliverySeq = append(deliverySeq, members...)
	}

	divergences := []map[string]any{}
	for idx, oid := range deliverySeq {
		seqPos := idx + 1
		prioPos := posMap[oid] + 1
		if seqPos != prioPos {
			blocking := []string{}
			for _, other := range active {
				for _, d := range other.dependsOn {
					if d == oid {
						blocking = append(blocking, other.id)
						break
					}
				}
			}
			sort.Strings(blocking)
			waiting := []string{}
			for _, d := range byID[oid].dependsOn {
				if activeSet[d] {
					waiting = append(waiting, d)
				}
			}
			reason := "Shifted by dependency wave ordering"
			if seqPos < prioPos && len(blocking) > 0 {
				reason = fmt.Sprintf("Precedes higher-priority dependent(s): %s", strings.Join(blocking, ", "))
			} else if len(waiting) > 0 {
				reason = fmt.Sprintf("Deferred behind enabling dependency: %s", strings.Join(waiting, ", "))
			}
			divergences = append(divergences, map[string]any{
				"delivery_position": seqPos,
				"id":                oid,
				"priority_position": prioPos,
				"reason":            reason,
			})
		}
	}

	displaced := []map[string]any{}
	outOpts := make([]map[string]any, 0, len(opts))
	for _, o := range opts {
		var ws any
		if scoreMap[o.id] != nil {
			ws = *scoreMap[o.id]
		}
		var capAny any
		if o.capacity != nil {
			capAny = *o.capacity
		}
		var prAny any
		if o.priorityRank != nil {
			prAny = *o.priorityRank
		}
		var exclAny any
		if o.exclusionReason != nil {
			exclAny = *o.exclusionReason
		}
		outOpts = append(outOpts, map[string]any{
			"bucket": o.bucket, "capacity": capAny, "depends_on": o.dependsOn,
			"exclusion_reason": exclAny, "id": o.id, "priority_rank": prAny,
			"title": o.title, "weighted_score": ws,
		})
		if o.bucket == "option" || o.bucket == "excluded" {
			displaced = append(displaced, map[string]any{
				"bucket": o.bucket, "capacity": capAny, "exclusion_reason": exclAny,
				"id": o.id, "title": o.title, "weighted_score": ws,
			})
		}
	}

	sort.Slice(findings, func(i, j int) bool {
		if findings[i]["code"].(string) != findings[j]["code"].(string) {
			return findings[i]["code"].(string) < findings[j]["code"].(string)
		}
		return findings[i]["id"].(string) < findings[j]["id"].(string)
	})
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

	var capLimitAny, remCapAny, capUnitAny any
	if capLimit != nil {
		capLimitAny = *capLimit
	}
	if remCap != nil {
		remCapAny = *remCap
	}
	if u, ok := cli.AsString(doc["capacity_unit"]); ok {
		capUnitAny = u
	}
	scoringMode := "qualitative_only"
	if wInfo != nil {
		scoringMode = "user_weighted"
	}

	return map[string]any{
		"active_cycles": activeCycles,
		"all_cycles":    allCycles,
		"capacity": map[string]any{
			"candidate":            candCap,
			"committed":            commCap,
			"limit":                capLimitAny,
			"missing_capacity_ids": missingCapIDs,
			"over_capacity":        overCap,
			"remaining":            remCapAny,
			"selected_total":       selCap,
			"unit":                 capUnitAny,
		},
		"delivery_sequence":    deliverySeq,
		"delivery_waves":       deliveryWaves,
		"displaced_options":    displaced,
		"findings":             findings,
		"missing_scores":       missingScores,
		"name":                 strings.TrimSpace(name),
		"options":              outOpts,
		"priority_order":       prioIDs,
		"schema_version":       1,
		"scoring_mode":         scoringMode,
		"sequence_divergences": divergences,
		"status":               status,
		"tool":                 "tradeoffs",
	}, opts, wInfo, nil
}

func analyzeSensitivity(raw any) (map[string]any, error) {
	base, opts, baseW, err := analyzePortfolio(raw)
	if err != nil {
		return nil, err
	}
	if baseW == nil {
		return nil, cli.Invalid("sensitivity requires user-supplied weights in the portfolio input")
	}
	doc, _ := cli.AsObject(raw)
	type scSpec struct {
		name string
		rawW any
	}
	scList := []scSpec{{name: "baseline", rawW: doc["weights"]}}
	if arr, ok := cli.AsSlice(doc["weight_scenarios"]); ok {
		for _, item := range arr {
			obj, ok := cli.AsObject(item)
			if !ok {
				return nil, cli.Invalid("Each weight_scenario must be an object")
			}
			sn, ok := cli.AsString(obj["name"])
			if !ok || strings.TrimSpace(sn) == "" {
				return nil, cli.Invalid("Each weight_scenario must have a non-empty string name")
			}
			scList = append(scList, scSpec{name: strings.TrimSpace(sn), rawW: obj["weights"]})
		}
	}

	scoreable := []optRec{}
	bucketByID := map[string]string{}
	for _, o := range opts {
		bucketByID[o.id] = o.bucket
		if o.bucket != "excluded" {
			scoreable = append(scoreable, o)
		}
	}

	results := []map[string]any{}
	topSet := map[string]bool{}
	anyIncomplete := false
	for _, sc := range scList {
		w, err := validateWeights(sc.rawW, fmt.Sprintf("weight_scenario %q", sc.name))
		if err != nil {
			return nil, err
		}
		missing, smap := scoreOptions(scoreable, w)
		incIDs := make([]string, 0, len(missing))
		for _, m := range missing {
			incIDs = append(incIDs, m["option_id"].(string))
		}
		sort.Strings(incIDs)
		if len(incIDs) > 0 {
			anyIncomplete = true
		}

		ranking := []map[string]any{}
		for _, o := range scoreable {
			if smap[o.id] != nil {
				ranking = append(ranking, map[string]any{
					"bucket": bucketByID[o.id], "id": o.id, "weighted_score": *smap[o.id],
				})
			}
		}
		sort.Slice(ranking, func(i, j int) bool {
			a, b := ranking[i]["weighted_score"].(float64), ranking[j]["weighted_score"].(float64)
			if a != b {
				return a > b
			}
			return ranking[i]["id"].(string) < ranking[j]["id"].(string)
		})
		var top any
		if len(ranking) > 0 {
			tid := ranking[0]["id"].(string)
			top = tid
			topSet[tid] = true
		}
		results = append(results, map[string]any{
			"incomplete_option_ids": incIDs,
			"name":                  sc.name,
			"ranking":               ranking,
			"top_option_id":         top,
			"weights":               w.normalized,
		})
	}

	distinctTops := make([]string, 0, len(topSet))
	for id := range topSet {
		distinctTops = append(distinctTops, id)
	}
	sort.Strings(distinctTops)
	status := "ok"
	if base["status"] == "adverse" {
		status = "adverse"
	} else if anyIncomplete {
		status = "incomplete"
	}

	return map[string]any{
		"base_status":          base["status"],
		"distinct_top_options": distinctTops,
		"name":                 base["name"],
		"note":                 "Weighted scores inform tradeoffs; they do not automatically choose a winner.",
		"rank_sensitive":       len(distinctTops) > 1,
		"scenarios":            results,
		"schema_version":       1,
		"status":               status,
		"tool":                 "tradeoffs",
	}, nil
}

func renderMarkdown(v any) string {
	r := v.(map[string]any)
	lines := []string{fmt.Sprintf("# Portfolio tradeoff analysis: %s", r["name"]), "", fmt.Sprintf("- Status: `%s`", r["status"])}
	if _, ok := r["capacity"].(map[string]any); ok {
		lines = append(lines, fmt.Sprintf("- Scoring mode: `%s`", r["scoring_mode"]))
	} else if scs, ok := r["scenarios"].([]map[string]any); ok {
		lines = append(lines, fmt.Sprintf("- Rank sensitive across supplied weightings: `%v`", r["rank_sensitive"]))
		lines = append(lines, "", "| Scenario | Top option |", "|---|---|")
		for _, s := range scs {
			lines = append(lines, fmt.Sprintf("| `%s` | `%v` |", s["name"], s["top_option_id"]))
		}
	}
	return strings.Join(lines, "\n") + "\n"
}

func main() {
	cli.Run(func() (int, error) {
		flags, pos, err := cli.ParseArgs(os.Args[1:], cli.Spec{})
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
			return cli.ExitInvalid, cli.Invalid("%s requires a portfolio JSON file path", cmd)
		}
		raw, err := cli.ReadJSONFile(pos[1], "portfolio JSON")
		if err != nil {
			return cli.ExitInvalid, err
		}
		switch cmd {
		case "validate", "analyze":
			report, _, _, err := analyzePortfolio(raw)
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
		case "sensitivity":
			report, err := analyzeSensitivity(raw)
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
