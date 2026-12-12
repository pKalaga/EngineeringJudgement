"""Check the public bundle locally, without network calls or dependencies."""

import ast
import hashlib
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import subprocess
import sys
from urllib.parse import unquote, urlsplit

if __package__:
    from .vendor import read_lock, safe_path
else:
    from vendor import read_lock, safe_path


REQUIRED = (
    "LICENSE", "README.md", "SOURCES.md", "THIRD_PARTY_NOTICES.md",
    "CONTRIBUTING.md", "SECURITY.md",
)
CACHE_DIRS = {".git", "__pycache__", ".venv", "node_modules"}
SENSITIVE = (
    ("credential", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}\b")),
    ("credential", re.compile(r"\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b")),
    ("AWS access key", re.compile(r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b")),
    ("private key", re.compile(r"-----BEGIN (?:\w+ )?PRIVATE KEY-----")),
    ("internal reference", re.compile(
        r"\b[a-z0-9-]+[.]visualstudio[.]com|\bdev[.]azure[.]com\b|"
        r"@[a-z0-9._-]*internal[/]|https?://[^\s/]*[.]sharepoint[.]com", re.I
    )),
    ("personal absolute path", re.compile(r"/(?:Users|home)/[A-Za-z0-9_.-]+/")),
)


class HTMLLinks(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links = []

    def handle_starttag(self, tag, attrs):
        for name, value in attrs:
            if name in {"href", "src"} and value:
                self.links.append(value)


def public_files(root):
    if (root / ".git").exists():
        result = subprocess.run(
            ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
            cwd=root, capture_output=True, check=True,
        )
        return sorted({root / p for p in result.stdout.decode().split("\0") if p})
    return sorted(
        p for p in root.rglob("*")
        if (p.is_file() or p.is_symlink()) and not CACHE_DIRS.intersection(p.relative_to(root).parts)
    )


def has_mit_notice(text):
    return all(term in text for term in (
        "MIT License", "Copyright", "Permission is hereby granted, free of charge",
        "The above copyright notice", 'THE SOFTWARE IS PROVIDED "AS IS"',
    ))


def local_links(path, text):
    if path.suffix == ".html":
        parser = HTMLLinks()
        parser.feed(text)
        return parser.links
    if path.suffix != ".md":
        return []
    # Examples of Markdown inside fenced blocks or inline code are not document links.
    text = re.sub(r"(?ms)^([ \t]*)(`{3,}|~{3,}).*?^\1\2[ \t]*$", "", text)
    text = re.sub(r"(`+)([^`]*?)\1", "", text)
    return re.findall(r"\[[^\]\n]*\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)", text)


def check_repository(root):
    root = root.resolve()
    errors = []
    for name in REQUIRED:
        if not (root / name).is_file():
            errors.append(f"Missing required file: {name}")
    if (root / "LICENSE").is_file() and not has_mit_notice((root / "LICENSE").read_text()):
        errors.append("Root LICENSE must contain the MIT grant and notice")

    try:
        sources = read_lock(root)
    except (OSError, ValueError) as error:
        errors.append(f"Invalid vendor-lock.json: {type(error).__name__}")
        sources = []
    locked = {}
    source_ids = {source["id"] for source in sources}
    for source in sources:
        for item in source["files"]:
            locked[item["path"]] = source["id"]
            path = root / item["path"]
            if not path.is_file():
                errors.append(f"Missing vendored file: {item['path']}")
            elif hashlib.sha256(path.read_bytes()).hexdigest() != item["sha256"]:
                errors.append(f"Vendored checksum mismatch: {item['path']}")
            if path.name == "LICENSE" and path.is_file():
                if not has_mit_notice(path.read_text(encoding="utf-8")):
                    errors.append(f"Missing MIT grant or copyright notice: {item['path']}")

    try:
        catalog = json.loads((root / "catalog.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        catalog = {}
    if not isinstance(catalog, dict):
        catalog = {}
    if catalog.get("schema_version") != 2 or catalog.get("license") != "MIT":
        errors.append("Catalog must use schema version 2 and MIT")
    entries = catalog.get("entries", [])
    if not isinstance(entries, list) or not entries:
        errors.append("Catalog must contain entry objects")
        entries = []
    ids = set()
    readme = (root / "README.md").read_text() if (root / "README.md").is_file() else ""
    for entry in entries:
        if not isinstance(entry, dict):
            errors.append("Invalid catalog entry")
            continue
        entry_id = entry.get("id")
        if not isinstance(entry_id, str) or not re.fullmatch(r"[a-z0-9-]+", entry_id):
            errors.append("Invalid catalog entry ID")
            continue
        if entry_id in ids:
            errors.append(f"Duplicate catalog entry: {entry_id}")
        ids.add(entry_id)
        try:
            path = safe_path(root, entry.get("path"))
        except ValueError:
            errors.append(f"Invalid entry path: {entry_id}")
            continue
        if path.parent != root / "skills" / entry_id or not path.is_file():
            errors.append(f"Missing or misplaced catalog entry: {entry_id}")
        if entry.get("kind") not in {"skill", "agent"}:
            errors.append(f"Invalid entry format: {entry_id}")
        elif (path.name == "SKILL.md") != (entry["kind"] == "skill"):
            errors.append(f"Entry filename does not match format: {entry_id}")
        if not isinstance(entry.get("summary"), str) or not entry["summary"].strip():
            errors.append(f"Missing entry summary: {entry_id}")
        if f"]({entry['path']})" not in readme:
            errors.append(f"README is missing catalog link: {entry_id}")
        if "source" not in entry:
            errors.append(f"Missing source declaration: {entry_id}")
        elif entry["source"] is not None:
            if not isinstance(entry["source"], str):
                errors.append(f"Invalid entry source: {entry_id}")
            elif entry["source"] not in source_ids or locked.get(entry["path"]) != entry["source"]:
                errors.append(f"Unverified entry source: {entry_id}")
            license_path = f"skills/{entry_id}/LICENSE"
            if locked.get(license_path) != entry["source"]:
                errors.append(f"Missing locked upstream license: {entry_id}")
        elif entry["path"] in locked:
            errors.append(f"Vendored entry labeled original: {entry_id}")
    if not isinstance(catalog.get("baseline"), str) or catalog["baseline"] not in ids:
        errors.append("Catalog baseline is missing")

    try:
        files = public_files(root)
    except subprocess.CalledProcessError:
        errors.append("Cannot enumerate public Git files")
        files = []
    for path in files:
        relative = path.relative_to(root).as_posix()
        if path.is_symlink():
            errors.append(f"Public bundle must not contain symlinks: {relative}")
            continue
        if not path.is_file():
            errors.append(f"Public file is missing: {relative}")
            continue
        parts = path.relative_to(root).parts
        if parts[0] == "skills" and len(parts) > 1:
            if parts[1] not in ids:
                errors.append(f"File belongs to an uncataloged skill: {relative}")
            entry = next((e for e in entries if isinstance(e, dict) and e.get("id") == parts[1]), {})
            if entry.get("source") is not None and relative not in locked:
                errors.append(f"Unrecorded vendored file: {relative}")
        if path.suffix == ".mjs":
            errors.append(f"Deprecated .mjs file in public bundle: {relative}")
        if parts[0] == "tools" and len(parts) == 3 and parts[1] == "python" and path.suffix == ".py" and path.name != "__init__.py":
            if f"]({relative})" not in readme:
                errors.append(f"README is missing Python tool link: {relative}")
        if parts[0] == "tools" and len(parts) == 5 and parts[1] == "go" and parts[2] == "cmd" and path.name == "main.go":
            if f"]({relative})" not in readme:
                errors.append(f"README is missing Go tool link: {relative}")
        if parts[0] == "tools" and len(parts) >= 2 and parts[1] == "python" and path.suffix == ".py":
            try:
                tree = ast.parse(path.read_text(encoding="utf-8"), filename=relative)
            except (UnicodeDecodeError, SyntaxError) as exc:
                errors.append(f"Invalid Python syntax in {relative}: {exc}")
                tree = None
            if tree is not None:
                allowed = set(sys.stdlib_module_names) | {"tools"}
                for node in ast.walk(tree):
                    if isinstance(node, ast.Import):
                        for alias in node.names:
                            top = alias.name.split(".")[0]
                            if top not in allowed:
                                errors.append(f"External dependency not allowed in {relative}: {top}")
                            if top == "subprocess":
                                errors.append(f"Shell execution import not allowed in deterministic tool {relative}")
                    elif isinstance(node, ast.ImportFrom) and node.module:
                        top = node.module.split(".")[0]
                        if top not in allowed:
                            errors.append(f"External dependency not allowed in {relative}: {top}")
                        if top == "subprocess":
                            errors.append(f"Shell execution import not allowed in deterministic tool {relative}")
        if parts[0] == "tools" and len(parts) >= 2 and parts[1] == "go" and path.suffix == ".go":
            try:
                go_text = path.read_text(encoding="utf-8")
            except UnicodeDecodeError:
                go_text = ""
            if '"os/exec"' in go_text:
                errors.append(f"Shell execution import not allowed in deterministic tool {relative}")
        if relative == "go.mod":
            try:
                gomod_text = path.read_text(encoding="utf-8")
            except UnicodeDecodeError:
                gomod_text = ""
            if re.search(r"(?m)^\s*require\b", gomod_text):
                errors.append("External Go dependencies are not allowed in go.mod")
        if (
            path.name == ".DS_Store" or path.name == ".env"
            or (path.name.startswith(".env.") and path.name != ".env.example")
            or parts[0] in {"handoffs", ".agents", ".copilot", ".claude"}
            or CACHE_DIRS.intersection(parts)
            or (parts[0] == "learning-box" and (
                path.name == "NOTES.md" or "learning-records" in parts
            ))
        ):
            errors.append(f"Private or generated material in public bundle: {relative}")
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            errors.append(f"Unexpected binary file in public bundle: {relative}")
            continue
        for label, pattern in SENSITIVE:
            for match in pattern.finditer(text):
                line = text.count("\n", 0, match.start()) + 1
                errors.append(f"{relative}:{line}: possible {label} (content redacted)")
        for target in local_links(path, text):
            parsed = urlsplit(target)
            if parsed.scheme or parsed.netloc or not parsed.path:
                continue
            decoded = unquote(parsed.path)
            destination = path.parent / decoded
            if not destination.resolve().is_relative_to(root):
                errors.append(f"Local link leaves repository: {relative}")
            elif not destination.exists():
                errors.append(f"Broken local link in {relative}: {decoded}")
    return errors


def main():
    errors = check_repository(Path(__file__).resolve().parents[1])
    if errors:
        print(f"Repository checks failed ({len(errors)} findings):", file=sys.stderr)
        for error in errors:
            print(f"- {error}", file=sys.stderr)
        return 1
    print("Repository checks passed: catalog, local links, MIT notices, vendor hashes, publication hygiene.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
