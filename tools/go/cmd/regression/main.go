package main

import (
	"fmt"
	"os"
	"sort"
	"strings"

	"github.com/pKalaga/EngineeringJudgement/tools/go/internal/cli"
)

const usage = `Usage:
  go run ./tools/go/cmd/regression validate <matrix.json> [--format json|markdown] [--output <file>] [--force] [--strict]
  go run ./tools/go/cmd/regression compare-results --matrix <matrix.json> --results <results.json> [--format json|markdown] [--output <file>] [--force] [--strict]

Deterministic regression-strength and fault-variant accounting.
Never counts infra_error or not_executed variants as detected faults.

Exit codes:
  0  Completed cleanly (check JSON status: ok | incomplete | adverse)
  1  Analytical finding or incomplete coverage under --strict
  2  Invalid input, schema error, or CLI usage error
  3  Refused to overwrite existing --output file without --force
`

var validStatuses = map[string]bool{
	"pass": true, "fail": true, "infra_error": true, "skipped": true, "not_executed": true,
}

func validateMatrix(raw any) (map[string]any, error) {
	m, ok := cli.AsObject(raw)
	if !ok {
		return nil, cli.Invalid("Matrix must be a JSON object")
	}
	if ver, ok := cli.AsInt(m["schema_version"]); !ok || ver != 1 {
		return nil, cli.Invalid("Matrix schema_version must be 1")
	}
	rawBehaviors, ok := cli.AsSlice(m["behaviors"])
	if !ok || len(rawBehaviors) == 0 {
		return nil, cli.Invalid("Matrix must contain a non-empty behaviors array")
	}
	rawVariants, ok := cli.AsSlice(m["variants"])
	if !ok || len(rawVariants) == 0 {
		return nil, cli.Invalid("Matrix must contain a non-empty variants array")
	}

	behaviorIDs := map[string]bool{}
	behaviors := []map[string]any{}
	for _, item := range rawBehaviors {
		obj, ok := cli.AsObject(item)
		if !ok {
			return nil, cli.Invalid("Each behavior entry must be an object")
		}
		id, ok := cli.AsString(obj["id"])
		if !ok || strings.TrimSpace(id) == "" {
			return nil, cli.Invalid("Each behavior must have a non-empty string id")
		}
		if behaviorIDs[id] {
			return nil, cli.Invalid("Duplicate behavior id: %q", id)
		}
		inv, ok := cli.AsString(obj["invariant"])
		if !ok || strings.TrimSpace(inv) == "" {
			return nil, cli.Invalid("Behavior %q must declare a non-empty invariant", id)
		}
		behaviorIDs[id] = true
		var seam any
		if s, ok := cli.AsString(obj["seam"]); ok {
			seam = s
		}
		behaviors = append(behaviors, map[string]any{
			"id": id, "invariant": inv, "seam": seam,
		})
	}

	variantIDs := map[string]bool{}
	covered := map[string]bool{}
	variants := []map[string]any{}
	findings := []map[string]any{}
	for _, item := range rawVariants {
		obj, ok := cli.AsObject(item)
		if !ok {
			return nil, cli.Invalid("Each variant entry must be an object")
		}
		vid, ok := cli.AsString(obj["id"])
		if !ok || strings.TrimSpace(vid) == "" {
			return nil, cli.Invalid("Each variant must have a non-empty string id")
		}
		if variantIDs[vid] {
			return nil, cli.Invalid("Duplicate variant id: %q", vid)
		}
		bid, ok := cli.AsString(obj["behavior_id"])
		if !ok || !behaviorIDs[bid] {
			return nil, cli.Invalid("Variant %q references unknown behavior_id %q", vid, bid)
		}
		fault, ok := cli.AsString(obj["fault"])
		if !ok || strings.TrimSpace(fault) == "" {
			return nil, cli.Invalid("Variant %q must describe its realistic fault", vid)
		}
		expected, ok := cli.AsString(obj["expected_failing_test"])
		if !ok || strings.TrimSpace(expected) == "" {
			return nil, cli.Invalid("Variant %q must declare expected_failing_test", vid)
		}
		variantIDs[vid] = true
		covered[bid] = true
		variants = append(variants, map[string]any{
			"behavior_id": bid, "expected_failing_test": expected, "fault": fault, "id": vid,
		})
	}

	sort.Slice(behaviors, func(i, j int) bool { return behaviors[i]["id"].(string) < behaviors[j]["id"].(string) })
	sort.Slice(variants, func(i, j int) bool { return variants[i]["id"].(string) < variants[j]["id"].(string) })

	uncovered := []string{}
	for _, b := range behaviors {
		id := b["id"].(string)
		if !covered[id] {
			uncovered = append(uncovered, id)
			findings = append(findings, map[string]any{
				"code":    "uncovered_behavior",
				"id":      id,
				"message": fmt.Sprintf("Behavior %q has no declared faulty variant", id),
			})
		}
	}

	status := "ok"
	if len(uncovered) > 0 {
		status = "incomplete"
	}
	return map[string]any{
		"behavior_count":      len(behaviors),
		"behaviors":           behaviors,
		"findings":            findings,
		"schema_version":      1,
		"status":              status,
		"tool":                "regression",
		"uncovered_behaviors": uncovered,
		"variant_count":       len(variants),
		"variants":            variants,
	}, nil
}

