#!/usr/bin/env python3
"""Exercise lifecycle admission with real processes and kernel file locks."""

import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
SOURCE = Path(os.environ.get("SPIKE_APPLY_TEST_SOURCE", ROOT / "spike/files/spike-apply"))
RUST_APPLY = os.environ.get("SPIKE_APPLY_TEST_BIN")


class LifecycleLockTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="spike-lifecycle-")
        self.root = Path(self.temp.name)
        self.functions = self.root / "functions.sh"
        self.functions.write_text(SOURCE.read_text().split('case "${1:-}" in\n')[0])
        self.env = dict(os.environ)
        for variable, directory in (
            ("SPIKE_RUN", "run"), ("SPIKE_STATE", "state"), ("SPIKE_ETC", "etc"),
            ("SPIKE_CACHE", "cache"), ("SPIKE_RUNTIME", "runtime"),
        ):
            self.env[variable] = str(self.root / directory)
        self.env["SPIKE_CONFIG"] = str(self.root / "config")
        self.env["SPIKE_INIT"] = str(self.root / "missing-init")
        self.env["SPIKE_CTL"] = str(self.root / "missing-ctl")
        self.env["SPIKE_API"] = str(self.root / "missing-api")
        self.env["SPIKE_BINARY"] = str(self.root / "missing-core")
        self.env["PATH"] += os.pathsep + str(ROOT / "scripts/fixtures")
        (self.root / "run").mkdir()
        self.children = []

    def tearDown(self):
        for child in self.children:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            child.communicate(timeout=5)
        self.temp.cleanup()

    def shell(self, body, wait=True):
        child = subprocess.Popen(
            ["sh", "-c", '. "$1"\n' + body, "fixture", str(self.functions)],
            env=self.env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            start_new_session=True,
        )
        self.children.append(child)
        if not wait:
            return child
        out, err = child.communicate(timeout=10)
        return child.returncode, out, err

    def await_file(self, name):
        path = self.root / "run" / name
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            if path.exists():
                return path
            time.sleep(0.01)
        errors = []
        for child in self.children:
            if child.poll() is not None:
                out, err = child.communicate(timeout=5)
                errors.append((child.returncode, out, err))
        self.fail(f"barrier not reached: {name}; completed processes: {errors}")

    def assert_admitted(self):
        code, out, err = self.shell('acquire_lock 2000\noperation_id=2000\nrelease_lock\necho admitted')
        self.assertEqual((code, out.strip()), (0, "admitted"), err)

    def assert_busy(self):
        code, out, err = self.shell('if acquire_lock 2000; then echo admitted; else echo busy; fi')
        self.assertEqual((code, out.strip()), (0, "busy"), err)

    @unittest.skipUnless(RUST_APPLY, "native Rust coordinator not supplied")
    def test_rust_activation_respects_the_legacy_shell_lease(self):
        child = self.shell('''
acquire_lock 1000
operation_id=1000
: > "$SPIKE_RUN/ready"
while [ ! -e "$SPIKE_RUN/continue" ]; do sleep 0.02; done
release_lock
''', wait=False)
        self.await_file("ready")
        active = self.root / "active-coordinator"
        active.write_text("mock legacy coordinator")
        def activate():
            return subprocess.run(
                [RUST_APPLY, "activate-coordinator", str(active)],
                env=dict(self.env, SPIKE_STATE_ROOT=str(self.root / "state-root")),
                text=True, capture_output=True, timeout=5,
            )
        blocked = activate()
        self.assertEqual(blocked.returncode, 3, blocked.stderr)
        self.assertTrue(json.loads(blocked.stdout)["busy"])
        self.assertEqual(active.read_text(), "mock legacy coordinator")

        (self.root / "run/continue").touch()
        child.communicate(timeout=5)
        self.assertEqual(child.returncode, 0)
        accepted = activate()
        self.assertEqual(accepted.returncode, 0, accepted.stderr)
        self.assertEqual(active.read_bytes(), Path(RUST_APPLY).read_bytes())

    def test_unpublished_metadata_cannot_be_stolen(self):
        child = self.shell('''
mkdir() {
    command mkdir "$@" || return
    case "$*" in *"$LOCK_DIR"*)
        : > "$SPIKE_RUN/ready"
        while [ ! -e "$SPIKE_RUN/continue" ]; do sleep 0.02; done ;;
    esac
}
acquire_lock 1000
operation_id=1000
release_lock
''', wait=False)
        self.await_file("ready")
        self.assert_busy()
        (self.root / "run/continue").touch()
        child.communicate(timeout=5)
        self.assertEqual(child.returncode, 0)
        self.assert_admitted()

    def test_orphan_mutation_keeps_admission_closed_after_owner_is_killed(self):
        child = self.shell('''
acquire_lock 1000
sh -c 'exec 6> "$SPIKE_RUN/child-publication-lock"; echo "$$" > "$SPIKE_RUN/mutator"; while [ ! -e "$SPIKE_RUN/continue" ]; do sleep 0.02; done; echo completed > "$SPIKE_RUN/mutation"' &
: > "$SPIKE_RUN/ready"
wait
''', wait=False)
        self.await_file("ready")
        self.await_file("mutator")
        os.kill(child.pid, signal.SIGKILL)
        child.wait(timeout=5)
        self.assert_busy()
        code, _, err = self.shell("lock_is_live")
        self.assertEqual(code, 0, err)
        (self.root / "run/continue").touch()
        self.await_file("mutation")
        child.communicate(timeout=5)
        self.assert_admitted()

    def test_explicit_close_does_not_unlock_a_surviving_child(self):
        child = self.shell('''
acquire_lock 1000
sh -c 'while [ ! -e "$SPIKE_RUN/continue" ]; do sleep 0.02; done' &
operation_id=1000
release_lock
: > "$SPIKE_RUN/ready"
wait
''', wait=False)
        self.await_file("ready")
        self.assert_busy()
        (self.root / "run/continue").touch()
        child.communicate(timeout=5)
        self.assertEqual(child.returncode, 0)
        self.assert_admitted()

    def test_child_claims_inherited_lease_after_parent_close(self):
        child = self.shell('''
acquire_lock 1000
sh -c '. "$1"; while [ ! -e "$SPIKE_RUN/parent-closed" ]; do sleep 0.02; done; claim_worker_lock 1000; : > "$SPIKE_RUN/claimed"; while [ ! -e "$SPIKE_RUN/continue" ]; do sleep 0.02; done; operation_id=1000; release_lock' fixture "$1" &
close_lifecycle_lock
: > "$SPIKE_RUN/parent-closed"
wait
''', wait=False)
        self.await_file("claimed")
        self.assert_busy()
        (self.root / "run/continue").touch()
        child.communicate(timeout=5)
        self.assertEqual(child.returncode, 0)
        self.assert_admitted()

    def test_failed_metadata_publication_releases_lease(self):
        code, _, err = self.shell('''
mkdir() { return 1; }
if acquire_lock 1000; then exit 99; fi
''')
        self.assertEqual(code, 0, err)
        self.assert_admitted()

    def test_worker_signal_exits_instead_of_resuming_without_lease(self):
        for name, expected in (("TERM", 143), ("INT", 130), ("HUP", 129)):
            with self.subTest(signal=name):
                code, _, err = self.shell('''
prepare_dirs
acquire_lock 1000
mkdir -p "$OPERATIONS_DIR/1000"
echo 99 > "$OPERATIONS_DIR/1000/started_at"
run_operation() {
    kill -SIGNAL "$$"
    echo continued > "$SPIKE_RUN/continued"
}
worker_main 1000 apply
'''.replace("SIGNAL", name))
                self.assertEqual(code, expected, err)
                self.assertFalse((self.root / "run/continued").exists())
                self.assert_admitted()

    def test_wrong_or_missing_descriptor_cannot_claim_leased_worker(self):
        child = self.shell('''
acquire_lock 1000
: > "$SPIKE_RUN/ready"
while [ ! -e "$SPIKE_RUN/continue" ]; do sleep 0.02; done
''', wait=False)
        self.await_file("ready")
        code, _, _ = self.shell("claim_worker_lock 1000")
        self.assertNotEqual(code, 0)
        code, _, _ = self.shell('exec 3> "$SPIKE_RUN/unrelated"; claim_worker_lock 1000')
        self.assertNotEqual(code, 0)
        (self.root / "run/continue").touch()
        child.communicate(timeout=5)

    def test_live_legacy_worker_blocks_upgrade_admission(self):
        lock = self.root / "run/lock"
        lock.mkdir()
        (lock / "operation_id").write_text("1000\n")
        (lock / "pid").write_text(f"{os.getpid()}\n")
        self.assert_busy()
        self.assertEqual((lock / "operation_id").read_text(), "1000\n")
        (lock / "pid").unlink()
        self.assert_admitted()

    def test_late_legacy_handoff_cannot_recreate_a_replaced_operation(self):
        lock = self.root / "run/lock"
        lock.mkdir()
        (lock / "operation_id").write_text("1000\n")
        child = self.shell('''
flock() {
    if [ "$*" = '-n 3' ] && [ ! -e "$SPIKE_RUN/ready" ]; then
        : > "$SPIKE_RUN/ready"
        while [ ! -e "$SPIKE_RUN/continue" ]; do sleep 0.02; done
    fi
    command flock "$@"
}
claim_worker_lock 1000
echo incorrectly-claimed
''', wait=False)
        self.await_file("ready")
        self.assert_admitted()
        (self.root / "run/continue").touch()
        out, _ = child.communicate(timeout=5)
        self.assertNotEqual(child.returncode, 0)
        self.assertNotIn("incorrectly-claimed", out)
        self.assertFalse(lock.exists())

    def test_symlink_is_rejected_without_modifying_target(self):
        other = self.root / "other"
        other.write_text("unchanged")
        (self.root / "run/lifecycle.lock").symlink_to(other)
        self.assert_busy()
        self.assertEqual(other.read_text(), "unchanged")

    def test_actual_submit_transfers_lease_to_worker(self):
        (self.root / "config").write_text("config spike 'main'\n option profile 'example.conf'\n")
        executable = self.root / "spike-apply"
        executable.write_text(SOURCE.read_text())
        executable.chmod(0o755)
        child = subprocess.Popen(
            [str(executable), "submit", "profile-write", "fixture.conf"],
            env=self.env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, start_new_session=True,
        )
        self.children.append(child)
        out, err = child.communicate(timeout=5)
        self.assertEqual(child.returncode, 0, err)
        receipt = json.loads(out)
        self.assertTrue(receipt["ok"])
        state_path = self.root / "run/operations" / receipt["operation_id"] / "state.json"
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            state = json.loads(state_path.read_text())
            if state["phase"] == "awaiting_input":
                break
            if state["result"] == "failed":
                self.fail(f"worker failed: {state}")
            time.sleep(0.02)
        self.assertEqual(state["phase"], "awaiting_input")
        worker = int((self.root / "run/lock/pid").read_text())
        self.assertNotEqual(worker, child.pid)
        self.assert_busy()
        os.killpg(child.pid, signal.SIGKILL)
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            code, _, _ = self.shell("lock_is_live")
            if code != 0:
                break
            time.sleep(0.02)
        self.assert_admitted()

    def test_missing_candidate_configuration_fails_explicitly_and_releases_lease(self):
        executable = self.root / "spike-apply"
        executable.write_text(SOURCE.read_text())
        executable.chmod(0o755)
        child = subprocess.Popen(
            [str(executable), "submit", "profile-delete", "fixture.conf"],
            env=self.env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, start_new_session=True,
        )
        self.children.append(child)
        out, err = child.communicate(timeout=5)
        self.assertEqual(child.returncode, 0, err)
        receipt = json.loads(out)
        self.assertTrue(receipt["ok"])
        directory = self.root / "run/operations" / receipt["operation_id"]
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            state = json.loads((directory / "state.json").read_text())
            if state["result"] == "failed" and not (self.root / "run/lock").exists():
                break
            time.sleep(0.02)
        self.assertEqual((state["phase"], state["result"]), ("failed", "failed"))
        self.assertIn("Preparing the candidate configuration failed", state["message"])
        self.assertEqual(state["action_taken"], "none")
        self.assertFalse((directory / "candidate-config").exists())
        self.assert_admitted()


if __name__ == "__main__":
    unittest.main()
