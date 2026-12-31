#!/usr/bin/env python3
"""Exercise the actual API helper over owned Unix HTTP sockets and a local Core."""

import http.server
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import socketserver
import subprocess
import tempfile
import threading
import time
import unittest


ROOT = Path(__file__).resolve().parents[1]


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        self.respond()

    def do_PUT(self):
        self.respond()

    def do_POST(self):
        self.respond()

    def respond(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", "0"))).decode()
        self.server.requests.append((self.command, self.path, dict(self.headers), body))
        valid = self.headers.get("Authorization") == "Bearer mock-secret=one"
        namespace = self.headers.get("Spike-Control-Runtime-Namespace")
        code = 200 if valid and namespace in (None, getattr(self.server, "namespace", "process-one")) else 412
        if self.path == "/spike/reload" and getattr(self.server, "fail_reload_once", False):
            self.server.fail_reload_once = False
            code = 503
        if self.path == "/spike/mock-missing":
            code = 404
        response = json.dumps({"ok": code == 200, "body": body}).encode()
        if getattr(self.server, "empty_reply", False):
            response = b""
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(response)))
        self.end_headers()
        self.wfile.write(response)


class UnixServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


class RuntimeApiTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="spk-api-", dir="/tmp")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.runtime = self.root / "runtime"
        self.runtime.mkdir(mode=0o700)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.socket = self.runtime / "control.sock"
        self.context_file = self.runtime / "service-context.json"
        self.client_file = self.runtime / "control.sock.client.json"
        self.argv = self.root / "curl-argv"
        self.env = {
            **os.environ,
            "PATH": f"{self.bin}:{ROOT / 'scripts/fixtures'}:{os.environ['PATH']}",
            "SPIKE_RUNTIME_DIR": str(self.runtime),
            "SPIKE_RUNTIME_CONTEXT": str(ROOT / "spike/files/spike-runtime-context"),
            "SPIKE_API_FD_DIRECTORY": "/dev/fd",
            "SPIKE_API_TIMEOUT": "3",
            "CURL_BINARY": shutil.which("curl"),
            "CURL_ARGV": str(self.argv),
        }
        for name in ("SPIKE_API_BEARER", "SPIKE_API_URL", "SPIKE_SOCKET", "SPIKE_RUNTIME_GENERATION", "SPIKE_RUNTIME_NAMESPACE"):
            self.env.pop(name, None)
        stat = self.bin / "stat"
        stat.write_text('''#!/usr/bin/env python3
import os, sys
assert sys.argv[1:3] == ['-c', '%a:%u:%h']
st = os.stat(sys.argv[3], follow_symlinks=False)
print(f'{st.st_mode & 0o777:o}:{st.st_uid}:{st.st_nlink}')
''')
        stat.chmod(0o755)
        curl = self.bin / "curl"
        curl.write_text('''#!/usr/bin/env python3
import json, os, sys
with open(os.environ['CURL_ARGV'], 'a') as out:
    out.write(json.dumps(sys.argv[1:]) + '\\n')
os.execv(os.environ['CURL_BINARY'], [os.environ['CURL_BINARY'], *sys.argv[1:]])
''')
        curl.chmod(0o755)
        self.context_file.write_text(json.dumps({
            "version": 1, "generation": "startup-one", "enabled": "1",
            "gateway_enabled": "0", "capture": "none", "tun_name": "spike0",
            "gateway_interface": "br-test",
        }))
        self.client_config = {
            "format": "spike-local-control-client", "schema_version": 1,
            "socket": str(self.socket), "process_id": os.getpid(),
            "event_namespace": "process-one", "startup_generation": "startup-one",
            "bearer": "mock-secret=one",
        }
        self.write_client()

    def write_client(self, **fields):
        self.client_config.update(fields)
        self.client_file.write_text(json.dumps(self.client_config))
        self.client_file.chmod(0o600)

    def test_optional_http_status_is_explicit_and_preserves_non_success_responses(self):
        server = self.start_server()
        ordinary = self.api()
        self.assertEqual(json.loads(ordinary.stdout), {"ok": True, "body": ""})
        marked = self.api(SPIKE_API_INCLUDE_STATUS="1")
        payload, status = marked.stdout.rsplit("\n", 1)
        self.assertEqual(status, "200")
        self.assertEqual(json.loads(payload), {"ok": True, "body": ""})
        server.empty_reply = True
        missing = self.api(path="/spike/mock-missing", SPIKE_API_INCLUDE_STATUS="1")
        self.assertEqual(missing.returncode, 0)
        self.assertEqual(missing.stdout, "\n404")

    def start_server(self):
        server = UnixServer(str(self.socket), Handler)
        server.requests = []
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()

        def cleanup():
            server.shutdown()
            server.server_close()
            thread.join(timeout=5)

        self.addCleanup(cleanup)
        return server

    def api(self, method="GET", path="/spike/status", body=None, **environment):
        args = ["sh", str(ROOT / "spike/files/spike-api"), method, path]
        if body is not None:
            args.append(body)
        return subprocess.run(args, env={**self.env, **environment}, capture_output=True, text=True, timeout=8)

    def hold_response(self, path):
        release = self.root / "release-response"
        self.addCleanup(release.touch)
        curl = self.bin / "curl"
        curl.write_text('''#!/usr/bin/env python3
import os, pathlib, subprocess, sys, time
result = subprocess.run([os.environ['CURL_BINARY'], *sys.argv[1:]],
    stdout=subprocess.PIPE, stderr=subprocess.PIPE, pass_fds=(3,))
if result.returncode == 0 and any(arg.endswith(os.environ['HELD_PATH']) for arg in sys.argv[1:]):
    pathlib.Path(os.environ['RESPONSE_HELD']).touch()
    deadline = time.monotonic() + 15
    while not pathlib.Path(os.environ['RELEASE_RESPONSE']).exists():
        if time.monotonic() >= deadline:
            sys.exit(124)
        time.sleep(0.02)
sys.stdout.buffer.write(result.stdout)
sys.stderr.buffer.write(result.stderr)
sys.exit(result.returncode)
''')
        self.env.update(
            HELD_PATH=path, RESPONSE_HELD=str(self.root / "response-held"),
            RELEASE_RESPONSE=str(release),
        )

    def await_response(self, operation):
        deadline = time.monotonic() + 10
        while not (self.root / "response-held").exists():
            state = self.apply_command("status", operation)
            self.assertEqual(state["result"], "running", state)
            self.assertLess(time.monotonic(), deadline)
            time.sleep(0.02)

    def apply_command(self, *arguments):
        result = subprocess.run([os.environ["SPIKE_APPLY_TEST_BIN"], *arguments], env=self.apply_env,
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return json.loads(result.stdout)

    def finish_operation(self, operation):
        deadline = time.monotonic() + 10
        while True:
            state = self.apply_command("status", operation)
            if state["result"] != "running" and not (self.root / "apply-run/lock").exists():
                return state
            self.assertLess(time.monotonic(), deadline, state)
            time.sleep(0.02)

    def start_reload_operation(self):
        etc = self.root / "etc"
        (etc / "profiles").mkdir(parents=True)
        self.effective = etc / "profiles/.spike-effective"
        self.effective.write_text("[Rule]\nFINAL,DIRECT\n")
        self.desired = "[Rule]\nDOMAIN,example.test,REJECT\nFINAL,DIRECT\n"
        (etc / "profiles/example.conf").write_text(self.desired)
        config = self.root / "desired-uci"
        config.write_text("0\n")
        self.apply_env = {
            **self.env, "FIXTURE": str(self.root), "SPIKE_RUNTIME": str(self.runtime),
            "SPIKE_API": str(ROOT / "spike/files/spike-api"),
            "SPIKE_INIT": str(self.bin / "init"), "SPIKE_CTL": str(self.bin / "ctl"),
            "SPIKE_CONFIG": str(config), "SPIKE_ETC": str(etc),
            "SPIKE_BINARY": str(self.bin / "mock-core"), "SPIKE_PROC": str(self.root / "proc"),
            "SPIKE_STATE_ROOT": str(self.root / "state-root"),
            "SPIKE_STATE": str(self.root / "control"), "SPIKE_RUN": str(self.root / "apply-run"),
        }
        self.apply_env.pop("SPIKE_APPLY_LEASE_FD", None)
        for name, commands in {
            "init": '''case "$1" in
                render_candidate) cp "$SPIKE_ETC/profiles/example.conf" "$2" ;;
                sync_subscriptions) : ;;
                *) exit 1 ;;
            esac''',
            "ctl": 'printf \'{"ok":true}\\n\'',
            "uci": '''case "$3" in
                *.main.enabled) cat "${3%.main.enabled}" ;;
                *) exit 1 ;;
            esac''',
            "pidof": 'test -f "$FIXTURE/running" && echo 42424',
        }.items():
            helper = self.bin / name
            helper.write_text("#!/bin/sh\nset -eu\n" + commands + "\n")
            helper.chmod(0o755)
        baseline = self.apply_command("submit", "apply")["operation_id"]
        self.assertEqual(self.finish_operation(baseline)["result"], "succeeded")
        self.snapshot = self.root / "control/active.snapshot"
        self.original_snapshot = self.snapshot.read_bytes()
        config.write_text("1\n")
        (self.root / "running").touch()
        return self.apply_command("submit", "reload")["operation_id"]
        return process

    def test_reload_transaction_cannot_retarget_a_new_process_after_preview(self):
        server = self.start_server()
        self.hold_response("/spike/reload/preview")
        operation = self.start_reload_operation()
        self.await_response(operation)
        self.write_client(event_namespace="process-two")
        server.namespace = "process-two"
        (self.root / "release-response").touch()
        self.assertEqual(self.finish_operation(operation)["phase"], "rollback_failed")
        self.assertEqual([request[1] for request in server.requests], ["/spike/reload/preview"])
        self.assertEqual(self.snapshot.read_bytes(), self.original_snapshot)

    def test_reload_transaction_still_applies_to_its_original_process(self):
        server = self.start_server()
        operation = self.start_reload_operation()
        self.assertEqual(self.finish_operation(operation)["result"], "succeeded")
        self.assertEqual([request[1] for request in server.requests], ["/spike/reload/preview", "/spike/reload"])
        self.assertNotEqual(self.snapshot.read_bytes(), self.original_snapshot)
        self.assertEqual(self.effective.read_text(), self.desired)

    def test_reload_transaction_does_not_commit_a_late_reload_response(self):
        server = self.start_server()
        self.hold_response("/spike/reload")
        operation = self.start_reload_operation()
        self.await_response(operation)
        self.write_client(event_namespace="process-two")
        server.namespace = "process-two"
        (self.root / "release-response").touch()
        self.assertEqual(self.finish_operation(operation)["phase"], "rollback_failed")
        self.assertEqual(self.snapshot.read_bytes(), self.original_snapshot)
        self.assertEqual([request[1] for request in server.requests], ["/spike/reload/preview", "/spike/reload"])

    def test_stopping_after_preview_prevents_reload_and_commit(self):
        server = self.start_server()
        self.hold_response("/spike/reload/preview")
        operation = self.start_reload_operation()
        self.await_response(operation)
        (self.runtime / "service-stopping").touch()
        (self.root / "release-response").touch()
        self.assertEqual(self.finish_operation(operation)["result"], "failed")
        self.assertEqual([request[1] for request in server.requests], ["/spike/reload/preview"])
        self.assertEqual(self.snapshot.read_bytes(), self.original_snapshot)

    def test_unavailable_initial_connection_cannot_activate_candidate(self):
        server = self.start_server()
        self.client_file.unlink()
        operation = self.start_reload_operation()
        result = self.finish_operation(operation)
        self.assertEqual(result["result"], "failed")
        self.assertEqual(result["action_taken"], "none")
        self.assertEqual(server.requests, [])
        self.assertEqual(self.effective.read_text(), "[Rule]\nFINAL,DIRECT\n")
        self.assertEqual(self.snapshot.read_bytes(), self.original_snapshot)

    def test_compensating_reload_preserves_the_original_runtime_identity(self):
        server = self.start_server()
        server.fail_reload_once = True
        operation = self.start_reload_operation()
        self.assertEqual(self.finish_operation(operation)["phase"], "rolled_back")
        self.assertEqual(self.effective.read_text(), "[Rule]\nFINAL,DIRECT\n")
        self.assertEqual(self.snapshot.read_bytes(), self.original_snapshot)
        self.assertEqual([request[1] for request in server.requests], ["/spike/reload/preview", "/spike/reload", "/spike/reload"])
        self.assertTrue(all(request[2]["Spike-Control-Runtime-Namespace"] == "process-one" for request in server.requests))

    def test_actual_core_is_not_reloaded_by_an_old_process_preview(self):
        self.check_actual_core_late_response("/spike/reload/preview")

    def test_actual_core_late_reload_success_cannot_commit_for_a_new_process(self):
        self.check_actual_core_late_response("/spike/reload")

    def check_actual_core_late_response(self, path):
        first, _, _ = self.start_core()
        self.hold_response(path)
        operation = self.start_reload_operation()
        self.await_response(operation)
        first.terminate()
        first.communicate(timeout=10)
        self.start_core()
        (self.root / "release-response").touch()
        self.assertEqual(self.finish_operation(operation)["result"], "failed")
        result = self.api()
        self.assertEqual(json.loads(result.stdout)["revision"], 1)
        self.assertEqual(self.snapshot.read_bytes(), self.original_snapshot)

    def test_actual_curl_preserves_body_auth_and_namespace_without_argv_credentials(self):
        server = self.start_server()
        body = '{"mode":"direct"}'
        result = self.api("PUT", "/spike/outbound", body)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {"ok": True, "body": body})
        self.assertEqual(len(server.requests), 1)
        argv = json.loads(self.argv.read_text().splitlines()[-1])
        self.assertIn("--globoff", argv)
        self.assertEqual(argv[-2:], ["--", "http://localhost/spike/outbound"])
        self.assertNotIn("mock-secret", self.argv.read_text())
        self.assertNotIn("mock-secret", result.stderr)

    def test_glob_characters_in_path_are_sent_literally(self):
        server = self.start_server()
        path = "/spike/status?range=[1-2]"
        result = self.api("GET", path)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(server.requests), 1)
        self.assertEqual(server.requests[0][1], path)

    def test_invalid_or_other_generation_never_opens_connection(self):
        server = self.start_server()
        for fields in (
            {"startup_generation": "other"},
            {"schema_version": 2},
            {"socket": str(self.root / "other.sock")},
            {"event_namespace": ""},
        ):
            old = dict(self.client_config)
            self.write_client(**fields)
            result = self.api()
            self.assertNotEqual(result.returncode, 0)
            self.assertNotIn("mock-secret", result.stderr)
            self.client_config = old
            self.write_client()
        self.assertEqual(server.requests, [])
        self.assertFalse(self.argv.exists())

    def test_caller_namespace_cannot_drift_to_a_respawn_or_explicit_endpoint(self):
        server = self.start_server()
        self.assertNotEqual(self.api(SPIKE_RUNTIME_NAMESPACE="old-process").returncode, 0)
        self.assertNotEqual(self.api(
            SPIKE_RUNTIME_NAMESPACE="process-one", SPIKE_SOCKET=str(self.socket),
        ).returncode, 0)
        self.assertNotEqual(self.api(
            SPIKE_RUNTIME_GENERATION="startup-one", SPIKE_SOCKET=str(self.socket),
        ).returncode, 0)
        self.assertNotEqual(self.api(
            SPIKE_RUNTIME_GENERATION="startup-one", SPIKE_API_URL="http://127.0.0.1:1",
        ).returncode, 0)
        self.assertEqual(server.requests, [])
        self.assertFalse(self.argv.exists())
        result = self.api(SPIKE_RUNTIME_NAMESPACE="process-one")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(server.requests), 1)

    def test_private_file_permissions_and_symlink_are_enforced(self):
        server = self.start_server()
        self.client_file.chmod(0o644)
        self.assertNotEqual(self.api().returncode, 0)
        self.client_file.chmod(0o600)
        saved = self.root / "saved.json"
        self.client_file.rename(saved)
        self.client_file.symlink_to(saved)
        self.assertNotEqual(self.api().returncode, 0)
        self.assertEqual(server.requests, [])

    def test_late_old_guard_cannot_use_new_startup_connection(self):
        server = self.start_server()
        result = self.api(SPIKE_RUNTIME_GENERATION="old-startup")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(server.requests, [])

    def test_namespace_rejection_is_returned_without_retry(self):
        server = self.start_server()
        self.write_client(event_namespace="old-process")
        result = self.api("PUT", "/spike/outbound", '{"mode":"direct"}')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(json.loads(result.stdout)["ok"])
        self.assertEqual(len(server.requests), 1)

    def test_missing_unix_socket_never_falls_back_to_tcp(self):
        result = self.api(SPIKE_SOCKET=str(self.socket), SPIKE_API_URL="http://127.0.0.1:1")
        self.assertNotEqual(result.returncode, 0)
        calls = self.argv.read_text().splitlines()
        self.assertEqual(len(calls), 1)
        self.assertIn("--unix-socket", json.loads(calls[0]))

    def test_explicit_diagnostic_connection_and_auth_remain_available(self):
        self.context_file.unlink()
        self.client_file.unlink()
        self.start_server()
        result = self.api(SPIKE_SOCKET=str(self.socket), SPIKE_API_BEARER="mock-secret=one")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(json.loads(result.stdout)["ok"])
        self.assertTrue(self.argv.exists())
        self.assertNotIn("mock-secret", self.argv.read_text())

    def test_control_characters_in_credentials_are_rejected_before_curl(self):
        server = self.start_server()
        for token in ("mock-secret\nX-Injected:yes", "mock-secret\rX", "mock-secret\tX", "mock-secret\x01X", "mock-secret\x7fX"):
            self.write_client(bearer=token)
            self.assertNotEqual(self.api().returncode, 0)
        self.assertEqual(server.requests, [])

    def start_core(self):
        binary = os.environ.get("SPIKE_TEST_BIN")
        if not binary:
            self.skipTest("SPIKE_TEST_BIN is not configured")
        self.client_file.unlink(missing_ok=True)
        profile = self.root / "profile.conf"
        include = self.root / "auth.conf"
        profile.write_text("[General]\n#!include auth.conf\nloglevel=error\n[Rule]\nFINAL,DIRECT\n")
        with socket.socket() as reserve:
            reserve.bind(("127.0.0.1", 0))
            api_port = reserve.getsockname()[1]
        with socket.socket() as reserve:
            reserve.bind(("127.0.0.1", 0))
            mixed_port = reserve.getsockname()[1]
        include.write_text(f"[General]\nhttp-api=mock-secret=one@127.0.0.1:{api_port}\n")
        process = subprocess.Popen([
            binary, "--cache-dir", str(self.root / "cache"), "--state-dir", str(self.root / "state"),
            "--runtime-dir", str(self.runtime), "run", "--file", str(profile),
            "--mixed-port", str(mixed_port), "--no-profile-watch", "--api-socket",
            "--api-client-config", "--api-client-generation", "startup-one",
        ], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)

        def cleanup():
            if process.poll() is None:
                process.terminate()
            try:
                process.communicate(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.communicate(timeout=5)

        self.addCleanup(cleanup)
        deadline = time.monotonic() + 10
        while not self.client_file.exists():
            self.assertIsNone(process.poll(), f"Core exited with {process.returncode}")
            self.assertLess(time.monotonic(), deadline)
            time.sleep(0.02)
        return process, include, api_port

    def test_actual_core_export_survives_desired_file_edits(self):
        _, include, api_port = self.start_core()
        result = self.api()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(json.loads(result.stdout)["ok"])
        actual = self.client_file.read_bytes()
        include.write_text(f"[General]\nhttp-api=mock-secret=two@127.0.0.1:{api_port}\n")
        (self.root / "effective.conf").write_text("[General]\nhttp-api=unapplied@127.0.0.1:1\n")
        result = self.api()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(json.loads(result.stdout)["ok"])
        self.assertEqual(self.client_file.read_bytes(), actual)

    def test_actual_core_respawn_cannot_inherit_a_delayed_ready_response(self):
        first, _, _ = self.start_core()
        old_namespace = json.loads(self.client_file.read_bytes())["event_namespace"]
        context = json.loads(self.context_file.read_bytes())
        context.update(gateway_enabled="1", capture="tproxy")
        self.context_file.write_text(json.dumps(context))
        (self.runtime / "service-context.lock").touch()
        trace = self.root / "firewall-calls"
        trace.touch()
        entered = self.root / "response-held"
        release = self.root / "release-response"
        curl = self.bin / "curl"
        curl.write_text('''#!/usr/bin/env python3
import os, pathlib, subprocess, sys, time
result = subprocess.run([os.environ['CURL_BINARY'], *sys.argv[1:]],
    stdout=subprocess.PIPE, stderr=subprocess.PIPE, pass_fds=(3,))
if result.returncode == 0:
    pathlib.Path(os.environ['RESPONSE_HELD']).touch()
    while not pathlib.Path(os.environ['RELEASE_RESPONSE']).exists():
        time.sleep(0.02)
sys.stdout.buffer.write(result.stdout)
sys.stderr.buffer.write(result.stderr)
sys.exit(result.returncode)
''')
        for name, body in (
            ("logger", "exit 0\n"), ("pidof", "exit 0\n"),
            ("firewall", 'printf "%s\\n" "$1" >> "$FIREWALL_TRACE"\n'),
        ):
            path = self.bin / name
            path.write_text("#!/bin/sh\n" + body)
            path.chmod(0o755)
        environment = {
            **self.env,
            "SPIKE_TEST_ROOT": str(ROOT),
            "SPIKE_RUNTIME_CONTEXT": str(ROOT / "scripts/fixtures/runtime-context"),
            "SPIKE_API": str(ROOT / "spike/files/spike-api"),
            "SPIKE_FIREWALL": str(self.bin / "firewall"),
            "SPIKE_LOG_FILE": str(self.root / "guard.log"),
            "SPIKE_GATEWAY_GUARD_ONCE": "1",
            "FIREWALL_TRACE": str(trace),
            "RESPONSE_HELD": str(entered),
            "RELEASE_RESPONSE": str(release),
        }

        def start_guard():
            guard = subprocess.Popen([
                str(ROOT / "spike/files/spike-gateway-guard"), "startup-one",
            ], env=environment, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, start_new_session=True)

            def cleanup():
                try:
                    os.killpg(guard.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                guard.communicate(timeout=5)

            self.addCleanup(cleanup)
            return guard

        guard = start_guard()
        deadline = time.monotonic() + 10
        while not entered.exists():
            self.assertIsNone(guard.poll(), f"guard exited with {guard.returncode}")
            self.assertLess(time.monotonic(), deadline)
            time.sleep(0.02)
        first.terminate()
        first.communicate(timeout=10)
        self.start_core()
        new_namespace = json.loads(self.client_file.read_bytes())["event_namespace"]
        self.assertNotEqual(old_namespace, new_namespace)
        ready = self.runtime / "gateway-guard.ready"
        ready.write_text(f"startup-one {new_namespace}\n")
        release.touch()
        _, error = guard.communicate(timeout=10)
        self.assertEqual(guard.returncode, 0, error)
        self.assertEqual(trace.read_text(), "")
        self.assertEqual(ready.read_text(), f"startup-one {new_namespace}\n")

        ready.unlink()
        fresh = start_guard()
        _, error = fresh.communicate(timeout=10)
        self.assertEqual(fresh.returncode, 0, error)
        self.assertEqual(trace.read_text(), "apply\n")
        self.assertEqual(ready.read_text(), f"startup-one {new_namespace}\n")


if __name__ == "__main__":
    unittest.main()
