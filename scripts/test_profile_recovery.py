#!/usr/bin/env python3
"""Persistent Profile recovery, admission and terminal outcomes in child workers."""

import json
import os
from pathlib import Path
import tempfile
import shutil
import signal
import subprocess
import sys
import unittest

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent / "fixtures"))
from apply_service import install_service, run_worker


class _ProfileFixture(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="spike-profile-recovery-")
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.dest = self.root / "etc/profiles/fixture.conf"
        self.dest.parent.mkdir(parents=True)
        self.dest.write_text("old-profile\n")
        self.effective = self.root / "etc/profiles/.spike-effective"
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
        helpers = self.root / "bin"
        helpers.mkdir()
        self.env = dict(os.environ, PATH=f"{helpers}:{os.environ['PATH']}",
                        FIXTURE_ROOT=str(self.root), SPIKE_ETC=str(self.root / "etc"),
                        SPIKE_STATE=str(self.root / "state/control"),
                        SPIKE_STATE_ROOT=str(self.root / "state"),
                        SPIKE_CONFIG=str(self.root / "config"),
                        SPIKE_RUN=str(self.root / "run"), SPIKE_INIT=str(self.root / "init"))
        self.apply = os.environ["SPIKE_APPLY_TEST_BIN"]
        install_service(self.root, helpers, self.env)
        (self.root / "running").write_text("0\n")
        result, _ = self.worker("baseline", operation="900", action="apply")
        self.assertEqual(result.returncode, 0, result.stderr)
        (self.root / "running").write_text("1\n")

    def assert_old_cache(self):
        for name, value in self.original.items():
            self.assertEqual((self.cache / name).read_bytes(), value, name)

    def worker(self, fault="none", operation="1000", action="profile-write", active=True):
        directory = self.root / "run/operations" / operation
        directory.mkdir(parents=True)
        if action == "profile-write":
            (directory / "input.conf").write_text("new-profile\n")
            (directory / "input.ready").touch()
        journal = self.root / "state/control/profile-recovery"
        obstruction = {
            "restore-blocked": journal / "previous.conf",
            "source-outcome": self.root / "run/operations/1000/profile-outcome.json",
            "current-outcome": directory / "profile-outcome.json",
        }.get(fault)
        if obstruction is not None:
            prior = obstruction.with_suffix(".unblocked")
            if obstruction.exists():
                obstruction.rename(prior)
            obstruction.mkdir()
        invalid_target = fault == "journal-copy"
        if invalid_target:
            prior_target = self.dest.with_suffix(".original")
            self.dest.rename(prior_target)
            self.dest.symlink_to(prior_target)
        result, state = run_worker(self, operation, action, "fixture.conf",
                                   MOCK_FAULT=fault,
                                   MOCK_PROFILE="fixture.conf" if active else "other.conf")
        if invalid_target:
            self.dest.unlink()
            prior_target.rename(self.dest)
        if obstruction is not None:
            obstruction.rmdir()
            if prior.exists():
                prior.rename(obstruction)
        previous = journal / "previous.conf"
        if fault in ("restore-after-reload", "restore-after-start") and previous.is_dir():
            previous.rmdir()
            previous.with_suffix(".unblocked").rename(previous)
        return result, state

    def mutation_image(self, action="profile-write", *, committed=True):
        # Model a crash after an inactive mutation, before terminal status.
        # This path has no child callback to deliver a deterministic signal.
        operation = self.root / "run/operations/1000"
        operation.mkdir(parents=True)
        (operation / "state.json").write_text(json.dumps({
            "operation_id": "1000", "action": action, "phase": "queued", "result": "running",
            "message": "mock-pending", "started_at": 99, "updated_at": 99, "action_taken": "none",
        }))
        journal = self.root / "state/control/profile-recovery"
        journal.mkdir()
        had_profile = self.dest.exists()
        if had_profile:
            (journal / "previous.conf").write_bytes(self.dest.read_bytes())
        for field, value in {
            "version": "2", "operation-id": "1000", "profile-name": self.dest.name,
            "profile-root": str(self.dest.parent), "had-profile": str(int(had_profile)), "runtime": "0",
            "was-running": "1", "mutation-intent": "1000",
            "candidate.uci": "config-old",
        }.items():
            (journal / field).write_text(value + "\n")
        if committed:
            (journal / "committed").write_text("1000\n")
        if action == "profile-delete":
            self.dest.unlink()
        else:
            self.dest.write_text("new-profile\n")



class ProfileRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.fixture = _ProfileFixture()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.root = self.fixture.root
        self.journal = self.root / "state/control/profile-recovery"

    def worker(self, operation, action="profile-recover", fault="none"):
        return self.fixture.worker(fault, operation, action, active=False)

    def failed_restore(self):
        result, status = self.fixture.worker("restore-after-reload")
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

    def test_pruned_operation_does_not_prevent_recovery(self):
        self.failed_restore()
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
                expected_runtime = "old-profile\n" if fault == "profile-kill" else "new-profile\n"
                self.assertEqual(self.fixture.runtime.read_text(), expected_runtime)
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
        result, _ = self.fixture.worker("snapshot-kill")
        self.assertEqual(result.returncode, -signal.SIGKILL, result.stderr)
        actions = (self.root / "actions").read_bytes()
        result, status = self.worker("2000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.fixture.dest.read_text(), "new-profile\n")
        self.assertEqual((self.root / "actions").read_bytes(), actions)
        self.assertEqual(self.status("1000")["result"], "succeeded")
        self.assertFalse(self.journal.exists())

    def test_failed_recovery_keeps_journal_for_later_retry(self):
        self.failed_restore()
        result, status = self.worker("2000", fault="restore-blocked")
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

    def test_uncommitted_inactive_creation_is_removed_on_recovery(self):
        self.fixture.dest.unlink()
        self.fixture.mutation_image(committed=False)
        result, _ = self.worker("2000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.fixture.dest.exists())
        self.assertEqual(self.status("1000")["phase"], "rolled_back")
        self.assertEqual((self.root / "actions").read_text(), "")

    def test_uncommitted_delete_is_restored_on_recovery(self):
        self.fixture.mutation_image("profile-delete", committed=False)
        result, _ = self.worker("2000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.fixture.dest.read_text(), "old-profile\n")
        self.assertEqual(self.status("1000")["phase"], "rolled_back")
        self.assertEqual((self.root / "actions").read_text(), "")

    def test_inactive_write_committed_before_status_failure_is_not_undone(self):
        self.fixture.mutation_image()
        self.assertEqual(self.fixture.dest.read_text(), "new-profile\n")
        self.assertEqual((self.journal / "committed").read_text().strip(), "1000")
        result, status = self.worker("2000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(status["action_taken"], "none", status)
        self.assertEqual(self.fixture.dest.read_text(), "new-profile\n")
        self.assertEqual((self.root / "actions").read_text(), "")
        self.assertEqual(self.status("1000")["result"], "succeeded")

    def test_committed_delete_is_not_resurrected_after_status_failure(self):
        self.fixture.mutation_image("profile-delete")
        self.assertFalse(self.fixture.dest.exists())
        result, status = self.worker("2000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(status["action_taken"], "none", status)
        self.assertFalse(self.fixture.dest.exists())
        self.assertEqual((self.root / "actions").read_text(), "")
        self.assertEqual(self.status("1000")["result"], "succeeded")

    def test_recovery_status_failure_can_be_confirmed_without_restarting_again(self):
        self.failed_restore()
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
        result, _ = self.fixture.worker("snapshot-kill")
        self.assertEqual(result.returncode, -signal.SIGKILL, result.stderr)
        actions = (self.root / "actions").read_bytes()
        result, status = self.worker("2000", fault="status")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(self.status("2000")["result"], "succeeded")
        result, status = self.worker("3000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.status("1000")["result"], "succeeded")
        self.assertEqual(self.status("2000")["action_taken"], "none")
        self.assertEqual(self.fixture.dest.read_text(), "new-profile\n")
        self.assertEqual((self.root / "actions").read_bytes(), actions)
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
        self.failed_restore()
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
        self.failed_restore()
        result, status = self.worker("2000", fault="profile-readiness")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(status["result"], "failed", status)
        self.assertTrue(self.journal.exists())
        self.assertFalse((self.journal / "restored").exists())
        result, status = self.worker("3000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(status["result"], "succeeded", status)
        self.assertFalse(self.journal.exists())

    def test_stop_failure_keeps_recovery_for_an_originally_stopped_service(self):
        (self.root / "running").write_text("0\n")
        result, _ = self.fixture.worker("restore-after-start")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual((self.journal / "was-running").read_text(), "0\n")
        self.fail_service_actions()
        (self.root / "stop-fails").touch()
        result, status = self.worker("2000")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(status["result"], "failed")
        self.assertFalse((self.journal / "restored").exists())
        (self.root / "stop-fails").unlink()
        result, _ = self.worker("3000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.journal.exists())
        self.assertEqual((self.root / "running").read_text(), "0\n")

    def check_outcome_failure(self, fault):
        self.fixture.mutation_image()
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



if __name__ == "__main__":
    unittest.main()
