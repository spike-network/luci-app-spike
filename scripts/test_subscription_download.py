#!/usr/bin/env python3
"""Execute the updater with isolated network/validation and filesystem faults."""

import os
import json
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "spike/files/scripts/update-subscription.sh"


class SubscriptionDownloadTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.profiles = self.root / "profiles"
        self.profiles.mkdir()
        self.state = self.root / "state/fixture"
        self.state.mkdir(parents=True)
        self.stage = self.root / "stage"
        self.dest = self.profiles / "fixture.conf"
        self.dest.write_text("old-profile\n")
        for name, value in {
            "previous.conf": "older-profile",
            "etag": "old-etag",
            "last_modified": "old-modified",
            "upload": "10",
            "download": "20",
            "total": "100",
            "expire": "200",
            "last_success": "99",
            "size_bytes": "12",
            "sha256": "old-digest",
        }.items():
            (self.state / name).write_text(value + "\n")
        self.original = {p.name: p.read_bytes() for p in self.state.iterdir()}
        self.env = dict(os.environ, PATH=f"{self.bin}:{os.environ['PATH']}",
                        FIXTURE_ROOT=str(self.root), PROFILE_DIR=str(self.profiles),
                        SUBSCRIPTION_STATE_ROOT=str(self.root / "state"),
                        SPIKE_SUBSCRIPTION_STAGE=str(self.stage),
                        SPIKE_APPLY_MANAGED="1", SPIKE_CTL=str(self.bin / "ctl"),
                        LOG_FILE=str(self.root / "log"), SCENARIO="valid")
        # Stub DNS at its function boundary; curl never opens a socket. The rest
        # of the production main/dispatcher and conditional call context execute.
        source = SOURCE.read_text()
        entry = 'if [ -z "$SECTION" ]; then'
        self.assertEqual(source.count(entry), 1)
        self.script = self.root / "updater.sh"
        self.script.write_text(source.replace(entry, '''
resolve_public_ips() { printf '%s\\n' 192.0.2.1; }
printf() {
    if [ "$SCENARIO" = metadata-write ] && [ "${name:-}" = etag ]; then
        command printf partial
        return 1
    fi
    command printf "$@"
}
''' + entry))
        self.command("uci", '''
key = sys.argv[-1].rsplit('.', 1)[-1]
print({'enabled': '1', 'name': 'fixture', 'url': 'https://subscription.example.test/profile'}[key])
''')
        self.command("logger", "pass\n")
        self.command("curl", '''
root = pathlib.Path(os.environ['FIXTURE_ROOT'])
args = sys.argv[1:]
(root / 'curl-args.json').write_text(json.dumps(args))
output = pathlib.Path(args[args.index('--output') + 1])
headers = pathlib.Path(args[args.index('--dump-header') + 1])
scenario = os.environ['SCENARIO']
body = '' if scenario == 'empty' else ('old-profile\\n' if scenario == 'identical' or scenario.startswith('metadata-') else 'new-profile\\n')
output.write_text(body)
metadata = '' if scenario in ('no-validators', '304-no-validators') else 'ETag: new-etag\\r\\nLast-Modified: new-modified\\r\\n'
quota = '' if scenario == 'no-quota' else 'subscription-userinfo: upload=30; download=40; total=300; expire=400\\r\\n'
headers.write_text('HTTP/1.1 200 OK\\r\\n' + metadata + quota + '\\r\\n')
if scenario.startswith('signal-'):
    os.kill(os.getppid(), getattr(signal, 'SIG' + scenario[7:]))
print('304' if scenario.startswith('304') else '200', end='')
''')
        self.command("ctl", '''
root = pathlib.Path(os.environ['FIXTURE_ROOT'])
(root / 'validated').write_text(sys.argv[-1])
sys.exit(1 if os.environ['SCENARIO'] in ('invalid', '304-invalid') else 0)
''')
        real_mv = shutil.which("mv")
        self.command("mv", f'''
args = sys.argv[1:]
if os.environ['SCENARIO'] == 'download-rename' and args[0].endswith('.part'):
    sys.exit(1)
if os.environ['SCENARIO'] == 'metadata-rename' and args[-1].endswith('/etag'):
    sys.exit(1)
os.execv({real_mv!r}, [{real_mv!r}] + args)
''')
        real_chmod = shutil.which("chmod")
        self.command("chmod", f'''
args = sys.argv[1:]
if os.environ['SCENARIO'] == 'metadata-mode' and '/.etag.' in args[-1]:
    sys.exit(1)
os.execv({real_chmod!r}, [{real_chmod!r}] + args)
''')

    def command(self, name, body):
        path = self.bin / name
        path.write_text("#!/usr/bin/env python3\nimport json, os, pathlib, signal, sys\n" + body)
        path.chmod(0o755)

    def run_updater(self, scenario):
        self.env["SCENARIO"] = scenario
        if self.stage.exists():
            shutil.rmtree(self.stage)
        self.stage.mkdir(mode=0o700)
        return subprocess.run(["sh", str(self.script), "fixture"], env=self.env,
                              capture_output=True, text=True, timeout=20)

    def assert_preserved(self):
        self.assertEqual(self.dest.read_text(), "old-profile\n")
        for name, value in self.original.items():
            self.assertEqual((self.state / name).read_bytes(), value, name)
        self.assertEqual(list(self.profiles.glob("*.tmp.*")), [])

    def test_invalid_body_preserves_last_good_cache(self):
        for scenario in ("empty", "invalid", "download-rename"):
            with self.subTest(scenario=scenario):
                result = self.run_updater(scenario)
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assert_preserved()
                self.assertEqual((self.stage / "state/last_result").read_text().strip(), "failed")

    def test_signal_stops_before_profile_acceptance(self):
        for name, code in (("TERM", 143), ("INT", 130), ("HUP", 129)):
            with self.subTest(signal=name):
                result = self.run_updater("signal-" + name)
                self.assertEqual(result.returncode, code, result.stderr)
                self.assert_preserved()
                self.assertFalse((self.root / "validated").exists())
                self.assertEqual((self.stage / "state/last_result").read_text().strip(), "failed")

    def test_success_accepts_body_and_response_metadata(self):
        result = self.run_updater("valid")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assert_preserved()
        self.assertEqual((self.stage / "profile.conf").read_text(), "new-profile\n")
        self.assertEqual((self.stage / "state/etag").read_text().strip(), "new-etag")
        self.assertEqual((self.stage / "state/total").read_text().strip(), "300")
        self.assertEqual((self.stage / "state/last_result").read_text().strip(), "updated")
        self.assertEqual(Path((self.root / "validated").read_text()).parent, self.profiles)
        self.assertEqual(list(self.profiles.glob("*.tmp.*")), [])

    def test_identical_body_updates_metadata_without_rotating_backup(self):
        result = self.run_updater("identical")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.state / "previous.conf").read_bytes(), self.original["previous.conf"])
        self.assert_preserved()
        self.assertFalse((self.stage / "profile.conf").exists())
        self.assertEqual((self.stage / "state/etag").read_text().strip(), "new-etag")
        self.assertEqual((self.stage / "state/last_result").read_text().strip(), "unchanged")

    def test_304_retains_body_backup_and_omitted_validators(self):
        result = self.run_updater("304-no-validators")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.dest.read_text(), "old-profile\n")
        for name in ("previous.conf", "etag", "last_modified", "last_success"):
            self.assertEqual((self.state / name).read_bytes(), self.original[name], name)
        self.assert_preserved()
        self.assertEqual((self.stage / "state/etag").read_text().strip(), "old-etag")
        self.assertEqual((self.stage / "state/total").read_text().strip(), "300")
        self.assertEqual((self.stage / "state/last_result").read_text().strip(), "unchanged")
        args = json.loads((self.root / "curl-args.json").read_text())
        self.assertIn("If-None-Match: old-etag", args)

    def test_304_rejects_invalid_local_body(self):
        result = self.run_updater("304-invalid")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assert_preserved()

    def test_missing_local_body_disables_validators_and_rejects_304(self):
        self.dest.unlink()
        result = self.run_updater("304-missing")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertFalse(self.dest.exists())
        for name, content in self.original.items():
            self.assertEqual((self.state / name).read_bytes(), content, name)
        args = json.loads((self.root / "curl-args.json").read_text())
        self.assertFalse(any(arg.startswith("If-") for arg in args))

    def test_new_body_without_validators_discards_old_conditions(self):
        result = self.run_updater("no-validators")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assert_preserved()
        self.assertEqual((self.stage / "state/etag").read_text().strip(), "")
        self.assertEqual((self.stage / "state/last_modified").read_text().strip(), "")
        self.assertEqual((self.stage / "profile.conf").read_text(), "new-profile\n")

    def test_metadata_failure_keeps_previous_value_and_reports_failure(self):
        for scenario in ("metadata-write", "metadata-mode", "metadata-rename"):
            with self.subTest(scenario=scenario):
                result = self.run_updater(scenario)
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assert_preserved()
                self.assertEqual((self.stage / "state/last_result").read_text().strip(), "failed")
                self.assertEqual((self.stage / "state/last_error").read_text().strip(), "state_write_failed")
                self.assertEqual(list((self.stage / "state").glob(".etag.*")), [])

    def test_metadata_helpers_propagate_errors_in_conditional_context(self):
        prefix = self.script.read_text().split('if [ -z "$SECTION" ]; then', 1)[0]
        (self.root / "response.headers").write_text("ETag: new-etag\n")
        self.script.write_text(prefix + '''
STATE_DIR="$SUBSCRIPTION_STATE_ROOT/fixture"
READ_STATE_DIR="$STATE_DIR"
DOWNLOAD_HEADERS="$FIXTURE_ROOT/response.headers"
if record_response_metadata; then exit 0; else exit 1; fi
''')
        for scenario in ("metadata-write", "metadata-mode", "metadata-rename"):
            with self.subTest(scenario=scenario):
                result = self.run_updater(scenario)
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assert_preserved()
                self.assertEqual(list(self.state.glob(".etag.*")), [])

    def test_managed_download_requires_a_private_stage(self):
        self.env.pop("SPIKE_SUBSCRIPTION_STAGE")
        result = self.run_updater("valid")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assert_preserved()
        self.assertFalse((self.root / "curl-args.json").exists())


if __name__ == "__main__":
    unittest.main()
