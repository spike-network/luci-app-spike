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
import time
import unittest


APPLY = Path(os.environ["SPIKE_APPLY_TEST_BIN"])


class ConfigurationRecoveryTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="spike-config-recovery-")
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.journal = self.root / "state/configuration-recovery"
        helpers = self.root / "bin"
        helpers.mkdir()
        self.env = dict(
            os.environ, PATH=f"{helpers}:{os.environ['PATH']}", MOCK_ROOT=str(self.root),
            SPIKE_STATE=str(self.root / "state"), SPIKE_RUN=str(self.root / "run"),
            SPIKE_ETC=str(self.root / "etc"), SPIKE_CONFIG=str(self.root / "config"),
            SPIKE_STATE_ROOT=str(self.root / "state-root"), SPIKE_RUNTIME=str(self.root / "runtime"),
            SPIKE_INIT=str(helpers / "init"), SPIKE_CTL=str(helpers / "ctl"),
            SPIKE_API=str(helpers / "api"), SPIKE_BINARY=str(helpers / "mock-engine"),
            SPIKE_PROC=str(self.root / "proc"),
        )
        self.env.pop("SPIKE_APPLY_LEASE_FD", None)
        snapshot_fault = r'''
snapshot_fault() {
    id="$(cat "$SPIKE_RUN/lock/operation_id")"
    case "$MOCK_FAULT" in
        snapshot-input) rm "$SPIKE_RUN/operations/$id/candidate-config/spike" ;;
        snapshot-module) ln -s "$MOCK_ROOT/config" "$SPIKE_ETC/.client-policy.current.sgmodule" ;;
    esac
}
interrupt_once() {
    if [ ! -e "$MOCK_ROOT/signal-injected" ]; then
        touch "$MOCK_ROOT/signal-injected"
        kill -TERM "$(cat "$SPIKE_RUN/lock/pid")"
    fi
}
'''
        for name, body in {
            "uci": r'''
case "$2" in
    get)
        case "$3" in *.main.enabled)
            case "$MOCK_MODE" in prepare|stop) echo 0 ;; *) echo 1 ;; esac ;;
        *.main.log_level) [ "$MOCK_MODE" = auto-restart ]; echo debug ;;
        *) exit 1 ;; esac ;;
    set) printf '%s\n' "$3" > "$MOCK_ROOT/enabled-delta" ;;
    commit) rm -f "$MOCK_ROOT/enabled-delta" ;;
    revert) if [ "$MOCK_FAULT" != revert-noop ]; then rm -f "$MOCK_ROOT/enabled-delta"; fi ;;
    changes)
        [ "$MOCK_FAULT" != changes-failed ]
        for file in other-delta enabled-delta; do
            if [ -f "$MOCK_ROOT/$file" ]; then cat "$MOCK_ROOT/$file"; fi
        done ;;
    *) exit 1 ;;
esac
''',
            "pidof": '[ "$(cat "$MOCK_ROOT/running")" = 1 ] && echo 42424',
            "ctl": snapshot_fault + r'''
if [ "$MOCK_FAULT" = early-signal ] && [ "$1" = doctor ]; then interrupt_once; fi
printf '%s\n' '{"ok":true}'
''',
            "ubus": """printf '%s\\n' '{"spike":{"instances":{"spike":{"running":false,"exit_code":1}}}}'""",
            "init": snapshot_fault + r'''
case "$1" in
    render_candidate)
        if [ "$MOCK_MODE" = none ]; then printf 'effective-old\n' > "$2"
        else printf 'effective-new\n' > "$2"; fi
        exit ;;
    sync_subscriptions)
        if [ "$MOCK_MODE" = none ] && [ "${SPIKE_CANDIDATE_UCI##*/}" = spike ]; then
            snapshot_fault
        fi
        exit ;;
    start|stop|restart) printf '%s\n' "$1" >> "$MOCK_ROOT/actions" ;;
    *) exit 1 ;;
esac
case "$1" in
    start|restart)
        [ "$MOCK_FAULT" != config-restart ]
        echo 1 > "$MOCK_ROOT/running"
        cp "$SPIKE_ETC/profiles/.spike-effective" "$MOCK_ROOT/runtime.conf" ;;
    stop) echo 0 > "$MOCK_ROOT/running" ;;
esac
case "$MOCK_MODE/$1" in
    start/start|auto-restart/start|stop/stop)
        snapshot_fault
        if [ "$MOCK_FAULT" = runtime-signal ]; then interrupt_once; fi ;;
esac
case "$MOCK_FAULT" in
    runtime-kill) kill -KILL "$(cat "$SPIKE_RUN/lock/pid")" ;;
    status)
        id="$(cat "$SPIKE_RUN/lock/operation_id")"
        pid="$(cat "$SPIKE_RUN/lock/pid")"
        touch "$SPIKE_RUN/operations/$id/state.json.tmp.$pid" ;;
esac
''',
            "api": snapshot_fault + r'''
case "$2" in
    /spike/reload/preview)
        if [ "$MOCK_FAULT" = effective-kill ]; then kill -KILL "$(cat "$SPIKE_RUN/lock/pid")"; fi
        if [ "$MOCK_FAULT" = early-signal ]; then interrupt_once; fi
        printf '%s\n' '{"ok":true,"restart_required":[]}' ;;
    /spike/reload)
        echo reload >> "$MOCK_ROOT/actions"
        cp "$SPIKE_ETC/profiles/.spike-effective" "$MOCK_ROOT/runtime.conf"
        if [ "$MOCK_MODE" = reload ] && [ ! -e "$MOCK_ROOT/injected" ]; then
            snapshot_fault
            touch "$MOCK_ROOT/injected"
        fi
        if [ "$MOCK_FAULT" = runtime-kill ]; then kill -KILL "$(cat "$SPIKE_RUN/lock/pid")"; fi
        printf '%s\n' '{"ok":true}' ;;
    /spike/ready)
        [ "$MOCK_FAULT" != config-readiness ]
        printf '%s\n' '{"ok":true,"status":"ready"}' ;;
    *) exit 1 ;;
esac
''',
            "sync": r'''
case "$MOCK_FAULT" in
    snapshot-kill) kill -KILL "$(cat "$SPIKE_RUN/lock/pid")" ;;
    post-signal) kill -TERM "$(cat "$SPIKE_RUN/lock/pid")" ;;
    post-status)
        id="$(cat "$SPIKE_RUN/lock/operation_id")"
        pid="$(cat "$SPIKE_RUN/lock/pid")"
        touch "$SPIKE_RUN/operations/$id/state.json.tmp.$pid" ;;
esac
''',
        }.items():
            path = helpers / name
            path.write_text("#!/bin/sh\nset -eu\n" + body + "\n")
            path.chmod(0o700)
        self.prepare()

    def command(self, arguments, **env):
        environment = dict(self.env, MOCK_MODE="reload", MOCK_FAULT="none")
        return subprocess.run(arguments, env=environment | env,
                              text=True, capture_output=True, timeout=15)

    def prepare(self, mode="reload"):
        for name in ("state", "run", "etc", "runtime"):
            shutil.rmtree(self.root / name, ignore_errors=True)
            (self.root / name).mkdir()
        for name in ("enabled-delta", "other-delta", "injected", "signal-injected"):
            (self.root / name).unlink(missing_ok=True)
        (self.root / "etc/profiles").mkdir()
        (self.root / "etc/profiles/example.conf").write_text("mock-profile\n")
        (self.root / "etc/profiles/.spike-effective").write_text("effective-old\n")
        (self.root / "config").write_text("config-old\n")
        (self.root / "runtime.conf").write_text("effective-old\n")
        (self.root / "actions").write_text("")
        (self.root / "running").write_text("0\n")
        context = self.root / "runtime"
        (context / "service-context.lock").touch()
        (context / "service-context.json").write_text(json.dumps({
            "version": 1, "generation": "mock-generation", "enabled": "1", "gateway_enabled": "0",
            "capture": "none", "tun_name": "mock-tun", "gateway_interface": "mock-lan",
        }))
        client = context / "control.sock.client.json"
        client.write_text(json.dumps({
            "format": "spike-local-control-client", "schema_version": 1,
            "socket": str(context / "control.sock"), "startup_generation": "mock-generation",
            "event_namespace": "mock-process", "bearer": "mock-secret",
        }))
        client.chmod(0o600)
        result = self.worker("900", "prepare")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.old_snapshot = (self.root / "state/active.snapshot").read_bytes()
        (self.root / "config").write_text("config-new\n")
        (self.root / "running").write_text("0\n" if mode == "start" else "1\n")

    def worker(self, operation="1000", mode="reload", fault="none"):
        action = "apply" if mode in ("prepare", "none", "auto-restart") else mode
        directory = self.root / "run/operations" / operation
        directory.mkdir(parents=True, exist_ok=True)
        (directory / "state.json").write_text(json.dumps({
            "operation_id": operation, "action": action, "phase": "queued", "result": "running",
            "message": "mock-queued", "started_at": 99, "updated_at": 99, "action_taken": "none",
        }))
        lock = self.root / "run/lock"
        if lock.exists():
            shutil.rmtree(lock)
        lock.mkdir()
        (lock / "operation_id").write_text(operation + "\n")
        result = self.command([str(APPLY), "_run", operation, action],
                              MOCK_MODE=mode, MOCK_FAULT=fault)
        if result.returncode == -signal.SIGKILL:
            deadline = time.monotonic() + 3
            while self.status(operation)["result"] == "running":
                self.assertLess(time.monotonic(), deadline, "orphan helper retained the lease")
                time.sleep(0.01)
        return result

    def recover(self, operation="2000", fault="none"):
        paths = {
            "config-restore-rename": self.root / "config",
            "config-restore-copy": self.journal / "baseline/active.effective.conf",
            "config-restore-mode": self.root / "etc/profiles/.spike-effective",
        }
        blocked = paths.get(fault)
        if blocked is None:
            return self.worker(operation, "config-recover", fault)
        original = blocked.read_bytes()
        blocked.unlink()
        blocked.mkdir()
        try:
            return self.worker(operation, "config-recover")
        finally:
            blocked.rmdir()
            blocked.write_bytes(original)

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
        self.assertEqual((self.root / "etc/profiles/.spike-effective").read_text(), "effective-old\n")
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
        # Leave only the durable preparation evidence, with the pre-mutation
        # runtime and files. Such a journal does not authorize restoration.
        self.crash("effective-kill")
        for name in ("mutation-intent", "runtime-intent"):
            (self.journal / name).unlink()
        (self.root / "etc/profiles/.spike-effective").write_text("effective-old\n")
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

    def test_settled_recovery_is_not_replayed_after_status_failure(self):
        self.prepare()
        self.crash()
        result = self.recover(fault="status")
        self.assertNotEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.journal / "settled.json").exists())
        self.assertEqual(self.status("2000")["result"], "succeeded")
        actions = (self.root / "actions").read_bytes()
        result = self.recover("3000")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.root / "actions").read_bytes(), actions)
        self.assertEqual(self.status("2000")["result"], "succeeded")
        self.assert_restored()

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
        (self.root / "etc/profiles/.spike-effective").unlink()
        result = self.worker(mode="start", fault="runtime-kill")
        self.assertEqual(result.returncode, -signal.SIGKILL, result.stderr)
        self.assertEqual((self.journal / "baseline/active.uci").read_text(), "config-new\n")
        result = self.recover()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((self.root / "etc/profiles/.spike-effective").exists())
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
        (self.root / "enabled-delta").write_text("spike.main.enabled='1'\n")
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

    def test_snapshot_write_failure_reverts_each_transition(self):
        for mode in ("none", "stop", "start", "auto-restart", "reload"):
            for fault in ("snapshot-input", "snapshot-module"):
                with self.subTest(mode=mode, fault=fault):
                    self.prepare(mode)
                    result = self.worker(mode=mode, fault=fault)
                    self.assertEqual(result.returncode, 1, result.stderr)
                    status = self.status("1000")
                    self.assertEqual(status["phase"], "rolled_back", status)
                    self.assertIn("Recording the active configuration failed", status["message"])
                    self.assert_restored("0" if mode == "start" else "1")

    def test_terminal_write_failure_keeps_the_commit_across_all_transitions(self):
        for mode in ("none", "stop", "start", "auto-restart", "reload"):
            with self.subTest(mode=mode):
                self.prepare(mode)
                result = self.worker(mode=mode, fault="post-status")
                self.assertEqual(result.returncode, 1, result.stderr)
                state = self.root / "run/operations/1000/state.json"
                self.assertEqual(json.loads(state.read_text())["result"], "running")
                self.assertEqual(self.status("1000")["result"], "succeeded")
                snapshot = (self.root / "state/active.snapshot").read_bytes()
                self.assertNotEqual(snapshot, self.old_snapshot)
                actions = (self.root / "actions").read_bytes()
                self.assertEqual(self.recover().returncode, 0)
                self.assertEqual((self.root / "actions").read_bytes(), actions)
                self.assertEqual((self.root / "state/active.snapshot").read_bytes(), snapshot)
                self.assertFalse(self.journal.exists())

    def test_signal_after_reconfiguration_restart_preserves_committed_snapshot(self):
        self.prepare("auto-restart")
        result = self.worker(mode="auto-restart", fault="post-signal")
        self.assertEqual(result.returncode, 143, result.stderr)
        status = self.status("1000")
        self.assertEqual((status["result"], status["action_taken"]), ("succeeded", "restart"))
        self.assertEqual((self.root / "runtime.conf").read_text(), "effective-new\n")
        self.assertFalse(self.journal.exists())

    def test_snapshot_proof_matches_only_its_operation_and_action(self):
        self.assertEqual(self.worker().returncode, 0)
        record = self.root / "run/operations/1000/state.json"
        original = json.loads(record.read_text())
        previous = dict(original, phase="committing", result="running")
        for changed in (dict(previous, action="core-install"),
                        dict(previous, action="restart"), previous):
            record.write_text(json.dumps(changed))
            expected = "committed" if changed["action"] == "reload" else "interrupted"
            self.assertEqual(self.status("1000")["phase"], expected)
        foreign = self.root / "run/operations/2000"
        foreign.mkdir()
        (foreign / "state.json").write_text(json.dumps(dict(previous, operation_id="2000")))
        self.assertEqual(self.status("2000")["phase"], "interrupted")

    def test_signals_before_snapshot_commit_preserve_original_runtime(self):
        for mode, fault in [
            ("start", "early-signal"), ("reload", "early-signal"),
            ("auto-restart", "early-signal"), ("auto-restart", "runtime-signal"),
        ]:
            with self.subTest(mode=mode, fault=fault):
                self.prepare(mode)
                result = self.worker(mode=mode, fault=fault)
                self.assertTrue((self.root / "signal-injected").is_file())
                self.assertEqual(result.returncode, 143, result.stderr)
                self.assertEqual(self.status("1000")["phase"], "rolled_back")
                self.assert_restored("0" if mode == "start" else "1")


if __name__ == "__main__":
    unittest.main()
