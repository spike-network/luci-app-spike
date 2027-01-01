#!/usr/bin/env python3
"""Use native UCI to verify frozen application inputs and saved-state recovery."""

import os
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import unittest


ROOT = Path(__file__).resolve().parents[1]
UCI = os.environ.get("SPIKE_TEST_UCI") or shutil.which("uci")


@unittest.skipUnless(UCI, "set SPIKE_TEST_UCI for native candidate configuration tests")
class CandidateConfigTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="spike-candidate-config-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        for name in ("desired", "delta", "override", "etc/profiles", "state/control"):
            (self.root / name).mkdir(parents=True)
        self.original = "config spike 'main'\n option capture 'tun'\n option enabled '1'\n"
        self.newer = "config spike 'main'\n option capture 'tproxy'\n option enabled '0'\n"
        (self.root / "desired/spike").write_text(self.original)
        (self.root / "newer").write_text(self.newer)
        (self.root / "etc/profiles/.spike-effective").write_text("[General]\n")
        self.env = dict(os.environ, TEST_ROOT=str(self.root), TEST_UCI=UCI,
                        SPIKE_CONFIG=str(self.root / "desired/spike"),
                        SPIKE_ETC=str(self.root / "etc"), SPIKE_RUN=str(self.root / "run"),
                        SPIKE_STATE=str(self.root / "state/control"),
                        SPIKE_STATE_ROOT=str(self.root / "state"))
        self.env["PATH"] = f"{ROOT / 'scripts/fixtures'}:{self.env['PATH']}"

    def worker(self, *arguments):
        result = subprocess.run([os.environ["SPIKE_APPLY_TEST_BIN"], *arguments],
                                env=self.env, capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result.stdout

    def run_worker(self, *arguments):
        operation = json.loads(self.worker("submit", *arguments))["operation_id"]
        deadline = time.monotonic() + 10
        while True:
            status = json.loads(self.worker("status", operation))
            if status["result"] != "running" and not (self.root / "run/lock").exists():
                return status
            self.assertLess(time.monotonic(), deadline, status)
            time.sleep(0.02)

    def native_apply_tools(self, render_hook="", sync_hook="", start_hook=""):
        bindir = self.root / "bin"
        bindir.mkdir()
        (self.root / "etc/profiles/example.conf").write_text("[Rule]\nFINAL,DIRECT\n")
        runtime = self.root / "runtime"
        runtime.mkdir()
        (runtime / "service-context.lock").touch()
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
        for name, body in {
            "uci": 'exec "$TEST_UCI" -c "$TEST_ROOT/desired" -C "$TEST_ROOT/override" -t "$TEST_ROOT/delta" "$@"',
            "pidof": 'test -f "$TEST_ROOT/running" && echo 42424',
            "ubus": """printf '%s\\n' '{"spike":{"instances":{"spike":{"running":false,"exit_code":1}}}}'""",
            "ctl": """printf '%s\\n' "$*" >> "$TEST_ROOT/preflights"
printf '%s\\n' '{"ok":true}'""",
            "api": """printf '%s\\n' '{"ok":true,"status":"ready"}'""",
            "init": """
case "$1" in
render_candidate)
    """ + render_hook + """
    cp "$SPIKE_ETC/profiles/example.conf" "$2" ;;
sync_subscriptions) :
    """ + sync_hook + """ ;;
start) touch "$TEST_ROOT/running"
    """ + start_hook + """ ;;
*) exit 1 ;;
esac
""",
        }.items():
            script = bindir / name
            script.write_text("#!/bin/sh\nset -eu\n" + body + "\n")
            script.chmod(0o700)
        self.env.update(PATH=f"{bindir}:{self.env['PATH']}", SPIKE_RUNTIME=str(runtime),
                        SPIKE_INIT=str(bindir / "init"), SPIKE_CTL=str(bindir / "ctl"),
                        SPIKE_API=str(bindir / "api"), SPIKE_PROC=str(self.root / "proc"),
                        SPIKE_BINARY=str(self.root / "mock-engine"))

    @unittest.skipUnless(shutil.which("ucode"), "requires ucode")
    def test_rpc_preflight_freezes_session_options_without_committing(self):
        self.native_apply_tools("""
cp "$SPIKE_CANDIDATE_UCI" "$TEST_ROOT/frozen"
test "$(uci -q get spike.main.capture)" = tun
""")
        rpc = (ROOT / "luci-app-spike/root/usr/share/rpcd/ucode/luci.spike").read_text()
        helpers = rpc[rpc.index("function nonempty("):rpc.index("function parse_json_output(")]
        functions = rpc[rpc.index("function preflight_package("):rpc.index("function configuration_diff_snapshot(")]
        program = """
import { popen, writefile, unlink } from 'fs';
const SPIKE_APPLY = getenv('SPIKE_APPLY_TEST_BIN');
function parse_json_output(stdout, code) { return json(stdout); }
""" + helpers + functions + """
print(sprintf('%J', gateway_preflight({
    later: { '.index': 2, '.type': 'client_policy', policy: "mock-group" },
    main: { '.index': 0, '.type': 'spike', capture: 'tproxy', tproxy_port: '7432',
            gateway_enabled: '1', gateway_interface: 'mock-lan',
            gateway_client_cidr: ['192.0.2.0/25', '192.0.2.128/25'] },
    first: { '.index': 1, '.type': 'client_policy', policy: "mock-user's group" },
    other: { '.index': 3, '.type': 'subscription', name: 'mock-unused' }
})));
"""
        output = subprocess.run(["ucode", "-e", program], env=self.env, check=True,
                                text=True, capture_output=True, timeout=15)
        self.assertTrue(json.loads(output.stdout)["ok"], output.stdout)
        self.assertEqual((self.root / "desired/spike").read_text(), self.original)
        frozen = (self.root / "frozen").read_text()
        self.assertNotIn("mock-unused", frozen)
        self.assertLess(frozen.index("mock-user"), frozen.index("mock-group"))
        reloaded = subprocess.check_output([UCI, "-q", "get", str(self.root / "frozen") +
                                            ".@client_policy[0].policy"], text=True)
        self.assertEqual(reloaded.strip(), "mock-user's group")
        trace = (self.root / "preflights").read_text()
        self.assertIn("tproxy-plan", trace)
        self.assertIn("--port 7432", trace)
        for cidr in ("192.0.2.0/25", "192.0.2.128/25"):
            self.assertIn("--gateway-client-cidr " + cidr, trace)

    def test_worker_uses_frozen_native_uci_for_preflight_and_snapshot(self):
        original = (
            "config spike 'main'\n option enabled '1'\n option capture 'tproxy'\n"
            " option profile 'example.conf'\n"
            " option gateway_enabled '1'\n option tproxy_port '7432'\n"
            " list gateway_interface 'mock-lan'\n list gateway_client_cidr '192.0.2.0/24'\n"
            " option compat_strict '1'\n"
        )
        (self.root / "desired/spike").write_text(original)
        self.native_apply_tools('''
uci -q set spike.main.capture=none
cp "$TEST_ROOT/newer" "$SPIKE_CONFIG"
''')
        (self.root / "etc/profiles/mock-other.conf").write_text("[Rule]\nFINAL,REJECT\n")
        expected_fingerprint = self.worker("source-fingerprint").strip()
        (self.root / "override/spike").write_text(
            self.newer + " option profile 'mock-other.conf'\n"
        )
        status = self.run_worker("apply")
        self.assertEqual(status["result"], "succeeded", status)
        self.assertEqual(status["action_taken"], "start")
        commands = (self.root / "preflights").read_text().splitlines()
        self.assertIn("--compat-strict --compat-partial warn", commands[0])
        self.assertIn("tproxy-plan", commands[1])
        self.assertIn("--port 7432 --mode managed --dns-redirect-port 5353", commands[1])
        self.assertIn("--gateway-interface mock-lan", commands[1])
        self.assertIn("--gateway-client-cidr 192.0.2.0/24", commands[1])
        self.assertTrue(commands[2].endswith("--gateway"))
        readback = self.root / "readback"
        readback.mkdir()
        self.worker("snapshot-read", str(readback))
        self.assertEqual((readback / "active.uci").read_text(), original)
        self.assertNotEqual(self.worker("source-fingerprint").strip(), expected_fingerprint)
        self.assertEqual(
            (readback / "active.source.fingerprint").read_text().strip(), expected_fingerprint
        )
        self.assertEqual((self.root / "desired/spike").read_text(), self.newer)

    def test_invalid_frozen_file_does_not_fall_back_to_live_configuration(self):
        self.native_apply_tools('''
descriptors=/proc/self/fd
[ -d "$descriptors" ] || descriptors=/dev/fd
cp "$SPIKE_CANDIDATE_UCI" "$TEST_ROOT/valid-frozen"
printf "config spike 'unterminated\\n" > "$SPIKE_CANDIDATE_UCI"
if uci -q get "$descriptors/3.main.capture" 3< "$SPIKE_CANDIDATE_UCI"; then exit 99; fi
[ "$(uci -q get spike.main.capture)" = tun ]
mv "$TEST_ROOT/valid-frozen" "$SPIKE_CANDIDATE_UCI"
''')
        result = self.run_worker("apply")
        self.assertEqual(result["result"], "succeeded", result)

    def test_subscription_target_collisions_include_anonymous_disabled_rows(self):
        (self.root / "desired/spike").write_text(
            self.original + "config subscription 'mock_subscription'\n option name 'mock A'\n"
            "config subscription\n option enabled '0'\n option name 'mock_A'\n"
        )
        self.native_apply_tools()
        for action in ("subscription", "subscription-rollback"):
            status = self.run_worker(action, "mock_subscription")
            self.assertEqual(status["result"], "failed")
            self.assertIn("same Profile file", status["message"])

    def test_subscription_reader_uses_the_same_frozen_input(self):
        (self.root / "desired/spike").write_text(
            self.original + "config subscription 'mock_subscription'\n option enabled '0'\n"
        )
        self.native_apply_tools()
        source = (ROOT / "spike/files/scripts/update-subscription.sh").read_text()
        helper = source.split("configuration_uci() {", 1)[1].split("\n}\n", 1)[0]
        directory = self.root / "etc/scripts"
        directory.mkdir()
        updater = directory / "update-subscription.sh"
        updater.write_text(
            "#!/bin/sh\nset -eu\nconfiguration_uci() {" + helper + "\n}\n" + '''
test "$1" = mock_subscription
uci -q set spike.main.capture=none
cp "$TEST_ROOT/newer" "$SPIKE_CONFIG"
[ "$(configuration_uci -q get spike.main.capture)" = tun ]
[ "$(uci -q get spike.main.capture)" = none ]
mkdir "$SPIKE_SUBSCRIPTION_STAGE/state"
printf 'disabled\\n' > "$SPIKE_SUBSCRIPTION_STAGE/state/last_result"
'''
        )
        updater.chmod(0o700)
        status = self.run_worker("subscription", "mock_subscription")
        self.assertEqual(status["result"], "succeeded", status)
        self.assertEqual(status["message"], "The subscription is disabled")
        self.assertEqual((self.root / "desired/spike").read_text(), self.newer)

    @unittest.skipUnless(os.environ.get("SPIKE_JSHN"), "native jshn is required for startup publication")
    def test_startup_uses_prepared_profile_and_uci_after_saved_sources_change(self):
        (self.root / "core").write_text(
            '#!/bin/sh\n[ "$1" = api-info ] || exit 1\n'
            'echo \'{"features":{"local_client_config":1,"runtime_precondition":1}}\'\n')
        (self.root / "core").chmod(0o700)
        (self.root / "uuid").write_text("candidate-startup-test\n")
        self.env.update(TEST_INIT=str(ROOT / "spike/files/spike.init"),
                        SPIKE_TEST_ROOT=str(ROOT),
                        SPIKE_RUNTIME_CONTEXT=str(ROOT / "scripts/fixtures/runtime-context"),
                        SPIKE_UUID_FILE=str(self.root / "uuid"),
                        SPIKE_APPLY=os.environ["SPIKE_APPLY_TEST_BIN"])
        self.native_apply_tools(
            render_hook='uci -q set spike.main.capture=none\ncp "$TEST_ROOT/newer" "$SPIKE_CONFIG"',
            start_hook='''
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
cmp "$SPIKE_CANDIDATE_PROFILE" "$SPIKE_ETC/profiles/.spike-effective"
''',
        )
        outcome = self.run_worker("apply")
        log = self.root / "run/operations" / outcome["operation_id"] / "detail.log"
        self.assertEqual(outcome["result"], "succeeded", (outcome, log.read_text()))
        trace = (self.root / "trace").read_text()
        self.assertIn("command --tun\n", trace)
        self.assertNotIn("--tproxy-port", trace)
        self.assertNotIn("rerendered", trace)
        context = json.loads((self.root / "run/service-context.json").read_text())
        self.assertEqual(context["capture"], "tun")
        self.assertEqual(context["enabled"], "1")
        self.assertIn("command --api-client-generation " + context["generation"], trace)
        self.assertEqual((self.root / "desired/spike").read_text(), self.newer)

    def test_worker_rollback_schedules_use_baseline_and_preserve_saved_changes(self):
        self.native_apply_tools(sync_hook='''
if [ -f "$TEST_ROOT/fail-candidate" ]; then
    case "$SPIKE_CANDIDATE_UCI" in
    */candidate-config/spike)
        if [ -f "$TEST_ROOT/change-during-worker" ]; then
            cp "$TEST_ROOT/newer" "$SPIKE_CONFIG"
        fi
        exit 1 ;;
    esac
    descriptors=/proc/self/fd
    [ -d "$descriptors" ] || descriptors=/dev/fd
    uci -q get "$descriptors/3.main.capture" 3< "$SPIKE_CANDIDATE_UCI" > "$TEST_ROOT/scheduled-capture"
fi
''')
        self.assertEqual(self.run_worker("apply")["result"], "succeeded")
        snapshot = self.root / "state/control/active.snapshot"
        committed = snapshot.read_bytes()
        saved = self.root / "desired/spike"
        pending = self.original + "\n# mock-pending\n"
        (self.root / "fail-candidate").touch()
        for concurrent_edit in (False, True):
            with self.subTest(concurrent_edit=concurrent_edit):
                saved.write_text(pending)
                if concurrent_edit:
                    (self.root / "change-during-worker").touch()
                result = self.run_worker("apply")
                self.assertEqual(result["phase"], "rolled_back", result)
                self.assertEqual((self.root / "scheduled-capture").read_text(), "tun\n")
                self.assertEqual(saved.read_text(), self.newer if concurrent_edit else pending)
                self.assertEqual(snapshot.read_bytes(), committed)
                self.assertTrue((self.root / "running").exists())


if __name__ == "__main__":
    unittest.main()
