#!/usr/bin/env python3
"""Run the rpcd plugin's in-process Control API client against a local server.

Needs a ucode interpreter with the fs and socket modules. Set SPIKE_TEST_UCODE
to the interpreter and SPIKE_TEST_UCODE_LIB to the directory holding its
modules (fs.so, socket.so); without them the test is skipped. The uci module
is replaced by a stub. The server listens on a Unix socket in a private
temporary directory, never on a TCP port.
"""

import json
import re
import os
from pathlib import Path
import shutil
import socket
import socketserver
import subprocess
import tempfile
import threading
import time
import unittest


ROOT = Path(__file__).resolve().parents[1]
RPC = ROOT / "luci-app-spike/root/usr/share/rpcd/ucode/luci.spike"
DRIVER = ROOT / "scripts/test_control_transport.uc"
UCODE = os.environ.get("SPIKE_TEST_UCODE") or shutil.which("ucode")
UCODE_LIB = os.environ.get("SPIKE_TEST_UCODE_LIB", "")
BEARER = "mock-secret"
NAMESPACE = "mock-runtime.1"


def response(status, body=b"", headers=None, reason="OK"):
    lines = [f"HTTP/1.1 {status} {reason}"]
    for name, value in (headers or {}).items():
        lines.append(f"{name}: {value}")
    return ("\r\n".join(lines) + "\r\n\r\n").encode() + body


def chunked(*parts):
    out = b""
    for index, part in enumerate(parts):
        extension = ";mock=1" if index == 0 else ""
        out += f"{len(part):x}{extension}\r\n".encode() + part + b"\r\n"
    return out + b"0\r\nMock-Trailer: 1\r\n\r\n"


class Handler(socketserver.BaseRequestHandler):
    def handle(self):
        data = b""
        while b"\r\n\r\n" not in data:
            piece = self.request.recv(65536)
            if not piece:
                return
            data += piece
        head, _, body = data.partition(b"\r\n\r\n")
        lines = head.decode().split("\r\n")
        method, path, version = lines[0].split(" ")
        headers = {}
        for line in lines[1:]:
            name, _, value = line.partition(":")
            headers[name.strip().lower()] = value.strip()
        length = int(headers.get("content-length", "0"))
        while len(body) < length:
            body += self.request.recv(65536)
        self.server.requests.append({
            "method": method, "path": path, "version": version,
            "headers": headers, "body": body.decode(),
        })
        send = self.request.sendall
        if path == "/spike/status":
            payload = json.dumps({"ok": True, "profile": "mock"}).encode()
            send(response(200, payload, {"Content-Length": len(payload)}))
        elif path == "/spike/ready":
            send(response(200, b'{"ok":true,"status":"ready","checks":[]}'))
        elif path == "/spike/panels":
            send(response(200, b'{"ok":true,"panels":[]}'))
        elif path == "/spike/echo":
            payload = json.dumps(self.server.requests[-1]).encode()
            send(response(200, payload, {"Content-Length": len(payload)}))
        elif path == "/spike/chunked":
            body = b'{"ok":true,"items":[' + b",".join(b"%d" % i for i in range(5000)) + b"]}"
            middle = len(body) // 2
            encoded = response(200, chunked(body[:middle], body[middle:]), {"Transfer-Encoding": "chunked"})
            for start in range(0, len(encoded), 777):
                send(encoded[start:start + 777])
        elif path == "/spike/close":
            send(response(200, b'{"ok":true,"delimited":"close"}'))
        elif path == "/spike/not-found":
            send(response(404, b"", {"Content-Length": 0}, "Not Found"))
        elif path == "/spike/unavailable":
            payload = b'{"error":"mock unavailable"}'
            send(response(503, payload, {"Content-Length": len(payload)}, "Service Unavailable"))
        elif path == "/spike/text":
            send(response(200, b"mock text", {"Content-Length": 9}))
        elif path == "/spike/continue":
            payload = b'{"ok":true,"continued":true}'
            send(b"HTTP/1.1 100 Continue\r\n\r\n" + response(200, payload, {"Content-Length": len(payload)}))
        elif path == "/spike/truncated":
            send(response(200, b'{"ok":tr', {"Content-Length": 100}))
        elif path == "/spike/partial-chunk":
            send(response(200, b'b\r\n{"ok":true}\r\n', {"Transfer-Encoding": "chunked"}))
        elif path == "/spike/non-object":
            send(response(200, b"[1,2,3]", {"Content-Length": 7}))
        elif path == "/spike/bad-chunk":
            send(response(200, b"zz\r\n{}\r\n0\r\n\r\n", {"Transfer-Encoding": "chunked"}))
        elif path == "/spike/oversized-chunk":
            # Advertise a chunk larger than CONTROL_BODY_LIMIT without sending its body;
            # the client must reject it immediately with 63 instead of buffering or timing out.
            send(response(200, b"2000001\r\n", {"Transfer-Encoding": "chunked"}))
            time.sleep(3)
        elif path == "/spike/garbage":
            send(b"MOCK GARBAGE\r\n\r\n")
        elif path == "/spike/slow":
            time.sleep(3)


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True

    def __init__(self, path):
        self.requests = []
        super().__init__(path, Handler)


