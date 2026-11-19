#!/usr/bin/env python3
"""Generated client rules participate in candidate classification and rollback."""

import hashlib
import http.client
import fcntl
import json
import os
from pathlib import Path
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
        self.env["SPIKE_APPLY"] = str(ROOT / "spike/files/spike-apply")
        self.env["PATH"] = f"{ROOT / 'scripts/fixtures'}:{self.env['PATH']}"
        source = (ROOT / "spike/files/spike.init").read_text()
        if os.environ.get("TEST_BASELINE") == "1":
            source = subprocess.check_output(
                ["git", "show", "HEAD:spike/files/spike.init"], cwd=ROOT, text=True)
        (self.root / "init.sh").write_text(source)
        source = (ROOT / "spike/files/spike-apply").read_text().split('case "${1:-}" in', 1)[0]
        (self.root / "apply.sh").write_text(source)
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
prepare_run_profile "$FIXTURE_ROOT/source.conf" mock-auth none "$1"
'''

    def render(self, name, rows, *, valid=True):
        destination = self.root / name / "candidate.conf"
        destination.parent.mkdir(exist_ok=True)
        (self.root / "rows").write_text("".join(f"{source}\t{policy}\n" for source, policy in rows))
        result = subprocess.run(["sh", "-c", self.render_script, "render", str(destination)],
                                env=dict(self.env, INVALID_OVERRIDE="0" if valid else "1"),
                                capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode == 0, valid, result.stderr)
        return destination

    def apply(self, command, *arguments, expected=0):
        script = '''set -eu
