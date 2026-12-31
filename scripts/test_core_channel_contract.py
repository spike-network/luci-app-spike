#!/usr/bin/env python3
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

config = (ROOT / "spike/files/spike.config").read_text()
core = (ROOT / "luci-app-spike/htdocs/luci-static/resources/view/spike/core.js").read_text()
rpc = (ROOT / "luci-app-spike/root/usr/share/rpcd/ucode/luci.spike").read_text()

for product in ("core", "luci"):
    assert f"option {product}_release_channel 'stable'" in config
    assert f"choices('{product}_release_channel'" in core
    assert f"{product}Channel.formvalue('main')" in core
    for action in ("install", "prepare"):
        assert f"submit_release('{product}', '{action}', request)" in rpc
assert "option update_auto_check '0'" in config
assert "option core_download_source 'auto'" in config
for channel in ("stable", "beta", "dev", "manual"):
    assert re.search(rf"\b{channel}: _\(", core)
assert "stable channel requires a stable Core version" in rpc
assert "beta channel does not accept build metadata" in rpc
assert "step == 'install' ? 'prepared:' + version : version" in rpc
assert "call_api('GET', '/spike/api')" in rpc
assert "minimum_supported_api_version" in core
assert "api_compatible" in core
assert "pending.spike?.length" in core

print("ok  Core release channel contract")
