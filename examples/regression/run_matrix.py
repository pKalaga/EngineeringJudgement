#!/usr/bin/env python3
"""Scoped runner for the synthetic regression lab under examples/regression/.

Executes only the fixed built-in behavior test file against baseline and the
three fixed synthetic variants; never executes commands from input files.
"""

from __future__ import annotations

import os
from pathlib import Path
import re
import subprocess
import sys

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from tools.python.lib.cli import EXIT_OK, canonical_json, parse_cli_args, run_cli, write_result

LAB_DIR = Path(__file__).resolve().parent
TEST_FILE = LAB_DIR / "tests" / "test_behaviors.py"
FIXED_VARIANTS = ("double-submit", "leaked-listener", "stale-overwrite")

USAGE = """Usage:
  python3 examples/regression/run_matrix.py [--output <file>] [--force]

Runs the fixed synthetic regression lab against baseline and its 3 faulty variants
and emits deterministic results.json compatible with tools/python/regression.py
and tools/go/cmd/regression.
"""


def _parse_failures(output: str) -> list[str]:
    failures = sorted({
        match.group(1)
        for match in re.finditer(r"^(?:FAIL|ERROR):\s+(\w+)\s+\(", output, re.MULTILINE)
    })
    return failures


def _run_variant(fault: str) -> dict[str, object]:
    env = {**os.environ, "REGRESSION_FAULT": fault, "PYTHONDONTWRITEBYTECODE": "1"}
    res = subprocess.run(
        [sys.executable, str(TEST_FILE), "-v"],
        capture_output=True,
        text=True,
        env=env,
        check=False,
    )
    combined = (res.stdout or "") + "\n" + (res.stderr or "")
    failed_tests = _parse_failures(combined)
    if res.returncode == 0:
        return {"failed_tests": [], "status": "pass"}
    if not failed_tests:
        return {"failed_tests": [], "status": "infra_error"}
    return {"failed_tests": failed_tests, "status": "fail"}


def main() -> int:
    flags, _ = parse_cli_args(sys.argv[1:])
    if flags["help"]:
        sys.stdout.write(USAGE)
        return EXIT_OK

    payload = {
        "baseline": _run_variant("baseline"),
        "runs": [
            {"variant_id": variant_id, **_run_variant(variant_id)}
            for variant_id in FIXED_VARIANTS
        ],
        "schema_version": 1,
    }
    write_result(
        canonical_json(payload),
        output_path=flags.get("output"),
        force=bool(flags.get("force")),
    )
    return EXIT_OK


if __name__ == "__main__":
    run_cli(main, USAGE)
