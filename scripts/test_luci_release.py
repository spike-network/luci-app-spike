"""Exercise the release entry point on local git fixtures, without network access."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest


PACKAGE = Path(__file__).resolve().parents[1] / "luci-app-spike"


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.app = self.root / PACKAGE.name
        shutil.copytree(PACKAGE, self.app, ignore=shutil.ignore_patterns("__pycache__", ".DS_Store"))
        self.base = (self.app / "VERSION").read_text().strip()
        compiler = self.root / "mock-po2lmo"
        compiler.write_text('#!/bin/sh\ntest -s "$1" && printf mock-lmo > "$2"\n')
        compiler.chmod(0o755)
        self.env = dict(os.environ, PO2LMO=str(compiler), GIT_CONFIG_GLOBAL=os.devnull,
                        GIT_CONFIG_NOSYSTEM="1", GIT_COMMITTER_DATE="2026-12-31T16:00:01+00:00")
        self.git("init", "-q")
        self.commit()

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, env=self.env, text=True).strip()

    def commit(self):
        self.git("add", "luci-app-spike")
        self.git("-c", "user.name=mock-user", "-c", "user.email=mock-user@example.test",
                 "commit", "-qm", "test: prepare release fixture")
        self.sha = self.git("rev-parse", "HEAD")

    def release(self, *args, ok=True):
        result = subprocess.run([sys.executable, self.app / "release.py", *args], cwd=self.root,
                                env=self.env, text=True, capture_output=True)
        self.assertEqual(result.returncode == 0, ok, result.stderr)
        return result.stdout.strip()

    def verify(self, directory, version):
        path = self.root / directory
        manifest = json.loads((path / "RELEASE-MANIFEST.json").read_text())
        prefix = f"luci-app-spike-v{version}-all"
        archive = path / f"{prefix}.tar.gz"
        checksum = hashlib.sha256(archive.read_bytes()).hexdigest()
        self.assertEqual((path / "SHA256SUMS").read_text(), f"{checksum}  {archive.name}\n")
        self.assertEqual(manifest, {
            "schema_version": 1, "tag": f"v{version}", "version": version, "commit": self.sha,
            "artifacts": [{"target": "luci-all", "filename": archive.name, "sha256": checksum}],
        })
        expected = {
            "usr/share/spike/luci-version": f"{version}\n".encode(),
            "usr/lib/lua/luci/i18n/spike.zh-cn.lmo": b"mock-lmo",
        }
        for source, target in (("root/usr/share", "usr/share"), ("htdocs", "www")):
            base = self.app / source
            for file in base.rglob("*"):
                if file.is_file():
                    expected[f"{target}/{file.relative_to(base).as_posix()}"] = file.read_bytes()
        with tarfile.open(archive) as bundle:
            self.assertCountEqual(bundle.getnames(), [f"{prefix}/{name}" for name in expected])
            for entry in bundle:
                self.assertTrue(entry.isreg())
                self.assertEqual(entry.mode, 0o644)
                self.assertEqual(bundle.extractfile(entry).read(), expected[entry.name.split("/", 1)[1]])
        return checksum

    def test_stable_beta_and_reproducibility(self):
        for index, version in enumerate((self.base, self.base + "-beta.10")):
            tag = f"v{version}"
            self.git("tag", tag)
            self.assertEqual(self.release("version"), version)
            digests = []
            for suffix in ("a", "b"):
                output = f"dist{index}{suffix}"
                self.release("package", output, "--tag", tag)
                digests.append(self.verify(output, version))
            self.assertEqual(digests[0], digests[1])
            self.release("package", output, "--tag", tag, ok=False)
            self.git("tag", "-d", tag)

    def test_dev_and_local_versions(self):
        self.assertEqual(self.release("version"), f"{self.base}-20270101000001-{self.sha[:8]}")
        self.release("package", "dev", "--dev")
        version = json.loads((self.root / "dev/RELEASE-MANIFEST.json").read_text())["version"]
        self.assertRegex(version, rf"^{re.escape(self.base)}-[0-9]{{14}}-{self.sha[:8]}$")
        self.verify("dev", version)
        self.git("tag", f"v{version}")
        self.assertEqual(self.release("version"), version)
        self.git("tag", f"v{self.base}")
        (self.app / "Makefile").write_text("# mock change\n")
        self.assertEqual(self.release("version"), self.base + "-local")
        self.release("package", "dirty", "--dev", ok=False)
        self.commit()
        self.release("package", "moved", "--tag", f"v{self.base}", ok=False)

    def test_rejects_invalid_tags_and_missing_translations(self):
        self.release("package", "empty", "--tag", "", ok=False)
        for tag in ("v99.0.0", f"v{self.base}-beta.02", f"v{self.base}-20270101000000-abcdef01"):
            self.git("tag", tag)
            self.release("package", "bad", "--tag", tag, ok=False)
        self.env["PO2LMO"] = "/usr/bin/false"
        self.release("package", "untranslated", "--dev", ok=False)
        self.assertFalse((self.root / "untranslated/RELEASE-MANIFEST.json").exists())

    def test_rejects_links_and_foreign_assets(self):
        resources = self.app / "htdocs/luci-static/resources"
        extra = resources / "tools/foreign.js"
        extra.write_text("/* mock */")
        self.commit()
        self.release("package", "foreign", "--dev", ok=False)
        extra.unlink()
        (resources / "view/spike/mock.js").symlink_to("../../spike.css")
        self.commit()
        self.release("package", "links", "--dev", ok=False)


if __name__ == "__main__":
    unittest.main()
