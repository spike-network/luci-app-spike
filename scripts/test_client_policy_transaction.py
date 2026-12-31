#!/usr/bin/env python3
"""Generated client rules participate in candidate classification and rollback."""

import hashlib
import http.client
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import socket
import signal
import threading
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
MODULE = ".client-policy.current.sgmodule"


class ClientPolicyTransactionTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="spike-client-policy-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.etc = self.root / "etc"
        self.etc.mkdir()
        self.active_module = self.etc / MODULE
        (self.root / "source.conf").write_text("[General]\n[Rule]\nFINAL,DIRECT\n")
        (self.root / "config").write_text("old-config\n")
        self.env = dict(os.environ, FIXTURE_ROOT=str(self.root),
                        SPIKE_ETC=str(self.etc), SPIKE_STATE=str(self.root / "state/control"),
                        SPIKE_STATE_ROOT=str(self.root / "state"),
                        SPIKE_CONFIG=str(self.root / "config"), SPIKE_RUN=str(self.root / "run"))
        self.env["SPIKE_APPLY"] = os.environ["SPIKE_APPLY_TEST_BIN"]
        self.env["PATH"] = f"{ROOT / 'scripts/fixtures'}:{self.env['PATH']}"
        source = (ROOT / "spike/files/spike.init").read_text()
        if os.environ.get("TEST_BASELINE") == "1":
            source = subprocess.check_output(
                ["git", "show", "HEAD:spike/files/spike.init"], cwd=ROOT, text=True)
        (self.root / "init.sh").write_text(source)
        self.render_script = '''
set -eu
extra_command() { :; }
. "$FIXTURE_ROOT/init.sh"
SPIKE_ETC="$FIXTURE_ROOT/etc"
PROFILE_DIR="$SPIKE_ETC/profiles"
CACHE_DIR="$FIXTURE_ROOT/cache"
STATE_DIR="$FIXTURE_ROOT/state"
CONTROL_DIR="$STATE_DIR/control"
RUNTIME_DIR="$FIXTURE_ROOT/runtime"
LOG_DIR="$FIXTURE_ROOT/log"
LOG_FILE="$LOG_DIR/test.log"
log() { :; }
config_get_bool() { eval "$1=1"; }
config_get() {
    case "$3" in
    source) eval "$1=\\\"\\$CLIENT_SOURCE\\\"" ;;
    policy) eval "$1=\\\"\\$CLIENT_POLICY\\\"" ;;
    *) return 1 ;;
    esac
}
config_foreach() {
    while IFS="$(printf '\\t')" read -r CLIENT_SOURCE CLIENT_POLICY; do
        "$1" client
    done < "$FIXTURE_ROOT/rows"
}
config_list_foreach() {
    if [ "${INVALID_OVERRIDE:-0}" = 1 ]; then append_general_override invalid; fi
}
prepare_run_profile "$2" mock-auth none "$1"
'''

    def render(self, name, rows, *, valid=True, source=None):
        destination = self.root / name / "candidate.conf"
        destination.parent.mkdir(exist_ok=True)
        (self.root / "rows").write_text("".join(f"{source}\t{policy}\n" for source, policy in rows))
        result = subprocess.run(["sh", "-c", self.render_script, "render", str(destination),
                                 str(source or self.root / "source.conf")],
                                env=dict(self.env, INVALID_OVERRIDE="0" if valid else "1"),
                                capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode == 0, valid, result.stderr)
        return destination

    def coordinator(self, *arguments, expected=0):
        result = subprocess.run([self.env["SPIKE_APPLY"], *map(str, arguments)],
                                env=self.env, capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode, expected, result.stderr)
        return result.stdout.strip()

    def activate(self, candidate, *, expected=0):
        self.coordinator("client-policy-activate", candidate, candidate.parent / MODULE,
                         expected=expected)

    def baseline(self):
        candidate = self.render("old", [("192.0.2.8/32", "DIRECT"), ("192.0.2.0/24", "REJECT")])
        self.activate(candidate)
        self.archive_current()
        return self.active_module.read_bytes(), (self.etc / "profiles/.spike-effective").read_bytes()

    def archive_current(self, *, expected_result="succeeded"):
        return self.run_apply(expected_result=expected_result)

    def run_apply(self, candidate=None, *, expected_result="succeeded"):
        bindir = self.root / "archive-helpers"
        bindir.mkdir(exist_ok=True)
        (self.etc / "profiles").mkdir(exist_ok=True)
        shutil.copyfile(self.root / "source.conf", self.etc / "profiles/example.conf")
        runtime = self.root / "fixture-runtime"
        runtime.mkdir(exist_ok=True)
        (runtime / "service-context.json").write_text(json.dumps({
            "version": 1, "generation": "mock-generation", "enabled": "1",
            "gateway_enabled": "0", "capture": "none", "tun_name": "mock-tun",
            "gateway_interface": "mock-lan",
        }))
        client = runtime / "control.sock.client.json"
        client.write_text(json.dumps({
            "format": "spike-local-control-client", "schema_version": 1,
            "socket": str(runtime / "control.sock"), "startup_generation": "mock-generation",
            "event_namespace": "mock-process", "bearer": "mock-secret",
        }))
        client.chmod(0o600)
        for name, script in {
            "uci": 'case "$3" in *.main.enabled) echo "$MOCK_ENABLED" ;; *) exit 1 ;; esac',
            "pidof": '[ "$MOCK_ENABLED" = 1 ] && echo 42424',
            "sync": "exit 0",
            "ctl": 'printf \'{"ok":true}\\n\'',
            "api": 'printf \'{"ok":true,"restart_required":[]}\\n\'',
            "init": '''
case "$1" in
    sync_subscriptions) : ;;
    render_candidate)
        cp "$MOCK_CANDIDATE" "$2" || exit 1
        root="${MOCK_CANDIDATE%/*}"
        for name in .client-policy.current.sgmodule .spike-client-policies .spike-client-policies-v1; do
            if [ -e "$root/$name" ]; then cp -R "$root/$name" "${2%/*}/" || exit 1; fi
        done ;;
    *) exit 1 ;;
esac
''',
        }.items():
            path = bindir / name
            path.write_text("#!/bin/sh\n" + script + "\n")
            path.chmod(0o700)
        environment = dict(
            self.env, PATH=f"{bindir}:{self.env['PATH']}", SPIKE_INIT=str(bindir / "init"),
            SPIKE_CTL=str(bindir / "ctl"), SPIKE_API=str(bindir / "api"), SPIKE_RUNTIME=str(runtime),
            MOCK_ENABLED="0" if candidate is None else "1", MOCK_CANDIDATE=str(candidate or ""),
        )
        result = subprocess.run([self.env["SPIKE_APPLY"], "submit", "apply"],
                                env=environment, capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        operation = json.loads(result.stdout)["operation_id"]
        deadline = time.monotonic() + 10
        while True:
            status = json.loads(self.coordinator("status", operation))
            if status["result"] != "running" and not (self.root / "run/lock").exists():
                self.assertEqual(status["result"], expected_result, status)
                return status
            self.assertLess(time.monotonic(), deadline, status)
            time.sleep(0.02)

    def restore_archive(self, *, expected=0):
        with tempfile.TemporaryDirectory(dir=self.root) as target:
            self.coordinator("snapshot-read", target)
            baseline = Path(target)
            self.coordinator("client-policy-activate", baseline / "active.effective.conf",
                             baseline / "active.client-policy.sgmodule", expected=expected)

    def enable_leases(self):
        binary = self.root / "spike-info"
        binary.write_text('#!/bin/sh\n[ "$1" = api-info ] || exit 2\n'
                          'printf \'{"ok":true,"features":{"client_policy_read_lease":1}}\\n\'\n')
        binary.chmod(0o755)
        bindir = self.root / "bin"
        bindir.mkdir(exist_ok=True)
        pidof = bindir / "pidof"
        pidof.write_text('#!/bin/sh\n[ -f "$FIXTURE_ROOT/pids" ] || exit 1\ncat "$FIXTURE_ROOT/pids"\n')
        pidof.chmod(0o755)
        self.env["SPIKE_BINARY"] = str(binary)
        self.env["SPIKE_PROC"] = str(self.root / "proc")
        self.env["PATH"] = f"{bindir}:{self.env['PATH']}"

    def test_leased_versions_reclaim_beyond_capacity_and_restore_archived_body(self):
        self.enable_leases()
        old_module, old_profile = self.baseline()
        cache = self.etc / "profiles/.spike-client-policies-v1"
        old_path = next(cache.glob("*.sgmodule"))
        for index in range(70):
            candidate = self.render(f"leased-{index}", [(f"192.0.2.{index + 1}/32", "REJECT")])
            self.activate(candidate)
            self.assertLessEqual(len(list(cache.glob("*.sgmodule"))), 2)
            self.assertEqual(list(cache.glob(".publish.*")), [])
        self.assertFalse(old_path.exists(), "retired baseline should have been collected")
        self.restore_archive()
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "profiles/.spike-effective").read_bytes(), old_profile)
        self.assertEqual(old_path.read_bytes(), old_module)

    def test_startup_render_failure_preserves_live_main_and_module(self):
        self.enable_leases()
        old_module, old_profile = self.baseline()
        (self.root / "rows").write_text("192.0.2.9/32\tREJECT\n")
        prefix = self.render_script.rsplit('prepare_run_profile ', 1)[0]
        script = prefix + '''
prepare_dirs
awk() { return 1; }
if command -v prepare_startup_profile >/dev/null; then
    prepare_startup_profile "$FIXTURE_ROOT/source.conf" mock-auth none
else
    prepare_run_profile "$FIXTURE_ROOT/source.conf" mock-auth none "$SPIKE_ETC/profiles/.spike-effective"
fi
'''
        result = subprocess.run(["sh", "-c", script], env=self.env, capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual((self.etc / "profiles/.spike-effective").read_bytes(), old_profile)
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertFalse((self.root / "runtime/startup-profile").exists())

    def test_startup_publishes_staged_module_and_main_then_cleans_stage(self):
        self.enable_leases()
        self.baseline()
        (self.root / "rows").write_text("192.0.2.9/32\tREJECT\n")
        script = self.render_script.rsplit('prepare_run_profile ', 1)[0] + '''
prepare_dirs
prepare_startup_profile "$FIXTURE_ROOT/source.conf" mock-auth none
'''
        result = subprocess.run(["sh", "-c", script], env=self.env, capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), str(self.etc / "profiles/.spike-effective"))
        self.assertIn(b"SRC-IP,192.0.2.9/32,REJECT", self.active_module.read_bytes())
        digest = hashlib.sha256(self.active_module.read_bytes()).hexdigest()
        self.assertIn(digest, (self.etc / "profiles/.spike-effective").read_text())
        self.assertEqual((self.etc / f"profiles/.spike-client-policies-v1/{digest}.sgmodule").read_bytes(), self.active_module.read_bytes())
        self.assertFalse((self.root / "runtime/startup-profile").exists())

    def test_missing_profile_during_render_preserves_live_configuration(self):
        self.enable_leases()
        old_module, old_profile = self.baseline()
        (self.root / "rows").write_text("192.0.2.9/32\tREJECT\n")
        (self.root / "source.conf").unlink()
        script = self.render_script.rsplit('prepare_run_profile ', 1)[0] + '''
prepare_dirs
prepare_startup_profile "$FIXTURE_ROOT/source.conf" mock-auth none
'''
        result = subprocess.run(["sh", "-c", script], env=self.env,
                                capture_output=True, text=True, timeout=20)
        self.assertNotEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.etc / "profiles/.spike-effective").read_bytes(), old_profile)
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertFalse((self.root / "runtime/startup-profile").exists())

    def test_reader_lease_defers_collection_until_reader_exits(self):
        self.enable_leases()
        self.baseline()
        cache = self.etc / "profiles/.spike-client-policies-v1"
        old_path = next(cache.glob("*.sgmodule"))
        with (cache / "readers.lock").open("rb") as reader:
            fcntl.flock(reader, fcntl.LOCK_SH)
            for index in range(3):
                candidate = self.render(f"pinned-{index}", [(f"192.0.2.{index + 1}/32", "REJECT")])
                self.activate(candidate)
                self.assertTrue(old_path.exists())
            self.assertEqual(len(list(cache.glob("*.sgmodule"))), 4)
        candidate = self.render("released", [("192.0.2.20/32", "REJECT")])
        self.activate(candidate)
        self.assertFalse(old_path.exists())
        self.assertEqual(len(list(cache.glob("*.sgmodule"))), 2)

    def startup(self, hooks="", **environment):
        script = self.render_script.rsplit('prepare_run_profile ', 1)[0] + '\nprepare_dirs\n' + hooks + '''
: > "$FIXTURE_ROOT/starting-$STARTUP_NAME"
prepare_startup_profile "$FIXTURE_ROOT/source.conf" mock-auth none
'''
        process = subprocess.Popen(["sh", "-c", script], env=dict(self.env, **environment),
                                   start_new_session=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

        def cleanup():
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGKILL)
            process.communicate(timeout=10)

        self.addCleanup(cleanup)
        return process

    def test_startup_sigkill_keeps_all_render_staging_in_one_owned_directory(self):
        self.enable_leases()
        old_module, old_profile = self.baseline()
        runtime = self.root / "runtime"
        hooks = '''
awk() {
    : > "$FIXTURE_ROOT/rendering-$STARTUP_NAME"
    while [ ! -f "$FIXTURE_ROOT/release" ]; do command sleep 0.01; done
    command awk "$@"
}
'''
        for index in range(3):
            (self.root / "rows").write_text(f"192.0.2.{index + 1}/32\tREJECT\n")
            process = self.startup(hooks, STARTUP_NAME=str(index))
            self.wait_for_file(self.root / f"rendering-{index}", process)
            os.killpg(process.pid, signal.SIGKILL)
            process.communicate(timeout=10)
            self.assertEqual(process.returncode, -signal.SIGKILL)
            self.assertEqual((self.etc / "profiles/.spike-effective").read_bytes(), old_profile)
            self.assertEqual(self.active_module.read_bytes(), old_module)
            self.assertEqual(list(runtime.glob("general-overrides.*")), [], "startup leaked an override file outside its owned stage")
            self.assertEqual(len(list(runtime.glob("startup-profile"))), 1)
            self.assertIn(f"192.0.2.{index + 1}/32", (runtime / "startup-profile" / MODULE).read_text())
        process = self.startup(STARTUP_NAME="retry")
        output = process.communicate(timeout=20)
        self.assertEqual(process.returncode, 0, output)
        self.assertFalse((runtime / "startup-profile").exists())
        self.assertEqual(list(runtime.glob("general-overrides.*")), [])
        self.assertIn(b"192.0.2.3/32", self.active_module.read_bytes())

    def test_concurrent_startup_cannot_clean_another_live_render(self):
        self.enable_leases()
        self.baseline()
        (self.root / "rows").write_text("192.0.2.1/32\tREJECT\n")
        hooks = '''
awk() {
    : > "$FIXTURE_ROOT/rendering-$STARTUP_NAME"
    while [ ! -f "$FIXTURE_ROOT/release" ]; do command sleep 0.01; done
    command awk "$@"
}
'''
        first = self.startup(hooks, STARTUP_NAME="first")
        self.wait_for_file(self.root / "rendering-first", first)
        stage_module = self.root / "runtime/startup-profile" / MODULE
        first_body = stage_module.read_bytes()
        (self.root / "rows").write_text("192.0.2.2/32\tREJECT\n")
        second = self.startup(hooks, STARTUP_NAME="second")
        try:
            self.wait_for_file(self.root / "starting-second", second)
            time.sleep(0.5)
            self.assertIsNone(second.poll())
            self.assertFalse((self.root / "rendering-second").exists())
            self.assertEqual(stage_module.read_bytes(), first_body)
        finally:
            (self.root / "release").touch()
            for process in (first, second):
                output = process.communicate(timeout=20)
                self.assertEqual(process.returncode, 0, output)
        self.assertIn(b"192.0.2.2/32", self.active_module.read_bytes())
        self.assertFalse(stage_module.parent.exists())

    def test_startup_rejects_unowned_or_symlinked_staging(self):
        self.enable_leases()
        old_module, old_profile = self.baseline()
        (self.root / "rows").write_text("192.0.2.9/32\tREJECT\n")
        stage = self.root / "runtime/startup-profile"
        stage.mkdir()
        sentinel = stage / "unowned"
        sentinel.write_text("preserve\n")
        process = self.startup(STARTUP_NAME="unowned")
        output = process.communicate(timeout=20)
        self.assertEqual(process.returncode, 1, output)
        self.assertEqual(sentinel.read_text(), "preserve\n")
        stage.rename(self.root / "outside")
        stage.symlink_to(self.root / "outside", target_is_directory=True)
        process = self.startup(STARTUP_NAME="symlink")
        output = process.communicate(timeout=20)
        self.assertEqual(process.returncode, 1, output)
        self.assertEqual((self.root / "outside/unowned").read_text(), "preserve\n")
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "profiles/.spike-effective").read_bytes(), old_profile)

    def test_old_running_binary_disables_leased_generation_and_collection(self):
        self.enable_leases()
        self.baseline()
        cache = self.etc / "profiles/.spike-client-policies-v1"
        candidates = [self.render(f"new-{i}", [(f"192.0.2.{i + 1}/32", "REJECT")]) for i in range(3)]
        old = self.root / "proc/123/exe"
        old.parent.mkdir(parents=True)
        old.write_text('#!/bin/sh\nexit 2\n')
        old.chmod(0o755)
        (self.root / "pids").write_text("123\n")
        fallback = self.render("old-daemon", [("192.0.2.30/32", "REJECT")])
        self.assertNotIn(".spike-client-policies-v1/", fallback.read_text())
        for candidate in candidates:
            self.activate(candidate)
        self.assertEqual(len(list(cache.glob("*.sgmodule"))), 4)
        (self.root / "pids").unlink()
        candidate = self.render("new-daemon", [("192.0.2.31/32", "REJECT")])
        self.activate(candidate)
        self.assertEqual(len(list(cache.glob("*.sgmodule"))), 2)


    def test_initialized_store_never_recreates_a_missing_lock(self):
        self.enable_leases()
        old_module, old_profile = self.baseline()
        candidate = self.render("candidate", [("192.0.2.1/32", "REJECT")])
        cache = self.etc / "profiles/.spike-client-policies-v1"
        for name in ("readers.lock", ".publisher.lock"):
            with self.subTest(lock=name):
                lock_path = cache / name
                with lock_path.open("r+b") as previous:
                    fcntl.flock(previous, fcntl.LOCK_SH)
                    lock_path.unlink()
                    self.activate(candidate, expected=1)
                    self.assertFalse(lock_path.exists(), "must not substitute a new lock inode")
                    self.assertEqual(self.active_module.read_bytes(), old_module)
                    self.assertEqual((self.etc / "profiles/.spike-effective").read_bytes(), old_profile)
                lock_path.touch()

    def start_activation(self, candidate, module=None):
        process = subprocess.Popen(
            [self.env["SPIKE_APPLY"], "client-policy-activate", str(candidate),
             str(module if module is not None else candidate.parent / MODULE)],
            env=self.env, start_new_session=True, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, text=True,
        )

        def cleanup():
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGKILL)
            process.communicate(timeout=10)

        self.addCleanup(cleanup)
        return process

    def test_cross_format_publications_wait_for_the_same_writer(self):
        self.enable_leases()
        old_module, old_profile = self.baseline()
        leased = self.render("leased", [("192.0.2.1/32", "REJECT")])
        self.env["SPIKE_BINARY"] = str(self.root / "missing-core")
        legacy = self.render("legacy", [("192.0.2.2/32", "DIRECT")])
        empty = self.render("empty", [])
        self.activate(legacy)
        self.activate(self.root / "old/candidate.conf")
        store = self.etc / "profiles/.spike-client-policies-v1/.publisher.lock"
        writer = self.etc / ".spike-publication/writer.lock"
        archive = self.root / "archived-pair"
        archive.mkdir()
        self.coordinator("snapshot-read", archive)

        for second in (legacy, leased, empty, archive / "active.effective.conf"):
            with self.subTest(second=second.parent.name):
                self.activate(self.root / "old/candidate.conf")
                # Park a Rust activation after it acquires the common writer
                # lock, by holding the next lock it needs in the leased store.
                with store.open("r+b") as held, writer.open("r+b") as probe:
                    fcntl.flock(held, fcntl.LOCK_EX)
                    first = self.start_activation(leased)
                    deadline = time.monotonic() + 5
                    while True:
                        try:
                            fcntl.flock(probe, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        except BlockingIOError:
                            break
                        fcntl.flock(probe, fcntl.LOCK_UN)
                        self.assertIsNone(first.poll())
                        self.assertLess(time.monotonic(), deadline)
                        time.sleep(0.01)
                    module = second.parent / (
                        "active.client-policy.sgmodule" if second.parent == archive else MODULE
                    )
                    later = self.start_activation(second, module)
                    try:
                        with self.assertRaises(subprocess.TimeoutExpired):
                            later.communicate(timeout=0.25)
                        self.assertEqual((self.etc / "profiles/.spike-effective").read_bytes(), old_profile)
                        self.assertEqual(self.active_module.read_bytes(), old_module)
                    finally:
                        fcntl.flock(held, fcntl.LOCK_UN)
                for process in (first, later):
                    output = process.communicate(timeout=15)
                    self.assertEqual(process.returncode, 0, output)
                self.assertEqual((self.etc / "profiles/.spike-effective").read_bytes(), second.read_bytes())
                if module.exists():
                    self.assertEqual(self.active_module.read_bytes(), module.read_bytes())
                else:
                    self.assertFalse(self.active_module.exists())

    def test_interrupted_publications_restore_the_archived_pair(self):
        self.enable_leases()
        old_module, old_profile = self.baseline()
        staged = self.etc / ".spike-publication"
        candidate = self.render("next", [("192.0.2.1/32", "REJECT")])
        empty = self.render("empty", [])
        module = candidate.parent / MODULE
        for boundary in ("module", "main", "empty"):
            with self.subTest(boundary=boundary):
                if boundary == "module":
                    (staged / ".pending-module").write_bytes(module.read_bytes())
                elif boundary == "main":
                    self.coordinator("client-policy-publish", module, self.etc / "profiles", "1")
                    self.active_module.write_bytes(module.read_bytes())
                    (staged / ".pending-main").write_bytes(candidate.read_bytes())
                else:
                    self.active_module.unlink()
                    (staged / ".pending-main").write_bytes(empty.read_bytes())
                self.assertEqual((self.etc / "profiles/.spike-effective").read_bytes(), old_profile)
                self.restore_archive()
                self.assertEqual(self.active_module.read_bytes(), old_module)
                self.assertEqual((self.etc / "profiles/.spike-effective").read_bytes(), old_profile)
                self.assertEqual(list(staged.glob(".pending-*")), [])
                self.assertLessEqual(len(list((self.etc / "profiles/.spike-client-policies-v1").glob("*.sgmodule"))), 2)

    def test_missing_common_lock_is_not_replaced_for_an_empty_candidate(self):
        self.enable_leases()
        old_module, old_profile = self.baseline()
        candidate = self.render("empty", [])
        lock = self.etc / ".spike-publication/writer.lock"
        with lock.open("r+b") as holder:
            fcntl.flock(holder, fcntl.LOCK_SH)
            lock.unlink()
            self.activate(candidate, expected=1)
            self.assertFalse(lock.exists(), "must not replace the common lock inode")
            self.assertEqual(self.active_module.read_bytes(), old_module)
            self.assertEqual((self.etc / "profiles/.spike-effective").read_bytes(), old_profile)

    def test_empty_candidate_does_not_create_a_client_policy_store(self):
        candidate = self.render("empty", [])
        self.activate(candidate)
        self.assertEqual((self.etc / "profiles/.spike-effective").read_bytes(), candidate.read_bytes())
        self.assertFalse((self.etc / "profiles/.spike-client-policies").exists())
        self.assertFalse((self.etc / "profiles/.spike-client-policies-v1").exists())
        self.assertFalse(self.active_module.exists())
        self.assertEqual(list((self.etc / ".spike-publication").glob(".pending-*")), [])

    def test_partial_initialization_retries_without_replacing_lock(self):
        candidate = self.render("empty", [])
        body = self.root / "body.sgmodule"
        body.write_text("[Rule]\nSRC-IP,192.0.2.8/32,DIRECT\n")
        for mode in ("main", "0", "1"):
            with self.subTest(mode=mode):
                if mode == "main":
                    arguments = ("client-policy-activate", candidate, candidate.parent / MODULE)
                    directory = self.etc / ".spike-publication"
                    lock_name = "writer.lock"
                else:
                    parent = self.root / f"store-{mode}"
                    arguments = ("client-policy-publish", body, parent, mode)
                    directory = parent / (".spike-client-policies-v1" if mode == "1" else ".spike-client-policies")
                    lock_name = ".publisher.lock"
                directory.mkdir(parents=True)
                pending = directory / ".pending-initialization"
                pending.mkdir()
                self.coordinator(*arguments, expected=1)
                self.assertFalse((directory / ".initialized").exists())
                inode = (directory / lock_name).stat().st_ino
                pending.rmdir()
                pending.write_text("partial")
                self.coordinator(*arguments)
                self.assertEqual((directory / lock_name).stat().st_ino, inode)
                self.assertEqual((directory / ".initialized").read_text(), "1\n" if mode == "main" else f"{mode}\n")
                self.assertEqual(list(directory.glob(".pending-*")), [])


    def test_unrecognized_leased_module_reference_is_not_activated(self):
        self.enable_leases()
        old_module, old_profile = self.baseline()
        candidate = self.render("bad-reference", [("192.0.2.1/32", "REJECT")])
        candidate.write_text(candidate.read_text() + 'Extra = .spike-client-policies-v1/extra.sgmodule\n')
        self.activate(candidate, expected=1)
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "profiles/.spike-effective").read_bytes(), old_profile)

    def test_legacy_store_reference_must_match_the_archived_module(self):
        old_module, old_profile = self.baseline()
        candidate = self.render("legacy-reference", [("192.0.2.1/32", "REJECT")])
        body = (candidate.parent / MODULE).read_bytes()
        digest = hashlib.sha256(body).hexdigest()
        reference = f".spike-client-policies/{digest}.sgmodule"
        self.assertIn(reference, candidate.read_text())
        candidate.write_text(candidate.read_text().replace(reference, ".spike-client-policies/" + "f" * 64 + ".sgmodule"))
        self.activate(candidate, expected=1)
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "profiles/.spike-effective").read_bytes(), old_profile)


    def test_operation_cleanup_removes_only_its_own_generated_store(self):
        self.enable_leases()
        self.baseline()
        candidate = self.render("next", [("192.0.2.1/32", "REJECT")])
        generated = candidate.parent / ".spike-client-policies-v1"
        self.assertTrue(generated.is_dir())
        status = self.run_apply(candidate)
        operation = self.root / "run/operations" / status["operation_id"]
        self.assertFalse((operation / generated.name).exists())
        self.assertFalse((operation / "candidate.conf").exists())
        self.assertTrue((operation / "state.json").is_file())
        self.assertTrue(generated.is_dir())
        self.assertTrue((self.etc / "profiles" / generated.name).is_dir())

    def wait_for_file(self, path, process):
        deadline = time.monotonic() + 5
        while not path.exists() and time.monotonic() < deadline:
            if process.poll() is not None:
                self.fail(f"publisher exited before barrier: {process.communicate()}")
            time.sleep(0.01)
        self.assertTrue(path.exists(), "publisher did not reach the barrier")

    def test_interrupted_publisher_staging_is_recovered(self):
        old_module, old_profile = self.baseline()
        cache = self.etc / "profiles/.spike-client-policies"
        (cache / ".publish.pending").write_bytes(b"mock-partial")
        self.coordinator("client-policy-publish", self.active_module, self.etc / "profiles")
        self.assertEqual(list(cache.glob(".publish.*")), [])
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "profiles/.spike-effective").read_bytes(), old_profile)

    def test_oversize_publication_does_not_change_completed_versions(self):
        old_module, old_profile = self.baseline()
        source = self.root / "oversize.sgmodule"
        source.write_bytes(b"x" * 1048577)
        self.coordinator("client-policy-publish", source, self.etc / "profiles", expected=1)
        cache = self.etc / "profiles/.spike-client-policies"
        self.assertEqual(len(list(cache.glob("*.sgmodule"))), 1)
        self.assertEqual(list(cache.glob(".publish.*")), [])
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "profiles/.spike-effective").read_bytes(), old_profile)

    def test_content_source_order_and_last_rule_changes_require_reload(self):
        self.baseline()
        cases = [
            [("192.0.2.8/32", "REJECT"), ("192.0.2.0/24", "REJECT")],
            [("192.0.2.9/32", "DIRECT"), ("192.0.2.0/24", "REJECT")],
            [("192.0.2.0/24", "REJECT"), ("192.0.2.8/32", "DIRECT")],
            [],
        ]
        for index, rows in enumerate(cases):
            with self.subTest(rows=rows):
                candidate = self.render(f"new-{index}", rows)
                result = self.run_apply(candidate)
                self.assertEqual(result["action_taken"], "reload")
                self.assertEqual((self.etc / "profiles/.spike-effective").read_bytes(), candidate.read_bytes())
                module = candidate.parent / MODULE
                if module.exists():
                    self.assertEqual(self.active_module.read_bytes(), module.read_bytes())
                else:
                    self.assertFalse(self.active_module.exists())
                self.coordinator("client-policy-activate", self.root / "old/candidate.conf",
                                 self.root / "old" / MODULE)

    def test_rejected_render_does_not_replace_active_module(self):
        old_module, old_profile = self.baseline()
        self.render("invalid", [("192.0.2.8/32", "REJECT")], valid=False)
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "profiles/.spike-effective").read_bytes(), old_profile)

    def test_identical_rules_do_not_force_a_reload(self):
        self.baseline()
        candidate = self.render("same", [("192.0.2.8/32", "DIRECT"), ("192.0.2.0/24", "REJECT")])
        self.assertEqual(self.run_apply(candidate)["action_taken"], "none")

    def test_mismatched_module_cannot_replace_the_committed_snapshot(self):
        self.baseline()
        snapshot = self.root / "state/control/active.snapshot"
        before = snapshot.read_bytes()
        self.active_module.write_text("[Rule]\nSRC-IP,192.0.2.8/32,REJECT\n")
        self.archive_current(expected_result="failed")
        self.assertEqual(snapshot.read_bytes(), before)

    def test_activation_rejects_mismatched_candidate_dependencies(self):
        old_module, old_profile = self.baseline()
        candidate = self.render("mismatch", [("192.0.2.8/32", "REJECT")])
        (candidate.parent / MODULE).write_text("[Rule]\nSRC-IP,192.0.2.8/32,DIRECT\n")
        self.activate(candidate, expected=1)
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "profiles/.spike-effective").read_bytes(), old_profile)

    def test_activation_failure_restores_module_and_main_file_from_one_snapshot(self):
        old_module, old_profile = self.baseline()
        candidate = self.render("next", [("192.0.2.8/32", "REJECT")])
        effective = self.etc / "profiles/.spike-effective"
        effective.unlink()
        effective.mkdir()
        self.activate(candidate, expected=1)
        effective.rmdir()
        self.restore_archive()
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "profiles/.spike-effective").read_bytes(), old_profile)

    def test_last_rule_removal_can_restore_the_previous_module(self):
        old_module, old_profile = self.baseline()
        candidate = self.render("empty", [])
        self.activate(candidate)
        self.assertFalse(self.active_module.exists())
        self.restore_archive()
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "profiles/.spike-effective").read_bytes(), old_profile)

    def test_failed_restore_cleans_its_configuration_staging(self):
        self.baseline()
        effective = self.etc / "profiles/.spike-effective"
        effective.unlink()
        effective.mkdir()
        self.restore_archive(expected=1)
        self.assertTrue(effective.is_dir())
        self.assertFalse((self.etc / ".spike-publication/.pending-main").exists())

    @unittest.skipUnless(os.environ.get("SPIKE_TEST_BIN"), "set SPIKE_TEST_BIN for the real Core gate")
    def test_actual_core_checks_published_local_dependencies(self):
        profiles = self.etc / "profiles"
        parts = profiles / "parts"
        parts.mkdir(parents=True)
        source = profiles / "active.conf"
        effective = profiles / ".spike-effective"

        def check(path):
            command = [os.environ["SPIKE_TEST_BIN"], "--cache-dir", self.root / "cache",
                       "--state-dir", self.root / "state", "--runtime-dir", self.root / "runtime",
                       "check", "-f", path, "--compat"]
            result = subprocess.run(command, cwd=self.root, env=dict(self.env, HOME=str(self.root)),
                                    text=True, capture_output=True, timeout=20)
            self.assertEqual(result.returncode, 0, result.stderr)
            report = json.loads(result.stdout)
            self.assertTrue(report["parsed"])
            return report

        def publish(text, stage):
            source.write_text(text)
            original = check(source)
            candidate = self.render(stage, [], source=source)
            self.activate(candidate)
            self.assertEqual(source.read_text(), text)
            self.assertEqual(effective.read_bytes(), candidate.read_bytes())
            return original, check(effective)

        (parts / "outer.conf").write_text("[Rule]\n#!include extra.conf\n")
        (parts / "extra.conf").write_text("[Rule]\nDOMAIN,inner.example.test,DIRECT\n")
        (profiles / "extra.conf").write_text("[Rule]\nDOMAIN-KEYWORD,shadow,REJECT\n")
        (profiles / "mock.sgmodule").write_text("#!name=mock\n[Rule]\nDOMAIN-SUFFIX,example.test,DIRECT\n")
        (self.etc / "mock.sgmodule").write_text("#!name=shadow\n[Rule]\nDOMAIN-KEYWORD,shadow,REJECT\n")
        for report in publish("[Module]\nmock = mock.sgmodule\n[Rule]\n"
                              "#!include parts/outer.conf\nFINAL,DIRECT\n", "ini"):
            self.assertEqual(set(report["rule_types"]), {"DOMAIN", "DOMAIN-SUFFIX", "FINAL"})
            self.assertEqual({item["subject"] for item in report["capabilities"]
                              if item["category"] == "directive" and item["name"] == "#!include (local)"},
                             {str(parts / "outer.conf"), str(parts / "extra.conf")})

        nodes = "proxies:\n  - {name: mock-user, type: http, server: 192.0.2.1, port: 8080}\n"
        (profiles / "nodes.yaml").write_text(nodes)
        (self.etc / "nodes.yaml").write_text(nodes.replace("mock-user", "shadow"))
        for report in publish("proxy-providers:\n  nodes: {type: file, path: nodes.yaml}\n"
                              "proxy-groups:\n  - {name: mock, type: select, use: [nodes]}\n"
                              "rules:\n  - MATCH,mock\n", "yaml"):
            self.assertEqual([item["subject"] for item in report["capabilities"]
                              if item["name"] == "policy-path" and item["status"] == "active"], ["nodes"])
        # check reports policy-path declarations without loading their contents.
        # Check the referenced file separately without starting a runtime.
        paths = re.findall(r"\bpolicy-path\s*=\s*([^,\s]+)", effective.read_text())
        self.assertEqual(paths, ["nodes.yaml"])
        provider = check(effective.parent / paths[0])
        self.assertEqual([item["subject"] for item in provider["capabilities"]
                          if item["category"] == "proxy-type"], ["mock-user"])

    @unittest.skipUnless(os.environ.get("SPIKE_TEST_BIN"), "set SPIKE_TEST_BIN for the real Core gate")
    def test_actual_core_reload_and_rejected_candidate_preserve_rule_results(self):
        self.enable_leases()
        self.env["SPIKE_BINARY"] = os.environ["SPIKE_TEST_BIN"]
        self.baseline()
        # Start from the pre-upgrade installed-module layout, then exercise
        # later content-addressed generations in the same live Core process.
        legacy = self.root / "core-state/modules/Spike-LAN-Client-Policies.sgmodule"
        legacy.parent.mkdir(parents=True)
        legacy.write_bytes(self.active_module.read_bytes())
        profile = self.etc / "profiles/.spike-effective"
        profile.write_text("\n".join(
            "Spike-LAN-Client-Policies = Spike-LAN-Client-Policies.sgmodule"
            if line.startswith("Spike-LAN-Client-Policies-") else line
            for line in profile.read_text().splitlines()
            if not line.startswith(("# spike-client-policy-sha256: ", "# spike-client-policy-store-version: "))
        ) + "\n")
        endpoint = self.root / "api.sock"
        log = (self.root / "core.log").open("w+")
        self.addCleanup(log.close)
        process = subprocess.Popen([
            os.environ["SPIKE_TEST_BIN"], "--cache-dir", str(self.root / "core-cache"),
            "--state-dir", str(self.root / "core-state"), "--runtime-dir", str(self.root / "core-run"),
            "run", "--file", str(self.etc / "profiles/.spike-effective"), "--listen", "127.0.0.1",
            "--mixed-port", "0", "--api-socket", str(endpoint), "--no-profile-watch",
        ], env={key: value for key, value in os.environ.items() if not key.startswith("SPIKE_")},
            stdout=log, stderr=log)

        def stop():
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
        self.addCleanup(stop)
        image = self.root / f"proc/{process.pid}/exe"
        image.parent.mkdir(parents=True)
        image.symlink_to(os.environ["SPIKE_TEST_BIN"])
        (self.root / "pids").write_text(f"{process.pid}\n")

        def api(path, body=None):
            connection = http.client.HTTPConnection("localhost", timeout=3)
            connection.sock = socket.socket(socket.AF_UNIX)
            connection.sock.settimeout(3)
            try:
                connection.sock.connect(str(endpoint))
                connection.request("GET" if body is None else "POST", path,
                                   body=None if body is None else json.dumps(body),
                                   headers={"Content-Type": "application/json"})
                response = connection.getresponse()
                return json.loads(response.read())
            finally:
                connection.close()

        deadline = time.monotonic() + 15
        while True:
            try:
                if api("/spike/ready").get("ok"):
                    break
            except OSError:
                pass
            if process.poll() is not None or time.monotonic() >= deadline:
                log.seek(0)
                self.fail(log.read())
            time.sleep(0.05)

        def policy(source="192.0.2.8"):
            result = api("/spike/rules/explain", {"host": "198.51.100.7", "port": 80,
                                           "protocol": "tcp", "source_ip": source})
            self.assertTrue(result["ok"], result)
            return result["rule_policy"]

        self.assertEqual(policy(), "DIRECT")
        self.assertEqual(api("/spike/api")["features"]["client_policy_read_lease"], 1)
        cases = [
            ([("192.0.2.8/32", "REJECT")], "REJECT", "DIRECT"),
            ([("192.0.2.9/32", "REJECT")], "DIRECT", "REJECT"),
            ([("192.0.2.0/24", "REJECT"), ("192.0.2.8/32", "DIRECT")], "REJECT", "REJECT"),
            ([], "DIRECT", "DIRECT"),
        ]
        for index, (rows, expected, other) in enumerate(cases):
            before = policy()
            candidate = self.render(f"core-{index}", rows)
            self.assertTrue(api("/spike/reload", {})["ok"])
            self.assertEqual(policy(), before)
            blocked = self.etc / ".spike-publication/.pending-main"
            blocked.mkdir()
            try:
                self.activate(candidate, expected=1)
            finally:
                blocked.rmdir()
            self.assertTrue(api("/spike/reload", {})["ok"])
            self.assertEqual(policy(), before, "the old main file observed a new module before publication")
            self.activate(candidate)
            self.assertTrue(api("/spike/reload", {})["ok"])
            self.assertEqual(policy(), expected)
            self.assertEqual(policy("192.0.2.9"), other)

        stable = self.render("stable-policy", [("192.0.2.8/32", "REJECT")])
        self.activate(stable)
        self.assertTrue(api("/spike/reload", {})["ok"])
        self.assertEqual(policy(), "REJECT")
        self.archive_current()
        invalid = self.render("bad-policy", [("192.0.2.8/32", "DIRECT")])
        module = invalid.parent / MODULE
        module.write_text(module.read_text() + "\n[Proxy]\nUnexpected = direct\n")
        previous_hash = next(line.split(": ", 1)[1] for line in invalid.read_text().splitlines()
                             if line.startswith("# spike-client-policy-sha256: "))
        new_hash = self.coordinator("client-policy-publish", module, invalid.parent, "1")
        invalid.write_text(invalid.read_text().replace(previous_hash, new_hash))
        self.activate(invalid)
        self.assertFalse(api("/spike/reload", {})["ok"])
        self.assertEqual(policy(), "REJECT")
        self.restore_archive()
        self.assertTrue(api("/spike/reload", {})["ok"])
        self.assertEqual(policy(), "REJECT")

    @unittest.skipUnless(os.environ.get("SPIKE_TEST_BIN"), "set SPIKE_TEST_BIN for the real CLI reader gate")
    def test_actual_cli_reader_defers_gc_until_remote_include_and_module_finish(self):
        self.enable_leases()
        self.env["SPIKE_BINARY"] = os.environ["SPIKE_TEST_BIN"]
        self.baseline()
        cache = self.etc / "profiles/.spike-client-policies-v1"
        old_path = next(cache.glob("*.sgmodule"))
        arrived, release = threading.Event(), threading.Event()
        listener = socket.socket()
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        listener.settimeout(10)
        errors = []

        def serve():
            try:
                connection, _ = listener.accept()
                with connection:
                    connection.settimeout(10)
                    self.assertTrue(connection.recv(8192))
                    arrived.set()
                    self.assertTrue(release.wait(15), "remote include was not released")
                    body = b"[Host]\nfixture.example.test = 203.0.113.1\n"
                    response = f"HTTP/1.1 200 OK\r\nContent-Length: {len(body)}\r\nConnection: close\r\n\r\n".encode()
                    connection.sendall(response + body)
            except Exception as error:
                errors.append(error)

        thread = threading.Thread(target=serve)
        thread.start()

        def stop_server():
            release.set()
            listener.close()
            thread.join(timeout=15)
            self.assertFalse(thread.is_alive())

        self.addCleanup(stop_server)
        preview = self.etc / "profiles/preview.conf"
        preview.write_text(f"[Host]\n#!include http://127.0.0.1:{listener.getsockname()[1]}/hosts.conf\n"
                           + (self.etc / "profiles/.spike-effective").read_text())
        reader = subprocess.Popen([
            os.environ["SPIKE_TEST_BIN"], "--cache-dir", str(self.root / "reader-cache"),
            "--state-dir", str(self.root / "reader-state"), "--runtime-dir", str(self.root / "reader-run"),
            "check", "--file", str(preview),
        ], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            env={key: value for key, value in os.environ.items() if not key.startswith("SPIKE_")})

        def stop_reader():
            if reader.poll() is None:
                reader.kill()
            reader.communicate(timeout=10)

        self.addCleanup(stop_reader)
        image = self.root / f"proc/{reader.pid}/exe"
        image.parent.mkdir(parents=True)
        image.symlink_to(os.environ["SPIKE_TEST_BIN"])
        (self.root / "pids").write_text(f"{reader.pid}\n")
        self.assertTrue(arrived.wait(10), f"CLI did not reach include barrier: {reader.poll()}")
        for index in range(3):
            candidate = self.render(f"cli-pinned-{index}", [(f"192.0.2.{index + 1}/32", "REJECT")])
            self.activate(candidate)
            self.assertTrue(old_path.exists(), "actual loader's old module was collected")
        self.assertEqual(len(list(cache.glob("*.sgmodule"))), 4)
        release.set()
        output = reader.communicate(timeout=10)
        self.assertEqual(reader.returncode, 0, output)
        thread.join(timeout=10)
        self.assertFalse(thread.is_alive())
        self.assertEqual(errors, [])
        (self.root / "pids").unlink()
        candidate = self.render("cli-finished", [("192.0.2.20/32", "REJECT")])
        self.activate(candidate)
        self.assertFalse(old_path.exists())
        self.assertEqual(len(list(cache.glob("*.sgmodule"))), 2)


if __name__ == "__main__":
    unittest.main()
