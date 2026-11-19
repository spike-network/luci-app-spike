#!/usr/bin/env python3
"""Persistent Profile recovery, admission and terminal outcomes in child workers."""

import json
import os
from pathlib import Path
import tempfile
import shutil
import signal
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]


class _ProfileFixture(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="spike-profile-recovery-")
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.dest = self.root / "etc/profiles/fixture.conf"
        self.dest.parent.mkdir(parents=True)
        self.dest.write_text("old-profile\n")
        self.effective = self.root / "etc/effective.conf"
        self.effective.write_bytes(self.dest.read_bytes())
        self.runtime = self.root / "runtime.conf"
        self.runtime.write_bytes(self.dest.read_bytes())
        (self.root / "config").write_text("config-old\n")
        (self.root / "running").write_text("1\n")
        (self.root / "actions").touch()
        self.cache = self.root / "state/subscriptions/fixture"
        self.cache.mkdir(parents=True)
        self.original = {"previous.conf": b"previous-profile\n", "etag": b"old-etag\n"}
        for name, value in self.original.items():
            (self.cache / name).write_bytes(value)
        ctl = self.root / "ctl"
        ctl.write_text("#!/bin/sh\nexit 0\n")
        ctl.chmod(0o755)
        self.env = dict(os.environ,
                        PATH=f"{ROOT / 'scripts/fixtures'}:{os.environ['PATH']}",
                        FIXTURE_ROOT=str(self.root), SPIKE_CTL=str(ctl),
                        SPIKE_ETC=str(self.root / "etc"),
                        SPIKE_STATE=str(self.root / "state/control"),
                        SPIKE_STATE_ROOT=str(self.root / "state"),
                        SPIKE_CONFIG=str(self.root / "config"),
                        SPIKE_RUN=str(self.root / "run"), SPIKE_INIT=str(self.root / "init"))
        self.apply = os.environ["SPIKE_APPLY_TEST_BIN"]
        functions = (ROOT / "spike/files/spike-apply").read_text().split('case "${1:-}" in', 1)[0]
        (self.root / "functions.sh").write_text(functions)
        self.shell('profile_source_fingerprint() { echo source-fixture; }; save_active_state startup-old')
        (self.root / "init").write_text('''#!/bin/sh
set -eu
echo "$1" >> "$FIXTURE_ROOT/actions"
case "$1" in
sync_subscriptions) : ;;
stop) echo 0 > "$FIXTURE_ROOT/running" ;;
start|restart) echo 1 > "$FIXTURE_ROOT/running"; cp "$SPIKE_ETC/effective.conf" "$FIXTURE_ROOT/runtime.conf" ;;
*) exit 1 ;;
esac
''')
        (self.root / "init").chmod(0o755)

    def shell(self, command):
        result = subprocess.run(["sh", "-c", 'set -eu; . "$FIXTURE_ROOT/functions.sh"; ' + command],
                                env=self.env, capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout

    def assert_old_cache(self):
        for name, value in self.original.items():
            self.assertEqual((self.cache / name).read_bytes(), value, name)

    def worker(self, fault="none", operation="1000", action="profile-write", active=True):
        directory = self.root / "run/operations" / operation
        directory.mkdir(parents=True)
        (directory / "started_at").write_text("99\n")
        (directory / "state.json").write_text(json.dumps({
            "operation_id": operation, "action": action, "phase": "queued",
            "result": "running", "message": "mock-queued", "started_at": 99, "updated_at": 99, "action_taken": "none",
        }))
        if action == "profile-write":
            (directory / "input.conf").write_text("new-profile\n")
            (directory / "input.ready").touch()
        lock = self.root / "run/lock"
        env = dict(self.env, TEST_OPERATION_ID=operation, TEST_ACQUIRE_LOCK="1",
                   TEST_PROFILE_ACTIVE="1" if active else "0")
        result = subprocess.run(["sh", str(ROOT / "scripts/test-config-commit.sh"), "_worker",
                                 str(self.root), action, fault], env=env,
                                capture_output=True, text=True, timeout=60)
        if result.returncode == -signal.SIGKILL:
            self.assertTrue(lock.is_dir())
            return result, json.loads((directory / "state.json").read_text())
        self.assertFalse(lock.exists(), result.stderr)
        self.assertFalse((directory / "profile.backup").exists())
        for suffix in ("tmp", "restore"):
            self.assertEqual(list(self.dest.parent.glob(f"*.{suffix}.*")), [])
        return result, json.loads((directory / "state.json").read_text())



class ProfileRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.fixture = _ProfileFixture()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.root = self.fixture.root
        self.journal = self.root / "state/control/profile-recovery"

    def worker(self, operation, action="profile-recover", fault="none"):
        return self.fixture.worker(fault, operation, action, active=False)

    def failed_restore(self, fault):
        result, status = self.fixture.worker(fault)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual((status["phase"], status["result"]), ("rollback_failed", "failed"))
        self.assertEqual(self.fixture.dest.read_text(), "new-profile\n")
        self.assertEqual((self.journal / "previous.conf").read_text(), "old-profile\n")
        self.assertEqual((self.journal / "operation-id").read_text().strip(), "1000")
        self.fixture.assert_old_cache()

    def status(self, operation):
        result = subprocess.run([self.fixture.apply, "status", operation],
                                env=self.fixture.env, capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def check_recovery(self, fault):
        self.failed_restore(fault)
        self.fixture.shell('prune_operations 9999')
        shutil.rmtree(self.root / "run/operations/1000")
        self.assertEqual((self.journal / "previous.conf").read_text(), "old-profile\n")
        result, status = self.worker("2000", "apply")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(status["result"], "failed", status)
        self.assertIn("Profile recovery is pending", status["message"])
        self.assertEqual(self.fixture.dest.read_text(), "new-profile\n")
        result, status = self.worker("3000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((status["result"], status["action_taken"]), ("succeeded", "recover"))
        self.assertEqual(self.fixture.dest.read_text(), "old-profile\n")
        self.assertEqual(self.fixture.runtime.read_text(), "old-profile\n")
        self.assertFalse(self.journal.exists())
        self.fixture.assert_old_cache()

    def test_killed_profile_write_recovers_the_original_outcome(self):
        for fault in ("profile-kill", "runtime-kill"):
            with self.subTest(fault=fault):
                if fault != "profile-kill":
                    self.fixture.doCleanups()
                    self.setUp()
                result, status = self.fixture.worker(fault)
                self.assertEqual(result.returncode, -signal.SIGKILL, result.stderr)
                self.assertEqual(status["result"], "running")
                self.assertEqual(self.fixture.dest.read_text(), "new-profile\n")
                result, status = self.worker("2000")
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(self.fixture.dest.read_text(), "old-profile\n")
                self.assertEqual(self.fixture.runtime.read_text(), "old-profile\n")
                self.assertEqual(self.status("1000")["phase"], "rolled_back")
                self.assertEqual(self.status("2000")["result"], "succeeded")
                self.assertFalse(self.journal.exists())

    def test_recovery_preserves_options_saved_after_the_worker_crashed(self):
        result, _ = self.fixture.worker("runtime-kill")
        self.assertEqual(result.returncode, -signal.SIGKILL, result.stderr)
        self.assertEqual((self.journal / "version").read_text(), "2\n")
        saved = self.root / "config"
        saved.write_text("newer-saved-options\n")
        result, status = self.worker("2000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(status["result"], "succeeded")
        self.assertEqual(saved.read_text(), "newer-saved-options\n")
        self.assertEqual(self.fixture.dest.read_text(), "old-profile\n")
        self.assertEqual(self.fixture.runtime.read_text(), "old-profile\n")
        self.assertFalse(self.journal.exists())

    def test_new_journal_missing_version_does_not_restore_saved_options(self):
        result, _ = self.fixture.worker("runtime-kill")
        self.assertEqual(result.returncode, -signal.SIGKILL, result.stderr)
        (self.journal / "version").unlink()
        self.assertTrue((self.journal / "candidate.uci").is_file())
        (self.root / "config").write_text("newer-saved-options\n")
        actions = (self.root / "actions").read_bytes()
        result, status = self.worker("2000")
        self.assertNotEqual(result.returncode, 0, result.stderr)
        self.assertEqual(status["result"], "failed")
        self.assertEqual((self.root / "actions").read_bytes(), actions)
        self.assertEqual((self.root / "config").read_text(), "newer-saved-options\n")
        self.assertTrue(self.journal.exists())

    def test_legacy_recovery_without_version_restores_saved_options(self):
        result, _ = self.fixture.worker("runtime-kill")
        self.assertEqual(result.returncode, -signal.SIGKILL, result.stderr)
        (self.journal / "version").unlink()
        (self.journal / "candidate.uci").unlink()
        (self.root / "config").write_text("newer-saved-options\n")
        result, status = self.worker("2000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(status["result"], "succeeded")
        self.assertEqual((self.root / "config").read_text(), "config-old\n")
        self.assertEqual(self.fixture.runtime.read_text(), "old-profile\n")
        self.assertFalse(self.journal.exists())

    def test_killed_committed_write_is_not_reverted(self):
        for fault, active in (("profile-commit-kill", False), ("snapshot-kill", True)):
            with self.subTest(fault=fault):
                if active:
                    self.fixture.doCleanups()
                    self.setUp()
                result, status = self.fixture.worker(fault, active=active)
                self.assertEqual(result.returncode, -signal.SIGKILL, result.stderr)
                actions = (self.root / "actions").read_bytes()
                result, status = self.worker("2000")
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(self.fixture.dest.read_text(), "new-profile\n")
                self.assertEqual((self.root / "actions").read_bytes(), actions)
                self.assertEqual(self.status("1000")["result"], "succeeded")
                self.assertFalse(self.journal.exists())

    def test_killed_restoration_is_not_replayed_and_retains_both_outcomes(self):
        result, _ = self.fixture.worker("runtime-kill")
        self.assertEqual(result.returncode, -signal.SIGKILL, result.stderr)
        result, _ = self.worker("2000", fault="profile-restored-kill")
        self.assertEqual(result.returncode, -signal.SIGKILL, result.stderr)
        actions = (self.root / "actions").read_bytes()
        result, status = self.worker("3000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(status["action_taken"], "none")
        self.assertEqual((self.root / "actions").read_bytes(), actions)
        self.assertEqual(self.status("1000")["phase"], "rolled_back")
        self.assertEqual(self.status("2000")["result"], "succeeded")
        self.assertFalse(self.journal.exists())

    def test_killed_new_profile_creation_removes_uncommitted_file(self):
        self.fixture.dest.unlink()
        result, _ = self.fixture.worker("profile-kill", active=False)
        self.assertEqual(result.returncode, -signal.SIGKILL, result.stderr)
        self.assertEqual((self.journal / "had-profile").read_text().strip(), "0")
        result, status = self.worker("2000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.fixture.dest.exists())
        self.assertEqual(self.status("1000")["phase"], "rolled_back")
        self.assertEqual((self.root / "actions").read_text(), "")

    def test_killed_delete_recovers_only_before_commit(self):
        for fault in ("profile-delete-kill", "profile-commit-kill"):
            with self.subTest(fault=fault):
                if fault != "profile-delete-kill":
                    self.fixture.doCleanups()
                    self.setUp()
                result, _ = self.fixture.worker(fault, action="profile-delete", active=False)
                self.assertEqual(result.returncode, -signal.SIGKILL, result.stderr)
                self.assertFalse(self.fixture.dest.exists())
                result, status = self.worker("2000")
                self.assertEqual(result.returncode, 0, result.stderr)
                if fault == "profile-delete-kill":
                    self.assertEqual(self.fixture.dest.read_text(), "old-profile\n")
                    self.assertEqual(self.status("1000")["phase"], "rolled_back")
                else:
                    self.assertFalse(self.fixture.dest.exists())
                    self.assertEqual(self.status("1000")["result"], "succeeded")
                self.assertEqual((self.root / "actions").read_text(), "")
                self.assertFalse(self.journal.exists())

    def test_copy_failure_retains_independent_recovery(self):
        self.check_recovery("profile-restore-copy")

    def test_mode_failure_retains_independent_recovery(self):
        self.check_recovery("profile-restore-mode")

    def test_rename_failure_retains_independent_recovery(self):
        self.check_recovery("profile-restore-rename")

    def test_failed_recovery_keeps_journal_for_later_retry(self):
        self.failed_restore("profile-restore-copy")
        result, status = self.worker("2000", fault="profile-restore-copy")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(status["result"], "failed", status)
        self.assertEqual((self.journal / "previous.conf").read_text(), "old-profile\n")
        result, status = self.worker("3000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.fixture.dest.read_text(), "old-profile\n")
        self.assertFalse(self.journal.exists())

    def test_preparation_failure_prevents_mutation(self):
        result, status = self.fixture.worker("journal-copy")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(status["result"], "failed", status)
        self.assertEqual(self.fixture.dest.read_text(), "old-profile\n")
        self.assertFalse(self.journal.exists())
        self.assertFalse((self.journal.parent / ".profile-recovery-next").exists())
        self.assertEqual((self.root / "actions").read_text(), "")
        self.fixture.assert_old_cache()

    def test_mutation_marker_failure_prevents_profile_replacement(self):
        result, status = self.fixture.worker("journal-intent")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(status["result"], "failed", status)
        self.assertEqual(self.fixture.dest.read_text(), "old-profile\n")
        self.assertFalse(self.journal.exists())
        self.assertEqual(list(self.fixture.dest.parent.glob("*.download.*")), [])
        self.assertEqual((self.root / "actions").read_text(), "")

    def test_inactive_write_committed_before_status_failure_is_not_undone(self):
        result, status = self.worker("1000", "profile-write", "status")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(status["result"], "running", status)
        self.assertEqual(self.fixture.dest.read_text(), "new-profile\n")
        self.assertEqual((self.journal / "committed").read_text().strip(), "1000")
        result, status = self.worker("2000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(status["action_taken"], "none", status)
        self.assertEqual(self.fixture.dest.read_text(), "new-profile\n")
        self.assertEqual((self.root / "actions").read_text(), "")
        self.assertEqual(self.status("1000")["result"], "succeeded")

    def test_committed_delete_is_not_resurrected_after_status_failure(self):
        result, status = self.worker("1000", "profile-delete", "status")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertFalse(self.fixture.dest.exists())
        result, status = self.worker("2000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(status["action_taken"], "none", status)
        self.assertFalse(self.fixture.dest.exists())
        self.assertEqual((self.root / "actions").read_text(), "")
        self.assertEqual(self.status("1000")["result"], "succeeded")

    def test_recovery_status_failure_can_be_confirmed_without_restarting_again(self):
        self.failed_restore("profile-restore-copy")
        result, status = self.worker("2000", fault="status")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(self.fixture.dest.read_text(), "old-profile\n")
        self.assertEqual((self.journal / "restored").read_text().strip(), "2000")
        actions = (self.root / "actions").read_bytes()
        observed = subprocess.run([self.fixture.apply, "status", "2000"],
                                  env=self.fixture.env, capture_output=True, text=True, timeout=20)
        self.assertEqual(observed.returncode, 0, observed.stderr)
        self.assertEqual(json.loads(observed.stdout)["result"], "succeeded")
        result, status = self.worker("3000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(status["action_taken"], "none", status)
        self.assertEqual((self.root / "actions").read_bytes(), actions)
        self.assertEqual(self.status("2000")["result"], "succeeded")

    def test_cleanup_only_status_failure_has_its_own_completion_evidence(self):
        result, status = self.worker("1000", "profile-write", "status")
        self.assertEqual(result.returncode, 1, result.stderr)
        result, status = self.worker("2000", fault="status")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(self.status("2000")["result"], "succeeded")
        result, status = self.worker("3000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.status("1000")["result"], "succeeded")
        self.assertEqual(self.status("2000")["action_taken"], "none")
        self.assertEqual(self.fixture.dest.read_text(), "new-profile\n")
        self.assertEqual((self.root / "actions").read_text(), "")
        raw = self.root / "run/operations/1000/state.json"
        before = raw.read_bytes()
        history = subprocess.run([self.fixture.apply, "history", "20"],
                                 env=self.fixture.env, capture_output=True, text=True, timeout=20)
        self.assertEqual(history.returncode, 0, history.stderr)
        entries = {item["operation_id"]: item for item in json.loads(history.stdout)["operations"]}
        self.assertEqual(entries["1000"]["result"], "succeeded")
        self.assertEqual(entries["2000"]["action_taken"], "none")
        self.assertEqual(raw.read_bytes(), before)

    def fail_service_actions(self):
        init = self.root / "init"
        source = init.read_text()
        init.write_text(source.replace('case "$1" in', '''
if [ -e "$FIXTURE_ROOT/$1-fails" ]; then exit 1; fi
case "$1" in'''))

    def test_restart_failure_does_not_discard_profile_recovery(self):
        self.failed_restore("profile-restore-copy")
        self.fail_service_actions()
        (self.root / "restart-fails").touch()
        result, status = self.worker("2000")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(status["result"], "failed", status)
        self.assertEqual(self.fixture.dest.read_text(), "old-profile\n")
        self.assertEqual((self.journal / "previous.conf").read_text(), "old-profile\n")
        self.assertFalse((self.journal / "restored").exists())
        self.assertFalse((self.root / "run/operations/2000/profile-outcome.json").exists())
        (self.root / "restart-fails").unlink()
        result, status = self.worker("3000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(status["result"], "succeeded", status)
        self.assertFalse(self.journal.exists())

    def test_readiness_failure_keeps_the_recovery_unfinished(self):
        self.failed_restore("profile-restore-copy")
        result, status = self.worker("2000", fault="profile-readiness")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(status["result"], "failed", status)
        self.assertTrue(self.journal.exists())
        self.assertFalse((self.journal / "restored").exists())
        result, status = self.worker("3000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(status["result"], "succeeded", status)
        self.assertFalse(self.journal.exists())

    def test_stop_failure_preserves_recovery_for_an_originally_stopped_service(self):
        self.fail_service_actions()
        (self.root / "running").write_text("0\n")
        (self.root / "start-fails").touch()
        self.failed_restore("profile-restore-copy")
        self.assertEqual((self.journal / "was-running").read_text().strip(), "0")
        (self.root / "stop-fails").touch()
        result, status = self.worker("2000")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(status["result"], "failed", status)
        self.assertTrue(self.journal.exists())
        self.assertFalse((self.journal / "restored").exists())
        (self.root / "stop-fails").unlink()
        result, status = self.worker("3000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.journal.exists())
        self.assertEqual((self.root / "running").read_text().strip(), "0")

    def check_outcome_failure(self, fault):
        result, status = self.worker("1000", "profile-write", "status")
        self.assertEqual(result.returncode, 1, result.stderr)
        result, status = self.worker("2000", fault=fault)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(status["result"], "failed", status)
        self.assertTrue(self.journal.exists())
        self.assertEqual(list((self.root / "run/operations").glob("*/.profile-outcome.next")), [])
        self.assertEqual(self.status("2000")["result"], "failed")
        result, status = self.worker("3000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.status("1000")["result"], "succeeded")
        self.assertEqual(self.fixture.dest.read_text(), "new-profile\n")
        self.assertEqual((self.root / "actions").read_text(), "")
        self.assertFalse(self.journal.exists())

    def test_source_outcome_failure_retains_its_last_proof(self):
        self.check_outcome_failure("source-outcome")

    def test_new_outcome_failure_does_not_report_cleanup_complete(self):
        self.check_outcome_failure("current-outcome")

    def test_outcome_identity_cannot_be_borrowed_by_another_operation(self):
        result, status = self.worker("1000", "profile-write", "status")
        self.assertEqual(result.returncode, 1, result.stderr)
        result, status = self.worker("2000")
        self.assertEqual(result.returncode, 0, result.stderr)
        path = self.root / "run/operations/1000/profile-outcome.json"
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        original = json.loads(path.read_text())
        for field, value in (("operation_id", "3000"), ("action", "profile-delete"), ("result", "running")):
            with self.subTest(field=field):
                changed = dict(original, **{field: value})
                path.write_text(json.dumps(changed))
                self.assertEqual(self.status("1000")["result"], "failed")
        path.write_text(json.dumps(original))
        self.assertEqual(self.status("1000")["result"], "succeeded")

    def test_invalid_target_does_not_redirect_recovery_writes(self):
        self.failed_restore("profile-restore-copy")
        (self.journal / "profile-name").write_text("../outside.conf\n")
        result, status = self.worker("2000")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(status["result"], "failed", status)
        self.assertTrue(self.journal.exists())
        self.assertEqual(self.fixture.dest.read_text(), "new-profile\n")

    def check_invalid_marker(self, marker, kind):
        self.failed_restore("profile-restore-copy")
        path = self.journal / marker
        if path.exists():
            path.unlink()
        if kind == "symlink":
            path.symlink_to(self.root / "absent-marker")
        elif kind == "directory":
            path.mkdir()
        else:
            path.write_text(kind + "\n")
        actions = (self.root / "actions").read_bytes()
        result, status = self.worker("2000")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(status["result"], "failed", status)
        self.assertTrue(self.journal.exists())
        self.assertEqual((self.journal / "previous.conf").read_text(), "old-profile\n")
        self.assertEqual(self.fixture.dest.read_text(), "new-profile\n")
        self.assertEqual((self.root / "actions").read_bytes(), actions)
        self.fixture.shell('operation_id=1000; if cleanup_profile_recovery; then exit 1; fi')
        self.assertTrue(self.journal.exists())

    def test_dangling_mutation_marker_is_not_treated_as_no_mutation(self):
        self.check_invalid_marker("mutation-intent", "symlink")

    def test_wrong_source_commit_marker_blocks_recovery(self):
        self.check_invalid_marker("committed", "9999")

    def test_invalid_restoration_marker_blocks_recovery(self):
        self.check_invalid_marker("restored", "invalid")

    def test_restoration_marker_directory_blocks_recovery(self):
        self.check_invalid_marker("restored", "directory")

    def test_completion_without_intent_is_not_a_settled_journal(self):
        result, status = self.worker("1000", "profile-write", "status")
        self.assertEqual(result.returncode, 1, result.stderr)
        (self.journal / "mutation-intent").unlink()
        result, status = self.worker("2000")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(status["result"], "failed", status)
        self.assertTrue(self.journal.exists())
        self.assertEqual(self.fixture.dest.read_text(), "new-profile\n")
        self.assertEqual((self.root / "actions").read_text(), "")


if __name__ == "__main__":
    unittest.main()
