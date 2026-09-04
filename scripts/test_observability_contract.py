#!/usr/bin/env python3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
log = (ROOT / "luci-app-spike/htdocs/luci-static/resources/view/spike/log.js").read_text()

assert "Download support bundle" in log
assert "Promise.allSettled" in log
assert "spike.logs(200)" in log
assert "schema_version: 1" in log
assert "MAX_PROVIDER_TASKS" not in log
assert "Bearer|Basic" in log
assert "<uuid>" in log
assert "<ip>" in log
assert "connection_id" in log
assert "policy_chain" in log
assert "source_ip" in log
assert "Service lifecycle log" in log
assert "Runtime structured log" in log
assert "spike-service-log-keyword" in log
assert 'id: "spike-service-log-match"' in log
assert 'id: "spike-log-match"' in log
assert 'id: "spike-service-log-order"' in log
assert 'id: "spike-log-order"' in log
assert "Newest first" in log
assert "Oldest first" in log
assert "sortApiLog(" in log
assert "handleClearView" in log
assert "apiLogFloor" in log
assert "appendFileLog(" in log
assert "handleClearServiceLog" in log
assert "spike.clearLog()" in log
assert "Clear current view only hides logs loaded in this browser" in log
assert "Runtime log levels do not filter this source" in log

print("ok  observability contract")
