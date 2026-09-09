#!/usr/bin/env python3
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
menu = json.loads(
    (ROOT / "luci-app-spike/root/usr/share/luci/menu.d/luci-app-spike.json").read_text()
)

primary = {
    path: item["title"]
    for path, item in menu.items()
    if path.count("/") == 3 and item.get("title")
}
assert primary == {
    "admin/services/spike/status": "Overview",
    "admin/services/spike/groups": "Policies",
    "admin/services/spike/traffic": "Traffic",
    "admin/services/spike/resources": "Profiles",
    "admin/services/spike/settings": "Settings",
    "admin/services/spike/troubleshooting": "Troubleshooting",
}

for legacy in (
    "connections", "clients", "profile", "providers", "modules", "config",
    "gateway", "core", "diagnostics", "events", "log", "dns", "operations",
    "scripts",
):
    item = menu[f"admin/services/spike/{legacy}"]
    assert "title" not in item
    assert item["action"]["type"] == "alias"

print("ok  navigation contract")
