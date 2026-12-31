#!/bin/sh
# Lightweight sanity checks that do not need an OpenWrt buildroot.

set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
: "${SPIKE_APPLY_TEST_BIN:?set SPIKE_APPLY_TEST_BIN to a local Rust spike-apply binary}"
if [ ! -x "$SPIKE_APPLY_TEST_BIN" ]; then
	echo "SPIKE_APPLY_TEST_BIN must point to an executable file" >&2
	exit 1
fi
for runtime in python3 node; do
	if ! command -v "$runtime" >/dev/null 2>&1; then
		echo "$runtime is required to run scripts/check.sh" >&2
		exit 1
	fi
done
fail=0
python3 "$ROOT/scripts/i18n.py"
python3 "$ROOT/scripts/test_luci_release.py"
node "$ROOT/scripts/test_i18n.mjs"
node "$ROOT/scripts/test_apply_messages.mjs"
node "$ROOT/scripts/test_view_translations.mjs"

python3 "$ROOT/scripts/test_control_api_contract.py"
echo "ok  Control API contract"
python3 "$ROOT/scripts/test_gateway_contract.py"
echo "ok  gateway UI contract"
python3 "$ROOT/scripts/test_clients_contract.py"
python3 "$ROOT/scripts/test_client_policy_transaction.py"
echo "ok  LAN clients contract"
python3 "$ROOT/scripts/test_diagnostics_contract.py"
node "$ROOT/scripts/test_route_context.mjs"
node "$ROOT/scripts/test_group_batch_state.mjs"
node "$ROOT/scripts/test_group_batch_controls.mjs"
echo "ok  diagnostics contract"
python3 "$ROOT/scripts/test_task_recovery_contract.py"
python3 "$ROOT/scripts/test_observability_contract.py"
python3 "$ROOT/scripts/test_events_contract.py"
python3 "$ROOT/scripts/test_layout_contract.py"
python3 "$ROOT/scripts/test_navigation_contract.py"
python3 "$ROOT/scripts/test_settings_ownership_contract.py"
python3 "$ROOT/scripts/test_profile_workflow_contract.py"
python3 "$ROOT/scripts/test_destructive_actions_contract.py"
python3 "$ROOT/scripts/test_subscription_contract.py"
node "$ROOT/scripts/test_theme.mjs"
node "$ROOT/scripts/test_upload.mjs"
node "$ROOT/scripts/test_profile_transactions.mjs"
node "$ROOT/scripts/test_profile_checks.mjs"
node "$ROOT/scripts/test_confirmation_controls.mjs"
node "$ROOT/scripts/test_group_probe_paths.mjs"
node "$ROOT/scripts/test_acl.mjs"
node "$ROOT/scripts/test_active_snapshot_rpc.mjs"
node "$ROOT/scripts/test_runtime_rpc.mjs"
node "$ROOT/scripts/test_runtime_running.mjs"
node "$ROOT/scripts/test_control_schema_contract.mjs"
node "$ROOT/scripts/test_core_recovery_ui.mjs"
node "$ROOT/scripts/test_configuration_recovery_ui.mjs"
node "$ROOT/scripts/test_profile_recovery_ui.mjs"
node "$ROOT/scripts/test_status_admission.mjs"
node "$ROOT/scripts/test_status_refresh.mjs"
node "$ROOT/scripts/test_operations_controls.mjs"
node "$ROOT/scripts/test_empty_states.mjs"
node "$ROOT/scripts/test_format_rate.mjs"
node "$ROOT/scripts/test_module_updates.mjs"
node "$ROOT/scripts/test_dns_actions.mjs"
node "$ROOT/scripts/test_log_restart.mjs"
node "$ROOT/scripts/test_journal_controls.mjs"
node "$ROOT/scripts/test_event_actions.mjs"
node "$ROOT/scripts/test_panels.mjs"
node "$ROOT/scripts/test_throughput.mjs"
node "$ROOT/scripts/test_policy_probe.mjs"
node "$ROOT/scripts/test_provider_refresh_view.mjs"
node "$ROOT/scripts/test_connections_incremental.mjs"
node "$ROOT/scripts/test_connection_details.mjs"
node "$ROOT/scripts/test_connection_traffic.mjs"
node "$ROOT/scripts/test_connection_expansion.mjs"
python3 "$ROOT/scripts/test_core_channel_contract.py"