@unittest.skipUnless(UCODE and UCODE_LIB, "set SPIKE_TEST_UCODE and SPIKE_TEST_UCODE_LIB to run the ucode client")
class ControlTransportTests(unittest.TestCase):
    def setUp(self):
        # Unix socket paths are short; keep the directory near the root.
        self.root = Path(tempfile.mkdtemp(prefix="spk-", dir="/tmp"))
        self.addCleanup(shutil.rmtree, self.root, True)
        self.runtime = self.root / "run"
        self.runtime.mkdir()
        self.stub = self.root / "stub"
        self.stub.mkdir()
        (self.stub / "uci.uc").write_text(
            "export function cursor() { return { load: () => true, unload: () => true, "
            "get: () => null, foreach: () => true }; };\n")
        self.logged = self.root / "logged"
        logger = self.stub / "logger"
        logger.write_text(f"#!/bin/sh\nprintf '%s\\n' \"$*\" >> '{self.logged}'\n")
        logger.chmod(0o755)
        api = self.stub / "spike-api"
        api.write_text("#!/bin/sh\nprintf '{\"ok\":true,\"fallback\":\"%s %s\"}' \"$1\" \"$2\"\n"
                       "[ \"${SPIKE_API_INCLUDE_STATUS:-0}\" = 1 ] && printf '\\n200'\nexit 0\n")
        api.chmod(0o755)
        self.write_context()
        self.write_client()
        self.server = Server(str(self.runtime / "control.sock"))
        thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def write_context(self, **changes):
        context = {"version": 1, "generation": "mock-generation", "enabled": "1", "gateway_enabled": "0",
                   "capture": "none", "tun_name": "spike0", "gateway_interface": "br-lan", **changes}
        (self.runtime / "service-context.json").write_text(json.dumps(context))

    def write_client(self, mode=0o600, **changes):
        client = {"format": "spike-local-control-client", "schema_version": 1,
                  "startup_generation": "mock-generation", "socket": str(self.runtime / "control.sock"),
                  "event_namespace": NAMESPACE, "bearer": BEARER, **changes}
        path = self.runtime / "control.sock.client.json"
        path.write_text(json.dumps(client))
        path.chmod(mode)

    def plugin(self, spike_api=None):
        source = RPC.read_text()
        replacements = [
            ("const RUNTIME_DIR = '/run/spike';", f"const RUNTIME_DIR = '{self.runtime}';"),
            ("const PROC_SELF = '/proc/self';", f"const PROC_SELF = '{self.root}';"),
            ("const CONTROL_TIMEOUT_MS = 15000;", "const CONTROL_TIMEOUT_MS = 1000;"),
            ("const SPIKE_API = '/usr/libexec/spike-api';", f"const SPIKE_API = '{spike_api or self.stub / 'spike-api'}';"),
            ("const SPIKE_APPLY = '/usr/libexec/spike-apply';", f"const SPIKE_APPLY = '{self.stub / 'spike-apply'}';"),
            ("const APPLY_CURRENT_FILE = '/run/spike/apply/current';", f"const APPLY_CURRENT_FILE = '{self.runtime / 'current'}';"),
            ("[ 'logger', ", f"[ '{self.stub / 'logger'}', "),
            ("return { 'luci.spike': methods };",
             "return { 'luci.spike': methods, call_api, control_transport };"),
        ]
        for before, after in replacements:
            self.assertEqual(source.count(before), 1, before)
            source = source.replace(before, after)
        path = self.root / "plugin.uc"
        path.write_text(source)
        return path

    def run_cases(self, cases, with_socket=True, spike_api=None, env=None):
        modules = self.root / ("modules" if with_socket else "modules-without-socket")
        if not modules.exists():
            modules.mkdir()
            for name in ["fs.so"] + (["socket.so"] if with_socket else []):
                (modules / name).symlink_to(Path(UCODE_LIB) / name)
        cases_file = self.root / "cases.json"
        cases_file.write_text(json.dumps(cases))
        result = subprocess.run(
            [UCODE, "-L", f"{modules}/*.so", "-L", f"{self.stub}/*.uc", str(DRIVER),
             str(self.plugin(spike_api)), str(cases_file)],
            capture_output=True, text=True, timeout=60, env={**os.environ, **(env or {})})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn(BEARER, result.stderr)
        return json.loads(result.stdout)

    def call(self, path, method="GET", body=None, include_status=False, namespace=None):
        output = self.run_cases([{"method": method, "path": path, "body": body,
                                  "include_status": include_status, "namespace": namespace}])
        self.assertEqual(output["transport"], "socket")
        return output["results"][0]

    def test_request_headers_and_body(self):
        echo = self.call("/spike/echo", "PUT", {"mode": "rule"})
        self.assertEqual(echo["method"], "PUT")
        self.assertEqual(echo["path"], "/spike/echo")
        self.assertEqual(echo["version"], "HTTP/1.1")
        self.assertEqual(json.loads(echo["body"]), {"mode": "rule"})
        headers = echo["headers"]
        self.assertEqual(headers["authorization"], f"Bearer {BEARER}")
        self.assertEqual(headers["accept"], "application/json")
        self.assertEqual(headers["spike-control-api-version"], "1")
        self.assertEqual(headers["spike-control-runtime-namespace"], NAMESPACE)
        self.assertEqual(headers["content-type"], "application/json")
        self.assertEqual(headers["content-length"], str(len(echo["body"])))
        plain = self.call("/spike/echo")
        self.assertNotIn("content-type", plain["headers"])
        self.assertNotIn("content-length", plain["headers"])
        self.write_client(bearer=None)
        self.assertNotIn("authorization", self.call("/spike/echo")["headers"])

    def test_response_framing(self):
        self.assertEqual(self.call("/spike/status"), {"ok": True, "profile": "mock"})
        self.assertEqual(self.call("/spike/chunked")["items"], list(range(5000)))
        self.assertEqual(self.call("/spike/close"), {"ok": True, "delimited": "close"})
        self.assertEqual(self.call("/spike/continue"), {"ok": True, "continued": True})
        self.assertEqual(self.call("/spike/status", include_status=True)["http_status"], 200)

    def test_rpc_wrappers_resolve_helpers_in_ucode(self):
        ready, status, panels = self.run_cases([
            {"rpc": "ready"}, {"rpc": "status"}, {"rpc": "panels"},
        ])["results"]
        for result in (ready, status, panels):
            self.assertTrue(result["ok"])
            self.assertEqual(result["event_namespace"], NAMESPACE)
        self.assertEqual(ready["status"], "ready")
        self.assertEqual(ready["http_status"], 200)
        self.assertEqual(status["profile"], "mock")
        self.assertEqual(panels["panels"], [])

    def test_configuration_diff_reads_snapshot_in_ucode(self):
        apply = self.stub / "spike-apply"
        apply.write_text("""#!/bin/sh
case "$1" in
snapshot-read) echo mock-digest > "$2/active.source.fingerprint" ;;
source-fingerprint) echo mock-digest ;;
*) exit 1 ;;
esac
""")
        apply.chmod(0o755)
        diff, = self.run_cases([{"rpc": "configuration_diff"}])["results"]
        self.assertTrue(diff["ok"], diff)
        self.assertTrue(diff["in_sync"])
        self.assertEqual(diff["changes"], [])

    def test_error_mapping_matches_curl_path(self):
        self.assertEqual(self.call("/spike/not-found", include_status=True),
                         {"ok": False, "error": "empty response", "http_status": 404})
        self.assertEqual(self.call("/spike/not-found"), {"ok": False, "error": "empty response"})
        self.assertEqual(self.call("/spike/unavailable", include_status=True),
                         {"error": "mock unavailable", "http_status": 503})
        self.assertEqual(self.call("/spike/text"),
                         {"ok": False, "error": "invalid JSON from spike", "raw": "mock text"})
        self.assertEqual(self.call("/spike/truncated", include_status=True),
                         {"ok": False, "error": "invalid JSON from spike", "raw": '{"ok":tr', "exit_code": 18,
                          "http_status": 200})
        self.assertEqual(self.call("/spike/partial-chunk", include_status=True),
                         {"ok": False, "error": "command exited 18", "exit_code": 18, "http_status": 200})
        self.assertEqual(self.call("/spike/partial-chunk"),
                         {"ok": False, "error": "command exited 18", "exit_code": 18})
        self.assertEqual(self.call("/spike/non-object", include_status=True),
                         {"ok": False, "error": "invalid JSON from spike", "raw": "[1,2,3]", "http_status": 200})
        self.assertEqual(self.call("/spike/bad-chunk"),
                         {"ok": False, "error": "command exited 56", "exit_code": 56})
        self.assertEqual(self.call("/spike/garbage", include_status=True),
                         {"ok": False, "error": "command exited 1", "exit_code": 1, "http_status": 0})
        started = time.monotonic()
        self.assertEqual(self.call("/spike/slow", include_status=True),
                         {"ok": False, "error": "command exited 28", "exit_code": 28, "http_status": 0})
        self.assertLess(time.monotonic() - started, 2.5)
        self.assertEqual(self.call("/spike/bad path"), {"ok": False, "error": "command exited 3", "exit_code": 3})

    def test_oversized_chunk_rejected_before_buffering(self):
        started = time.monotonic()
        self.assertEqual(
            self.call("/spike/oversized-chunk", include_status=True),
            {"ok": False, "error": "command exited 63", "exit_code": 63, "http_status": 200},
        )
        self.assertLess(time.monotonic() - started, 0.8)

    def test_connection_preconditions(self):
        unavailable = {"ok": False, "error": "command exited 1", "exit_code": 1}
        self.assertEqual(self.call("/spike/echo", namespace="mock-other"), unavailable)
        self.assertEqual(self.call("/spike/echo", namespace=NAMESPACE)["path"], "/spike/echo")
        for mode in (0o644, 0o640, 0o4600):
            self.write_client(mode=mode)
            self.assertEqual(self.call("/spike/echo"), unavailable, oct(mode))
        self.write_client(startup_generation="mock-stale")
        self.assertEqual(self.call("/spike/echo"), unavailable)
        self.write_client(socket=str(self.root / "elsewhere.sock"))
        self.assertEqual(self.call("/spike/echo"), unavailable)
        self.write_client(event_namespace="mock/namespace")
        self.assertEqual(self.call("/spike/echo"), unavailable)
        self.write_client(event_namespace="mock\u0000namespace")
        self.assertEqual(self.call("/spike/echo"), unavailable)
        self.write_client()
        self.write_context(capture="mock")
        self.assertEqual(self.call("/spike/echo"), unavailable)
        self.write_context()
        self.write_client(bearer="mock\nsecret")
        self.assertEqual(self.call("/spike/echo", include_status=True),
                         {"ok": False, "error": "command exited 2", "exit_code": 2, "http_status": None})
        self.write_client()
        self.server.shutdown()
        self.server.server_close()
        (self.runtime / "control.sock").unlink()
        self.assertEqual(self.call("/spike/echo", include_status=True),
                         {"ok": False, "error": "command exited 7", "exit_code": 7, "http_status": 0})
        # Only the request with the matching namespace reached the server.
        self.assertEqual(len([r for r in self.server.requests if r["path"] == "/spike/echo"]), 1)

    def test_results_match_the_curl_path(self):
        # The real spike-api and curl, addressed at the same socket directly.
        if not shutil.which("curl"):
            self.skipTest("curl not installed")
        paths = ["/spike/status", "/spike/chunked", "/spike/close", "/spike/continue", "/spike/not-found",
                 "/spike/unavailable", "/spike/text", "/spike/truncated", "/spike/bad-chunk",
                 "/spike/garbage", "/spike/slow"]
        cases = [{"method": method, "path": path, "include_status": include_status,
                  "body": {"mode": "rule"} if method == "POST" else None}
                 for path in paths for include_status in (False, True) for method in ("GET", "POST")]
        native = self.run_cases(cases)
        fd_directory = "/proc/self/fd" if Path("/proc/self/fd").is_dir() else "/dev/fd"
        curl = self.run_cases(cases, with_socket=False, spike_api=ROOT / "spike/files/spike-api", env={
            "SPIKE_SOCKET": str(self.runtime / "control.sock"), "SPIKE_API_TIMEOUT": "1",
            "SPIKE_API_BEARER": BEARER, "SPIKE_API_FD_DIRECTORY": fd_directory,
        })
        self.assertEqual(native["transport"], "socket")
        self.assertEqual(curl["transport"], "curl-fallback")
        mismatches = [(case, left, right) for case, left, right in zip(cases, native["results"], curl["results"])
                      if left != right]
        self.assertEqual(mismatches, [])
        sent = [r for r in self.server.requests if r["path"] == "/spike/status" and r["method"] == "POST"]
        self.assertEqual({r["body"] for r in sent}, {'{ "mode": "rule" }'})
        self.server.shutdown()
        self.server.server_close()
        (self.runtime / "control.sock").unlink()
        missing = [{"method": "GET", "path": "/spike/status", "include_status": True}]
        self.assertEqual(self.run_cases(missing)["results"], self.run_cases(missing, with_socket=False,
            spike_api=ROOT / "spike/files/spike-api", env={"SPIKE_SOCKET": str(self.runtime / "control.sock"),
                 "SPIKE_API_FD_DIRECTORY": fd_directory})["results"])

    def test_fallback_without_socket_module_is_logged_once(self):
        cases = [{"method": "GET", "path": "/spike/status", "include_status": True},
                 {"method": "GET", "path": "/spike/ready"}]
        output = self.run_cases(cases, with_socket=False)
        self.assertEqual(output["transport"], "curl-fallback")
        self.assertEqual(output["results"], [
            {"ok": True, "fallback": "GET /spike/status", "http_status": 200},
            {"ok": True, "fallback": "GET /spike/ready"},
        ])
        notices = self.logged.read_text().splitlines()
        self.assertEqual(len(notices), 1)
        self.assertIn("socket module unavailable", notices[0])
        self.assertEqual(self.server.requests, [])


