"""Shared deterministic CLI contract for tools/python/*.py."""

from __future__ import annotations

from decimal import Decimal, ROUND_HALF_UP
import json
import math
from pathlib import Path
import sys
from typing import Any, Callable

EXIT_OK = 0
EXIT_FINDING = 1
EXIT_INVALID = 2
EXIT_EXISTS = 3


class CliError(Exception):
    def __init__(self, message: str, exit_code: int = EXIT_INVALID) -> None:
        super().__init__(message)
        self.message = message
        self.exit_code = exit_code


def round_num(value: int | float, decimals: int = 3) -> int | float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise CliError(f"Expected finite number, received {value!r}")
    quantum = Decimal(10) ** (-decimals)
    dec = Decimal(str(float(value))).quantize(quantum, rounding=ROUND_HALF_UP)
    num = float(dec)
    if num == 0.0:
        return 0
    if num.is_integer():
        return int(num)
    return num


def canonical_json(value: Any) -> str:
    return json.dumps(value, indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def parse_cli_args(
    argv: list[str],
    *,
    value_flags: set[str] | tuple[str, ...] = (),
    multi_flags: set[str] | tuple[str, ...] = (),
    bool_flags: set[str] | tuple[str, ...] = (),
) -> tuple[dict[str, Any], list[str]]:
    val_set = {"format", "output", *value_flags}
    multi_set = set(multi_flags)
    bool_set = {"help", "force", "strict", *bool_flags}

    flags: dict[str, Any] = {
        "format": "json",
        "force": False,
        "strict": False,
        "help": False,
    }
    for name in multi_set:
        flags[name] = []
    positionals: list[str] = []

    i = 0
    while i < len(argv):
        token = argv[i]
        if token in ("-h", "--help"):
            flags["help"] = True
            i += 1
            continue
        if token == "--":
            positionals.extend(argv[i + 1 :])
            break
        if not token.startswith("--"):
            if token.startswith("-") and len(token) > 1:
                raise CliError(f"Unknown option: {token}")
            positionals.append(token)
            i += 1
            continue

        if "=" in token:
            name, inline_value = token[2:].split("=", 1)
        else:
            name, inline_value = token[2:], None

        if name in bool_set:
            if inline_value is not None:
                raise CliError(f"Flag --{name} does not accept a value")
            flags[name] = True
            i += 1
            continue

        if name in val_set or name in multi_set:
            if inline_value is not None:
                value = inline_value
            else:
                if i + 1 >= len(argv):
                    raise CliError(f"Missing value for --{name}")
                i += 1
                value = argv[i]
            if name in multi_set:
                flags[name].append(value)
            else:
                flags[name] = value
            i += 1
            continue

        raise CliError(f"Unknown option: --{name}")

    if flags["format"] not in ("json", "markdown"):
        raise CliError(
            f'Unsupported --format "{flags["format"]}"; expected "json" or "markdown"'
        )
    return flags, positionals


def read_text_file(file_path: str | None, label: str = "input") -> str:
    if not file_path or not isinstance(file_path, str):
        raise CliError(f"Missing {label} file path")
    try:
        return Path(file_path).read_text(encoding="utf-8")
    except OSError as exc:
        raise CliError(f'Cannot read {label} file "{file_path}": {exc.strerror or exc}') from exc


def read_json_file(file_path: str | None, label: str = "JSON") -> Any:
    text = read_text_file(file_path, label)
    try:
        return json.loads(text)
    except ValueError as exc:
        raise CliError(f'Invalid {label} in "{file_path}": {exc}') from exc


def write_result(content: str, *, output_path: str | None = None, force: bool = False) -> None:
    text = content if content.endswith("\n") else content + "\n"
    if not output_path:
        sys.stdout.write(text)
        return
    resolved = Path(output_path).resolve()
    if resolved.exists() and not force:
        raise CliError(
            f'Refusing to overwrite existing file "{output_path}"; pass --force to replace it',
            EXIT_EXISTS,
        )
    resolved.parent.mkdir(parents=True, exist_ok=True)
    resolved.write_text(text, encoding="utf-8")


def render_output(
    payload: Any,
    render_markdown: Callable[[Any], str],
    flags: dict[str, Any],
) -> None:
    text = render_markdown(payload) if flags["format"] == "markdown" else canonical_json(payload)
    write_result(text, output_path=flags.get("output"), force=bool(flags.get("force")))


def run_cli(handler: Callable[[], int], usage_text: str) -> None:
    try:
        code = handler()
        sys.exit(code if isinstance(code, int) else EXIT_OK)
    except CliError as exc:
        sys.stderr.write(f"Error: {exc.message}\n")
        if exc.exit_code == EXIT_INVALID and usage_text:
            sys.stderr.write("\nRun with --help for usage.\n")
        sys.exit(exc.exit_code)
    except Exception as exc:  # pragma: no cover - defensive fallback
        sys.stderr.write(f"Unexpected error: {exc}\n")
        sys.exit(EXIT_INVALID)