check_sh() {
	if ! sh -n "$1"; then
		echo "FAIL sh -n $1" >&2
		fail=1
	else
		echo "ok  sh -n $1"
	fi
}

check_sh "$ROOT/scripts/test-dns-mode.sh"
"$ROOT/scripts/test-dns-mode.sh"
echo "ok  DNS mode tests"

check_sh "$ROOT/spike/files/spike.init"
check_sh "$ROOT/scripts/test-init-recovery.sh"
"$ROOT/scripts/test-init-recovery.sh"
echo "ok  init recovery tests"
check_sh "$ROOT/scripts/test-init-proxy-auth.sh"
"$ROOT/scripts/test-init-proxy-auth.sh"
echo "ok  init proxy auth tests"
check_sh "$ROOT/scripts/test-client-policies.sh"
"$ROOT/scripts/test-client-policies.sh"
echo "ok  client policies tests"
python3 "$ROOT/scripts/test_startup_uci.py"
python3 "$ROOT/scripts/test_candidate_config.py"
check_sh "$ROOT/spike/files/spike-ctl"
check_sh "$ROOT/spike/files/spike-api"
check_sh "$ROOT/scripts/test-rpcd-acl.sh"
python3 "$ROOT/scripts/test_runtime_api.py"
python3 "$ROOT/scripts/test_control_transport.py"
check_sh "$ROOT/spike/files/spike-apply-launch"
python3 "$ROOT/scripts/test_configuration_recovery.py"
python3 "$ROOT/scripts/test_profile_recovery.py"
check_sh "$ROOT/scripts/test-profile-source-fingerprint.sh"
"$ROOT/scripts/test-profile-source-fingerprint.sh"
echo "ok  profile source fingerprint tests"
check_sh "$ROOT/scripts/test-apply-history.sh"
"$ROOT/scripts/test-apply-history.sh"
echo "ok  apply history tests"
check_sh "$ROOT/scripts/test-persistent-state.sh"
"$ROOT/scripts/test-persistent-state.sh"
echo "ok  persistent state tests"
check_sh "$ROOT/spike/files/spike-gateway-guard"
check_sh "$ROOT/spike/files/spike-runtime-context"
check_sh "$ROOT/spike/files/spike-state-migrate"
python3 "$ROOT/scripts/test_runtime_context.py"
check_sh "$ROOT/scripts/test-gateway-guard.sh"
"$ROOT/scripts/test-gateway-guard.sh"
echo "ok  gateway guard tests"
check_sh "$ROOT/scripts/test-preflight-listener-owner.sh"
"$ROOT/scripts/test-preflight-listener-owner.sh"
echo "ok  preflight listener owner tests"
check_sh "$ROOT/spike/files/scripts/firewall.include"
check_sh "$ROOT/scripts/test-firewall-include.sh"
"$ROOT/scripts/test-firewall-include.sh"
echo "ok  firewall include tests"
check_sh "$ROOT/spike/files/scripts/update-subscription.sh"
python3 "$ROOT/scripts/test_subscription_download.py"
python3 "$ROOT/scripts/test_subscription_update.py"
check_sh "$ROOT/spike/files/uci-defaults/99_spike"
check_sh "$ROOT/luci-app-spike/root/etc/uci-defaults/80_luci-spike"
check_sh "$ROOT/scripts/cross-build.sh"
check_sh "$ROOT/scripts/upload.sh"
check_sh "$ROOT/scripts/gateway-test/ssh-proxy.sh"
check_sh "$ROOT/scripts/gateway-test/probe.sh"
check_sh "$ROOT/scripts/gateway-test/run.sh"
check_sh "$ROOT/scripts/gateway-test/soak.sh"
check_sh "$ROOT/scripts/gateway-test/test.sh"

