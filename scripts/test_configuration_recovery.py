#!/usr/bin/env python3
"""Run real apply workers through crash boundaries with a synthetic service."""

import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import tarfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
FIXTURE = ROOT / "scripts/test-config-commit.sh"
APPLY = Path(os.environ.get("SPIKE_APPLY_TEST_BIN", ROOT / "spike/files/spike-apply"))


class ConfigurationRecoveryTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="spike-config-recovery-")
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.journal = self.root / "state/configuration-recovery"
        self.env = dict(os.environ, PATH=f"{ROOT / 'scripts/fixtures'}:{os.environ['PATH']}",
                        SPIKE_STATE=str(self.root / "state"), SPIKE_RUN=str(self.root / "run"),
                        SPIKE_ETC=str(self.root / "etc"), SPIKE_CONFIG=str(self.root / "config"),
                        SPIKE_STATE_ROOT=str(self.root / "state-root"),
                        SPIKE_INIT=str(self.root / "init"), TEST_ACQUIRE_LOCK="1")
        self.prepare()

    def command(self, arguments, **env):
        return subprocess.run(arguments, env=dict(self.env, **env), text=True,
                              capture_output=True, timeout=60)

    def prepare(self, mode="reload"):
        result = self.command(["sh", str(FIXTURE), "_prepare", str(self.root), mode, "none"])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.old_snapshot = (self.root / "state/active.snapshot").read_bytes()

    def worker(self, operation="1000", mode="reload", fault="none"):
        directory = self.root / "run/operations" / operation
        directory.mkdir(parents=True, exist_ok=True)
        (directory / "started_at").write_text("99\n")
        (directory / "state.json").write_text(json.dumps({
            "operation_id": operation, "action": "config-recover" if mode == "config-recover" else "apply",
            "phase": "queued", "result": "running", "started_at": 99, "updated_at": 99,
            "action_taken": "none",
        }))
        return self.command(["sh", str(FIXTURE), "_worker", str(self.root), mode, fault],
                            TEST_OPERATION_ID=operation)

    def recover(self, operation="2000", fault="none"):
        return self.worker(operation, "config-recover", fault)

    def status(self, operation):
        result = self.command([str(APPLY), "status", operation])
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def crash(self, fault="runtime-kill", mode="reload"):
        result = self.worker(mode=mode, fault=fault)
        self.assertEqual(result.returncode, -signal.SIGKILL, result.stderr)
        self.assertTrue(self.journal.is_dir())
        self.assertEqual((self.journal / "baseline/active.uci").read_text(), "config-old\n")

    def assert_restored(self, running="1", saved="config-new\n"):
        self.assertEqual((self.root / "config").read_text(), saved)
        self.assertEqual((self.root / "etc/effective.conf").read_text(), "effective-old\n")
        self.assertEqual((self.root / "running").read_text().strip(), running)
        if running == "1":
            self.assertEqual((self.root / "runtime.conf").read_text(), "effective-old\n")
        self.assertEqual((self.root / "state/active.snapshot").read_bytes(), self.old_snapshot)
        self.assertFalse(self.journal.exists())

    def test_crash_before_commit_recovers_without_operation_artifacts(self):
        for fault in ("effective-kill", "runtime-kill"):
            with self.subTest(fault=fault):
                self.prepare()
                self.crash(fault)
                shutil.rmtree(self.root / "run/operations")
                result = self.recover()
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assert_restored()
                self.assertEqual(self.status("1000")["phase"], "rolled_back")
                self.assertEqual(self.status("2000")["result"], "succeeded")

    def test_new_submit_is_rejected_without_admitting_or_pruning(self):
        self.crash()
        before = sorted((self.root / "run/operations").iterdir())
        for action in ("apply", "start", "stop", "restart", "profile-delete"):
            with self.subTest(action=action):
                result = self.command([str(APPLY), "submit", action, "fixture.conf"])
                self.assertEqual(result.returncode, 4, result.stderr)
                self.assertTrue(json.loads(result.stdout)["recovery_required"])
                self.assertEqual(sorted((self.root / "run/operations").iterdir()), before)
        self.assertEqual((self.root / "runtime.conf").read_text(), "effective-new\n")

    def test_pending_core_journal_admits_only_core_recovery(self):
        (self.root / "state/core/recovery").mkdir(parents=True)
        for action in ("reload", "apply"):
            with self.subTest(action=action, configuration="settled"):
                result = self.command([str(APPLY), "submit", action])
                self.assertEqual(result.returncode, 4, result.stderr)
                self.assertIn("core-rollback", json.loads(result.stdout)["error"])
        shutil.rmtree(self.root / "state/core/recovery")
        self.crash()
        (self.root / "state/core/recovery").mkdir()
        before = sorted((self.root / "run/operations").iterdir())
        for action in ("apply", "reload", "restart", "config-recover", "capture-recover", "profile-recover"):
            with self.subTest(action=action, configuration="pending"):
                result = self.command([str(APPLY), "submit", action])
                self.assertEqual(result.returncode, 4, result.stderr)
                body = json.loads(result.stdout)
                self.assertTrue(body["recovery_required"])
                self.assertIn("core-rollback", body["error"])
                self.assertEqual(sorted((self.root / "run/operations").iterdir()), before)
        self.assertEqual((self.root / "runtime.conf").read_text(), "effective-new\n")

    def test_recovery_preserves_options_saved_after_the_worker_crashed(self):
        self.crash()
        (self.root / "config").write_text("newer-saved-options\n")
        result = self.recover()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assert_restored(saved="newer-saved-options\n")

    def test_legacy_recovery_keeps_saved_file_restoration_and_rename_failure_visible(self):
        self.crash()
        (self.journal / "version").write_text("1\n")
        (self.journal / "candidate.uci").unlink()
        result = self.recover(fault="config-restore-rename")
        self.assertNotEqual(result.returncode, 0, result.stderr)
        self.assertTrue(self.journal.exists())
        result = self.recover("3000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assert_restored(saved="config-old\n")

    def test_committed_snapshot_is_not_rolled_back(self):
        self.crash("snapshot-kill")
        committed = (self.root / "state/active.snapshot").read_bytes()
        actions = (self.root / "actions").read_bytes()
        result = self.recover()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.root / "state/active.snapshot").read_bytes(), committed)
        self.assertEqual((self.root / "runtime.conf").read_text(), "effective-new\n")
        self.assertEqual((self.root / "actions").read_bytes(), actions)
        self.assertEqual(self.status("1000")["result"], "succeeded")
        self.assertFalse(self.journal.exists())

    def test_prepared_only_crash_does_not_restart_or_restore_files(self):
        self.crash("set-up-kill")
        self.assertFalse((self.journal / "mutation-intent").exists())
        result = self.recover()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.root / "actions").read_text(), "")
        self.assertEqual((self.root / "config").read_text(), "config-new\n")
        self.assertFalse(self.journal.exists())

    def test_interrupted_start_returns_to_stopped(self):
        self.prepare("start")
        self.crash(mode="start")
        self.assertEqual((self.root / "running").read_text().strip(), "1")
        result = self.recover()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assert_restored("0")

    def test_failed_recovery_retains_journal_for_retry(self):
        for fault in ("config-restore-copy", "config-restore-mode",
                      "config-restart", "config-readiness"):
            with self.subTest(fault=fault):
                self.prepare()
                self.crash()
                result = self.recover(fault=fault)
                self.assertNotEqual(result.returncode, 0, result.stderr)
                self.assertTrue(self.journal.is_dir())
                self.assertEqual(self.status("2000")["result"], "failed")
                result = self.recover("3000")
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assert_restored()

    def test_settled_recovery_is_not_replayed_after_crash_or_status_failure(self):
        for fault in ("settled-kill", "status"):
            with self.subTest(fault=fault):
                self.prepare()
                self.crash()
                result = self.recover(fault=fault)
                self.assertNotEqual(result.returncode, 0, result.stderr)
                self.assertTrue((self.journal / "settled.json").exists())
                self.assertEqual(self.status("2000")["result"], "succeeded")
                actions = (self.root / "actions").read_bytes()
                result = self.recover("3000")
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual((self.root / "actions").read_bytes(), actions)
                self.assertEqual(self.status("2000")["result"], "succeeded")
                self.assert_restored()

    def test_preparation_and_intent_failure_prevent_mutation(self):
        for fault in ("config-journal-copy", "config-journal-intent"):
            with self.subTest(fault=fault):
                self.prepare()
                result = self.worker(fault=fault)
                self.assertNotEqual(result.returncode, 0, result.stderr)
                self.assertEqual((self.root / "actions").read_text(), "")
                self.assertEqual((self.root / "config").read_text(), "config-new\n")
                self.assertEqual((self.root / "etc/effective.conf").read_text(), "effective-old\n")
                self.assertFalse(self.journal.exists())

    def test_corrupt_or_foreign_journal_fails_without_mutating(self):
        for field, value in (("baseline/active.uci", "corrupt"), ("action", "core-install"),
                             ("started-at", "1:2"), ("operation-id", "../outside"),
                             ("profile-root", "/invalid"), ("mutation-intent", "3000"),
                             ("version", "99")):
            with self.subTest(field=field):
                self.prepare()
                self.crash()
                (self.journal / field).write_text(value + "\n")
                actions = (self.root / "actions").read_bytes()
                result = self.recover()
                self.assertNotEqual(result.returncode, 0, result.stderr)
                self.assertTrue(self.journal.is_dir())
                self.assertEqual((self.root / "actions").read_bytes(), actions)
                self.assertEqual((self.root / "config").read_text(), "config-new\n")

    def test_new_active_generation_is_not_overwritten(self):
        self.crash()
        with (self.root / "state/active.snapshot").open("ab") as snapshot:
            snapshot.write(b"changed-generation")
        result = self.recover()
        self.assertNotEqual(result.returncode, 0, result.stderr)
        self.assertTrue(self.journal.is_dir())
        self.assertEqual((self.root / "runtime.conf").read_text(), "effective-new\n")

    def test_legacy_snapshot_identity_detects_replacement(self):
        snapshot = self.root / "state/active.snapshot"
        with tarfile.open(snapshot) as archive:
            for member in ("active.uci", "active.effective.conf", "active.fingerprint", "active.source.fingerprint"):
                (snapshot.parent / member).write_bytes(archive.extractfile(member).read())
        snapshot.unlink()
        self.crash()
        (snapshot.parent / "active.uci").write_text("other-generation\n")
        result = self.recover()
        self.assertNotEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.root / "runtime.conf").read_text(), "effective-new\n")
        self.assertTrue(self.journal.is_dir())

    def test_first_start_recovery_removes_uncommitted_effective_file(self):
        self.prepare("start")
        (self.root / "state/active.snapshot").unlink()
        (self.root / "etc/effective.conf").unlink()
        result = self.worker(mode="start", fault="runtime-kill")
        self.assertEqual(result.returncode, -signal.SIGKILL, result.stderr)
        self.assertEqual((self.journal / "baseline/active.uci").read_text(), "config-new\n")
        result = self.recover()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((self.root / "etc/effective.conf").exists())
        self.assertFalse((self.root / "state/active.snapshot").exists())
        self.assertEqual((self.root / "running").read_text().strip(), "0")
        self.assertFalse(self.journal.exists())

    def test_interrupted_stop_recovers_previous_running_state(self):
        self.prepare("stop")
        self.crash(mode="stop")
        self.assertEqual((self.root / "running").read_text().strip(), "0")
        result = self.recover()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assert_restored()

    def test_revert_success_without_delta_removal_is_not_recovery_success(self):
        self.prepare("start")
        self.crash(mode="start")
        (self.root / "enabled-delta").write_text("1\n")
        actions = (self.root / "actions").read_bytes()
        result = self.recover(fault="revert-noop")
        self.assertNotEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.status("2000")["phase"], "recovery_failed")
        self.assertTrue(self.journal.is_dir())
        self.assertTrue((self.root / "enabled-delta").exists())
        self.assertEqual((self.root / "actions").read_bytes(), actions)
        result = self.recover("3000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assert_restored("0")

    def test_recovery_cannot_assume_an_unreadable_delta_inventory_is_empty(self):
        self.prepare("start")
        self.crash(mode="start")
        result = self.recover(fault="changes-failed")
        self.assertNotEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.status("2000")["result"], "failed")
        self.assertTrue(self.journal.is_dir())

    def test_recovery_preserves_unrelated_multiline_and_quoted_deltas(self):
        self.prepare("start")
        self.crash(mode="start")
        # UCI prints embedded newlines literally and quotes apostrophes for sh.
        other = "spike.other.note='a'\\''s note\nspike.main.enabled=1\ncontinued'\n"
        (self.root / "other-delta").write_text(other)
        result = self.recover()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.root / "other-delta").read_text(), other)
        self.assert_restored("0")

    def test_nonregular_completion_marker_does_not_block_status(self):
        for kind in ("fifo", "symlink", "directory"):
            with self.subTest(kind=kind):
                self.prepare()
                self.crash()
                marker = self.journal / "settled.json"
                if kind == "fifo":
                    os.mkfifo(marker)
                elif kind == "symlink":
                    target = self.root / "completion-pipe"
                    os.mkfifo(target)
                    marker.symlink_to(target)
                else:
                    marker.mkdir()
                actions = (self.root / "actions").read_bytes()
                process = subprocess.Popen([str(APPLY), "status", "1000"],
                                           env=self.env, text=True, stdout=subprocess.PIPE,
                                           stderr=subprocess.PIPE, start_new_session=True)
                try:
                    stdout, stderr = process.communicate(timeout=3)
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)
                    process.communicate()
                    self.fail("status blocked while opening a nonregular completion marker")
                self.assertEqual(process.returncode, 0, stderr)
                self.assertEqual(json.loads(stdout)["phase"], "interrupted")
                self.assertEqual((self.root / "actions").read_bytes(), actions)
                self.assertTrue(self.journal.is_dir())

    def test_symlink_marker_or_conflicting_journal_cannot_be_recovered(self):
        for conflict in ("symlink", "profile", "core"):
            with self.subTest(conflict=conflict):
                self.prepare()
                self.crash()
                if conflict == "symlink":
                    marker = self.journal / "mutation-intent"
                    marker.unlink()
                    marker.symlink_to(self.journal / "operation-id")
                elif conflict == "profile":
                    (self.root / "state/profile-recovery").mkdir()
                else:
                    (self.root / "state/core/recovery").mkdir(parents=True)
                actions = (self.root / "actions").read_bytes()
                result = self.recover()
                self.assertNotEqual(result.returncode, 0, result.stderr)
                self.assertEqual((self.root / "actions").read_bytes(), actions)
                self.assertTrue(self.journal.is_dir())


if __name__ == "__main__":
    unittest.main()
