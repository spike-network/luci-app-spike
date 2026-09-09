#!/usr/bin/env python3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
views = ROOT / "luci-app-spike/htdocs/luci-static/resources/view/spike"
general = (views / "config.js").read_text()
gateway = (views / "gateway.js").read_text()
profile = (views / "profile.js").read_text()
core = (views / "core.js").read_text()

for field in (
    '"profile"', '"capture"', '"dns_mode"', '"gateway_enabled"',
    '"core_release_channel"', '"core_download_source"', '"core_github_token"',
):
    assert field not in general

for field in (
    "'capture'", "'dns_mode'", "'gateway_enabled'", "'gateway_interface'",
    "'tun_name'", "'tun_mtu'", "'tproxy_port'", "'disable_skip_proxy'",
):
    assert field in gateway

assert "'profile'" in profile
for field in ("'core_release_channel'", "'core_download_source'", "'core_github_token'"):
    assert field in core

assert "handleSaveApply" in core
assert "handleSave: null" not in core

print("ok  settings ownership contract")
