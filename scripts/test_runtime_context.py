#!/usr/bin/env python3
"""Execute gateway consumers with private runtime data and owned local processes."""

import fcntl
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import time
import unittest


ROOT = Path(__file__).resolve().parents[1]
FILES = ROOT / "spike/files"


class RuntimeContextTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="spike-runtime-context-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.runtime = self.root / "runtime"
        self.runtime.mkdir()
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.trace = self.root / "commands"
        self.trace.touch()
        self.env = {
            **os.environ,
            "PATH": f"{self.bin}:{ROOT / 'scripts/fixtures'}:{os.environ['PATH']}",
            "SPIKE_RUNTIME_DIR": str(self.runtime),
            "SPIKE_RUNTIME_CONTEXT": str(ROOT / "scripts/fixtures/runtime-context"),
            "SPIKE_TEST_ROOT": str(ROOT),
            "SPIKE_FIREWALL": str(FILES / "scripts/firewall.include"),
            "SPIKE_API": str(self.bin / "api"),
            "SPIKE_PROG": str(self.bin / "core"),
            "SPIKE_EFFECTIVE_PROFILE": str(self.root / "effective.conf"),
            "SPIKE_LOG_FILE": str(self.root / "service.log"),
            "SPIKE_GATEWAY_GUARD_ONCE": "1",
            "TRACE": str(self.trace),
            "FIXTURE": str(self.root),
        }
        if not Path(self.env.get("SPIKE_JSHN", "/usr/share/libubox/jshn.sh")).is_file():
            self.env["SPIKE_JSHN"] = str(ROOT / "scripts/fixtures/gateway-jshn.sh")
        self.gateway = {
            "forwarding_enabled": True, "ipv6_forwarding_enabled": True, "capture_ipv6_enabled": True,
            "interfaces": ["br-test"], "client_cidrs": ["192.0.2.0/24", "2001:db8:1::/64"],
        }
        self.env["GATEWAY_STATUS"] = json.dumps({"ok": True, "gateway": self.gateway})
        self.script("uci", """
case "$*" in
*spike.main.*) echo 'desired UCI was read' >> "$TRACE"; exit 77 ;;
"-q changes firewall") exit 0 ;;
*) exit 1 ;;
esac
""")
        self.script("nft", """
if [ "${1:-}" = -f ] && [ "${2:-}" = - ]; then
    batch="$(cat)"
    printf '%s\n' "$batch" | while IFS= read -r line; do
        printf 'nft %s\n' "$line" >> "$TRACE"
    done
    if [ "${BLOCK_NFT:-0}" = 1 ] && printf '%s\n' "$batch" | grep -F 'add table inet spike_fw' >/dev/null; then
        touch "$FIXTURE/nft-entered"
        while [ ! -f "$FIXTURE/release" ]; do sleep 0.02; done
    fi
    if [ "${FAIL_NFT:-0}" = 1 ] && printf '%s\n' "$batch" | grep -F 'add ' >/dev/null; then
        exit 1
    fi
    exit 0
fi
printf 'nft %s\n' "$*" >> "$TRACE"
if [ "${BLOCK_NFT:-0}" = 1 ] && [ "$1" = add ] && [ "$2" = table ]; then
    touch "$FIXTURE/nft-entered"
    while [ ! -f "$FIXTURE/release" ]; do sleep 0.02; done
fi
[ "${FAIL_NFT:-0}" != 1 ] || [ "$1" != add ]
""")
        self.script("api", """
if [ "${BLOCK_API:-0}" = 1 ]; then
    touch "$FIXTURE/api-entered"
    while [ ! -f "$FIXTURE/release" ]; do sleep 0.02; done
fi
[ "${FAIL_API:-0}" != 1 ] || exit 1
if [ "$2" = /spike/status ]; then
    [ -n "$SPIKE_RUNTIME_GENERATION" ] && [ -n "$SPIKE_RUNTIME_NAMESPACE" ] || exit 1
    echo "$GATEWAY_STATUS"
    exit 0
fi
printf '{"ok":true,"status":"ready"}\n'
""")
        self.script("logger", 'printf "%s\\n" "$*" >> "$FIXTURE/logger-calls"\n')
        self.script("pidof", "exit 1\n")
        self.script("core", "echo unexpected-core-call >> \"$TRACE\"; exit 1\n")
        self.context()
        self.client()

    def script(self, name, body):
        target = self.bin / name
        target.write_text("#!/bin/sh\n" + body)
        target.chmod(0o755)

    def context(self, generation="first", **fields):
        value = {
            "version": 1, "generation": generation, "enabled": "1",
            "gateway_enabled": "1", "capture": "tproxy",
            "tun_name": "spike0", "gateway_interface": "br-test",
            **fields,
        }
        with (self.runtime / "service-context.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            pending = self.runtime / "fixture.pending"
            pending.write_text(json.dumps(value))
            pending.replace(self.runtime / "service-context.json")
        return value

    def client(self, namespace="process-one", generation="first"):
        pending = self.runtime / "client-fixture.pending"
        pending.write_text(json.dumps({
            "format": "spike-local-control-client", "schema_version": 1,
            "socket": str(self.runtime / "control.sock"), "process_id": os.getpid(),
            "event_namespace": namespace, "startup_generation": generation, "bearer": None,
        }))
        pending.chmod(0o600)
        pending.replace(self.runtime / "control.sock.client.json")

    def run_shell(self, script, **environment):
        return subprocess.run(
            ["sh", "-c", script], env={**self.env, **environment},
            capture_output=True, text=True, timeout=20,
        )

    def firewall(self, action="apply", **environment):
        return self.run_shell('exec "$SPIKE_FIREWALL" "$ACTION"', ACTION=action, **environment)

    def start(self, arguments, **environment):
        process = subprocess.Popen(
            arguments, env={**self.env, **environment},
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            start_new_session=True,
        )

        def cleanup():
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.communicate(timeout=5)

        self.addCleanup(cleanup)
        return process

    def await_file(self, name, process, timeout=5):
        deadline = time.monotonic() + timeout
        while not (self.root / name).exists():
            self.assertIsNone(process.poll(), f"process exited with {process.returncode}")
            self.assertLess(time.monotonic(), deadline, name)
            time.sleep(0.02)

    def await_ready(self, marker, process):
        ready = self.runtime / "gateway-guard.ready"
        deadline = time.monotonic() + 10
        while not ready.exists() or ready.read_text().strip() != marker:
            self.assertIsNone(process.poll(), f"process exited with {process.returncode}")
            self.assertLess(time.monotonic(), deadline, marker)
            time.sleep(0.02)

    def gated_api(self):
        self.script("api", '''
if [ "$2" = /spike/status ]; then
    [ -n "$SPIKE_RUNTIME_GENERATION" ] && [ -n "$SPIKE_RUNTIME_NAMESPACE" ] || exit 1
    echo "$GATEWAY_STATUS"
    exit 0
fi
count="$(cat "$FIXTURE/api-count" 2>/dev/null || echo 0)"
count=$((count + 1))
printf '%s' "$count" > "$FIXTURE/api-count"
touch "$FIXTURE/api-entered.$count"
while [ ! -f "$FIXTURE/release.$count" ]; do sleep 0.02; done
revision=1
if [ "${ADVANCE_REVISION:-0}" = 1 ]; then revision="$count"; fi
printf '{"ok":true,"revision":%s,"status":"ready"}\\n' "$revision"
''')

    def test_firewall_uses_runtime_inputs_without_reading_desired_uci(self):
        result = self.firewall()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('iifname "br-test" fib daddr type local', self.trace.read_text())
        self.assertNotIn("desired UCI", self.trace.read_text())

    def allow_tun_zone(self):
        # Keep both fw4 and UCI local for the successful TUN zone setup path.
        self.script("fw4", "exit 0\n")
        self.script("uci", """
case "$*" in
*spike.main.*) exit 77 ;;
"-q get "*) exit 1 ;;
*) exit 0 ;;
esac
""")

    def test_gateway_dns_scope_across_modes_families_and_transports(self):
        self.allow_tun_zone()
        cases = [
            (["192.0.2.0/24"], ["192.0.2.9"], ["198.51.100.2", "2001:db8::1"]),
            (["2001:db8:1::/64"], ["2001:db8:1::5"], ["192.0.2.1", "2001:db8:2::5"]),
            (self.gateway["client_cidrs"], ["192.0.2.9", "2001:db8:1::5"], ["192.0.3.9", "2001:db8:2::5"]),
            # Empty user input resolves to the Profile LAN defaults or explicit full families.
            (["10.0.0.0/8", "fc00::/7"], ["10.1.1.1", "fd00::1"], ["192.0.2.1", "2001:db8::1"]),
            (["0.0.0.0/0", "::/0"], ["198.51.100.1", "2001:db8::1"], []),
        ]
        for mode in ("tun", "tproxy"):
            self.context(capture=mode)
            for cidrs, allowed, excluded in cases:
                with self.subTest(mode=mode, cidrs=cidrs):
                    self.trace.write_text("")
                    plan = dict(self.gateway, client_cidrs=cidrs, ipv6_forwarding_enabled=any(":" in c for c in cidrs))
                    result = self.firewall(GATEWAY_STATUS=json.dumps({"ok": True, "gateway": plan}))
                    self.assertEqual(result.returncode, 0, result.stderr)
                    rules = [line for line in self.trace.read_text().splitlines() if "add rule" in line]
                    self.assertEqual(len(rules), 2 * len(cidrs))
                    for protocol in ("udp", "tcp"):
                        sources = []
                        for rule in rules:
                            self.assertIn('iifname "br-test"', rule)
                            self.assertEqual("fib daddr type local" in rule, mode == "tproxy")
                            if f"{protocol} dport 53 redirect to :5353" not in rule:
                                continue
                            if "meta nfproto" in rule:
                                sources.append("::/0" if "ipv6" in rule else "0.0.0.0/0")
                            else:
                                sources.append(rule.split(" saddr ")[1].split()[0])
                                self.assertIn(" ip6 " if ":" in sources[-1] else " ip ", rule)
                        self.assertCountEqual(sources, cidrs)
                        for client in allowed + excluded:
                            admitted = any(ipaddress.ip_address(client) in ipaddress.ip_network(c) for c in sources)
                            self.assertEqual(admitted, client in allowed, client)

    def test_ipv4_capture_filters_dual_stack_admission_and_flushes_stale_ipv6(self):
        self.allow_tun_zone()
        for mode in ("tun", "tproxy"):
            self.context(capture=mode)
            for capability in (False, None):
                for cidrs in (["192.0.2.0/24", "fc00::/7"], ["0.0.0.0/0", "::/0"], ["2001:db8::/32"]):
                    with self.subTest(mode=mode, capability=capability, cidrs=cidrs):
                        self.trace.write_text("")
                        plan = dict(self.gateway, client_cidrs=cidrs, capture_ipv6_enabled=capability)
                        if capability is None:
                            del plan["capture_ipv6_enabled"]
                        result = self.firewall(GATEWAY_STATUS=json.dumps({"ok": True, "gateway": plan}))
                        self.assertEqual(result.returncode, 0, result.stderr)
                        trace = self.trace.read_text()
                        self.assertIn("flush table inet spike_fw", trace)
                        rules = [line for line in trace.splitlines() if "add rule" in line]
                        self.assertEqual(len(rules), 0 if ":" in cidrs[0] else 2)
                        if rules:
                            source = "meta nfproto ipv4" if cidrs[0].endswith("/0") else "ip saddr " + cidrs[0]
                            for rule, protocol in zip(rules, ("udp", "tcp")):
                                self.assertIn('iifname "br-test"', rule)
                                self.assertEqual("fib daddr type local" in rule, mode == "tproxy")
                                self.assertIn(f"{source} {protocol} dport 53 redirect to :5353", rule)

    def test_untrusted_or_incomplete_gateway_plan_never_installs_rules(self):
        invalid = [
            {}, {"ok": False, "gateway": self.gateway}, {"ok": True, "gateway": None},
            *({"ok": True, "gateway": dict(self.gateway, **changes)} for changes in (
                {"forwarding_enabled": False}, {"interfaces": ["other"]}, {"interfaces": []},
                {"capture_ipv6_enabled": "true"}, {"capture_ipv6_enabled": None},
                {"capture_ipv6_enabled": False, "client_cidrs": ["192.0.2.0/24", "2001::db8::1/64"]},
                {"interfaces": ["br-test", "new"]}, {"client_cidrs": []}, {"client_cidrs": None},
                {"client_cidrs": "0.0.0.0/0"}, {"ipv6_forwarding_enabled": False},
            )),
            *({"ok": True, "gateway": dict(self.gateway, client_cidrs=["192.0.2.0/24", cidr])}
              for cidr in ["198.51.100.1/33", "999.2.3.4/24", "2001::db8::1/64", "::/129",
                           "0.0.0.0/0; accept", "192.0.2.0/24\n0.0.0.0/0", None]),
        ]
        for status in invalid:
            with self.subTest(status=status):
                result = self.firewall(GATEWAY_STATUS=json.dumps(status))
                self.assertNotEqual(result.returncode, 0)
        self.assertNotEqual(self.firewall(FAIL_API="1").returncode, 0)
        self.assertNotIn("add rule", self.trace.read_text())

    def test_failed_refresh_revokes_only_current_ready_rules(self):
        ready = self.runtime / "gateway-guard.ready"
        ready.write_text("first process-two\n")
        self.assertNotEqual(self.firewall(FAIL_API="1").returncode, 0)
        self.assertTrue(ready.exists())
        self.assertEqual(self.trace.read_text(), "")
        ready.write_text("first process-one\n")
        self.assertNotEqual(self.firewall(FAIL_API="1").returncode, 0)
        self.assertFalse(ready.exists())
        self.assertEqual(self.trace.read_text(), "nft delete table inet spike_fw\n")

    def test_dns_plan_is_bound_to_the_observed_engine(self):
        self.assertNotEqual(self.firewall(SPIKE_RUNTIME_NAMESPACE="obsolete").returncode, 0)
        process = self.start([str(FILES / "scripts/firewall.include")], BLOCK_API="1")
        self.await_file("api-entered", process)
        self.client("process-two")
        (self.root / "release").touch()
        process.communicate(timeout=10)
        self.assertNotEqual(process.returncode, 0)
        self.assertEqual(self.trace.read_text(), "")

    def test_refresh_gateway_requires_matching_ready_generation(self):
        etc_scripts = self.root / "etc/scripts"
        etc_scripts.mkdir(parents=True)
        (etc_scripts / "firewall.include").symlink_to(FILES / "scripts/firewall.include")
        script = '''
extra_command() { :; }
. "$SPIKE_TEST_ROOT/spike/files/spike.init"
SPIKE_ETC="$FIXTURE/etc"
PROFILE_DIR="$SPIKE_ETC/profiles"
CACHE_DIR="$FIXTURE/cache"
STATE_DIR="$FIXTURE/state"
RUNTIME_DIR="$SPIKE_RUNTIME_DIR"
STOPPING_FILE="$RUNTIME_DIR/service-stopping"
LOG_DIR="$FIXTURE/log"
LOG_FILE="$LOG_DIR/spike.log"
refresh_gateway
'''
        ready = self.runtime / "gateway-guard.ready"
        # Missing ready marker: refresh_gateway does not apply nft rules.
        result = self.run_shell(script)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.trace.read_text(), "")
        # Mismatched generation: refresh_gateway does not apply nft rules.
        ready.write_text("other process-one\n")
        result = self.run_shell(script)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.trace.read_text(), "")
        # Matching generation: refresh_gateway applies nft rules.
        ready.write_text("first obsolete\n")
        self.run_shell(script)
        self.assertEqual(self.trace.read_text(), "")
        ready.write_text("first process-one\n")
        result = self.run_shell(script)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("nft add table inet spike_fw", self.trace.read_text())

    def test_stale_generation_cannot_apply_or_clear_rules(self):
        self.context("second", gateway_interface="br-new")
        for action in ("apply", "clear"):
            result = self.firewall(action, SPIKE_RUNTIME_GENERATION="first")
            self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.trace.read_text(), "")

    def test_stopping_revokes_current_gateway(self):
        (self.runtime / "service-stopping").touch()
        result = self.firewall(SPIKE_RUNTIME_GENERATION="first")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.trace.read_text(), "nft delete table inet spike_fw\n")

    def test_invalid_context_never_falls_back_to_desired(self):
        for body in ("{", "{}", json.dumps({"version": 2}), "x" * 65537):
            (self.runtime / "service-context.json").write_text(body)
            self.assertNotEqual(self.firewall().returncode, 0)
        self.assertEqual(self.trace.read_text(), "")

    def test_failed_firewall_is_not_marked_ready(self):
        process = self.start([str(FILES / "spike-gateway-guard"), "first"], FAIL_NFT="1")
        _, error = process.communicate(timeout=10)
        self.assertEqual(process.returncode, 0, error)
        self.assertFalse((self.runtime / "gateway-guard.ready").exists())

    def test_delayed_old_guard_cannot_change_new_generation(self):
        process = self.start([str(FILES / "spike-gateway-guard"), "first"], BLOCK_API="1")
        self.await_file("api-entered", process)
        self.context("second", gateway_interface="br-new")
        ready = self.runtime / "gateway-guard.ready"
        ready.write_text("second\n")
        (self.root / "release").touch()
        process.communicate(timeout=10)
        self.assertEqual(self.trace.read_text(), "")
        self.assertEqual(ready.read_text(), "second\n")

    def test_delayed_failed_old_guard_cannot_recover_new_generation(self):
        (self.root / "effective.conf").write_text("[General]\n")
        process = self.start(
            [str(FILES / "spike-gateway-guard"), "first"], BLOCK_API="1", FAIL_API="1",
        )
        self.await_file("api-entered", process)
        self.context("second", gateway_interface="br-new")
        ready = self.runtime / "gateway-guard.ready"
        ready.write_text("second\n")
        (self.root / "release").touch()
        process.communicate(timeout=10)
        self.assertEqual(self.trace.read_text(), "")
        self.assertEqual(ready.read_text(), "second\n")

    def test_capture_recovery_holds_generation_lock(self):
        (self.root / "effective.conf").write_text("[General]\n")
        self.script("core", '''
touch "$FIXTURE/recovery-entered"
while [ ! -f "$FIXTURE/release" ]; do sleep 0.02; done
echo recovered >> "$TRACE"
''')
        process = self.start([str(FILES / "spike-gateway-guard"), "first"], FAIL_API="1")
        self.await_file("recovery-entered", process)
        with (self.runtime / "service-context.lock").open("r") as lock:
            with self.assertRaises(BlockingIOError):
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        (self.root / "release").touch()
        _, error = process.communicate(timeout=10)
        self.assertEqual(process.returncode, 0, error)
        self.assertIn("recovered", self.trace.read_text())

    def test_delayed_old_process_cannot_change_respawn_readiness(self):
        for fail_api in ("0", "1"):
            with self.subTest(fail_api=fail_api):
                self.client()
                self.trace.write_text("")
                for name in ("release", "api-entered"):
                    (self.root / name).unlink(missing_ok=True)
                (self.root / "effective.conf").write_text("[General]\n")
                process = self.start(
                    [str(FILES / "spike-gateway-guard"), "first"], BLOCK_API="1", FAIL_API=fail_api,
                )
                self.await_file("api-entered", process)
                self.client("process-two")
                ready = self.runtime / "gateway-guard.ready"
                ready.write_text("first process-two\n")
                (self.root / "release").touch()
                process.communicate(timeout=10)
                self.assertEqual(self.trace.read_text(), "")
                self.assertEqual(ready.read_text(), "first process-two\n")

    def test_process_change_during_rule_application_cannot_publish_ready(self):
        process = self.start([str(FILES / "spike-gateway-guard"), "first"], BLOCK_NFT="1")
        self.await_file("nft-entered", process)
        self.client("process-two")
        (self.root / "release").touch()
        process.communicate(timeout=10)
        self.assertFalse((self.runtime / "gateway-guard.ready").exists())

    def test_failed_rule_changes_revoke_previous_ready_marker(self):
        self.script("firewall", 'printf "%s\\n" "$1" >> "$TRACE"; exit 1\n')
        ready = self.runtime / "gateway-guard.ready"
        for fail_api in ("0", "1"):
            with self.subTest(fail_api=fail_api):
                ready.write_text("first process-one\n")
                process = self.start(
                    [str(FILES / "spike-gateway-guard"), "first"],
                    SPIKE_FIREWALL=str(self.bin / "firewall"), FAIL_API=fail_api,
                )
                process.communicate(timeout=10)
                self.assertFalse(ready.exists(), "failed firewall operation retained old readiness")

    def test_failed_clear_is_retried_by_the_live_guard(self):
        self.script("firewall", '''
echo clear >> "$TRACE"
if [ ! -f "$FIXTURE/first-clear" ]; then
    touch "$FIXTURE/first-clear"
    exit 1
fi
touch "$FIXTURE/clear-succeeded"
''')
        process = self.start(
            [str(FILES / "spike-gateway-guard"), "first"], SPIKE_GATEWAY_GUARD_ONCE="0",
            SPIKE_FIREWALL=str(self.bin / "firewall"), FAIL_API="1",
        )
        self.await_file("clear-succeeded", process, timeout=10)
        self.assertEqual(self.trace.read_text(), "clear\nclear\n")

    def test_live_guard_rechecks_rules_and_marker_after_same_generation_respawn(self):
        self.gated_api()
        process = self.start(
            [str(FILES / "spike-gateway-guard"), "first"], SPIKE_GATEWAY_GUARD_ONCE="0",
        )
        self.await_file("api-entered.1", process)
        (self.root / "release.1").touch()
        self.await_ready("first process-one", process)
        self.client("process-two")
        self.await_file("api-entered.2", process)
        (self.root / "release.2").touch()
        self.await_ready("first process-two", process)
        self.assertEqual(self.trace.read_text().count("nft add table inet spike_fw"), 2)

    def test_live_guard_rechecks_dns_plan_after_profile_revision(self):
        self.gated_api()
        process = self.start(
            [str(FILES / "spike-gateway-guard"), "first"], SPIKE_GATEWAY_GUARD_ONCE="0",
            ADVANCE_REVISION="1",
        )
        self.await_file("api-entered.1", process)
        (self.root / "release.1").touch()
        self.await_ready("first process-one", process)
        self.await_file("api-entered.2", process)
        (self.root / "release.2").touch()
        self.await_file("api-entered.3", process)
        self.assertEqual(self.trace.read_text().count("nft add table inet spike_fw"), 2)

    def test_rule_mutation_holds_generation_lock(self):
        process = self.start([str(FILES / "scripts/firewall.include")], BLOCK_NFT="1")
        self.await_file("nft-entered", process)
        with (self.runtime / "service-context.lock").open("r") as lock:
            with self.assertRaises(BlockingIOError):
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        (self.root / "release").touch()
        _, error = process.communicate(timeout=10)
        self.assertEqual(process.returncode, 0, error)
        with (self.runtime / "service-context.lock").open("r") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_nested_callback_reuses_lock_without_unlocking_owner(self):
        process = self.start(["sh", "-c", '''
. "$SPIKE_RUNTIME_CONTEXT"
nested() {
    sh -c '. "$SPIKE_RUNTIME_CONTEXT"; with_runtime_context_lock true' || return 1
    touch "$FIXTURE/nested"
    sleep 2
}
with_runtime_context_lock nested
'''])
        self.await_file("nested", process)
        with (self.runtime / "service-context.lock").open("r") as lock:
            with self.assertRaises(BlockingIOError):
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        _, error = process.communicate(timeout=5)
        self.assertEqual(process.returncode, 0, error)

    def test_missing_or_replaced_lock_rejects_rules(self):
        lock = self.runtime / "service-context.lock"
        lock.unlink()
        self.assertNotEqual(self.firewall().returncode, 0)
        outside = self.root / "outside"
        outside.write_text("unchanged")
        lock.symlink_to(outside)
        self.assertNotEqual(self.firewall().returncode, 0)
        self.assertEqual(outside.read_text(), "unchanged")
        self.assertEqual(self.trace.read_text(), "")

    def test_client_metadata_falls_back_when_stat_is_unavailable(self):
        self.script("stat", "exit 127\n")
        result = self.run_shell('''
. "$SPIKE_TEST_ROOT/spike/files/spike-runtime-context"
runtime_client_load first process-one
''')
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_client_fields_are_read_literally_and_stay_unexported(self):
        self.client()
        client = self.runtime / "control.sock.client.json"
        document = json.loads(client.read_text())
        bearer = "a'b\"$(touch injected) `touch injected`"
        document["bearer"] = bearer
        client.write_text(json.dumps(document))
        script = '''
. "$SPIKE_TEST_ROOT/spike/files/spike-runtime-context"
runtime_client_load first process-one || exit 1
printf '%s\\n%s\\n' "$RUNTIME_NAMESPACE" "$RUNTIME_BEARER"
env | grep -E '^(_spike_json_|RUNTIME_)' && exit 2
exit 0
'''
        for shell in [name for name in ("sh", "dash") if shutil.which(name)]:
            result = subprocess.run(
                [shell, "-c", script], env=self.env, cwd=self.root,
                capture_output=True, text=True, timeout=20,
            )
            self.assertEqual(result.returncode, 0, f"{shell}: {result.stderr}{result.stdout}")
            self.assertEqual(result.stdout.splitlines(), ["process-one", bearer], shell)
            self.assertFalse((self.root / "injected").exists(), shell)

    def require_native_jshn(self):
        library = os.environ.get("SPIKE_JSHN", "/usr/share/libubox/jshn.sh")
        if not Path(library).is_file() or not shutil.which("jshn"):
            self.skipTest("native jshn is not installed")

    def test_publish_round_trip_with_native_jshn(self):
        self.require_native_jshn()
        uuid = self.root / "uuid"
        uuid.write_text("second\n")
        name = 'br-quote"\\'
        result = self.run_shell('''
. "$SPIKE_RUNTIME_CONTEXT"
runtime_context_publish 1 1 tproxy spike0 "$TEST_INTERFACE"
''', SPIKE_UUID_FILE=str(uuid), TEST_INTERFACE=name)
        self.assertEqual(result.returncode, 0, result.stderr)
        context = json.loads((self.runtime / "service-context.json").read_text())
        self.assertEqual(context["generation"], "second")
        self.assertEqual(context["gateway_interface"], name)
        self.assertEqual((self.runtime / "service-context.json").stat().st_mode & 0o777, 0o600)
        self.assertFalse((self.runtime / "service-context.json.pending").exists())

    def test_first_publish_creates_private_context_and_stable_lock(self):
        self.require_native_jshn()
        (self.runtime / "service-context.json").unlink()
        (self.runtime / "service-context.lock").unlink()
        uuid = self.root / "uuid"
        uuid.write_text("first\n")
        script = '. "$SPIKE_RUNTIME_CONTEXT"; runtime_context_publish 1 0 none spike0 br-test'
        result = self.run_shell(script, SPIKE_UUID_FILE=str(uuid))
        self.assertEqual(result.returncode, 0, result.stderr)
        lock = self.runtime / "service-context.lock"
        identity = lock.stat().st_ino
        self.assertEqual(lock.stat().st_mode & 0o777, 0o600)
        uuid.write_text("second\n")
        result = self.run_shell(script, SPIKE_UUID_FILE=str(uuid))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(lock.stat().st_ino, identity)

    def test_publication_failure_keeps_complete_previous_context(self):
        self.require_native_jshn()
        uuid = self.root / "uuid"
        uuid.write_text("second\n")
        previous = (self.runtime / "service-context.json").read_bytes()
        for command in ("jshn", "chmod", "mv"):
            with self.subTest(command=command):
                self.script(command, "exit 1\n")
                result = self.run_shell('''
. "$SPIKE_RUNTIME_CONTEXT"
if runtime_context_publish 1 1 tproxy spike0 br-new; then exit 99; fi
''', SPIKE_UUID_FILE=str(uuid))
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual((self.runtime / "service-context.json").read_bytes(), previous)
                self.assertFalse((self.runtime / "service-context.json.pending").exists())
                (self.bin / command).unlink()

    def test_fifo_publication_slot_is_rejected_without_blocking(self):
        self.require_native_jshn()
        uuid = self.root / "uuid"
        uuid.write_text("second\n")
        pending = self.runtime / "service-context.json.pending"
        os.mkfifo(pending)
        previous = (self.runtime / "service-context.json").read_bytes()
        process = self.start(["sh", "-c", '''
. "$SPIKE_RUNTIME_CONTEXT"
runtime_context_publish 1 1 tproxy spike0 br-new
'''], SPIKE_UUID_FILE=str(uuid))
        process.communicate(timeout=2)
        self.assertNotEqual(process.returncode, 0)
        self.assertTrue(pending.is_fifo())
        self.assertEqual((self.runtime / "service-context.json").read_bytes(), previous)

    def test_fifo_readiness_slot_is_rejected_without_blocking(self):
        pending = self.runtime / "gateway-guard.ready.pending"
        os.mkfifo(pending)
        process = self.start([str(FILES / "spike-gateway-guard"), "first"])
        process.communicate(timeout=5)
        self.assertEqual(process.returncode, 0)
        self.assertTrue(pending.is_fifo())
        self.assertFalse((self.runtime / "gateway-guard.ready").exists())
        self.assertIn("gateway firewall activation failed", (self.root / "logger-calls").read_text())

    def test_start_service_publishes_loaded_inputs_and_binds_guard(self):
        self.require_native_jshn()
        self.script("core", "printf '%s\\n' '{\"features\":{\"local_client_config\":1,\"runtime_precondition\":1}}'\n")
        (self.root / "profiles").mkdir()
        (self.root / "profiles/example.conf").touch()
        (self.root / "effective.conf").touch()
        uuid = self.root / "uuid"
        uuid.write_text("second\n")
        result = self.run_shell('''
extra_command() { :; }
. "$SPIKE_TEST_ROOT/spike/files/spike.init"
PROG="$FIXTURE/bin/core"
RUNTIME_DIR="$SPIKE_RUNTIME_DIR"
STOPPING_FILE="$RUNTIME_DIR/service-stopping"
PROFILE_DIR="$FIXTURE/profiles"
LOG_FILE="$FIXTURE/service.log"
SPIKE_GATEWAY_GUARD="$SPIKE_TEST_ROOT/spike/files/spike-gateway-guard"
prepare_dirs() { :; }
load_startup_config() { STARTUP_CONFIG_SOURCE=desired; }
config_get() {
    local value="${4:-}"
    case "$3" in
    enabled|gateway_enabled) value=1 ;;
    capture) value=tproxy ;;
    gateway_interface) value=br-runtime ;;
    check_profile|ensure_forwarding|api_tcp) value=0 ;;
    esac
    eval "$1=\\$value"
}
config_get_bool() { config_get "$@"; }
config_list_foreach() { :; }
prepare_startup_profile() { printf '%s\n' "$FIXTURE/effective.conf"; }
procd_open_instance() { :; }
procd_close_instance() { :; }
procd_set_param() { printf '%s\n' "$*" >> "$TRACE"; }
procd_append_param() { printf '%s\n' "$*" >> "$TRACE"; }
sync_subscription_cron() { :; }
log() { :; }
start_service
''', SPIKE_UUID_FILE=str(uuid))
        self.assertEqual(result.returncode, 0, result.stderr)
        context = json.loads((self.runtime / "service-context.json").read_text())
        self.assertEqual(context["capture"], "tproxy")
        self.assertEqual(context["gateway_interface"], "br-runtime")
        self.assertEqual(context["startup_profile_sha256"], hashlib.sha256(b"").hexdigest())
        self.assertIn("command --gateway-interface br-runtime", self.trace.read_text())
        self.assertIn(f"command {FILES}/spike-gateway-guard second", self.trace.read_text())
        self.assertIn("command --api-client-config", self.trace.read_text())
        self.assertIn("command --api-client-generation second", self.trace.read_text())
        self.assertNotIn("desired UCI", self.trace.read_text())


if __name__ == "__main__":
    unittest.main()
