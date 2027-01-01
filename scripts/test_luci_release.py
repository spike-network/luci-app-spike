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
import textwrap
import time
import unittest


PACKAGE = Path(__file__).resolve().parents[1] / "luci-app-spike"


class ReleaseTest(unittest.TestCase):
    def test_retry_only_reuses_an_exact_tag_and_cleans_own_failed_draft(self):
        workflow = (PACKAGE.parent / ".github/workflows/release.yml").read_text()
        publish = textwrap.dedent(workflow.rsplit("        run: |\n", 1)[1])
        # Exercise the actual publish step without invoking any GitHub command.
        stubs = """
        sha256sum() { return 0; }
        release_title() {
            while [[ $# -gt 1 ]]; do
                if [[ "$1" == --title ]]; then echo "$2"; return; fi
                shift
            done
            return 1
        }
        gh() {
            case "$1 $2" in
            'release view')
                if [[ "$4" == --json ]]; then
                    [[ "$5" == isDraft,name && "$7" == 'select(.isDraft) | .name' ]] || return 1
                    if [[ -f draft ]]; then cat draft; fi
                else test "$MOCK" = exists; fi ;;
            'release create')
                if [[ "$MOCK" == concurrent ]]; then
                    echo "LuCI $TAG [draft 42-1-publish]" > draft
                    return 1
                fi
                release_title "$@" > draft
                test "$(cat draft)" = "LuCI $TAG [draft 42-2-publish]"
                echo created
                test "$MOCK" != lost_create ;;
            'release upload') echo uploaded; test "$MOCK" != upload ;;
            'release edit')
                test "$(release_title "$@")" = "LuCI $TAG"
                rm draft
                echo published
                test "$MOCK" != lost_edit ;;
            'release delete') echo removed >> events ;;
            'api repos/mock-repo/git/refs') return 1 ;;
            'api repos/mock-repo/git/ref/tags/'*)
                if [[ "$MOCK" == moved && -e checked ]]; then echo changed
                elif [[ "$MOCK" == collision ]]; then echo changed
                else touch checked; echo "refs/tags/$TAG $COMMIT"; fi ;;
            *) return 1 ;;
            esac
        }
        """
        for case, events in {
            "retry": ["created", "uploaded", "published"], "collision": [], "exists": [],
            "concurrent": [], "lost_create": ["created", "removed"],
            "lost_edit": ["created", "uploaded", "published"],
            "upload": ["created", "uploaded", "removed"], "moved": ["created", "uploaded", "removed"],
        }.items():
            with self.subTest(case=case), tempfile.TemporaryDirectory() as tmp:
                run = subprocess.run(["bash", "-eo", "pipefail", "-c", stubs + publish],
                                     cwd=tmp, text=True, capture_output=True,
                                     env=dict(self.env, MOCK=case, GH_REPO="mock-repo", MODE="dev",
                                              GITHUB_RUN_ID="42", GITHUB_RUN_ATTEMPT="2", GITHUB_JOB="publish",
                                              TAG="v0.1.0-20261231195930-" + self.sha[:8],
                                              TAG_OBJECT=self.sha, COMMIT=self.sha))
                self.assertEqual(run.returncode == 0, case == "retry", run.stderr)
                log = Path(tmp) / "events"
                self.assertEqual(run.stdout.splitlines() + (log.read_text().splitlines() if log.exists() else []), events)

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
        expected["usr/share/luci/menu.d/luci-app-spike.json"] = (self.release("menu") + "\n").encode()
        with tarfile.open(archive) as bundle:
            self.assertCountEqual(bundle.getnames(), [f"{prefix}/{name}" for name in expected])
            for entry in bundle:
                self.assertTrue(entry.isreg())
                self.assertEqual(entry.mode, 0o644)
                self.assertEqual(bundle.extractfile(entry).read(), expected[entry.name.split("/", 1)[1]])
        return checksum

    def test_menu_invalidates_cached_views_and_shared_resources(self):
        original = json.loads((self.app / "root/usr/share/luci/menu.d/luci-app-spike.json").read_text())

        def revision():
            nodes = json.loads(self.release("menu"))
            revisions = set()
            for key, node in nodes.items():
                action = node.get("action", {})
                if action.get("type") == "view":
                    self.assertEqual(action["path"], "spike/entry")
                    revisions.add(action.pop("spike_revision"))
                    action["path"] = action.pop("spike_view")
            self.assertEqual(nodes, original)
            self.assertEqual(len(revisions), 1)
            return revisions.pop()

        previous = revision()
        self.assertEqual(previous, revision())
        for name in ("view/spike/status.js", "tools/spike.js", "spike.css", "design-tokens.css"):
            with (self.app / "htdocs/luci-static/resources" / name).open("a") as asset:
                asset.write("\n/* mock-update */\n")
            current = revision()
            self.assertNotEqual(previous, current, name)
            previous = current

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

    @unittest.skipUnless(os.environ.get("SPIKE_APPLY_TEST_BIN"), "requires the local coordinator")
    def test_real_coordinator_accepts_the_development_bundle_offline(self):
        self.release("package", "dist", "--dev")
        dist = self.root / "dist"
        manifest = json.loads((dist / "RELEASE-MANIFEST.json").read_text())
        version = manifest["version"]
        archive = manifest["artifacts"][0]["filename"]
        api = "https://api.github.com/repos/spike-network/luci-app-spike/releases/assets"
        release = {"tag_name": "v" + version, "prerelease": True, "assets": [
            {"name": "RELEASE-MANIFEST.json", "url": api + "/1"},
            {"name": archive, "url": api + "/2"},
        ]}
        (dist / "release").write_text(json.dumps(release))
        (dist / "list").write_text(json.dumps([release]))
        root = self.root / "device"
        rpc = root / "usr/share/rpcd/ucode/luci.spike"
        rpc.parent.mkdir(parents=True)
        rpc.write_text("mock-original")
        (root / "tmp").mkdir()

        def script(name, content):
            file = root / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text("#!/bin/sh\nset -eu\n" + content + "\n")
            file.chmod(0o755)

        script("bin/uci", """case "$3" in
            *.core_release_channel|*.apply_release_channel) echo manual ;;
            *.luci_release_channel) echo dev ;;
            *) exit 1 ;;
        esac""")
        script("bin/pidof", "exit 1")
        script("bin/curl", """cat >/dev/null
            while [ "$1" != --output ]; do shift; done
            case "$3" in
                */releases/tags/*) cp dist/release "$2" ;;
                */releases/assets/1) cp dist/RELEASE-MANIFEST.json "$2" ;;
                */releases/assets/2) cp dist/*.tar.gz "$2" ;;
                */releases[?]*) cp dist/list "$2" ;;
                *) exit 1 ;;
            esac""")
        script("bin/ubus", "exit 0")
        script("etc/init.d/rpcd", 'test "$1" = restart')
        compiler = self.env.get("SPIKE_TEST_UCODE") or shutil.which("ucode")
        if compiler:
            (root / "bin/ucode").symlink_to(Path(compiler).resolve())
        else:
            script("bin/ucode", 'test -s "$4"')
        env = dict(self.env, PATH=str(root / "bin") + os.pathsep + self.env["PATH"],
                   SPIKE_RUN=str(root / "run"), SPIKE_ETC=str(root / "etc/spike"),
                   SPIKE_STATE=str(root / "state"), SPIKE_STATE_ROOT=str(root / "cache"),
                   SPIKE_CONFIG=str(root / "config"), SPIKE_BINARY=str(root / "bin/spike"),
                   SPIKE_LUCI_ROOT=str(root))
        binary = Path(env["SPIKE_APPLY_TEST_BIN"]).resolve()

        def call(*args):
            return json.loads(subprocess.check_output([binary, *args], env=env, cwd=self.root, timeout=10))

        def submit(*args):
            operation = call("submit", *args)["operation_id"]
            deadline = time.monotonic() + 15
            while time.monotonic() < deadline:
                result = call("status", operation)
                if result["result"] != "running" and not (root / "run/lock").exists():
                    self.assertEqual(result["result"], "succeeded", result)
                    return
                time.sleep(0.05)
            self.fail("update did not settle")

        submit("check-updates")
        self.assertEqual(call("update-status")["luci"]["latest"], version)
        submit("luci-prepare", version)
        self.assertEqual(rpc.read_text(), "mock-original")
        shutil.rmtree(dist)
        submit("luci-install", "prepared:" + version)
        self.assertEqual(call("update-status")["luci"]["installed"], version)
        self.assertEqual(rpc.read_bytes(), (self.app / "root/usr/share/rpcd/ucode/luci.spike").read_bytes())
        submit("luci-rollback")
        self.assertEqual(rpc.read_text(), "mock-original")
        self.assertFalse((root / "usr/share/spike/luci-version").exists())


if __name__ == "__main__":
    unittest.main()
