#!/usr/bin/env python3
"""Use native UCI to verify frozen application inputs and saved-state recovery."""

import os
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
UCI = os.environ.get("SPIKE_TEST_UCI") or shutil.which("uci")


@unittest.skipUnless(UCI, "set SPIKE_TEST_UCI for native candidate configuration tests")
class CandidateConfigTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="spike-candidate-config-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        for name in ("desired", "delta", "override", "etc", "run/operations/1000", "state/control"):
            (self.root / name).mkdir(parents=True)
        self.original = "config spike 'main'\n option capture 'tun'\n option enabled '1'\n"
        self.newer = "config spike 'main'\n option capture 'tproxy'\n option enabled '0'\n"
        (self.root / "desired/spike").write_text(self.original)
        (self.root / "newer").write_text(self.newer)
        (self.root / "baseline").write_text("config spike 'main'\n option capture 'none'\n")
        (self.root / "etc/effective.conf").write_text("[General]\n")
        source = (ROOT / "spike/files/spike-apply").read_text().split('case "${1:-}" in', 1)[0]
        (self.root / "functions.sh").write_text(source)
        self.env = dict(os.environ, TEST_ROOT=str(self.root), TEST_UCI=UCI,
                        SPIKE_CONFIG=str(self.root / "desired/spike"),
                        SPIKE_ETC=str(self.root / "etc"), SPIKE_RUN=str(self.root / "run"),
                        SPIKE_STATE=str(self.root / "state/control"),
                        SPIKE_STATE_ROOT=str(self.root / "state"))
        self.env["PATH"] = f"{ROOT / 'scripts/fixtures'}:{self.env['PATH']}"

    def run_shell(self, body):
        prefix = '''
set -eu
. "$TEST_ROOT/functions.sh"
uci() { "$TEST_UCI" -c "$TEST_ROOT/desired" -C "$TEST_ROOT/override" -t "$TEST_ROOT/delta" "$@"; }
operation_dir="$OPERATIONS_DIR/1000"
operation_id=1000
operation_action=apply
operation_started=99
profile_source_fingerprint() { echo current-source; }
'''
        result = subprocess.run(["sh", "-c", prefix + body], env=self.env,
                                capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout

    def test_frozen_reads_ignore_later_saved_options_and_pending_deltas(self):
        self.run_shell('''
uci -q set spike.main.capture=none
freeze_configuration_input
cp "$TEST_ROOT/newer" "$SPIKE_CONFIG"
[ "$(configuration_uci -q get spike.main.capture)" = tun ]
[ "$(configuration_uci -q get spike.main.enabled)" = 1 ]
[ "$(uci -q get spike.main.capture)" = none ]
''')
        self.assertEqual((self.root / "desired/spike").read_text(), self.newer)

    def test_frozen_reads_ignore_override_packages_and_preserve_caller_descriptor(self):
        (self.root / "override/spike").write_text(self.newer)
        self.run_shell('''
freeze_configuration_input
exec 3< "$TEST_ROOT/newer"
[ "$(configuration_uci -q get spike.main.capture)" = tun ]
IFS= read -r line <&3
[ "$line" = "config spike 'main'" ]
exec 3<&-
''')

    def test_invalid_frozen_file_does_not_fall_back_to_live_configuration(self):
        self.run_shell('''
freeze_configuration_input
printf "config spike 'unterminated\\n" > "$CONFIGURATION_INPUT"
if configuration_uci -q get spike.main.capture; then exit 99; fi
rm "$CONFIGURATION_INPUT"
if configuration_uci -q get spike.main.capture; then exit 99; fi
[ "$(uci -q get spike.main.capture)" = tun ]
''')

    def test_subscription_reader_uses_the_same_frozen_input(self):
        source = (ROOT / "spike/files/scripts/update-subscription.sh").read_text()
        helper = source.split("configuration_uci() {", 1)[1].split("\n}\n", 1)[0]
        (self.root / "subscription-reader.sh").write_text("configuration_uci() {" + helper + "\n}\n")
        self.run_shell('''
uci -q set spike.main.capture=none
freeze_configuration_input
SPIKE_CANDIDATE_UCI="$CONFIGURATION_INPUT"
. "$TEST_ROOT/subscription-reader.sh"
cp "$TEST_ROOT/newer" "$SPIKE_CONFIG"
[ "$(configuration_uci -q get spike.main.capture)" = tun ]
[ "$(uci -q get spike.main.capture)" = none ]
''')

    @unittest.skipUnless(os.environ.get("SPIKE_JSHN"), "native jshn is required for startup publication")
    def test_startup_uses_prepared_profile_and_uci_after_saved_sources_change(self):
        (self.root / "candidate.conf").write_text("[General]\nloglevel = info\n")
        (self.root / "core").write_text(
            '#!/bin/sh\n[ "$1" = api-info ] || exit 1\n'
            'echo \'{"features":{"local_client_config":1,"runtime_precondition":1}}\'\n')
        (self.root / "core").chmod(0o700)
        (self.root / "uuid").write_text("candidate-startup-test\n")
        self.env.update(TEST_INIT=str(ROOT / "spike/files/spike.init"),
                        SPIKE_TEST_ROOT=str(ROOT),
                        SPIKE_RUNTIME_CONTEXT=str(ROOT / "scripts/fixtures/runtime-context"),
                        SPIKE_UUID_FILE=str(self.root / "uuid"),
                        SPIKE_APPLY=str(ROOT / "spike/files/spike-apply"))
        self.run_shell('''
freeze_configuration_input
export SPIKE_CANDIDATE_UCI="$CONFIGURATION_INPUT"
export SPIKE_CANDIDATE_PROFILE="$TEST_ROOT/candidate.conf"
export SPIKE_STARTUP_CONFIG=candidate
cp "$TEST_ROOT/newer" "$SPIKE_CONFIG"
uci -q set spike.main.capture=none
extra_command() { :; }
. "$TEST_INIT"
PROG="$TEST_ROOT/core"
SPIKE_ETC="$TEST_ROOT/etc"
PROFILE_DIR="$SPIKE_ETC/profiles"
RUNTIME_DIR="$TEST_ROOT/run"
STOPPING_FILE="$RUNTIME_DIR/service-stopping"
STATE_DIR="$TEST_ROOT/state"
CONTROL_DIR="$STATE_DIR/control"
CACHE_DIR="$TEST_ROOT/cache"
LOG_DIR="$TEST_ROOT/log"
LOG_FILE="$LOG_DIR/spike.log"
config_load() {
    local data
    data="$("$TEST_UCI" -c "$TEST_ROOT/desired" -C "$TEST_ROOT/override" \\
        -P "$TEST_ROOT/delta" -S -n export "$1")" || return 1
    eval "$data"
}
package() { :; }
config() { :; }
option() { eval "loaded_$1=\\\"\\$2\\\""; }
config_get() { eval "$1=\\\"\\${loaded_$3-\\${4-}}\\\""; }
config_get_bool() { config_get "$@"; }
config_list_foreach() { :; }
prepare_startup_profile() { echo rerendered >> "$TEST_ROOT/trace"; return 1; }
run_check() { cmp "$1" "$SPIKE_CANDIDATE_PROFILE"; }
procd_open_instance() { printf 'instance %s\\n' "$*" >> "$TEST_ROOT/trace"; }
procd_close_instance() { :; }
procd_set_param() { printf '%s\\n' "$*" >> "$TEST_ROOT/trace"; }
procd_append_param() { printf '%s\\n' "$*" >> "$TEST_ROOT/trace"; }
sync_subscription_cron() { [ "$loaded_capture" = tun ]; }
log() { :; }
start_service
cmp "$SPIKE_CANDIDATE_PROFILE" "$SPIKE_ETC/effective.conf"
''')
        trace = (self.root / "trace").read_text()
        self.assertIn("command --tun\n", trace)
        self.assertNotIn("--tproxy-port", trace)
        self.assertNotIn("rerendered", trace)
        context = json.loads((self.root / "run/service-context.json").read_text())
        self.assertEqual(context["capture"], "tun")
        self.assertEqual(context["enabled"], "1")
        self.assertIn("command --api-client-generation " + context["generation"], trace)
        self.assertEqual((self.root / "desired/spike").read_text(), self.newer)

    def test_commit_archives_frozen_uci_and_source_identity(self):
        self.run_shell('''
freeze_configuration_input
CONFIGURATION_SOURCE_FINGERPRINT=frozen-source
cp "$TEST_ROOT/newer" "$SPIKE_CONFIG"
save_active_state startup-fixture
mkdir "$TEST_ROOT/readback"
read_active_state "$TEST_ROOT/readback"
cmp "$CONFIGURATION_INPUT" "$TEST_ROOT/readback/active.uci"
[ "$(cat "$TEST_ROOT/readback/active.source.fingerprint")" = frozen-source ]
''')
        self.assertEqual((self.root / "readback/active.uci").read_text(), self.original)
        self.assertEqual((self.root / "desired/spike").read_text(), self.newer)

    def test_preflight_flags_and_fingerprint_use_frozen_configuration(self):
        (self.root / "desired/spike").write_text(
            "config spike 'main'\n option capture 'tproxy'\n option gateway_enabled '1'\n"
            " option tproxy_port '7432'\n list gateway_interface 'br-fixture'\n"
            " list gateway_client_cidr '192.0.2.0/24'\n option compat_strict '1'\n")
        ctl = self.root / "ctl"
        ctl.write_text('#!/bin/sh\nprintf "%s\\n" "$*" >> "$TEST_ROOT/preflights"\n')
        ctl.chmod(0o700)
        self.env["SPIKE_CTL"] = str(ctl)
        self.run_shell('''
freeze_configuration_input
before="$(startup_fingerprint)"
cp "$TEST_ROOT/newer" "$SPIKE_CONFIG"
uci -q set spike.main.capture=none
check_candidate "$TEST_ROOT/candidate.conf"
capture_plan_candidate "$TEST_ROOT/candidate.conf"
is_running() { return 1; }
doctor_candidate "$TEST_ROOT/candidate.conf"
[ "$(startup_fingerprint)" = "$before" ]
''')
        commands = (self.root / "preflights").read_text().splitlines()
        self.assertIn("--compat-strict --compat-partial warn", commands[0])
        self.assertIn("tproxy-plan", commands[1])
        self.assertIn("--port 7432", commands[1])
        self.assertIn("--gateway-interface br-fixture", commands[1])
        self.assertIn("--gateway-client-cidr 192.0.2.0/24", commands[1])
        self.assertTrue(commands[2].endswith("--gateway"))

    def test_core_upgrade_checks_applied_profile_and_options_not_pending_sources(self):
        binary = self.root / "new-core"
        binary.write_text("#!/bin/sh\necho fixture-core\n")
        binary.chmod(0o700)
        self.env["SPIKE_BINARY"] = str(self.root / "core")
        self.run_shell('''
prepare_dirs
cp "$TEST_ROOT/new-core" "$SPIKE_BINARY"
operation_id=""
save_active_state startup-fixture
operation_id=1000
operation_action=core-install
load_active_state
cp "$SPIKE_ETC/effective.conf" "$TEST_ROOT/expected.conf"
cp "$TEST_ROOT/newer" "$SPIKE_CONFIG"
is_running() { return 0; }
render_candidate() { echo pending-profile > "$1"; }
core_check_candidate() {
    [ "$2" = "$EFFECTIVE_PROFILE" ] || { echo 'Core preflight used the pending Profile' >&2; return 1; }
    cmp "$2" "$TEST_ROOT/expected.conf" || return 1
    [ "$(configuration_uci -q get spike.main.capture)" = tun ]
}
core_capture_preflight() { core_check_candidate "$@"; }
core_doctor_preflight() { core_check_candidate "$@"; }
run_init_action() { echo "$1" >> "$TEST_ROOT/core-actions"; }
wait_stopped() { :; }
wait_ready() { :; }
sync() { :; }
core_activate_candidate "$TEST_ROOT/new-core"
''')
        self.assertEqual((self.root / "core-actions").read_text(), "stop\nstart\n")
        self.assertEqual((self.root / "desired/spike").read_text(), self.newer)

    def test_core_upgrade_rejects_applied_profile_drift_before_mutation(self):
        self.env["SPIKE_BINARY"] = str(self.root / "core")
        for mutation in ("different", "missing", "symlink"):
            with self.subTest(mutation=mutation):
                self.env["TEST_PROFILE_MUTATION"] = mutation
                self.run_shell('''
prepare_dirs
printf 'old-core\\n' > "$SPIKE_BINARY"
rm -f "$EFFECTIVE_PROFILE"
printf '[General]\\n' > "$EFFECTIVE_PROFILE"
operation_id=""
save_active_state startup-fixture
operation_id=1000
operation_action=core-install
rm -rf "$operation_dir/active-baseline"
load_active_state
case "$TEST_PROFILE_MUTATION" in
different) echo changed > "$EFFECTIVE_PROFILE" ;;
missing) rm "$EFFECTIVE_PROFILE" ;;
symlink) rm "$EFFECTIVE_PROFILE"; ln -s "$ACTIVE_EFFECTIVE" "$EFFECTIVE_PROFILE" ;;
esac
is_running() { return 0; }
core_check_candidate() { echo check >> "$TEST_ROOT/unexpected-actions"; }
run_init_action() { echo "$1" >> "$TEST_ROOT/unexpected-actions"; }
if core_activate_candidate "$TEST_ROOT/new-core"; then exit 99; fi
[ "$operation_finished" = 1 ]
[ ! -e "$CORE_RECOVERY" ]
[ "$(cat "$SPIKE_BINARY")" = old-core ]
''')
                self.assertFalse((self.root / "unexpected-actions").exists())
                state = json.loads((self.root / "run/operations/1000/state.json").read_text())
                self.assertEqual((state["result"], state["action_taken"]), ("failed", "none"))
                self.assertIn("does not match the applied snapshot", state["message"])

    def test_core_upgrade_requires_complete_snapshot_for_running_service(self):
        self.run_shell('''
prepare_dirs
operation_action=core-install
is_running() { return 0; }
render_candidate() { echo render >> "$TEST_ROOT/unexpected-actions"; }
run_init_action() { echo "$1" >> "$TEST_ROOT/unexpected-actions"; }
for partial in none uci profile; do
    rm -f "$ACTIVE_UCI" "$ACTIVE_EFFECTIVE"
    case "$partial" in
    uci) cp "$SPIKE_CONFIG" "$ACTIVE_UCI" ;;
    profile) cp "$EFFECTIVE_PROFILE" "$ACTIVE_EFFECTIVE" ;;
    esac
    operation_finished=0
    if core_activate_candidate "$TEST_ROOT/new-core"; then exit 99; fi
    [ "$operation_finished" = 1 ]
    [ ! -e "$CORE_RECOVERY" ]
done
''')
        self.assertFalse((self.root / "unexpected-actions").exists())
        state = json.loads((self.root / "run/operations/1000/state.json").read_text())
        self.assertIn("no complete applied snapshot", state["message"])
        self.assertEqual((state["result"], state["action_taken"]), ("failed", "none"))

    def test_first_core_install_preflights_one_candidate_without_starting_service(self):
        binary = self.root / "new-core"
        binary.write_text("#!/bin/sh\necho fixture-core\n")
        binary.chmod(0o700)
        self.env["SPIKE_BINARY"] = str(self.root / "core")
        self.run_shell('''
prepare_dirs
operation_action=core-install
is_running() { return 1; }
render_candidate() {
    [ "$(configuration_uci -q get spike.main.capture)" = tun ] || return 1
    cp "$EFFECTIVE_PROFILE" "$1" || return 1
    cp "$TEST_ROOT/newer" "$SPIKE_CONFIG"
}
core_check_candidate() {
    [ "$(configuration_uci -q get spike.main.capture)" = tun ] || return 1
    cmp "$2" "$EFFECTIVE_PROFILE"
}
core_capture_preflight() { core_check_candidate "$@"; }
core_doctor_preflight() { core_check_candidate "$@"; }
run_init_action() { echo "$1" >> "$TEST_ROOT/unexpected-actions"; }
sync() { :; }
core_activate_candidate "$TEST_ROOT/new-core"
cmp "$TEST_ROOT/new-core" "$SPIKE_BINARY"
''')
        self.assertFalse((self.root / "unexpected-actions").exists())
        self.assertEqual((self.root / "desired/spike").read_text(), self.newer)

    def test_rollback_schedules_use_baseline_while_newer_saved_options_remain(self):
        init = self.root / "init"
        init.write_text('''#!/bin/sh
set -eu
[ "$1" = sync_subscriptions ] || exit 1
[ -n "$SPIKE_CANDIDATE_UCI" ] || exit 1
descriptors=/proc/self/fd
[ -d "$descriptors" ] || descriptors=/dev/fd
"$TEST_UCI" -q get "$descriptors/3.main.capture" 3< "$SPIKE_CANDIDATE_UCI" > "$TEST_ROOT/scheduled-capture"
''')
        init.chmod(0o700)
        self.env["SPIKE_INIT"] = str(init)
        self.run_shell('''
save_active_state startup-fixture
load_active_state
freeze_configuration_input
cp "$TEST_ROOT/newer" "$SPIKE_CONFIG"
rollback
''')
        self.assertEqual((self.root / "scheduled-capture").read_text(), "tun\n")
        self.assertEqual((self.root / "desired/spike").read_text(), self.newer)

    def test_rollback_preserves_newer_saved_options(self):
        self.run_shell('''
freeze_configuration_input
cp "$TEST_ROOT/newer" "$SPIKE_CONFIG"
cp "$TEST_ROOT/baseline" "$TEST_ROOT/restore"
restore_saved_configuration "$TEST_ROOT/restore"
''')
        self.assertEqual((self.root / "desired/spike").read_text(), self.newer)

    def test_rollback_keeps_failed_candidate_settings_pending(self):
        self.run_shell('''
freeze_configuration_input
cp "$TEST_ROOT/baseline" "$TEST_ROOT/restore"
restore_saved_configuration "$TEST_ROOT/restore"
''')
        self.assertEqual((self.root / "desired/spike").read_text(), self.original)

    def test_new_rollback_never_compares_or_replaces_saved_options(self):
        self.run_shell('''
freeze_configuration_input
cp "$TEST_ROOT/baseline" "$TEST_ROOT/restore"
cmp() { echo 'unexpected comparison' >&2; return 99; }
mv() { echo 'unexpected replacement' >&2; return 99; }
restore_saved_configuration "$TEST_ROOT/restore"
''')
        self.assertEqual((self.root / "desired/spike").read_text(), self.original)
        self.assertTrue((self.root / "restore").exists())

    def test_failed_freeze_is_not_published_and_can_be_retried(self):
        self.run_shell('''
mkdir "$CONFIGURATION_RECOVERY"
echo 1000 > "$CONFIGURATION_RECOVERY/operation-id"
mv() { return 1; }
if freeze_configuration_input; then exit 99; fi
[ -z "$CONFIGURATION_INPUT" ]
[ ! -d "$operation_dir/candidate-config" ]
unset -f mv
freeze_configuration_input
cmp "$CONFIGURATION_INPUT" "$CONFIGURATION_RECOVERY/candidate.uci"
''')

    def test_freeze_rejects_symlink_and_fifo_journal_slots(self):
        for slot in (".candidate-uci-next", "candidate.uci"):
            for kind in ("symlink", "fifo"):
                with self.subTest(slot=slot, kind=kind):
                    journal = self.root / "state/control/configuration-recovery"
                    journal.mkdir(exist_ok=True)
                    (journal / "operation-id").write_text("1000\n")
                    target = journal / slot
                    if kind == "symlink":
                        target.symlink_to(self.root / "newer")
                    else:
                        os.mkfifo(target)
                    try:
                        self.run_shell('''
if freeze_configuration_input; then exit 99; fi
[ -z "$CONFIGURATION_INPUT" ]
''')
                        self.assertEqual((self.root / "newer").read_text(), self.newer)
                    finally:
                        target.unlink()

    def test_recovery_retains_frozen_input_after_operation_cleanup(self):
        self.run_shell('''
mkdir "$CONFIGURATION_RECOVERY"
echo 1000 > "$CONFIGURATION_RECOVERY/operation-id"
echo 2 > "$CONFIGURATION_RECOVERY/version"
freeze_configuration_input
cmp "$CONFIGURATION_INPUT" "$CONFIGURATION_RECOVERY/candidate.uci"
scrub_operation_artifacts
CONFIGURATION_INPUT=""
cp "$TEST_ROOT/newer" "$SPIKE_CONFIG"
cp "$TEST_ROOT/baseline" "$TEST_ROOT/restore"
restore_saved_configuration "$TEST_ROOT/restore"
''')
        self.assertEqual((self.root / "desired/spike").read_text(), self.newer)
        self.assertFalse((self.root / "run/operations/1000/candidate-config").exists())


if __name__ == "__main__":
    unittest.main()
