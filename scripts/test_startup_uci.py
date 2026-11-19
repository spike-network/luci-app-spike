#!/usr/bin/env python3
"""Verify applied startup reads with the native UCI parser and real saved deltas."""

import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
UCI = os.environ.get("SPIKE_TEST_UCI") or shutil.which("uci")
INIT = os.environ.get("SPIKE_TEST_INIT", str(ROOT / "spike/files/spike.init"))


@unittest.skipUnless(UCI, "native UCI CLI is not installed; set SPIKE_TEST_UCI")
class StartupUciTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="spike-startup-uci.")
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        for name in ("desired", "override", "delta", "runtime", "state/control"):
            (self.root / name).mkdir(parents=True)
        self.saved = "config spike 'main'\n option capture 'tun'\n option enabled '1'\n"
        (self.root / "desired/spike").write_text(self.saved)
        (self.root / "state/control/active.uci").write_text(self.saved)
        (self.root / "state/control/active.effective.conf").write_text("[General]\n")
        self.uci("set", "spike.main.capture=tproxy")
        self.uci("set", "spike.main.enabled=0")
        self.before_delta = (self.root / "delta/spike").read_bytes()
        (self.root / "descriptor").write_text("original-descriptor\n")

    def clear_delta(self):
        self.uci("revert", "spike")
        self.assertEqual(self.uci("changes", "spike"), "")
        self.before_delta = (self.root / "delta/spike").read_bytes()

    def uci(self, *arguments):
        result = subprocess.run([UCI, "-c", str(self.root / "desired"), "-C", str(self.root / "override"),
                                 "-t", str(self.root / "delta"), *arguments],
                                text=True, capture_output=True, timeout=20)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout

    def load(self, mode="applied", **inputs):
        # Match OpenWrt's config_load -> uci_load export boundary. The native
        # CLI, package parser and delta merge are real; procd is not started.
        program = r'''
set -eu
extra_command() { :; }
. "$TEST_INIT"
RUNTIME_DIR="$TEST_ROOT/runtime"
STATE_DIR="$TEST_ROOT/state"
CONTROL_DIR="$STATE_DIR/control"
config_load() {
    local data
    data="$("$TEST_UCI" -c "${UCI_CONFIG_DIR:-$TEST_ROOT/desired}" -C "$TEST_ROOT/override" \
        -P "$TEST_ROOT/delta" -S -n export "$1")" || return 1
    printf '%s\n' "$data" > "$TEST_ROOT/export"
    eval "$data"
}
package() { :; }
config() { :; }
option() {
    case "$1" in
        capture|enabled) printf '%s\n' "$2" > "$TEST_ROOT/loaded-$1" ;;
    esac
}
exec 3< "$TEST_ROOT/descriptor"
load_startup_config
IFS= read -r descriptor <&3
[ "$descriptor" = original-descriptor ]
exec 3<&-
printf '%s\n' "$STARTUP_CONFIG_SOURCE" > "$TEST_ROOT/source"
'''
        return subprocess.run(["sh", "-c", program], capture_output=True, text=True, timeout=20,
                              env=dict(os.environ, TEST_ROOT=str(self.root), TEST_INIT=INIT,
                                       TEST_UCI=UCI, SPIKE_APPLY=os.environ["SPIKE_APPLY_TEST_BIN"],
                                       SPIKE_STARTUP_CONFIG=mode, **inputs))

    def assert_applied(self):
        result = self.load()
        self.assertEqual(result.returncode, 0, result.stderr)
        exported = (self.root / "export").read_text()
        self.assertIn("option capture 'tun'", exported)
        self.assertIn("option enabled '1'", exported)
        self.assertNotIn("tproxy", exported)
        self.assertEqual((self.root / "source").read_text(), "applied\n")
        self.assertEqual((self.root / "delta/spike").read_bytes(), self.before_delta)
        self.assertEqual((self.root / "loaded-capture").read_text(), "tun\n")
        self.assertEqual((self.root / "loaded-enabled").read_text(), "1\n")

    def test_applied_snapshot_does_not_merge_pending_changes(self):
        self.assert_applied()

    def test_applied_snapshot_does_not_read_override_packages(self):
        self.clear_delta()
        (self.root / "override/spike").write_text(
            "config spike 'main'\n option capture 'tproxy'\n option enabled '0'\n")
        self.assert_applied()

    def test_applied_snapshot_does_not_read_changed_saved_configuration(self):
        self.clear_delta()
        (self.root / "desired/spike").write_text(
            "config spike 'main'\n option capture 'none'\n option enabled '0'\n")
        self.assert_applied()

    def test_missing_applied_baseline_uses_desired_configuration(self):
        (self.root / "state/control/active.uci").unlink()
        result = self.load()
        self.assertEqual(result.returncode, 0, result.stderr)
        exported = (self.root / "export").read_text()
        self.assertIn("option capture 'tproxy'", exported)
        self.assertIn("option enabled '0'", exported)
        self.assertEqual((self.root / "source").read_text(), "desired\n")

    def test_malformed_applied_snapshot_fails_without_reading_desired(self):
        (self.root / "state/control/active.uci").write_text("config spike 'unterminated\n")
        result = self.load()
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.root / "loaded-capture").exists())
        self.assertFalse((self.root / "source").exists())

    def test_explicit_desired_startup_still_reads_desired_configuration(self):
        result = self.load("desired")
        self.assertEqual(result.returncode, 0, result.stderr)
        exported = (self.root / "export").read_text()
        self.assertIn("option capture 'tproxy'", exported)
        self.assertIn("option enabled '0'", exported)
        self.assertEqual((self.root / "source").read_text(), "desired\n")

    def test_candidate_startup_ignores_saved_deltas_and_override_packages(self):
        candidate = self.root / "candidate.uci"
        candidate.write_text(self.saved)
        (self.root / "override/spike").write_text(
            "config spike 'main'\n option capture 'none'\n option enabled '0'\n")
        result = self.load("candidate", SPIKE_CANDIDATE_UCI=str(candidate),
                           SPIKE_CANDIDATE_PROFILE=str(self.root / "candidate.conf"))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.root / "source").read_text(), "candidate\n")
        self.assertEqual((self.root / "loaded-capture").read_text(), "tun\n")
        self.assertEqual((self.root / "loaded-enabled").read_text(), "1\n")
        self.assertEqual((self.root / "delta/spike").read_bytes(), self.before_delta)

    def test_candidate_startup_without_its_input_does_not_fall_back(self):
        result = self.load("candidate", SPIKE_CANDIDATE_UCI=str(self.root / "missing"),
                           SPIKE_CANDIDATE_PROFILE=str(self.root / "candidate.conf"))
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.root / "loaded-capture").exists())


if __name__ == "__main__":
    unittest.main()
