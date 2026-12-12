"""Restore reviewed upstream files without executing or silently replacing them."""

import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import sys
from urllib.parse import quote
from urllib.request import urlopen


def safe_path(root, value):
    if not isinstance(value, str) or not value or "\\" in value:
        raise ValueError("Expected a repository-relative POSIX path")
    path = PurePosixPath(value)
    if (
        path.is_absolute() or ".." in path.parts or ":" in value
        or value != path.as_posix() or value == "."
    ):
        raise ValueError("Path must stay inside the repository")
    target = root / path
    if not target.resolve().is_relative_to(root.resolve()):
        raise ValueError("Path resolves outside the repository")
    if any(root.joinpath(*path.parts[:i]).is_symlink() for i in range(1, len(path.parts) + 1)):
        raise ValueError("Repository paths must not traverse symlinks")
    return target


def read_lock(root):
    lock = json.loads((root / "vendor-lock.json").read_text(encoding="utf-8"))
    if not isinstance(lock, dict) or lock.get("schema_version") != 1:
        raise ValueError("Unsupported vendor lock schema")
    sources = lock.get("sources")
    if not isinstance(sources, list) or not sources:
        raise ValueError("Vendor lock must contain sources")
    source_ids, paths = set(), set()
    for source in sources:
        if not isinstance(source, dict):
            raise ValueError("Invalid vendor source")
        source_id = source.get("id")
        if not isinstance(source_id, str) or not re.fullmatch(r"[a-z0-9-]+", source_id):
            raise ValueError("Invalid vendor source ID")
        if source_id in source_ids:
            raise ValueError("Duplicate vendor source ID")
        source_ids.add(source_id)
        if source.get("license") != "MIT":
            raise ValueError("Only reviewed MIT sources may be bundled")
        if not re.fullmatch(r"[\w.-]+/[\w.-]+", str(source.get("repository", ""))):
            raise ValueError("Invalid upstream repository")
        if not re.fullmatch(r"[0-9a-f]{40}", str(source.get("revision", ""))):
            raise ValueError("Upstream revision must be a full commit SHA")
        files = source.get("files")
        if not isinstance(files, list) or not files:
            raise ValueError("Vendor source must contain files")
        for item in files:
            if not isinstance(item, dict):
                raise ValueError("Invalid vendor file")
            target = safe_path(root, item.get("path"))
            safe_path(root, item.get("upstream_path"))
            if len(target.relative_to(root).parts) < 3 or not item["path"].startswith("skills/"):
                raise ValueError("Vendored files must live under skills/")
            if item["path"] in paths:
                raise ValueError("Duplicate vendored path")
            paths.add(item["path"])
            if not re.fullmatch(r"[0-9a-f]{64}", str(item.get("sha256", ""))):
                raise ValueError("Invalid vendored SHA-256")
    return sources


def download(url):
    with urlopen(url, timeout=30) as response:
        if not response.url.startswith("https://raw.githubusercontent.com/"):
            raise ValueError("Unexpected upstream redirect")
        return response.read()


def restore(root, fetch=download):
    sources = read_lock(root)
    pending = []
    for source in sources:
        for item in source["files"]:
            target = safe_path(root, item["path"])
            if target.exists():
                if hashlib.sha256(target.read_bytes()).hexdigest() != item["sha256"]:
                    raise ValueError(f"Refusing to overwrite changed file: {item['path']}")
                continue
            url = (
                f"https://raw.githubusercontent.com/{source['repository']}/"
                f"{source['revision']}/{quote(item['upstream_path'], safe='/')}"
            )
            data = fetch(url)
            if hashlib.sha256(data).hexdigest() != item["sha256"]:
                raise ValueError(f"Upstream checksum mismatch: {item['path']}")
            pending.append((target, data))

    # Check all bytes before writing any downloaded file.
    for target, data in pending:
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("xb") as output:
            output.write(data)
    return len(pending)


def main():
    root = Path(__file__).resolve().parents[1]
    try:
        count = restore(root)
    except (OSError, ValueError) as error:
        print(f"Vendor restore failed: {error}", file=sys.stderr)
        return 1
    print(f"Restored {count} files; all existing locked files match.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
