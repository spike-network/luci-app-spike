#!/usr/bin/env python3
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

config = (ROOT / "spike/files/spike.config").read_text()
core = (ROOT / "luci-app-spike/htdocs/luci-static/resources/view/spike/core.js").read_text()
rpc = (ROOT / "luci-app-spike/root/usr/share/rpcd/ucode/luci.spike").read_text()
apply = (ROOT / "spike/files/spike-apply").read_text()

assert "option core_release_channel 'stable'" in config
for channel in ("stable", "beta", "manual"):
    assert re.search(rf"coreChannel\.value\([\"']{channel}[\"']", core)
    assert f"{channel})" in apply
assert "stable channel requires a stable Core version" in rpc
assert "beta channel does not accept build metadata" in rpc
assert "stable channel requires a stable Core version" in apply
assert "beta channel does not accept build metadata" in apply
assert "call_api('GET', '/spike/api')" in rpc
assert "minimum_supported_api_version" in core
assert "api_compatible" in core
assert "coreChannelOption?.formvalue('main')" in core
assert "channel !== appliedChannel" in core

print("ok  Core release channel contract")
