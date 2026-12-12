package main

import (
	"fmt"
	"math"
	"os"
	"sort"
	"strings"

	"github.com/pKalaga/EngineeringJudgement/tools/go/internal/cli"
)

const usage = `Usage:
  go run ./tools/go/cmd/experiment validate <experiment.json> [--format json|markdown] [--output <file>] [--force] [--strict]
  go run ./tools/go/cmd/experiment analyze <experiment.json> [--format json|markdown] [--output <file>] [--force] [--strict]

Deterministic experiment metric and guardrail calculator.
Rejects impossible denominators and incompatible populations, keeps breached
guardrails visible regardless of primary gains, separates controlled vs observational
modes, and leaves statistical confidence unassessed unless supplied.

Exit codes:
  0  Completed cleanly (check JSON status: ok | incomplete | adverse)
  1  Breached guardrail, primary regression, or missing required data under --strict
  2  Invalid input, impossible denominators, mixed units/populations, or CLI error
  3  Refused to overwrite existing --output file without --force
`

var (
	validModes = map[string]bool{"controlled": true, "observational": true}
	validRoles = map[string]bool{"guardrail": true, "primary": true, "secondary": true}
	validKinds = map[string]bool{"mean": true, "rate": true}
	validDirs  = map[string]bool{"higher_is_better": true, "lower_is_better": true}
)

type armResult struct {
	missing bool
	n       any
	value   *float64
}

func computeArm(metric map[string]any, armName string) (armResult, error) {
	mid := metric["id"].(string)
	kind := metric["kind"].(string)
	arm, ok := cli.AsObject(metric[armName])
	if !ok {
		return armResult{missing: true}, nil
	}
	if miss, ok := cli.AsBool(arm["missing"]); ok && miss {
		return armResult{missing: true}, nil
	}
	if kind == "rate" {
		num, ok1 := cli.AsFloat(arm["numerator"])
		den, ok2 := cli.AsFloat(arm["denominator"])
		if !ok1 || !ok2 {
			return armResult{}, cli.Invalid("Metric %q (%s) requires finite numeric numerator and denominator", mid, armName)
		}
		if num < 0 || den < 0 {
			return armResult{}, cli.Invalid("Metric %q (%s) cannot have negative counts", mid, armName)
		}
		if num > den {
			return armResult{}, cli.Invalid("Metric %q (%s) has impossible numerator (%v) > denominator (%v)", mid, armName, num, den)
		}
		if den == 0 {
			return armResult{missing: true, n: 0}, nil
		}
		r := cli.Round(num/den, 6)
		var nVal any = den
		if math.Trunc(den) == den {
			nVal = int(den)
		}
		return armResult{missing: false, n: nVal, value: &r}, nil
	}

	val, ok1 := cli.AsFloat(arm["value"])
	if !ok1 {
		return armResult{}, cli.Invalid("Metric %q (%s) requires finite numeric value", mid, armName)
	}
	n, ok2 := cli.AsInt(arm["n"])
	if !ok2 || n < 0 {
		return armResult{}, cli.Invalid("Metric %q (%s) requires non-negative integer n", mid, armName)
	}
	if n == 0 {
		return armResult{missing: true, n: 0}, nil
	}
	r := cli.Round(val, 6)
	return armResult{missing: false, n: n, value: &r}, nil
}