if "$ROOT/scripts/gateway-test/test.sh"; then
	echo "ok  gateway probe fixtures"
else
	echo "FAIL gateway probe fixtures" >&2
	fail=1
fi

if PYTHONDONTWRITEBYTECODE=1 python3 "$ROOT/scripts/gateway-test/test_grade.py"; then
	echo "ok  gateway grader tests"
else
	echo "FAIL gateway grader tests" >&2
	fail=1
fi
if PYTHONDONTWRITEBYTECODE=1 python3 "$ROOT/scripts/gateway-test/test_soak_grade.py"; then
	echo "ok  gateway soak grader tests"
else
	echo "FAIL gateway soak grader tests" >&2
	fail=1
fi

if command -v ucode >/dev/null 2>&1; then
	if ucode -c -o /dev/null "$ROOT/luci-app-spike/root/usr/share/rpcd/ucode/luci.spike"; then
		echo "ok  ucode -c luci.spike"
	else
		echo "FAIL ucode -c luci.spike" >&2
		fail=1
	fi
else
	echo "skip ucode (not installed)"
fi

required="
README.md
spike/Makefile
spike/files/spike.init
spike/files/spike.config
spike/files/profiles/example.conf
luci-app-spike/Makefile
luci-app-spike/htdocs/luci-static/resources/tools/spike.js
luci-app-spike/htdocs/luci-static/resources/tools/spike_dns.js
luci-app-spike/htdocs/luci-static/resources/tools/spike_group_batch.js
luci-app-spike/htdocs/luci-static/resources/tools/spike_journal.js
luci-app-spike/htdocs/luci-static/resources/tools/spike_module_updates.js
luci-app-spike/htdocs/luci-static/resources/tools/spike_provider_refresh.js
luci-app-spike/htdocs/luci-static/resources/tools/spike_tasks.js
luci-app-spike/htdocs/luci-static/resources/tools/spike_throughput.js
luci-app-spike/htdocs/luci-static/resources/view/spike/clients.js
luci-app-spike/htdocs/luci-static/resources/view/spike/config.js
luci-app-spike/htdocs/luci-static/resources/view/spike/connections.js
luci-app-spike/htdocs/luci-static/resources/view/spike/core.js
luci-app-spike/htdocs/luci-static/resources/view/spike/diagnostics.js
luci-app-spike/htdocs/luci-static/resources/view/spike/dns.js
luci-app-spike/htdocs/luci-static/resources/view/spike/events.js
luci-app-spike/htdocs/luci-static/resources/view/spike/gateway.js
luci-app-spike/htdocs/luci-static/resources/view/spike/groups.js
luci-app-spike/htdocs/luci-static/resources/view/spike/log.js
luci-app-spike/htdocs/luci-static/resources/view/spike/modules.js
luci-app-spike/htdocs/luci-static/resources/view/spike/operations.js
luci-app-spike/htdocs/luci-static/resources/view/spike/panels.js
luci-app-spike/htdocs/luci-static/resources/view/spike/policy_probe.js
luci-app-spike/htdocs/luci-static/resources/view/spike/profile.js
luci-app-spike/htdocs/luci-static/resources/view/spike/providers.js
luci-app-spike/htdocs/luci-static/resources/view/spike/scripts.js
luci-app-spike/htdocs/luci-static/resources/view/spike/status.js
luci-app-spike/htdocs/luci-static/resources/view/spike/throughput.js
luci-app-spike/root/usr/share/luci/menu.d/luci-app-spike.json
luci-app-spike/root/usr/share/rpcd/acl.d/luci-app-spike.json
luci-app-spike/root/usr/share/rpcd/ucode/luci.spike
"
for rel in $required; do
	if [ ! -e "$ROOT/$rel" ]; then
		echo "FAIL missing $rel" >&2
		fail=1
	fi
done

if [ "$fail" -ne 0 ]; then
	exit 1
fi
echo "all checks passed"
