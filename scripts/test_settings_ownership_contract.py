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
assert "no_profile_watch" not in general

init = (ROOT / "spike/files/spike.init").read_text()
defaults = (ROOT / "luci-app-spike/root/etc/uci-defaults/80_luci-spike").read_text()
assert "procd_append_param command --no-profile-watch" in init
assert 'config_get_bool no_profile_watch' not in init
assert 'procd_set_param reload_signal HUP' not in init
assert 'procd_set_param file "$profile_file"' not in init
assert 'procd_add_reload_interface_trigger "lan"' not in init
assert 'procd_add_interface_trigger "interface.*" "lan" /etc/init.d/spike refresh_gateway' in init
assert '"$SPIKE_ETC/scripts/firewall.include" apply' in init
assert '[ ! -f "$STOPPING_FILE" ] || return 0' in init
assert "uci -q delete spike.main.no_profile_watch" in defaults
assert 'mode="${SPIKE_STARTUP_CONFIG:-applied}"' in init
assert 'load_applied_uci "$applied_dir/spike"' in init
assert 'UCI_CONFIG_DIR="" config_load "$descriptors/3" 3< "$source"' in init
assert 'run_file="$(restore_applied_effective)"' in init
assert init.count('if ! load_startup_config; then') == 2
assert init.count('log "failed to load startup configuration"') == 2

apply = (ROOT / "spike/files/spike-apply").read_text()
rpc = (ROOT / "luci-app-spike/root/usr/share/rpcd/ucode/luci.spike").read_text()
assert 'source-fingerprint)' in apply
assert 'profile_source_fingerprint >' not in apply
assert apply.count('record_active_state "$candidate_fingerprint" || return') == 5
assert 'Recording the active configuration failed' in apply
assert 'hot_reload || return 1' in apply
assert 'read_api_bearer' not in apply
assert 'if [ "$requested" = "restart" ]; then\n\t\trestart_active_runtime' in apply
assert "Restarting the last applied runtime snapshot" in apply
assert 'SPIKE_STARTUP_CONFIG=applied "$SPIKE_INIT" restart' in apply
assert "ubus call service signal" not in apply
assert "wait_restarted" not in apply
assert apply.count('start_candidate_runtime >>') == 3
assert 'SPIKE_STARTUP_CONFIG=desired "$SPIKE_INIT" start' not in apply
assert "ACTIVE_SOURCE_FINGERPRINT" in rpc
assert "SPIKE_APPLY + ' source-fingerprint'" in rpc
assert "field: 'profile_source'" in rpc

print("ok  settings ownership contract")