func uniqueSortedStrings(raw any) []string {
	arr, ok := cli.AsSlice(raw)
	if !ok {
		return []string{}
	}
	seen := map[string]bool{}
	out := []string{}
	for _, item := range arr {
		s := fmt.Sprint(item)
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	sort.Strings(out)
	return out
}

func compareResults(matrixRaw, resultsRaw any) (map[string]any, error) {
	validated, err := validateMatrix(matrixRaw)
	if err != nil {
		return nil, err
	}
	resObj, ok := cli.AsObject(resultsRaw)
	if !ok {
		return nil, cli.Invalid("Results must be a JSON object")
	}
	if ver, ok := cli.AsInt(resObj["schema_version"]); !ok || ver != 1 {
		return nil, cli.Invalid("Results schema_version must be 1")
	}
	baseObj, ok := cli.AsObject(resObj["baseline"])
	if !ok {
		return nil, cli.Invalid("Results must include a baseline object")
	}
	baseStatus, ok := cli.AsString(baseObj["status"])
	if !ok || !validStatuses[baseStatus] {
		return nil, cli.Invalid("Invalid baseline status: %q", baseStatus)
	}
	rawRuns, ok := cli.AsSlice(resObj["runs"])
	if !ok {
		return nil, cli.Invalid("Results must include a runs array")
	}

	variants := validated["variants"].([]map[string]any)
	variantMap := map[string]map[string]any{}
	for _, v := range variants {
		variantMap[v["id"].(string)] = v
	}

	type runRec struct {
		status      string
		failedTests []string
	}
	runsByVariant := map[string]runRec{}
	for _, r := range rawRuns {
		ro, ok := cli.AsObject(r)
		if !ok {
			return nil, cli.Invalid("Each run entry must be an object")
		}
		vid, ok := cli.AsString(ro["variant_id"])
		if !ok || strings.TrimSpace(vid) == "" {
			return nil, cli.Invalid("Each run must specify a non-empty string variant_id")
		}
		if _, exists := variantMap[vid]; !exists {
			return nil, cli.Invalid("Result references unknown variant_id: %q", vid)
		}
		if _, dup := runsByVariant[vid]; dup {
			return nil, cli.Invalid("Duplicate run entry for variant_id: %q", vid)
		}
		st, ok := cli.AsString(ro["status"])
		if !ok || !validStatuses[st] {
			return nil, cli.Invalid("Invalid status %q for variant %q", st, vid)
		}
		runsByVariant[vid] = runRec{status: st, failedTests: uniqueSortedStrings(ro["failed_tests"])}
	}

	baselineHealthy := baseStatus == "pass"
	baseFailed := uniqueSortedStrings(baseObj["failed_tests"])
	findings := append([]map[string]any{}, validated["findings"].([]map[string]any)...)
	if !baselineHealthy {
		findings = append(findings, map[string]any{
			"code":    "invalid_baseline",
			"id":      "baseline",
			"message": fmt.Sprintf("Baseline run status is %q; fault detection cannot be credited on a failing baseline", baseStatus),
		})
	}

	killed, expectedHits, survived, infraErrs, notExec := 0, 0, 0, 0, 0
	reports := []map[string]any{}

	for _, v := range variants {
		vid := v["id"].(string)
		bid := v["behavior_id"].(string)
		expected := v["expected_failing_test"].(string)
		fault := v["fault"].(string)
		run, hasRun := runsByVariant[vid]

		if !baselineHealthy {
			obs := "not_executed"
			ft := []string{}
			if hasRun {
				obs = run.status
				ft = run.failedTests
			}
			reports = append(reports, map[string]any{
				"behavior_id": bid, "classification": "invalid_baseline",
				"expected_failing_test": expected, "expected_target_hit": nil,
				"failed_tests": ft, "observed_status": obs, "variant_id": vid,
			})
			continue
		}

		if !hasRun || run.status == "skipped" || run.status == "not_executed" {
			notExec++
			obs := "not_executed"
			if hasRun {
				obs = run.status
			}
			findings = append(findings, map[string]any{
				"code":    "not_executed",
				"id":      vid,
				"message": fmt.Sprintf("Variant %q was not executed and cannot be counted as detected", vid),
			})
			reports = append(reports, map[string]any{
				"behavior_id": bid, "classification": "not_executed",
				"expected_failing_test": expected, "expected_target_hit": nil,
				"failed_tests": []string{}, "observed_status": obs, "variant_id": vid,
			})
			continue
		}

		if run.status == "infra_error" {
			infraErrs++
			findings = append(findings, map[string]any{
				"code":    "infra_error",
				"id":      vid,
				"message": fmt.Sprintf("Variant %q failed with infra_error rather than a test assertion", vid),
			})
			reports = append(reports, map[string]any{
				"behavior_id": bid, "classification": "infra_error",
				"expected_failing_test": expected, "expected_target_hit": false,
				"failed_tests": run.failedTests, "observed_status": run.status, "variant_id": vid,
			})
			continue
		}

		if run.status == "pass" {
			survived++
			findings = append(findings, map[string]any{
				"code":    "survived_fault",
				"id":      vid,
				"message": fmt.Sprintf("Tests passed despite fault %q (%s)", vid, fault),
			})
			reports = append(reports, map[string]any{
				"behavior_id": bid, "classification": "survived",
				"expected_failing_test": expected, "expected_target_hit": false,
				"failed_tests": run.failedTests, "observed_status": run.status, "variant_id": vid,
			})
			continue
		}

		killed++
		hit := false
		for _, t := range run.failedTests {
			if t == expected {
				hit = true
				break
			}
		}
		if hit {
			expectedHits++
		} else {
			findings = append(findings, map[string]any{
				"code":    "incidental_kill",
				"id":      vid,
				"message": fmt.Sprintf("Variant %q failed, but expected test %q was not in failed_tests", vid, expected),
			})
		}
		reports = append(reports, map[string]any{
			"behavior_id": bid, "classification": "killed",
			"expected_failing_test": expected, "expected_target_hit": hit,
			"failed_tests": run.failedTests, "observed_status": run.status, "variant_id": vid,
		})
	}

	executed := killed + survived
	total := len(variants)
	uncovered := validated["uncovered_behaviors"].([]string)

	status := "ok"
	if !baselineHealthy || survived > 0 || infraErrs > 0 {
		status = "adverse"
	} else if notExec > 0 || len(uncovered) > 0 || expectedHits < killed {
		status = "incomplete"
	}

	var rateExec any
	var rateTotal any
	if baselineHealthy && executed > 0 {
		rateExec = cli.Round(float64(killed)/float64(executed), 4)
	}
	if baselineHealthy && total > 0 {
		rateTotal = cli.Round(float64(killed)/float64(total), 4)
	}

	return map[string]any{
		"baseline": map[string]any{
			"failed_tests": baseFailed,
			"healthy":      baselineHealthy,
			"status":       baseStatus,
		},
		"findings":       findings,
		"schema_version": 1,
		"status":         status,
		"summary": map[string]any{
			"detection_rate_executed":   rateExec,
			"detection_rate_total":      rateTotal,
			"executed_count":            executed,
			"expected_target_hit_count": expectedHits,
			"infra_error_count":         infraErrs,
			"killed_count":              killed,
			"not_executed_count":        notExec,
			"survived_count":            survived,
			"total_variants":            total,
		},
		"tool":                "regression",
		"uncovered_behaviors": uncovered,
		"variants":            reports,
	}, nil
}

func renderMarkdown(v any) string {
	r := v.(map[string]any)
	lines := []string{"# Regression strength report", "", fmt.Sprintf("- Status: `%s`", r["status"])}
	if sum, ok := r["summary"].(map[string]any); ok {
		base := r["baseline"].(map[string]any)
		lines = append(lines, fmt.Sprintf("- Baseline: `%s` (healthy: `%v`)", base["status"], base["healthy"]))
		lines = append(lines, fmt.Sprintf("- Variants: %v/%v killed (%v hit expected test), %v survived, %v infra errors, %v not executed",
			sum["killed_count"], sum["total_variants"], sum["expected_target_hit_count"],
			sum["survived_count"], sum["infra_error_count"], sum["not_executed_count"]))
		lines = append(lines, "", "| Variant | Behavior | Classification | Expected test hit |", "|---|---|---|---|")
		for _, item := range r["variants"].([]map[string]any) {
			hit := "n/a"
			if item["expected_target_hit"] != nil {
				hit = fmt.Sprintf("%v", item["expected_target_hit"])
			}
			lines = append(lines, fmt.Sprintf("| `%s` | `%s` | `%s` | %s |",
				item["variant_id"], item["behavior_id"], item["classification"], hit))
		}
	} else {
		lines = append(lines, fmt.Sprintf("- Behaviors: %v", r["behavior_count"]))
		lines = append(lines, fmt.Sprintf("- Variants: %v", r["variant_count"]))
	}
	if findings, ok := r["findings"].([]map[string]any); ok && len(findings) > 0 {
		lines = append(lines, "", "## Findings", "")
		for _, f := range findings {
			lines = append(lines, fmt.Sprintf("- [`%s`] %s", f["code"], f["message"]))
		}
	}
	return strings.Join(lines, "\n") + "\n"
}

func main() {
	cli.Run(func() (int, error) {
		flags, pos, err := cli.ParseArgs(os.Args[1:], cli.Spec{ValueFlags: []string{"matrix", "results"}})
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
		case "validate":
			mPath := flags.Values["matrix"]
			if mPath == "" && len(pos) > 1 {
				mPath = pos[1]
			}
			raw, err := cli.ReadJSONFile(mPath, "matrix JSON")
			if err != nil {
				return cli.ExitInvalid, err
			}
			report, err := validateMatrix(raw)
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
		case "compare-results":
			mPath, rPath := flags.Values["matrix"], flags.Values["results"]
			if mPath == "" || rPath == "" {
				return cli.ExitInvalid, cli.Invalid("compare-results requires --matrix <file> and --results <file>")
			}
			mRaw, err := cli.ReadJSONFile(mPath, "matrix JSON")
			if err != nil {
				return cli.ExitInvalid, err
			}
			rRaw, err := cli.ReadJSONFile(rPath, "results JSON")
			if err != nil {
				return cli.ExitInvalid, err
			}
			report, err := compareResults(mRaw, rRaw)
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
