#!/usr/bin/env python3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VIEWS = ROOT / "luci-app-spike/htdocs/luci-static/resources/view/spike"

checks = {
    "core.js": ("handleRollback", "Roll back Spike Core"),
    "modules.js": ("handleUninstall", "Uninstall module"),
    "log.js": ("handleClearServiceLog", "Permanently delete the lifecycle log"),
    "profile.js": ("subscriptionRollback", "Roll back subscription"),
}

for filename, (method, prompt) in checks.items():
    source = (VIEWS / filename).read_text()
    assert method in source, (filename, method)
    assert prompt in source, (filename, prompt)
    assert "ui.showModal" in source, filename

dns_actions = (ROOT / "luci-app-spike/htdocs/luci-static/resources/tools/spike_dns.js").read_text()
assert "ui.showModal" in dns_actions and "Flush DNS cache" in dns_actions
for filename in ["dns.js", "diagnostics.js"]:
    source = (VIEWS / filename).read_text()
    assert "handleFlush" in source and "dnsActions.confirmFlush" in source, filename
    assert "tools.spike_dns as dnsActions" in source, filename

print("ok  destructive action confirmations")
