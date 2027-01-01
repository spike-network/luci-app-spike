#!/usr/bin/env python3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "luci-app-spike/htdocs/luci-static/resources"
css = (ASSETS / "spike.css").read_text()
assert 'design-tokens.css' not in css  # Both stylesheets use the resource revision in ensureDesign().
tokens = (ASSETS / "design-tokens.css").read_text()
assert '--sd-text-small: 13px' in tokens
assert ':root.spike-theme-dark' in tokens
assert 'resources/design-tokens.css' in (ROOT / "scripts/upload.sh").read_text()
latency_css = css.split(".spike-app button.spike-member-latency {", 1)[1].split("}", 1)[0]
groups = (ASSETS / "view/spike/groups.js").read_text()
status = (ASSETS / "view/spike/status.js").read_text()
desktop_member_grid = css.split(".spike-member-list {", 1)[1].split("}", 1)[0]
three_column_member_grid = css.split("@media (max-width: 1200px)", 1)[1].split(
    "@media", 1
)[0]
two_column_member_grid = css.split("@media (max-width: 900px)", 1)[1].split(
    "@media", 1
)[0]
single_column_member_grid = css.split("@media (max-width: 600px)", 1)[1].split(
    "@media", 1
)[0]

assert "--spike-control-height" in css
form_row = css.split(".spike-app .cbi-value {", 1)[1].split("}", 1)[0]
assert "--spike-control-height: 2rem" in form_row
assert "margin: 0;" in form_row
assert "padding: 0.35rem 0;" in form_row
assert ".spike-app .cbi-value .cbi-value-title" in css
wizard = css.split(".spike-app .spike-gateway-wizard {", 1)[1].split("}", 1)[0]
assert "padding: 0.75rem 1rem;" in wizard
assert "margin: 0 0 1.25rem;" in wizard
assert ".spike-field," in css
assert ".spike-control-wide" in css
assert ".spike-check-field" in css
assert "grid-template-columns: minmax(11rem, 24%) minmax(0, 1fr)" in css
assert "@media (max-width: 480px)" in css
assert "cbi-section spike-filter-bar" in groups
assert "spike-field-grow" in groups
assert '"Operation failed"' in status
assert '"Readiness needs attention"' in status
assert "spike-summary-grid" in status
assert "Global policy" in status
assert 'class: "spike-group-list"' in groups
assert "spike-group-search" in groups
assert 'class: "spike-member-list"' in groups
assert 'class: "spike-member-row%s%s%s"' in groups
assert 'class: "spike-member-choice"' in groups
assert 'role: action !== "none" ? "button" : null' in groups
assert 'tabindex: action !== "none" ? "0" : null' in groups
assert 'class: "spike-member-latency"' in groups
assert 'class: "spike-group-test%s"' in groups
assert 'activeTask ? _("Cancel") : _("Test all")' in groups
assert '_("Resume automatic selection")' in groups
assert '_("Keep on top")' in groups
assert 'class: "spike-group-current"' in groups
assert 'class: "spike-group-selection-basis"' in groups
assert "grid-template-columns: repeat(4, minmax(0, 1fr))" in desktop_member_grid
assert "grid-template-columns: repeat(3, minmax(0, 1fr))" in three_column_member_grid
assert "grid-template-columns: repeat(2, minmax(0, 1fr))" in two_column_member_grid
assert "grid-template-columns: minmax(0, 1fr)" in single_column_member_grid
assert "flex-direction: column" in css
assert ".spike-member-choice" in css
assert ".spike-member-row.is-actionable:hover" in css
assert "box-shadow: inset 2px 0 0 var(--spike-cyan)" in css
assert ".spike-member-latency.is-testing" in css
assert ".spike-member-row:hover .spike-member-latency.is-empty" in css
assert 'content: "\\26a1"' in css
assert "border: 0 !important" in latency_css
assert "border-radius: 0 !important" in latency_css
assert "background: transparent !important" in latency_css
assert ".spike-app button.spike-member-latency:hover" in css
assert "border-radius: 6px !important" in css
assert "box-shadow: inset 0 0 0 1px var(--spike-compact-line) !important" in css
assert "font-size: 0.9rem" in css
assert "--spike-control-surface" in css
assert "box-sizing: border-box" in css
assert "radial-gradient" not in css
assert "backdrop-filter" not in css
assert "@media (prefers-color-scheme: dark)" not in css
assert ":root.spike-theme-dark .spike-app" in css
assert "font-size: clamp(" not in css
assert '"btn-restart"' in status
assert 'navLink("troubleshooting/operations", _("Activity")' in status
assert '_("Apply configuration")' in status
assert "Apply configuration builds and validates the runtime configuration" in status
assert '_("Restart service")' in status
assert "table-layout: fixed" in css
assert "min-width: 760px" not in css
assert ".spike-preflight-grid" in css
assert ".spike-events-table td::before" in css
provider_error = css.split(".spike-provider-source-path,", 1)[1].split("}", 1)[0]
assert ".spike-provider-error," in provider_error
assert "overflow: hidden" in provider_error
assert "text-overflow: ellipsis" in provider_error
assert "white-space: nowrap" in provider_error
assert "font-variant-numeric: tabular-nums" in css.split(".spike-app {", 1)[1].split("}", 1)[0]
summary = css.split(".spike-summary-value {", 1)[1].split("}", 1)[0]
assert "white-space: nowrap" not in summary and "text-overflow: ellipsis" not in summary
assert "overflow-wrap: anywhere" in css.split(".spike-summary-card {", 1)[1].split("}", 1)[0]
assert "--spike-control-height: var(--sd-touch-height)" in single_column_member_grid

print("ok  layout contract")