. "$FIXTURE_ROOT/apply.sh"
profile_source_fingerprint() { echo fixture; }
operation_dir="$SPIKE_RUN/operations/1000"
mkdir -p "$operation_dir"
''' + command
        result = subprocess.run(["sh", "-c", script, "apply", *map(str, arguments)],
                                env=self.env, capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode, expected, result.stderr)
        return result.stdout.strip()

    def baseline(self):
        candidate = self.render("old", [("192.0.2.8/32", "DIRECT"), ("192.0.2.0/24", "REJECT")])
        self.apply('activate_candidate "$1"; save_active_state startup-fixture', candidate)
        if not self.active_module.exists():
            self.active_module = self.root / "state/modules/Spike-LAN-Client-Policies.sgmodule"
        return self.active_module.read_bytes(), (self.etc / "effective.conf").read_bytes()

    def publisher(self, source, hooks="", *, command='publish_client_policy_version "$1" "$SPIKE_ETC"', **environment):
        script = '. "$FIXTURE_ROOT/apply.sh"\n' + hooks + '\n' + command + '\n'
        process = subprocess.Popen(["sh", "-c", script, "publisher", str(source)],
                                   env=dict(self.env, **environment), start_new_session=True,
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

        def cleanup():
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGKILL)
            process.communicate(timeout=10)

        self.addCleanup(cleanup)
        return process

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
        cache = self.etc / ".spike-client-policies-v1"
        old_path = next(cache.glob("*.sgmodule"))
        for index in range(70):
            candidate = self.render(f"leased-{index}", [(f"192.0.2.{index + 1}/32", "REJECT")])
            self.apply('activate_candidate "$1"', candidate)
            self.assertLessEqual(len(list(cache.glob("*.sgmodule"))), 2)
            self.assertEqual(list(cache.glob(".publish.*")), [])
        self.assertFalse(old_path.exists(), "retired baseline should have been collected")
        self.apply('load_active_state; restore_active_files')
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)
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
    prepare_run_profile "$FIXTURE_ROOT/source.conf" mock-auth none "$SPIKE_ETC/effective.conf"
fi
'''
        result = subprocess.run(["sh", "-c", script], env=self.env, capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)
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
        self.assertEqual(result.stdout.strip(), str(self.etc / "effective.conf"))
        self.assertIn(b"SRC-IP,192.0.2.9/32,REJECT", self.active_module.read_bytes())
        digest = hashlib.sha256(self.active_module.read_bytes()).hexdigest()
        self.assertIn(digest, (self.etc / "effective.conf").read_text())
        self.assertEqual((self.etc / f".spike-client-policies-v1/{digest}.sgmodule").read_bytes(), self.active_module.read_bytes())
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
        self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertFalse((self.root / "runtime/startup-profile").exists())

    def test_reader_lease_defers_collection_until_reader_exits(self):
        self.enable_leases()
        self.baseline()
        cache = self.etc / ".spike-client-policies-v1"
        old_path = next(cache.glob("*.sgmodule"))
        with (cache / "readers.lock").open("rb") as reader:
            fcntl.flock(reader, fcntl.LOCK_SH)
            for index in range(3):
                candidate = self.render(f"pinned-{index}", [(f"192.0.2.{index + 1}/32", "REJECT")])
                self.apply('activate_candidate "$1"', candidate)
                self.assertTrue(old_path.exists())
            self.assertEqual(len(list(cache.glob("*.sgmodule"))), 4)
        candidate = self.render("released", [("192.0.2.20/32", "REJECT")])
        self.apply('activate_candidate "$1"', candidate)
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
            self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)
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
        self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)

    def test_old_running_binary_disables_leased_generation_and_collection(self):
        self.enable_leases()
        self.baseline()
        cache = self.etc / ".spike-client-policies-v1"
        candidates = [self.render(f"new-{i}", [(f"192.0.2.{i + 1}/32", "REJECT")]) for i in range(3)]
        old = self.root / "proc/123/exe"
        old.parent.mkdir(parents=True)
        old.write_text('#!/bin/sh\nexit 2\n')
        old.chmod(0o755)
        (self.root / "pids").write_text("123\n")
        fallback = self.render("old-daemon", [("192.0.2.30/32", "REJECT")])
        self.assertNotIn(".spike-client-policies-v1/", fallback.read_text())
        for candidate in candidates:
            self.apply('activate_candidate "$1"', candidate)
        self.assertEqual(len(list(cache.glob("*.sgmodule"))), 4)
        (self.root / "pids").unlink()
        candidate = self.render("new-daemon", [("192.0.2.31/32", "REJECT")])
        self.apply('activate_candidate "$1"', candidate)
        self.assertEqual(len(list(cache.glob("*.sgmodule"))), 2)

    def test_main_publication_holds_the_writer_lock_until_reference_switch(self):
        self.enable_leases()
        self.baseline()
        first_candidate = self.render("first", [("192.0.2.1/32", "REJECT")])
        second_candidate = self.render("second", [("192.0.2.2/32", "REJECT")])
        hooks = '''
mv() {
    case "$2" in "$EFFECTIVE_PROFILE")
        : > "$FIXTURE_ROOT/$PUBLISHER_NAME.ready"
        while [ ! -f "$FIXTURE_ROOT/release" ]; do command sleep 0.01; done
        ;;
    esac
    command mv "$@"
}
'''
        first = self.publisher(first_candidate, hooks, command='activate_candidate "$1"', PUBLISHER_NAME="first")
        self.wait_for_file(self.root / "first.ready", first)
        second = self.publisher(second_candidate, hooks, command='activate_candidate "$1"', PUBLISHER_NAME="second")
        try:
            time.sleep(0.15)
            self.assertIsNone(second.poll())
            self.assertFalse((self.root / "second.ready").exists())
            cache = self.etc / ".spike-client-policies-v1"
            digest = hashlib.sha256((first_candidate.parent / MODULE).read_bytes()).hexdigest()
            self.assertTrue((cache / f"{digest}.sgmodule").exists())
        finally:
            (self.root / "release").touch()
        for process in (first, second):
            output = process.communicate(timeout=15)
            self.assertEqual(process.returncode, 0, output)
        self.assertEqual((self.etc / "effective.conf").read_bytes(), second_candidate.read_bytes())
        self.assertEqual(len(list(cache.glob("*.sgmodule"))), 2)

    def test_initialized_store_never_recreates_a_missing_lock(self):
        self.enable_leases()
        old_module, old_profile = self.baseline()
        candidate = self.render("candidate", [("192.0.2.1/32", "REJECT")])
        cache = self.etc / ".spike-client-policies-v1"
        for name in ("readers.lock", ".publisher.lock"):
            with self.subTest(lock=name):
                lock_path = cache / name
                with lock_path.open("r+b") as previous:
                    fcntl.flock(previous, fcntl.LOCK_SH)
                    lock_path.unlink()
                    self.apply('if activate_candidate "$1"; then exit 9; fi', candidate)
                    self.assertFalse(lock_path.exists(), "must not substitute a new lock inode")
                    self.assertEqual(self.active_module.read_bytes(), old_module)
                    self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)
                lock_path.touch()

    def test_cross_format_and_no_module_publications_are_serialized(self):
        self.enable_leases()
        self.baseline()
        leased = self.render("leased", [("192.0.2.1/32", "REJECT")])
        self.env["SPIKE_BINARY"] = str(self.root / "missing-core")
        legacy = self.render("legacy", [("192.0.2.2/32", "DIRECT")])
        empty = self.render("empty", [])
        hooks = '''
mv() {
    if [ "$2" = "$EFFECTIVE_PROFILE" ]; then
        : > "$FIXTURE_ROOT/$PUBLISHER_NAME.ready"
        while [ ! -f "$FIXTURE_ROOT/release" ]; do command sleep 0.01; done
    fi
    command mv "$@"
}
'''
        for index, (first_candidate, second_candidate) in enumerate(
                ((leased, legacy), (legacy, leased), (leased, empty), (empty, leased), (None, empty))):
            with self.subTest(first=first_candidate.parent.name if first_candidate else "restore", second=second_candidate.parent.name):
                (self.root / "release").unlink(missing_ok=True)
                command = ('activate_candidate "$1"' if first_candidate else
                           'operation_dir="$FIXTURE_ROOT/restore"; mkdir -p "$operation_dir"; load_active_state; restore_active_files')
                first = self.publisher(first_candidate or leased, hooks, command=command,
                                       PUBLISHER_NAME=f"first-{index}")
                self.wait_for_file(self.root / f"first-{index}.ready", first)
                second = self.publisher(second_candidate, hooks,
                                        command=': > "$FIXTURE_ROOT/$PUBLISHER_NAME.started"; activate_candidate "$1"',
                                        PUBLISHER_NAME=f"second-{index}")
                try:
                    self.wait_for_file(self.root / f"second-{index}.started", second)
                    deadline = time.monotonic() + 0.5
                    while time.monotonic() < deadline and not (self.root / f"second-{index}.ready").exists():
                        self.assertIsNone(second.poll(), "second publisher exited before admission")
                        time.sleep(0.01)
                    self.assertFalse((self.root / f"second-{index}.ready").exists(),
                                     "a different store format bypassed the main publication lock")
                finally:
                    (self.root / "release").touch()
                    for process in (first, second):
                        output = process.communicate(timeout=15)
                        self.assertEqual(process.returncode, 0, output)
                self.assertEqual((self.etc / "effective.conf").read_bytes(), second_candidate.read_bytes())
                if (second_candidate.parent / MODULE).exists():
                    self.assertEqual(self.active_module.read_bytes(), (second_candidate.parent / MODULE).read_bytes())
                else:
                    self.assertFalse(self.active_module.exists())

    def test_killed_last_rule_removal_uses_recoverable_fixed_staging(self):
        self.enable_leases()
        old_module, old_profile = self.baseline()
        candidate = self.render("empty", [])
        for index in range(3):
            process = self.publisher(candidate, '''
mv() {
    if [ "$2" = "$EFFECTIVE_PROFILE" ]; then
        : > "$FIXTURE_ROOT/empty-ready-$PUBLISHER_NAME"
        while [ ! -f "$FIXTURE_ROOT/release" ]; do command sleep 0.01; done
    fi
    command mv "$@"
}
''', command='activate_candidate "$1"', PUBLISHER_NAME=str(index))
            self.wait_for_file(self.root / f"empty-ready-{index}", process)
            os.killpg(process.pid, signal.SIGKILL)
            process.communicate(timeout=10)
            self.assertEqual(process.returncode, -signal.SIGKILL)
            self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)
            self.assertEqual(list(self.etc.glob(".effective.conf.*")), [], "last-rule removal leaked a PID-named main copy")
            pending = self.etc / ".spike-publication/.pending-main"
            self.assertEqual(pending.read_bytes(), candidate.read_bytes())
        self.apply('load_active_state; restore_active_files')
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)
        self.assertFalse(pending.exists())

    def test_missing_common_lock_is_not_replaced_for_an_empty_candidate(self):
        self.enable_leases()
        old_module, old_profile = self.baseline()
        candidate = self.render("empty", [])
        lock = self.etc / ".spike-publication/writer.lock"
        with lock.open("r+b") as holder:
            fcntl.flock(holder, fcntl.LOCK_SH)
            lock.unlink()
            self.apply('if activate_candidate "$1"; then exit 9; fi', candidate)
            self.assertFalse(lock.exists(), "must not replace the common lock inode")
            self.assertEqual(self.active_module.read_bytes(), old_module)
            self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)

    def test_empty_candidate_does_not_create_a_client_policy_store(self):
        candidate = self.render("empty", [])
        self.apply('activate_candidate "$1"', candidate)
        self.assertEqual((self.etc / "effective.conf").read_bytes(), candidate.read_bytes())
        self.assertFalse((self.etc / ".spike-client-policies").exists())
        self.assertFalse((self.etc / ".spike-client-policies-v1").exists())
        self.assertFalse(self.active_module.exists())
        self.assertEqual(list((self.etc / ".spike-publication").glob(".pending-*")), [])

    def test_short_initialization_write_can_retry_without_replacing_lock(self):
        candidate = self.render("empty", [])
        body = self.root / "body.sgmodule"
        body.write_text("[Rule]\nSRC-IP,192.0.2.8/32,DIRECT\n")
        for mode in ("main", "0", "1"):
            with self.subTest(mode=mode):
                if mode == "main":
                    command = 'activate_candidate "$1"'
                    source = candidate
                    directory = self.etc / ".spike-publication"
                    lock_name = "writer.lock"
                else:
                    parent = self.root / f"store-{mode}"
                    parent.mkdir()
                    command = f'publish_client_policy_version "$1" "{parent}" {mode}'
                    source = body
                    directory = parent / (".spike-client-policies-v1" if mode == "1" else ".spike-client-policies")
                    lock_name = ".publisher.lock"
                hook = r'''
printf() {
    if [ "$1" = '1\n' ] || { [ "$1" = '%s\n' ] && { [ "${2:-}" = 0 ] || [ "${2:-}" = 1 ]; }; }; then
        command printf partial
        return 1
    fi
    command printf "$@"
}
'''
                self.apply(hook + '\nif ' + command + '; then exit 9; fi', source)
                self.assertFalse((directory / ".initialized").exists(), "a short write must not commit initialization")
                inode = (directory / lock_name).stat().st_ino
                self.apply(command, source)
                self.assertEqual((directory / lock_name).stat().st_ino, inode)
                self.assertEqual((directory / ".initialized").read_text(), "1\n" if mode == "main" else f"{mode}\n")
                self.assertEqual(list(directory.glob(".pending-*")), [])
                self.assertEqual(list(directory.glob(".publish.*")), [])

    def test_killed_main_publication_recovers_fixed_staging_and_old_snapshot(self):
        self.enable_leases()
        old_module, old_profile = self.baseline()
        cache = self.etc / ".spike-client-policies-v1"
        for index in range(3):
            candidate = self.render(f"killed-main-{index}", [(f"192.0.2.{index + 1}/32", "REJECT")])
            process = self.publisher(candidate, '''
mv() {
    case "$2" in "$EFFECTIVE_PROFILE")
        : > "$FIXTURE_ROOT/main-ready-$PUBLISHER_NAME"
        while [ ! -f "$FIXTURE_ROOT/release" ]; do command sleep 0.01; done
        ;;
    esac
    command mv "$@"
}
''', command='activate_candidate "$1"', PUBLISHER_NAME=str(index))
            self.wait_for_file(self.root / f"main-ready-{index}", process)
            os.killpg(process.pid, signal.SIGKILL)
            process.communicate(timeout=10)
            self.assertEqual(process.returncode, -signal.SIGKILL)
            self.assertEqual((self.etc / ".spike-publication/.pending-main").read_bytes(), candidate.read_bytes())
            self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)
            self.assertLessEqual(len(list(cache.glob("*.sgmodule"))), 2)
            self.assertEqual(list(self.etc.glob(".effective.conf.*")), [])
        self.apply('load_active_state; restore_active_files')
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)
        self.assertFalse((self.etc / ".spike-publication/.pending-main").exists())
        self.assertEqual(list(cache.glob(".publish.*")), [])

    def test_unrecognized_leased_module_reference_is_not_activated(self):
        self.enable_leases()
        old_module, old_profile = self.baseline()
        candidate = self.render("bad-reference", [("192.0.2.1/32", "REJECT")])
        candidate.write_text(candidate.read_text() + 'Extra = .spike-client-policies-v1/extra.sgmodule\n')
        self.apply('if activate_candidate "$1"; then exit 9; fi', candidate)
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)

    def test_legacy_store_reference_must_match_the_archived_module(self):
        old_module, old_profile = self.baseline()
        candidate = self.render("legacy-reference", [("192.0.2.1/32", "REJECT")])
        body = (candidate.parent / MODULE).read_bytes()
        digest = hashlib.sha256(body).hexdigest()
        reference = f".spike-client-policies/{digest}.sgmodule"
        self.assertIn(reference, candidate.read_text())
        candidate.write_text(candidate.read_text().replace(reference, ".spike-client-policies/" + "f" * 64 + ".sgmodule"))
        self.apply('if activate_candidate "$1"; then exit 9; fi', candidate)
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)

    def test_killed_module_copy_has_one_recoverable_staging_slot(self):
        self.enable_leases()
        old_module, old_profile = self.baseline()
        cache = self.etc / ".spike-client-policies-v1"
        for index in range(3):
            candidate = self.render(f"killed-copy-{index}", [(f"192.0.2.{index + 1}/32", "REJECT")])
            process = self.publisher(candidate, '''
mv() {
    if [ "$2" = "$SPIKE_ETC/$CLIENT_POLICY_MODULE_NAME" ]; then
        : > "$FIXTURE_ROOT/copy-ready-$PUBLISHER_NAME"
        while [ ! -f "$FIXTURE_ROOT/release" ]; do command sleep 0.01; done
    fi
    command mv "$@"
}
''', command='activate_candidate "$1"', PUBLISHER_NAME=str(index))
            self.wait_for_file(self.root / f"copy-ready-{index}", process)
            os.killpg(process.pid, signal.SIGKILL)
            process.communicate(timeout=10)
            self.assertEqual(process.returncode, -signal.SIGKILL)
            self.assertEqual(self.active_module.read_bytes(), old_module)
            self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)
            leftovers = [path for path in self.etc.glob(".client-policy.*") if path != self.active_module]
            self.assertEqual(leftovers, [], "interrupted private copies must not accumulate by PID")
            self.assertEqual((self.etc / ".spike-publication/.pending-module").read_bytes(), (candidate.parent / MODULE).read_bytes())
            self.assertLessEqual(len(list(cache.glob("*.sgmodule"))), 2)
        self.apply('load_active_state; restore_active_files')
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)
        self.assertFalse((self.etc / ".spike-publication/.pending-module").exists())
        self.assertFalse((self.etc / ".spike-publication/.pending-main").exists())

    def test_operation_cleanup_removes_only_its_own_generated_store(self):
        self.enable_leases()
        old_module, old_profile = self.baseline()
        candidate = self.render("finished-operation", [("192.0.2.1/32", "REJECT")])
        (candidate.parent / "state.json").write_text('{"result":"succeeded"}\n')
        self.assertTrue((candidate.parent / ".spike-client-policies-v1").is_dir())
        self.apply('scrub_operation_artifacts "$1"', candidate.parent)
        self.assertFalse((candidate.parent / ".spike-client-policies-v1").exists())
        self.assertFalse(candidate.exists())
        self.assertTrue((candidate.parent / "state.json").is_file())
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)
        self.assertEqual(len(list((self.etc / ".spike-client-policies-v1").glob("*.sgmodule"))), 1)

    def wait_for_file(self, path, process):
        deadline = time.monotonic() + 5
        while not path.exists() and time.monotonic() < deadline:
            if process.poll() is not None:
                self.fail(f"publisher exited before barrier: {process.communicate()}")
            time.sleep(0.01)
        self.assertTrue(path.exists(), "publisher did not reach the barrier")

    def test_concurrent_publishers_cannot_exceed_version_capacity(self):
        self.baseline()
        cache = self.etc / ".spike-client-policies"
        for index in range(62):
            body = f"# retained version {index}\n[Rule]\n".encode()
            (cache / f"{hashlib.sha256(body).hexdigest()}.sgmodule").write_bytes(body)
        self.assertEqual(len(list(cache.glob("*.sgmodule"))), 63)
        first_source = self.root / "first.sgmodule"
        second_source = self.root / "second.sgmodule"
        first_source.write_text("# first\n[Rule]\n")
        second_source.write_text("# second\n[Rule]\n")
        hooks = '''
mv() {
    case "$2" in *.sgmodule)
        : > "$FIXTURE_ROOT/$PUBLISHER_NAME.ready"
        while [ ! -f "$FIXTURE_ROOT/release" ]; do command sleep 0.01; done
        ;;
    esac
    command mv "$@"
}
'''
        first = self.publisher(first_source, hooks, PUBLISHER_NAME="first")
        self.wait_for_file(self.root / "first.ready", first)
        second = self.publisher(second_source, hooks, PUBLISHER_NAME="second")
        try:
            time.sleep(0.15)
            self.assertIsNone(second.poll())
            self.assertFalse((self.root / "second.ready").exists(), "second publisher bypassed admission lock")
            self.assertEqual(len(list(cache.glob(".publish.*"))), 1)
        finally:
            (self.root / "release").touch()
        first_output = first.communicate(timeout=15)
        second_output = second.communicate(timeout=15)
        self.assertEqual(first.returncode, 0, first_output)
        self.assertNotEqual(second.returncode, 0, second_output)
        self.assertIn("capacity reached", second_output[1])
        self.assertEqual(len(list(cache.glob("*.sgmodule"))), 64)
        self.assertEqual(list(cache.glob(".publish.*")), [])

    def test_killed_publisher_staging_is_bounded_and_recovered(self):
        old_module, old_profile = self.baseline()
        cache = self.etc / ".spike-client-policies"
        source = self.root / "oversize.sgmodule"
        source.write_bytes(b"x" * (2 * 1048576))
        process = self.publisher(source, '''
head() {
    command head "$@" || return 1
    : > "$FIXTURE_ROOT/copied"
    while [ ! -f "$FIXTURE_ROOT/release" ]; do command sleep 0.01; done
}
''')
        self.wait_for_file(self.root / "copied", process)
        staged = list(cache.glob(".publish.*"))
        self.assertEqual(len(staged), 1)
        self.assertEqual(staged[0].stat().st_size, 1048577)
        os.killpg(process.pid, signal.SIGKILL)
        process.communicate(timeout=10)
        self.assertEqual(process.returncode, -signal.SIGKILL)
        self.assertTrue(staged[0].exists(), "SIGKILL fixture must bypass EXIT cleanup")
        self.apply('publish_client_policy_version "$SPIKE_ETC/$CLIENT_POLICY_MODULE_NAME" "$SPIKE_ETC" >/dev/null')
        self.assertEqual(list(cache.glob(".publish.*")), [])
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)

    def test_oversize_publication_does_not_change_completed_versions(self):
        old_module, old_profile = self.baseline()
        source = self.root / "oversize.sgmodule"
        source.write_bytes(b"x" * 1048577)
        self.apply('if publish_client_policy_version "$1" "$SPIKE_ETC"; then exit 9; fi', source)
        cache = self.etc / ".spike-client-policies"
        self.assertEqual(len(list(cache.glob("*.sgmodule"))), 1)
        self.assertEqual(list(cache.glob(".publish.*")), [])
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)

    def test_content_source_order_and_last_rule_changes_require_reload(self):
        old_module, old_profile = self.baseline()
        cases = [
            [("192.0.2.8/32", "REJECT"), ("192.0.2.0/24", "REJECT")],
            [("192.0.2.9/32", "DIRECT"), ("192.0.2.0/24", "REJECT")],
            [("192.0.2.0/24", "REJECT"), ("192.0.2.8/32", "DIRECT")],
            [],
        ]
        for index, rows in enumerate(cases):
            with self.subTest(rows=rows):
                candidate = self.render(f"new-{index}", rows)
                action = self.apply('ACTIVE_FINGERPRINT="$FIXTURE_ROOT/fingerprint"; '
                                    'echo startup-fixture > "$ACTIVE_FINGERPRINT"; '
                                    'was_running=1; choose_action apply "$1" 1 startup-fixture', candidate)
                self.assertEqual(action, "reload")
                self.assertEqual(self.active_module.read_bytes(), old_module)
                self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)

    def test_rejected_render_does_not_replace_active_module(self):
        old_module, old_profile = self.baseline()
        self.render("invalid", [("192.0.2.8/32", "REJECT")], valid=False)
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)

    def test_identical_rules_do_not_force_a_reload(self):
        self.baseline()
        candidate = self.render("same", [("192.0.2.8/32", "DIRECT"), ("192.0.2.0/24", "REJECT")])
        action = self.apply('load_active_state; was_running=1; '
                            'choose_action apply "$1" 1 startup-fixture', candidate)
        self.assertEqual(action, "none")

    def test_mismatched_module_cannot_replace_the_committed_snapshot(self):
        self.baseline()
        snapshot = self.root / "state/control/active.snapshot"
        before = snapshot.read_bytes()
        self.active_module.write_text("[Rule]\nSRC-IP,192.0.2.8/32,REJECT\n")
        self.apply('if save_active_state startup-fixture; then exit 9; fi')
        self.assertEqual(snapshot.read_bytes(), before)

    def test_activation_rejects_mismatched_candidate_dependencies(self):
        old_module, old_profile = self.baseline()
        candidate = self.render("mismatch", [("192.0.2.8/32", "REJECT")])
        (candidate.parent / MODULE).write_text("[Rule]\nSRC-IP,192.0.2.8/32,DIRECT\n")
        self.apply('if activate_candidate "$1"; then exit 9; fi', candidate)
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)

    def test_version_capacity_preserves_existing_content_and_reuse(self):
        old_module, old_profile = self.baseline()
        cache = self.etc / ".spike-client-policies"
        first = next(cache.glob("*.sgmodule"))
        before = first.stat().st_mtime_ns
        self.apply('''
i=1
while [ "$i" -lt 64 ]; do
    printf '# fixture version %s\\n[Rule]\\n' "$i" > "$FIXTURE_ROOT/version"
    publish_client_policy_version "$FIXTURE_ROOT/version" "$SPIKE_ETC" >/dev/null
    i=$((i + 1))
done
printf '# overflow\\n[Rule]\\n' > "$FIXTURE_ROOT/version"
if publish_client_policy_version "$FIXTURE_ROOT/version" "$SPIKE_ETC"; then exit 9; fi
publish_client_policy_version "$SPIKE_ETC/$CLIENT_POLICY_MODULE_NAME" "$SPIKE_ETC" >/dev/null
''')
        self.assertEqual(len(list(cache.glob("*.sgmodule"))), 64)
        self.assertEqual(list(cache.glob(".publish.*")), [])
        self.assertEqual(first.stat().st_mtime_ns, before)
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)

    def test_activation_failure_restores_module_and_main_file_from_one_snapshot(self):
        old_module, old_profile = self.baseline()
        candidate = self.render("next", [("192.0.2.8/32", "REJECT")])
        self.apply('''
load_active_state
mv() {
    case "$2" in "$EFFECTIVE_PROFILE") return 1 ;; esac
    command mv "$@"
}
if activate_candidate "$1"; then exit 9; fi
unset -f mv
restore_active_files
''', candidate)
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)

    def test_last_rule_removal_can_restore_the_previous_module(self):
        old_module, old_profile = self.baseline()
        candidate = self.render("empty", [])
        self.apply('load_active_state; activate_candidate "$1"; '
                   '[ ! -e "$SPIKE_ETC/$CLIENT_POLICY_MODULE_NAME" ]; restore_active_files', candidate)
        self.assertEqual(self.active_module.read_bytes(), old_module)
        self.assertEqual((self.etc / "effective.conf").read_bytes(), old_profile)

    def test_failed_restore_cleans_its_configuration_staging(self):
        self.baseline()
        self.apply('''
load_active_state
mv() {
    [ "$2" != "$SPIKE_CONFIG" ] || return 1
    command mv "$@"
}
if restore_active_files; then exit 9; fi
''')
        self.assertEqual(list(self.root.glob("config.restore.*")), [])
        self.assertFalse((self.etc / ".spike-publication/.pending-main").exists())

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
        profile = self.etc / "effective.conf"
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
            "run", "--file", str(self.etc / "effective.conf"), "--listen", "127.0.0.1",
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
            self.apply('''
mv() {
    case "$2" in "$EFFECTIVE_PROFILE") return 1 ;; esac
    command mv "$@"
}
if activate_candidate "$1"; then exit 9; fi
''', candidate)
            self.assertTrue(api("/spike/reload", {})["ok"])
            self.assertEqual(policy(), before, "the old main file observed a new module before publication")
            self.apply('activate_candidate "$1"', candidate)
            self.assertTrue(api("/spike/reload", {})["ok"])
            self.assertEqual(policy(), expected)
            self.assertEqual(policy("192.0.2.9"), other)

        stable = self.render("stable-policy", [("192.0.2.8/32", "REJECT")])
        self.apply('activate_candidate "$1"', stable)
        self.assertTrue(api("/spike/reload", {})["ok"])
        self.assertEqual(policy(), "REJECT")
        self.apply('save_active_state startup-fixture; load_active_state')
        invalid = self.render("bad-policy", [("192.0.2.8/32", "DIRECT")])
        module = invalid.parent / MODULE
        module.write_text(module.read_text() + "\n[Proxy]\nUnexpected = direct\n")
        previous_hash = next(line.split(": ", 1)[1] for line in invalid.read_text().splitlines()
                             if line.startswith("# spike-client-policy-sha256: "))
        new_hash = self.apply('version="$(client_policy_profile_version "$3")"; '
                              'publish_client_policy_version "$1" "$2" "$version"', module, invalid.parent, invalid)
        invalid.write_text(invalid.read_text().replace(previous_hash, new_hash))
        self.apply('activate_candidate "$1"', invalid)
        self.assertFalse(api("/spike/reload", {})["ok"])
        self.assertEqual(policy(), "REJECT")
        self.apply('ACTIVE_UCI="$operation_dir/active-baseline/active.uci"; '
                   'ACTIVE_EFFECTIVE="$operation_dir/active-baseline/active.effective.conf"; restore_active_files')
        self.assertTrue(api("/spike/reload", {})["ok"])
        self.assertEqual(policy(), "REJECT")

    @unittest.skipUnless(os.environ.get("SPIKE_TEST_BIN"), "set SPIKE_TEST_BIN for the real CLI reader gate")
    def test_actual_cli_reader_defers_gc_until_remote_include_and_module_finish(self):
        self.enable_leases()
        self.env["SPIKE_BINARY"] = os.environ["SPIKE_TEST_BIN"]
        self.baseline()
        cache = self.etc / ".spike-client-policies-v1"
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
        preview = self.etc / "preview.conf"
        preview.write_text(f"[Host]\n#!include http://127.0.0.1:{listener.getsockname()[1]}/hosts.conf\n"
                           + (self.etc / "effective.conf").read_text())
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
            self.apply('activate_candidate "$1"', candidate)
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
        self.apply('activate_candidate "$1"', candidate)
        self.assertFalse(old_path.exists())
        self.assertEqual(len(list(cache.glob("*.sgmodule"))), 2)


if __name__ == "__main__":
    unittest.main()
