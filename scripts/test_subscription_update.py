#!/usr/bin/env python3
"""Run subscription downloads through the actual lifecycle worker, without IO services."""

import json
import os
import shutil
import signal
import subprocess
import sys
import tarfile
import unittest

sys.dont_write_bytecode = True
import test_subscription_download as download_fixture

ROOT = download_fixture.ROOT


class SubscriptionUpdateTests(unittest.TestCase):
    def setUp(self):
        self.fixture = download_fixture.SubscriptionDownloadTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.root = self.fixture.root
        self.etc = self.root / "etc"
        self.etc.mkdir()
        shutil.move(self.fixture.profiles, self.etc / "profiles")
        (self.root / "state/subscriptions").mkdir()
        self.cache = self.root / "state/subscriptions/fixture"
        shutil.move(self.fixture.state, self.cache)
        self.original = self.fixture.original
        self.dest = self.etc / "profiles/fixture.conf"
        self.effective = self.etc / "effective.conf"
        self.effective.write_bytes(self.dest.read_bytes())
        self.runtime = self.root / "runtime.conf"
        self.runtime.write_bytes(self.dest.read_bytes())
        self.config = self.root / "config"
        self.config.write_text("config-old\n")
        (self.root / "running").write_text("1\n")
        (self.root / "actions").write_text("")
        (self.etc / "scripts").mkdir()
        updater = self.etc / "scripts/update-subscription.sh"
        shutil.copyfile(self.fixture.script, updater)
        updater.chmod(0o755)
        self.env = dict(self.fixture.env,
                        SPIKE_ETC=str(self.etc), SPIKE_STATE=str(self.root / "state/control"),
                        SPIKE_STATE_ROOT=str(self.root / "state"),
                        SPIKE_CONFIG=str(self.config), SPIKE_RUN=str(self.root / "run"),
                        SPIKE_INIT=str(self.root / "init"))
        if shutil.which("jsonfilter") is None:
            self.env["PATH"] = f"{ROOT / 'scripts/fixtures'}:{self.env['PATH']}"
        self.apply = os.environ["SPIKE_APPLY_TEST_BIN"]
        functions = (ROOT / "spike/files/spike-apply").read_text().split('case "${1:-}" in', 1)[0]
        (self.root / "functions.sh").write_text(functions)
        self.shell('profile_source_fingerprint() { echo source-fixture; }; save_active_state startup-old')
        self.snapshot = self.root / "state/control/active.snapshot"
        self.old_snapshot = self.snapshot.read_bytes()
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

    def worker(self, fault="none", operation="1000", scenario="valid", action="subscription"):
        directory = self.root / "run/operations" / operation
        directory.mkdir(parents=True)
        (directory / "started_at").write_text("99\n")
        (directory / "state.json").write_text(json.dumps({
            "operation_id": operation, "action": action, "phase": "queued",
            "result": "running", "message": "mock-queued", "started_at": 99, "updated_at": 99, "action_taken": "none",
        }))
        lock = self.root / "run/lock"
        env = dict(self.env, TEST_OPERATION_ID=operation, SCENARIO=scenario, TEST_ACQUIRE_LOCK="1")
        mode = "subscription-update" if action == "subscription" else action
        result = subprocess.run(["sh", str(ROOT / "scripts/test-config-commit.sh"), "_worker",
                                 str(self.root), mode, fault],
                                env=env, capture_output=True, text=True, timeout=60)
        if result.returncode == -signal.SIGKILL:
            self.assertTrue(lock.is_dir())
            return result, json.loads((directory / "state.json").read_text())
        self.assertFalse(lock.exists(), result.stderr)
        self.assertFalse((directory / "subscription-stage").exists(), result.stderr)
        self.assertFalse((directory / "profile.backup").exists(), result.stderr)
        return result, json.loads((directory / "state.json").read_text())

    def assert_old_cache(self, path=None):
        for name, value in self.original.items():
            self.assertEqual(((path or self.cache) / name).read_bytes(), value, name)

    def status(self, operation):
        result = subprocess.run([self.apply, "status", operation], env=self.env,
                                capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def test_killed_uncommitted_update_restores_profile_and_runtime(self):
        result, _ = self.worker("profile-kill")
        self.assertEqual(result.returncode, -signal.SIGKILL, result.stderr)
        self.assertEqual(self.dest.read_text(), "new-profile\n")
        self.assert_old_cache()
        result, status = self.worker(operation="2000")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("Profile recovery is pending", status["message"])
        result, status = self.worker(operation="3000", action="profile-recover")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((status["result"], status["action_taken"]), ("succeeded", "recover"))
        for path in (self.dest, self.effective, self.runtime):
            self.assertEqual(path.read_text(), "old-profile\n", path)
        self.assert_old_cache()
        self.assertEqual(self.snapshot.read_bytes(), self.old_snapshot)
        self.assertEqual(self.status("1000")["phase"], "rolled_back")

    def test_killed_committed_update_recovers_without_reapplying(self):
        result, _ = self.worker("snapshot-kill")
        self.assertEqual(result.returncode, -signal.SIGKILL, result.stderr)
        self.assertEqual(self.runtime.read_text(), "new-profile\n")
        self.assert_old_cache()
        snapshot = self.snapshot.read_bytes()
        actions = (self.root / "actions").read_bytes()
        request = (self.root / "curl-args.json").read_bytes()
        result, status = self.worker(operation="2000", action="profile-recover")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((status["result"], status["action_taken"]), ("succeeded", "none"))
        self.assertNotEqual(self.status("1000")["result"], "succeeded")
        result, status = self.worker(operation="3000", scenario="invalid")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((status["result"], status["action_taken"]), ("succeeded", "none"))
        self.assert_committed()
        self.assertEqual(self.status("1000")["result"], "succeeded")
        self.assertEqual(self.snapshot.read_bytes(), snapshot)
        self.assertEqual((self.root / "actions").read_bytes(), actions)
        self.assertEqual((self.root / "curl-args.json").read_bytes(), request)

    def test_recovered_crash_outcome_survives_the_next_configuration_commit(self):
        result, _ = self.worker("snapshot-kill")
        self.assertEqual(result.returncode, -signal.SIGKILL, result.stderr)
        result, _ = self.worker(operation="2000", action="profile-recover")
        self.assertEqual(result.returncode, 0, result.stderr)
        result, _ = self.worker(operation="3000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.status("1000")["result"], "succeeded")
        (self.root / "desired.conf").write_bytes(self.runtime.read_bytes())
        result, _ = self.worker(operation="4000", action="apply")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.status("1000")["result"], "succeeded")

    def assert_committed(self, operation="1000"):
        for path in (self.dest, self.effective, self.runtime):
            self.assertEqual(path.read_text(), "new-profile\n", path)
        self.assertEqual((self.cache / "previous.conf").read_text(), "old-profile\n")
        self.assertEqual((self.cache / "etag").read_text().strip(), "new-etag")
        self.assertEqual((self.cache / "total").read_text().strip(), "300")
        self.assertEqual((self.cache / "last_result").read_text().strip(), "updated")
        self.assertEqual((self.cache / "update_operation_id").read_text().strip(), operation)
        self.assertFalse((self.cache / ".apply-next").exists())
        self.assertFalse((self.cache / ".previous.apply-next").exists())

    def test_success_defers_cache_until_runtime_and_snapshot_acceptance(self):
        result, status = self.worker()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(status["result"], "succeeded", status)
        self.assert_committed()
        self.assert_old_cache(self.root / "cache-at-runtime")
        before = json.loads((self.root / "status-before-cache-commit.json").read_text())
        self.assertEqual((before["phase"], before["result"]), ("finishing", "running"))
        with tarfile.open(self.snapshot) as archive:
            self.assertEqual(archive.extractfile("active.subscription.previous.conf").read(), b"old-profile\n")
            self.assertEqual(archive.extractfile("active.subscription.etag").read(), b"new-etag\n")

    def test_runtime_rejection_restores_profile_and_preserves_last_good_cache(self):
        result, status = self.worker("reload-rejected")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual((status["phase"], status["result"]), ("rolled_back", "failed"))
        for path in (self.dest, self.effective, self.runtime):
            self.assertEqual(path.read_text(), "old-profile\n", path)
        self.assert_old_cache()
        self.assertEqual(self.snapshot.read_bytes(), self.old_snapshot)
        self.assertFalse((self.cache / "update_operation_id").exists())
        self.assertEqual((self.cache / "last_result").read_text().strip(), "failed")
        self.assertEqual((self.cache / "last_error").read_text().strip(), "apply_failed")

    def test_profile_restoration_is_attempted_without_an_applied_baseline(self):
        self.snapshot.unlink()
        result, status = self.worker("validation")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual((status["phase"], status["result"]), ("rollback_failed", "failed"))
        self.assertEqual(self.dest.read_text(), "old-profile\n")
        self.assert_old_cache()
        self.assertFalse(self.snapshot.exists())
        self.assertEqual((self.root / "actions").read_text(), "")

    def test_snapshot_failure_rolls_runtime_and_profile_back_without_rotating_cache(self):
        result, status = self.worker("snapshot")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(status["result"], "failed", status)
        for path in (self.dest, self.effective, self.runtime):
            self.assertEqual(path.read_text(), "old-profile\n", path)
        self.assert_old_cache()
        self.assertEqual(self.snapshot.read_bytes(), self.old_snapshot)

    def test_failed_download_does_not_apply_or_mutate_accepted_state(self):
        result, status = self.worker(scenario="invalid")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(status["result"], "failed", status)
        self.assertEqual(self.dest.read_text(), "old-profile\n")
        self.assert_old_cache()
        self.assertEqual((self.root / "actions").read_text(), "")
        self.assertEqual(self.snapshot.read_bytes(), self.old_snapshot)

    def test_invalid_staged_metadata_does_not_start_runtime_application(self):
        # Response headers are already bounded; an old malformed cache must not
        # create a committed intent that the finalizer can never consume.
        self.original["total"] = b"9" * 300 + b"\n"
        (self.cache / "total").write_bytes(self.original["total"])
        result, status = self.worker(scenario="no-quota")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(status["result"], "failed", status)
        self.assertEqual(self.dest.read_text(), "old-profile\n")
        self.assert_old_cache()
        self.assertEqual((self.root / "actions").read_text(), "")
        self.assertEqual(self.snapshot.read_bytes(), self.old_snapshot)

    def test_cache_failure_retains_committed_intent_and_retry_does_not_reapply(self):
        self.check_cache_retry("subscription-marker")

    def test_partial_metadata_failure_is_retried_from_committed_intent(self):
        self.check_cache_retry("cache-last_modified")

    def check_cache_retry(self, fault):
        result, status = self.worker(fault)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual((status["phase"], status["result"]), ("finalize_failed", "failed"))
        self.assertFalse((self.cache / "update_operation_id").exists())
        self.assertFalse((self.root / "run/operations/1000/profile-outcome.json").exists())
        snapshot = self.snapshot.read_bytes()
        actions = (self.root / "actions").read_bytes()
        request = (self.root / "curl-args.json").read_bytes()
        result, status = self.worker(operation="2000", scenario="invalid")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((status["result"], status["action_taken"]), ("succeeded", "none"))
        self.assert_committed()
        self.assertEqual(self.snapshot.read_bytes(), snapshot)
        self.assertEqual((self.root / "actions").read_bytes(), actions)
        self.assertEqual((self.root / "curl-args.json").read_bytes(), request)

    def test_first_download_does_not_require_or_fabricate_a_previous_profile(self):
        self.dest.unlink()
        result, status = self.worker()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(status["result"], "succeeded", status)
        self.assertEqual(self.dest.read_text(), "new-profile\n")
        self.assertEqual((self.cache / "previous.conf").read_bytes(), self.original["previous.conf"])
        with tarfile.open(self.snapshot) as archive:
            self.assertNotIn("active.subscription.previous.conf", archive.getnames())

    def test_signal_before_snapshot_commit_restores_profile_and_retains_cache(self):
        result, status = self.worker("profile-signal")
        self.assertEqual(result.returncode, 143, result.stderr)
        self.assertEqual((status["phase"], status["result"]), ("rolled_back", "failed"))
        for path in (self.dest, self.effective, self.runtime):
            self.assertEqual(path.read_text(), "old-profile\n", path)
        self.assert_old_cache()
        self.assertEqual(self.snapshot.read_bytes(), self.old_snapshot)

    def test_signal_after_snapshot_commit_finishes_cache_without_undoing_runtime(self):
        result, status = self.worker("signal")
        self.assertEqual(result.returncode, 143, result.stderr)
        self.assertEqual(status["result"], "succeeded", status)
        self.assert_committed()

    def test_final_status_failure_is_queryable_without_replaying_the_transition(self):
        result, status = self.worker("status")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(status["result"], "running", status)
        self.assert_committed()
        actions = (self.root / "actions").read_bytes()
        snapshot = self.snapshot.read_bytes()
        observed = subprocess.run([self.apply, "status", "1000"], env=self.env,
                                  capture_output=True, text=True, timeout=20)
        self.assertEqual(observed.returncode, 0, observed.stderr)
        self.assertEqual(json.loads(observed.stdout)["result"], "succeeded")
        self.assertEqual(self.snapshot.read_bytes(), snapshot)
        self.assertEqual((self.root / "actions").read_bytes(), actions)

    def test_cleanup_retry_receipt_survives_its_own_status_failure(self):
        result, status = self.worker("subscription-marker")
        self.assertEqual(result.returncode, 1, result.stderr)
        actions = (self.root / "actions").read_bytes()
        result, status = self.worker("status", operation="2000")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(status["result"], "running", status)
        self.assert_committed()
        observed = subprocess.run([self.apply, "status", "2000"], env=self.env,
                                  capture_output=True, text=True, timeout=20)
        self.assertEqual(observed.returncode, 0, observed.stderr)
        status = json.loads(observed.stdout)
        self.assertEqual((status["operation_id"], status["result"], status["action_taken"]),
                         ("2000", "succeeded", "none"))
        self.shell('if subscription_finalization_complete 2000 subscription-rollback; then exit 1; fi')
        self.assertEqual((self.root / "actions").read_bytes(), actions)

    def test_unchanged_download_keeps_previous_profile_and_last_success(self):
        result, status = self.worker(scenario="304-no-validators")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((status["result"], status["action_taken"]), ("succeeded", "none"))
        self.assertEqual((self.cache / "previous.conf").read_bytes(), self.original["previous.conf"])
        self.assertEqual((self.cache / "last_success").read_bytes(), self.original["last_success"])
        self.assertEqual((self.cache / "etag").read_bytes(), self.original["etag"])
        self.assertEqual((self.cache / "last_result").read_text().strip(), "unchanged")
        self.assertEqual((self.root / "actions").read_text(), "")

    def test_cleanup_retry_outcome_survives_a_later_subscription_update(self):
        result, _ = self.worker("subscription-marker")
        self.assertEqual(result.returncode, 1, result.stderr)
        result, _ = self.worker("status", operation="2000")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(self.status("2000")["result"], "succeeded")
        result, _ = self.worker(operation="3000", scenario="304-no-validators")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.cache / "update_operation_id").read_text().strip(), "3000")
        status = self.status("2000")
        self.assertEqual((status["result"], status["action_taken"]), ("succeeded", "none"))

    def test_unchanged_body_still_prepares_for_runtime_mutation(self):
        result, status = self.worker("runtime-intent", scenario="identical")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(status["result"], "failed", status)
        self.assertEqual((self.root / "runtime-intent-seen").read_text().strip(), "1000")
        self.assertEqual(self.dest.read_text(), "old-profile\n")
        self.assert_old_cache()
        self.assertEqual(self.snapshot.read_bytes(), self.old_snapshot)


if __name__ == "__main__":
    unittest.main()
