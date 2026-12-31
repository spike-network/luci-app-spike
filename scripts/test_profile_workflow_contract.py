#!/usr/bin/env python3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
rpc = (ROOT / "luci-app-spike/root/usr/share/rpcd/ucode/luci.spike").read_text()
tools = (ROOT / "luci-app-spike/htdocs/luci-static/resources/tools/spike.js").read_text()
view = (ROOT / "luci-app-spike/htdocs/luci-static/resources/view/spike/profile.js").read_text()

assert "check_content:" in rpc
check_content = rpc.split("\tcheck_content:", 1)[1].split("\n\tlist_profiles:", 1)[0]
assert "mktemp /etc/spike/profiles/.spike-check-XXXXXX" in check_content
assert "unlink(path)" in check_content
assert "submit_apply" not in check_content
assert "callCheckContent" in tools and "checkContent:" in tools
assert "spike.checkContent(textarea.value)" in view
assert "beforeunload" in view
assert "editorDirty" in view
assert "editorLoaded" in view
assert "select.value !== this.editorName" in view
assert "Profile unavailable" in view
assert "Save profile" in view
assert "Save and apply" not in view
rendered_body = view.split("const body = E('div', { 'class': 'cbi-map' }", 1)[1]
assert rendered_body.index("editor,") < rendered_body.index("settingsNode")

print("ok  Profile draft workflow contract")