def section(source, start, end):
    begin = source.index(start)
    return source[begin:source.index(end, begin)]


class ControlTransportSourceTests(unittest.TestCase):
    """Checks that hold without an interpreter; the runtime tests above are the real gate."""

    def setUp(self):
        self.source = RPC.read_text()
        self.transport = section(self.source, "// Control API transport.", "\nfunction ctl_connection(")
        self.call_api = section(self.source, "function call_api(", "\nfunction ctl_json(")

    def test_socket_module_is_optional_at_runtime(self):
        # A compile-time import of a missing module would stop the whole plugin from loading.
        self.assertNotRegex(self.source, r"import[^;]*from\s+'socket'")
        self.assertIn("control_socket_module = require('socket');", self.transport)
        self.assertRegex(self.transport, r"try \{\n\t\t\tcontrol_socket_module = require\('socket'\);\n\t\t\}\n\t\tcatch")

    def test_call_api_forks_only_in_the_fallback(self):
        self.assertIn("if (control_socket())\n\t\t\tresult = control_request(", self.call_api)
        fallback = self.call_api[self.call_api.index("else {"):]
        self.assertIn("control_fallback_notice();", fallback)
        self.assertIn("legacy_api_request(", fallback)
        self.assertNotIn("run(", self.transport)
        self.assertNotIn("popen(", self.transport)
        self.assertIn("control_transport: control_transport(),", self.source)

    def test_fallback_notice_is_logged_once_without_secrets(self):
        notice = section(self.source, "function control_fallback_notice(", "\nfunction control_json_file(")
        self.assertIn("if (control_fallback_logged)\n\t\treturn;", notice)
        self.assertIn("system([ 'logger', '-t', 'luci.spike'", notice)
        self.assertNotIn("bearer", notice)
        self.assertNotIn(" + ", notice)

    def test_request_carries_the_spike_api_headers(self):
        request = section(self.source, "function control_request(", "\nfunction ctl_connection(")
        for header in ("Accept: application/json", "Spike-Control-Api-Version: 1",
                       "Spike-Control-Runtime-Namespace: ", "Authorization: Bearer ",
                       "Content-Type: application/json", "Content-Length: ", "Connection: close"):
            self.assertIn(header, request)
        cli = (ROOT / "spike/files/spike-api").read_text()
        for header in ("Accept:application/json", "Spike-Control-Api-Version:1", "Spike-Control-Runtime-Namespace:",
                       "Authorization: Bearer", "Content-Type:application/json"):
            self.assertIn(header, cli)
        self.assertIn('TIMEOUT="${SPIKE_API_TIMEOUT:-15}"', cli)
        self.assertIn("const CONTROL_TIMEOUT_MS = 15000;", self.transport)

    def test_bearer_never_reaches_logs_or_errors(self):
        for line in self.transport.splitlines():
            if "bearer" in line:
                self.assertNotRegex(line, r"\b(warn|print|system|die|error)\(", line)

    def test_patterns_are_posix_extended(self):
        # ucode compiles regex literals with POSIX regcomp: no lazy quantifiers or hex escapes.
        patterns = re.findall(r"match\([^,]+, (/.*?/)[a-z]*\)", self.transport)
        self.assertGreater(len(patterns), 8)
        for pattern in patterns:
            self.assertNotRegex(pattern, r"[*+?]\?|\\x|\\d|\\s", pattern)

    def test_chunked_body_limit_checked_before_buffering(self):
        chunked_block = section(self.transport, "if (chunked) {", "\n\tif (content_length != null)")
        zero_check = chunked_block.index("if (chunk == 0)")
        limit_check = chunked_block.index("if (chunk > CONTROL_BODY_LIMIT - size)\n\t\t\t\treturn fail(63);")
        buffer_loop = chunked_block.index("while (length(pending) < line_end + 2 + chunk + 2)")
        self.assertLess(zero_check, limit_check)
        self.assertLess(limit_check, buffer_loop)

    def test_package_depends_on_the_socket_module(self):
        makefile = (ROOT / "luci-app-spike/Makefile").read_text()
        self.assertRegex(makefile, r"(?m)^LUCI_DEPENDS:=.*\+ucode-mod-socket\b")


if __name__ == "__main__":
    unittest.main()