func analyzeExperiment(raw any) (map[string]any, error) {
	doc, ok := cli.AsObject(raw)
	if !ok {
		return nil, cli.Invalid("Experiment input must be a JSON object")
	}
	if ver, ok := cli.AsInt(doc["schema_version"]); !ok || ver != 1 {
		return nil, cli.Invalid("Experiment schema_version must be 1")
	}
	name, ok := cli.AsString(doc["name"])
	if !ok || strings.TrimSpace(name) == "" {
		return nil, cli.Invalid("Experiment must declare a non-empty string name")
	}
	mode, ok := cli.AsString(doc["mode"])
	if !ok || !validModes[mode] {
		return nil, cli.Invalid("Experiment mode must be \"controlled\" or \"observational\" (got %q)", mode)
	}
	assignUnit, ok := cli.AsString(doc["assignment_unit"])
	if !ok || strings.TrimSpace(assignUnit) == "" {
		return nil, cli.Invalid("Experiment must declare assignment_unit")
	}
	variants, ok := cli.AsObject(doc["variants"])
	if !ok {
		return nil, cli.Invalid("Experiment must declare variants.control and variants.treatment")
	}
	cVar, ok1 := cli.AsObject(variants["control"])
	tVar, ok2 := cli.AsObject(variants["treatment"])
	if !ok1 || !ok2 {
		return nil, cli.Invalid("Experiment must declare variants.control and variants.treatment")
	}
	cPop, ok1 := cli.AsString(cVar["population"])
	tPop, ok2 := cli.AsString(tVar["population"])
	if !ok1 || !ok2 || strings.TrimSpace(cPop) == "" {
		return nil, cli.Invalid("Control and treatment variants must declare non-empty population identifiers")
	}
	if cPop != tPop {
		return nil, cli.Invalid("Incompatible populations between control (%q) and treatment (%q)", cPop, tPop)
	}
	ca, _ := cli.AsString(cVar["assignment_unit"])
	ta, _ := cli.AsString(tVar["assignment_unit"])
	if ca != "" && ta != "" && ca != ta {
		return nil, cli.Invalid("Mixed assignment units between control (%q) and treatment (%q)", ca, ta)
	}
	rawMetrics, ok := cli.AsSlice(doc["metrics"])
	if !ok || len(rawMetrics) == 0 {
		return nil, cli.Invalid("Experiment must declare a non-empty metrics array")
	}

	seen := map[string]bool{}
	results := []map[string]any{}
	findings := []map[string]any{}

	for _, item := range rawMetrics {
		m, ok := cli.AsObject(item)
		if !ok {
			return nil, cli.Invalid("Each metric must have a non-empty string id")
		}
		mid, ok := cli.AsString(m["id"])
		if !ok || strings.TrimSpace(mid) == "" {
			return nil, cli.Invalid("Each metric must have a non-empty string id")
		}
		if seen[mid] {
			return nil, cli.Invalid("Duplicate metric id: %q", mid)
		}
		seen[mid] = true
		role, _ := cli.AsString(m["role"])
		kind, _ := cli.AsString(m["kind"])
		dir, _ := cli.AsString(m["direction"])
		if !validRoles[role] {
			return nil, cli.Invalid("Metric %q has invalid role %q", mid, role)
		}
		if !validKinds[kind] {
			return nil, cli.Invalid("Metric %q has invalid kind %q", mid, kind)
		}
		if !validDirs[dir] {
			return nil, cli.Invalid("Metric %q has invalid direction %q", mid, dir)
		}
		if cArm, ok := cli.AsObject(m["control"]); ok {
			if tArm, ok := cli.AsObject(m["treatment"]); ok {
				cu, _ := cli.AsString(cArm["unit"])
				tu, _ := cli.AsString(tArm["unit"])
				if cu != "" && tu != "" && cu != tu {
					return nil, cli.Invalid("Mixed metric units for %q: control=%q vs treatment=%q", mid, cu, tu)
				}
			}
		}

		ctrl, err := computeArm(m, "control")
		if err != nil {
			return nil, err
		}
		trt, err := computeArm(m, "treatment")
		if err != nil {
			return nil, err
		}
		uncObj, hasUnc := cli.AsObject(m["uncertainty"])
		hasUnc = hasUnc && len(uncObj) > 0

		var deltaAny, relAny any
		outcome := "incomplete"

		if ctrl.missing || trt.missing {
			code := "missing_metric_data"
			if role == "guardrail" {
				code = "missing_guardrail_data"
			}
			findings = append(findings, map[string]any{
				"code": code, "id": mid, "severity": "incomplete",
				"message": fmt.Sprintf("Metric %q (%s) has missing or zero-denominator data", mid, role),
			})
		} else {
			d := cli.Round(*trt.value-*ctrl.value, 6)
			deltaAny = d
			if *ctrl.value != 0 {
				relAny = cli.Round(((*trt.value-*ctrl.value)/math.Abs(*ctrl.value))*100.0, 2)
			}
			fav := d
			if dir == "lower_is_better" {
				fav = -d
			}
			if role == "guardrail" {
				tol := 0.0
				if m["max_regression_delta"] != nil {
					var ok bool
					tol, ok = cli.AsFloat(m["max_regression_delta"])
					if !ok || tol < 0 {
						return nil, cli.Invalid("Guardrail %q max_regression_delta must be >= 0", mid)
					}
				}
				reg := -fav
				if reg > tol {
					outcome = "breached"
					findings = append(findings, map[string]any{
						"code": "guardrail_breached", "id": mid, "severity": "adverse",
						"message": fmt.Sprintf("Guardrail %q regressed by %v (limit: %v)", mid, cli.Round(reg, 6), tol),
					})
				} else {
					outcome = "passed"
				}
			} else {
				minP := 0.0
				if m["min_practical_delta"] != nil {
					var ok bool
					minP, ok = cli.AsFloat(m["min_practical_delta"])
					if !ok || minP < 0 {
						return nil, cli.Invalid("Metric %q min_practical_delta must be >= 0", mid)
					}
				}
				if fav < 0 {
					outcome = "regressed"
					if role == "primary" {
						findings = append(findings, map[string]any{
							"code": "primary_regressed", "id": mid, "severity": "adverse",
							"message": fmt.Sprintf("Primary metric %q moved against target direction by %v", mid, cli.Round(-fav, 6)),
						})
					}
				} else if fav >= minP {
					outcome = "met_threshold"
				} else {
					outcome = "below_threshold"
				}
			}
		}

		var cv, tv, uncAny, unitAny any
		if ctrl.value != nil {
			cv = *ctrl.value
		}
		if trt.value != nil {
			tv = *trt.value
		}
		if hasUnc {
			uncAny = uncObj
		}
		if u, ok := cli.AsString(m["unit"]); ok {
			unitAny = u
		}
		conf := "unassessed"
		if hasUnc {
			conf = "supplied"
		}
		results = append(results, map[string]any{
			"control_n": ctrl.n, "control_value": cv, "delta": deltaAny,
			"direction": dir, "id": mid, "kind": kind, "outcome": outcome,
			"relative_delta_pct": relAny, "role": role, "statistical_confidence": conf,
			"treatment_n": trt.n, "treatment_value": tv, "uncertainty": uncAny, "unit": unitAny,
		})
	}

	sort.Slice(results, func(i, j int) bool { return results[i]["id"].(string) < results[j]["id"].(string) })
	sort.Slice(findings, func(i, j int) bool {
		if findings[i]["code"].(string) != findings[j]["code"].(string) {
			return findings[i]["code"].(string) < findings[j]["code"].(string)
		}
		return findings[i]["id"].(string) < findings[j]["id"].(string)
	})

	grCount, unassessed := 0, 0
	breached, incGr := []string{}, []string{}
	for _, r := range results {
		if r["statistical_confidence"] == "unassessed" {
			unassessed++
		}
		if r["role"] == "guardrail" {
			grCount++
			if r["outcome"] == "breached" {
				breached = append(breached, r["id"].(string))
			} else if r["outcome"] == "incomplete" {
				incGr = append(incGr, r["id"].(string))
			}
		}
	}

	caveats := []string{}
	if mode == "observational" {
		caveats = append(caveats, "Observational mode: deltas are descriptive only and do not support causal uplift claims.")
	}
	if unassessed > 0 {
		caveats = append(caveats, fmt.Sprintf("Statistical confidence is unassessed for %d metric(s); meeting a practical threshold does not prove statistical significance or rollout readiness.", unassessed))
	}
	if grCount == 0 {
		caveats = append(caveats, "No guardrail metrics were declared.")
	}

	hasAdv, hasInc := false, grCount == 0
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

	return map[string]any{
		"assignment_unit":       strings.TrimSpace(assignUnit),
		"breached_guardrails":   breached,
		"causal_claim_allowed":  mode == "controlled",
		"caveats":               caveats,
		"findings":              findings,
		"guardrails_passed":     len(breached) == 0 && len(incGr) == 0 && grCount > 0,
		"incomplete_guardrails": incGr,
		"metrics":               results,
		"mode":                  mode,
		"name":                  strings.TrimSpace(name),
		"population":            cPop,
		"schema_version":        1,
		"status":                status,
		"tool":                  "experiment",
	}, nil
}

func renderMarkdown(v any) string {
	r := v.(map[string]any)
	lines := []string{
		fmt.Sprintf("# Experiment outcome report: %s", r["name"]), "",
		fmt.Sprintf("- Mode: `%s` (causal claim allowed: `%v`)", r["mode"], r["causal_claim_allowed"]),
		fmt.Sprintf("- Population / assignment unit: `%s` / `%s`", r["population"], r["assignment_unit"]),
		fmt.Sprintf("- Status: `%s` (guardrails passed: `%v`)", r["status"], r["guardrails_passed"]),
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
		if cmd != "validate" && cmd != "analyze" {
			return cli.ExitInvalid, cli.Invalid("Unknown subcommand: %q", cmd)
		}
		if len(pos) < 2 {
			return cli.ExitInvalid, cli.Invalid("%s requires an experiment JSON file path", cmd)
		}
		raw, err := cli.ReadJSONFile(pos[1], "experiment JSON")
		if err != nil {
			return cli.ExitInvalid, err
		}
		report, err := analyzeExperiment(raw)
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
	}, usage)
}
