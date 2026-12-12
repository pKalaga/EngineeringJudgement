import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

from scripts.check_repository import check_repository
from scripts.vendor import restore


REPO = Path(__file__).resolve().parents[1]


class RepositoryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        for name in (
            "LICENSE", "SOURCES.md", "THIRD_PARTY_NOTICES.md",
            "CONTRIBUTING.md", "SECURITY.md",
        ):
            self.write(name, (REPO / "LICENSE").read_text() if name == "LICENSE" else "# Document\n")
        self.skill = "---\nname: example\ndescription: Test an example\n---\n# Example\n"
        self.license = (REPO / "LICENSE").read_text()
        self.write("skills/example/SKILL.md", self.skill)
        self.write("skills/example/LICENSE", self.license)
        self.write("README.md", "[Example](skills/example/SKILL.md)\n")
        self.catalog = {
            "schema_version": 2, "license": "MIT", "baseline": "example",
            "entries": [{
                "id": "example", "kind": "skill", "path": "skills/example/SKILL.md",
                "summary": "Example workflow", "source": "upstream",
            }],
        }
        self.lock = {
            "schema_version": 1,
            "sources": [{
                "id": "upstream", "repository": "example/prompts", "revision": "a" * 40,
                "license": "MIT",
                "files": [
                    self.record("skills/example/SKILL.md", self.skill),
                    self.record("skills/example/LICENSE", self.license, "LICENSE"),
                ],
            }],
        }
        self.save_metadata()

    def write(self, relative, text):
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")

    def record(self, path, text, upstream=None):
        return {
            "path": path, "upstream_path": upstream or path,
            "sha256": hashlib.sha256(text.encode()).hexdigest(),
        }

    def save_metadata(self):
        self.write("catalog.json", json.dumps(self.catalog))
        self.write("vendor-lock.json", json.dumps(self.lock))

    def assert_finding(self, expected):
        self.assertTrue(
            any(expected in finding for finding in check_repository(self.root)),
            f"Expected a finding containing {expected!r}",
        )

    def test_valid_bundle_and_fenced_markdown_examples(self):
        self.write("README.md", "[Example](skills/example/SKILL.md)\n```md\n[Mock](missing.md)\n```\n")
        self.assertEqual(check_repository(self.root), [])

    def test_changed_upstream_bytes_and_missing_license_are_rejected(self):
        self.write("skills/example/SKILL.md", self.skill + "Unrecorded change\n")
        (self.root / "skills/example/LICENSE").unlink()
        self.assert_finding("Vendored checksum mismatch")
        self.assert_finding("Missing vendored file: skills/example/LICENSE")

    def test_declared_mit_without_copyright_is_rejected(self):
        self.write("skills/example/LICENSE", "MIT License\n")
        self.lock["sources"][0]["files"][1] = self.record(
            "skills/example/LICENSE", "MIT License\n", "LICENSE",
        )
        self.save_metadata()
        self.assert_finding("Missing MIT grant or copyright notice")

    def test_non_mit_and_unpinned_sources_are_rejected(self):
        for key, value in (("license", "CC-BY-SA-4.0"), ("revision", "main")):
            with self.subTest(key=key):
                original = self.lock["sources"][0][key]
                self.lock["sources"][0][key] = value
                self.save_metadata()
                self.assert_finding("Invalid vendor-lock.json")
                self.lock["sources"][0][key] = original

    def test_unrecorded_files_and_uncataloged_skills_are_rejected(self):
        self.write("skills/example/extra.md", "# Unrecorded\n")
        self.write("skills/removed/SKILL.md", self.skill)
        self.assert_finding("Unrecorded vendored file")
        self.assert_finding("uncataloged skill")

    def test_markdown_and_html_missing_links_are_rejected(self):
        self.write("guide.md", "[Missing](missing.md)\n")
        self.write("lesson.html", '<script src="missing.js"></script>\n')
        self.assert_finding("Broken local link in guide.md")
        self.assert_finding("Broken local link in lesson.html")

    def test_private_content_is_reported_without_echoing_it(self):
        token = "gh" + "p_" + "notarealcredential" * 2
        internal = "https://dev." + "azure.com/example/private"
        self.write("handoffs/private.md", token + "\n" + internal + "\n")
        findings = check_repository(self.root)
        self.assertTrue(any("possible credential" in finding for finding in findings))
        self.assertTrue(any("possible internal reference" in finding for finding in findings))
        self.assertTrue(any("Private or generated material" in finding for finding in findings))
        self.assertNotIn(token, "\n".join(findings))
        self.assertNotIn(internal, "\n".join(findings))

    def test_catalog_duplicates_wrong_formats_and_malformed_types_are_rejected(self):
        self.catalog["entries"].append(dict(self.catalog["entries"][0]))
        self.catalog["entries"][0]["kind"] = "agent"
        self.catalog["entries"][0]["source"] = []
        self.catalog["baseline"] = []
        self.save_metadata()
        self.assert_finding("Duplicate catalog entry")
        self.assert_finding("Entry filename does not match format")
        self.assert_finding("Invalid entry source")
        self.assert_finding("Catalog baseline is missing")

    def test_escaping_paths_are_rejected_without_writing(self):
        self.lock["sources"][0]["files"][0]["path"] = "../outside.md"
        self.save_metadata()
        with self.assertRaisesRegex(ValueError, "inside the repository"):
            restore(self.root, fetch=lambda _: self.fail("Must not fetch unsafe paths"))

    def test_symlinked_vendor_paths_are_rejected(self):
        target = self.root / "skills/example/SKILL.md"
        target.unlink()
        target.symlink_to(self.root / "README.md")
        with self.assertRaisesRegex(ValueError, "symlinks"):
            restore(self.root, fetch=lambda _: self.fail("Must not fetch symlink paths"))

    def test_restore_is_verified_idempotent_and_refuses_local_edits(self):
        target = self.root / "skills/example/SKILL.md"
        target.unlink()
        fetched = []

        def fetch(url):
            fetched.append(url)
            return self.skill.encode()

        self.assertEqual(restore(self.root, fetch), 1)
        self.assertEqual(target.read_text(), self.skill)
        self.assertIn("/" + "a" * 40 + "/", fetched[0])
        self.assertEqual(restore(self.root, fetch), 0)
        self.assertEqual(len(fetched), 1)
        target.write_text("Local edit\n")
        with self.assertRaisesRegex(ValueError, "Refusing to overwrite"):
            restore(self.root, fetch)
        self.assertEqual(target.read_text(), "Local edit\n")

    def test_failed_download_does_not_write_any_pending_files(self):
        for item in self.lock["sources"][0]["files"]:
            (self.root / item["path"]).unlink()
        calls = iter((self.skill.encode(), b"Incorrect license"))
        with self.assertRaisesRegex(ValueError, "checksum mismatch"):
            restore(self.root, fetch=lambda _: next(calls))
        self.assertFalse((self.root / "skills/example/SKILL.md").exists())

    def test_git_enumeration_excludes_ignored_state_but_checks_tracked_state(self):
        subprocess.run(["git", "init", "-q", str(self.root)], check=True)
        self.write(".gitignore", "handoffs/\n")
        self.write("handoffs/local.md", "Private working note\n")
        self.assertEqual(check_repository(self.root), [])
        subprocess.run(["git", "add", "-f", "handoffs/local.md"], cwd=self.root, check=True)
        self.assert_finding("Private or generated material")

    def test_deterministic_tools_require_readme_links_and_builtin_imports_only(self):
        self.write("tools/legacy.mjs", "console.log('old');\n")
        self.write("tools/python/demo.py", "import requests\nimport subprocess\n")
        self.write("tools/go/cmd/demo/main.go", 'package main\nimport "os/exec"\nfunc main() {}\n')
        self.write("go.mod", "module example.com/test\n\ngo 1.22\n\nrequire example.com/dep v1.0.0\n")
        self.assert_finding("Deprecated .mjs file in public bundle: tools/legacy.mjs")
        self.assert_finding("README is missing Python tool link: tools/python/demo.py")
        self.assert_finding("External dependency not allowed in tools/python/demo.py: requests")
        self.assert_finding("Shell execution import not allowed in deterministic tool tools/python/demo.py")
        self.assert_finding("README is missing Go tool link: tools/go/cmd/demo/main.go")
        self.assert_finding("Shell execution import not allowed in deterministic tool tools/go/cmd/demo/main.go")
        self.assert_finding("External Go dependencies are not allowed in go.mod")


if __name__ == "__main__":
    unittest.main()
