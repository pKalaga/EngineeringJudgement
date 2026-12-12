"""Cross-language parity (Python vs Go) and deterministic CLI contract tests."""

from __future__ import annotations

import ast
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
PY_DIR = ROOT / "tools" / "python"
GO_CMD_DIR = ROOT / "tools" / "go" / "cmd"

TOOL_SPECS = (
    ("casebook", "casebook.py", ["index", "examples/casebook/cases"]),
    ("experiment", "experiment.py", ["analyze", "examples/experiment/faster-search-higher-errors.json"]),
    ("impact", "impact.py", ["affected", "--manifests-dir", "examples/impact/packages", "--changed", "@demo/core", "--new-version", "@demo/core=2.0.0", "--cochanges", "examples/impact/cochanges.json"]),
    ("prose-lint", "prose_lint.py", ["check", "examples/prose-lint/draft-with-friction.md"]),
    ("regression", "regression.py", ["validate", "examples/regression/matrix.json"]),
    ("spec-states", "spec_states.py", ["validate", "examples/spec-states/filtered-list-bulk-archive.json", "--strict"]),
    ("timeline", "timeline.py", ["compare", "examples/timeline/stale-response.jsonl", "--hypotheses", "examples/timeline/hypotheses.json"]),
    ("trace", "trace.py", ["analyze", "examples/trace/filter-list-before.json", "--scenario", "examples/trace/scenario.json"]),
    ("tradeoffs", "tradeoffs.py", ["analyze", "examples/tradeoffs/roadmap-options.json", "--strict"]),
)


class ParityAndContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._tmp = tempfile.TemporaryDirectory(prefix="ej-go-parity-")
        cls.go_bin = Path(cls._tmp.name)
        env = {**os.environ, "CGO_ENABLED": "0"}
        res = subprocess.run(
            ["go", "build", "-o", str(cls.go_bin), "./tools/go/cmd/..."],
            cwd=ROOT,
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )
        if res.returncode != 0:
            raise AssertionError(f"Failed building Go tools:\n{res.stderr}")

    @classmethod
    def tearDownClass(cls) -> None:
        cls._tmp.cleanup()

    def _run_py(self, py_name: str, args: list[str]) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, str(PY_DIR / py_name), *args],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=False,
        )

    def _run_go(self, go_name: str, args: list[str]) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [str(self.go_bin / go_name), *args],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=False,
        )

    def test_zero_mjs_files_and_zero_external_or_exec_imports(self) -> None:
        mjs_files = [p for p in ROOT.rglob("*.mjs") if ".git" not in p.parts]
        self.assertEqual(mjs_files, [], f"Unexpected .mjs files remain: {mjs_files}")

        discovered_py = sorted(p.name for p in PY_DIR.glob("*.py") if p.name != "__init__.py")
        discovered_go = sorted(p.name for p in GO_CMD_DIR.iterdir() if p.is_dir())
        self.assertEqual(discovered_py, sorted(s[1] for s in TOOL_SPECS))
        self.assertEqual(discovered_go, sorted(s[0] for s in TOOL_SPECS))

        allowed_py = set(sys.stdlib_module_names) | {"tools"}
        for py_file in sorted(PY_DIR.rglob("*.py")):
            tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
            for node in ast.walk(tree):
                if isinstance(node, ast.Import):
                    for alias in node.names:
                        top = alias.name.split(".")[0]
                        self.assertIn(top, allowed_py, f"External import {top} in {py_file}")
                        self.assertNotEqual(top, "subprocess", f"subprocess forbidden in {py_file}")
                elif isinstance(node, ast.ImportFrom) and node.module:
                    top = node.module.split(".")[0]
                    self.assertIn(top, allowed_py, f"External import {top} in {py_file}")
                    self.assertNotEqual(top, "subprocess", f"subprocess forbidden in {py_file}")

        go_mod = (ROOT / "go.mod").read_text(encoding="utf-8")
        self.assertNotRegex(go_mod, r"(?m)^\s*require\b", "go.mod must have zero external dependencies")
        for go_file in sorted((ROOT / "tools" / "go").rglob("*.go")):
            src = go_file.read_text(encoding="utf-8")
            self.assertNotIn('"os/exec"', src, f"os/exec forbidden in {go_file}")

    def test_all_nine_tools_pass_cli_contracts_and_byte_identical_python_go_parity(self) -> None:
        with tempfile.TemporaryDirectory(prefix="ej-out-") as out_dir:
            for go_name, py_name, sample_args in TOOL_SPECS:
                with self.subTest(tool=go_name):
                    for label, runner in (("python", lambda a: self._run_py(py_name, a)), ("go", lambda a: self._run_go(go_name, a))):
                        help_res = runner(["--help"])
                        self.assertEqual(help_res.returncode, 0, f"{label} {go_name} --help failed: {help_res.stderr}")
                        self.assertIn("Exit codes:", help_res.stdout)

                        bad_flag = runner(["--not-a-real-flag"])
                        self.assertEqual(bad_flag.returncode, 2, f"{label} {go_name} must exit 2 on unknown flag")

                        out_path = str(Path(out_dir) / f"{label}-{go_name}.json")
                        self.assertEqual(runner([*sample_args, "--output", out_path]).returncode, 0)
                        self.assertEqual(runner([*sample_args, "--output", out_path]).returncode, 3)
                        self.assertEqual(runner([*sample_args, "--output", out_path, "--force"]).returncode, 0)

                    py_first = self._run_py(py_name, sample_args)
                    py_second = self._run_py(py_name, sample_args)
                    go_first = self._run_go(go_name, sample_args)
                    self.assertEqual(py_first.returncode, 0, py_first.stderr)
                    self.assertEqual(go_first.returncode, 0, go_first.stderr)
                    self.assertEqual(py_first.stdout, py_second.stdout)
                    self.assertEqual(py_first.stdout, go_first.stdout)
                    json.loads(py_first.stdout)

    def test_secondary_subcommands_parity_between_python_and_go(self) -> None:
        with tempfile.TemporaryDirectory(prefix="ej-sec-") as tmp:
            tpath = Path(tmp)
            # Generate regression results via runnable Python lab and verify Python vs Go compare-results parity.
            reg_results = tpath / "results.json"
            lab = subprocess.run(
                [sys.executable, str(ROOT / "examples/regression/run_matrix.py"), "--output", str(reg_results)],
                cwd=ROOT, capture_output=True, text=True, check=True,
            )
            self.assertEqual(lab.returncode, 0)

            # Generate trace before/after summaries for trace compare parity.
            tb, ta = tpath / "b.json", tpath / "a.json"
            self.assertEqual(self._run_py("trace.py", ["analyze", "examples/trace/filter-list-before.json", "--scenario", "examples/trace/scenario.json", "--output", str(tb)]).returncode, 0)
            self.assertEqual(self._run_py("trace.py", ["analyze", "examples/trace/filter-list-after.json", "--scenario", "examples/trace/scenario.json", "--output", str(ta)]).returncode, 0)

            secondary = [
                ("regression", "regression.py", ["compare-results", "--matrix", "examples/regression/matrix.json", "--results", str(reg_results), "--strict"]),
                ("timeline", "timeline.py", ["timeline", "examples/timeline/stale-response.jsonl"]),
                ("impact", "impact.py", ["waves", "--manifests-dir", "examples/impact/packages"]),
                ("trace", "trace.py", ["compare", "--before", str(tb), "--after", str(ta), "--strict"]),
                ("tradeoffs", "tradeoffs.py", ["sensitivity", "examples/tradeoffs/roadmap-options.json"]),
                ("casebook", "casebook.py", ["export", "examples/casebook/cases", "--mode", "learner"]),
                ("casebook", "casebook.py", ["export", "examples/casebook/cases", "--mode", "review", "--case", "001-stale-async-response"]),
                ("prose-lint", "prose_lint.py", ["check", "examples/prose-lint/draft-with-friction.md", "--glossary", "examples/prose-lint/glossary.json"]),
            ]
            for go_name, py_name, args in secondary:
                with self.subTest(cmd=f"{go_name} {args[0]}"):
                    pr = self._run_py(py_name, args)
                    gr = self._run_go(go_name, args)
                    self.assertEqual(pr.returncode, gr.returncode, f"{go_name}: py={pr.stderr} go={gr.stderr}")
                    self.assertEqual(pr.stdout, gr.stdout)

    def test_baseline_skill_readme_and_catalog_alignment(self) -> None:
        baseline = (ROOT / "skills/engineering-judgement/SKILL.md").read_text(encoding="utf-8")
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        for go_name, py_name, _ in TOOL_SPECS:
            self.assertIn(f"tools/python/{py_name}", baseline)
            self.assertIn(f"tools/go/cmd/{go_name}", baseline)
            self.assertIn(f"tools/python/{py_name}", readme)
            self.assertIn(f"tools/go/cmd/{go_name}", readme)

        catalog = json.loads((ROOT / "catalog.json").read_text(encoding="utf-8"))
        for entry in catalog["entries"]:
            content = (ROOT / entry["path"]).read_text(encoding="utf-8")
            m = re.match(r"^---\n([\s\S]*?)\n---", content)
            self.assertIsNotNone(m, f'{entry["path"]} must contain YAML frontmatter')
            self.assertRegex(m.group(1), r"(?m)^name:\s*\S+")
            self.assertRegex(m.group(1), r"(?m)^description:\s*\S+")


if __name__ == "__main__":
    unittest.main()
