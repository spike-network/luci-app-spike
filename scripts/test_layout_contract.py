#!/usr/bin/env python3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "luci-app-spike/htdocs/luci-static/resources"
css = (ASSETS / "spike.css").read_text()
groups = (ASSETS / "view/spike/groups.js").read_text()
status = (ASSETS / "view/spike/status.js").read_text()
diagnostics = (ASSETS / "view/spike/diagnostics.js").read_text()

assert "--spike-control-height" in css
assert ".spike-field," in css
assert ".spike-control-wide" in css
assert ".spike-check-field" in css
assert "grid-template-columns: minmax(11rem, 24%) minmax(0, 1fr)" in css
assert "@media (max-width: 480px)" in css
assert "cbi-section spike-filter-bar" in groups
assert "spike-field-grow" in groups
assert "spike-filter-bar spike-outbound-controls" in status
assert "Global policy" in status
assert "margin-right:8px" not in diagnostics
assert 'class: "spike-group-list"' in groups
assert "spike-group-search" in groups
assert 'class: "spike-member-list"' in groups
assert 'class: "spike-member-row%s"' in groups
assert 'class: "spike-member-choice"' in groups
assert 'class: "spike-member-latency"' in groups
assert 'class: "spike-group-test%s"' in groups
assert "this.taskBox" not in groups
assert "handleAuto" not in groups
assert "if (resultsChanged) this.renderGroups()" not in groups
assert "this.syncTestState()" in groups
assert "grid-template-columns: repeat(auto-fit, minmax(min(17rem, 100%), 1fr))" in css
assert "flex-direction: column" in css
assert ".spike-member-choice" in css
assert ".spike-member-latency.is-testing" in css
assert ".spike-member-row:hover .spike-member-latency.is-empty" in css
assert "--spike-control-surface" in css
assert "box-sizing: border-box" in css

print("ok  layout contract")
