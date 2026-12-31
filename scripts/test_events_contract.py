#!/usr/bin/env python3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
rpc = (ROOT / "luci-app-spike/root/usr/share/rpcd/ucode/luci.spike").read_text()
tools = (ROOT / "luci-app-spike/htdocs/luci-static/resources/tools/spike.js").read_text()
view = (ROOT / "luci-app-spike/htdocs/luci-static/resources/view/spike/events.js").read_text()

assert "events:" in rpc and "/spike/events?limit=" in rpc
assert "callEvents" in tools and "events: function" in tools
for field in ("category", "severity", "summary", "action"):
    assert field in view
journal = (ROOT / "luci-app-spike/htdocs/luci-static/resources/tools/spike_journal.js").read_text()
assert "event.kind !== 'log'" in journal and "this.journal.update(data, 'events')" in view
assert "spike-events-table" in view
assert "No action required" in view
assert "event.details || event.context || event.data" in view
assert "handleSaveApply: null" in view
assert "handleSave: null" in view
assert "handleReset: null" in view
assert ".catch(() => null)" in view
assert "path += '&exclude_logs=true'" in rpc
assert "spike.events(500, '', '', true)" in view
assert "'severity', 'exclude_logs'" in tools
print("event center contract tests passed")
