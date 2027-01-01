'use strict';
'require baseclass';
'require rpc';
'require uci';
'require ui';

const callRCList = rpc.declare({
	object: 'rc',
	method: 'list',
	params: ['name'],
	expect: { '': {} }
});

const declareSpike = (method, params) => rpc.declare({
	object: 'luci.spike',
	method,
	params: params || []
});

const callVersion = declareSpike('version');
const callRunning = declareSpike('running');
const callSettingsSummary = declareSpike('settings_summary');
const callApplySubmit = declareSpike('apply_submit', ['action']);
const callApplyReserve = declareSpike('apply_reserve');
const callApplyConfirm = declareSpike('apply_confirm', ['id']);
const callApplyStatus = declareSpike('apply_status', ['id']);
const callApplyHistory = declareSpike('apply_history', ['limit']);
const callConfigurationDiff = declareSpike('configuration_diff');
const callGatewayStatus = declareSpike('gateway_status');
const callGatewayPreflight = declareSpike('gateway_preflight');
const callCaptureRecover = declareSpike('capture_recover');
const callCoreStatus = declareSpike('core_status');
const callUpdateStatus = declareSpike('update_status');
const callCheckUpdates = declareSpike('check_updates');
const callCorePrepare = declareSpike('core_prepare', ['version']);
const callCoreInstall = declareSpike('core_install', ['version']);
const callCoreRollback = declareSpike('core_rollback');
const callLuciPrepare = declareSpike('luci_prepare', ['version']);
const callLuciInstall = declareSpike('luci_install', ['version']);
const callLuciRollback = declareSpike('luci_rollback');
const callApplyPrepare = declareSpike('apply_prepare', ['version']);
const callApplyInstall = declareSpike('apply_install', ['version']);
const callApplyRollback = declareSpike('apply_rollback');
const callStatus = declareSpike('status');
const callReady = declareSpike('ready');
const callMetrics = declareSpike('metrics');
const callGroups = declareSpike('groups');
const callGroupSelect = declareSpike('group_select', ['group', 'member']);
const callGroupAuto = declareSpike('group_auto', ['group']);
const callPolicyAvoid = declareSpike('policy_avoid', ['action', 'policy']);
const callGroupTestContext = declareSpike('group_test_context');
const callGroupTest = declareSpike('group_test', ['group', 'member', 'namespace']);
const callGroupTestTask = declareSpike('group_test_task', ['id', 'namespace']);
const callGroupTestTasks = declareSpike('group_test_tasks', ['limit']);
const callGroupTestCancel = declareSpike('group_test_cancel', ['id', 'namespace']);
const callConnections = declareSpike('connections', ['recent_after']);
const callConnectionsChanges = declareSpike('connections_changes', ['since']);
const callRefreshSummary = declareSpike('refresh_summary');
const callConnectionKill = declareSpike('connection_kill', ['id', 'namespace']);
const callDevices = declareSpike('devices');
const callDeviceSet = declareSpike('device_set', ['mac', 'name']);
const callDeviceClear = declareSpike('device_clear', ['mac']);
const callOutbound = declareSpike('outbound');
const callOutboundSet = declareSpike('outbound_set', ['mode', 'policy']);
const callPolicies = declareSpike('policies');
const callProviders = declareSpike('providers');
const callProviderRefresh = declareSpike('provider_refresh', ['id']);
const callProviderRefreshStart = declareSpike('provider_refresh_start', ['id', 'ids']);
const callProviderRefreshTask = declareSpike('provider_refresh_task', ['id']);
const callModules = declareSpike('modules');
const callModuleUpdateTasks = declareSpike('module_update_tasks');
const callModuleUpdateStart = declareSpike('module_update_start', ['id', 'task_namespace', 'changes']);
const callModuleInstall = declareSpike('module_install', ['name', 'url']);
const callModuleToggle = declareSpike('module_toggle', ['name', 'enabled']);
const callModuleUninstall = declareSpike('module_uninstall', ['name']);
const callReload = declareSpike('reload');
const callReloadPreview = declareSpike('reload_preview');
const callDnsQuery = declareSpike('dns_query', ['name', 'qtype', 'client']);
const callDnsFlush = declareSpike('dns_flush');
const callDnsCache = declareSpike('dns_cache');
const callDnsDelay = declareSpike('dns_delay');
const callScripts = declareSpike('scripts');
const callPanels = declareSpike('panels');
const callPanelRefresh = declareSpike('panel_refresh', ['name', 'namespace']);
const callThroughputTasks = declareSpike('throughput_tasks');
const callThroughputStart = declareSpike('throughput_start', ['direction', 'policy', 'namespace']);
const callThroughputTask = declareSpike('throughput_task', ['id', 'namespace']);
const callThroughputCancel = declareSpike('throughput_cancel', ['id', 'namespace']);
const callPolicyProbeContext = declareSpike('policy_probe_context');
const callPolicyProbe = declareSpike('policy_probe', ['policy_names', 'url', 'namespace']);
const callScriptEvaluate = declareSpike('script_evaluate', ['mode', 'name', 'script_text', 'mock_type']);
const callRuleMatch = declareSpike('rule_match', [
	'host', 'port', 'protocol', 'source_ip', 'in_port', 'destination_ip'
]);
const callRouteExplain = declareSpike('route_explain', [
	'host', 'port', 'protocol', 'source_ip', 'source_port', 'in_port',
	'destination_ip', 'process_name', 'process_path', 'process_cgroup', 'url', 'user_agent'
]);
const callLogs = declareSpike('logs', ['limit']);
const callEvents = declareSpike('events', ['limit', 'category', 'severity', 'exclude_logs']);
const callDoctor = declareSpike('doctor', ['gateway']);
const callCheck = declareSpike('check', ['name']);
const callCheckContent = declareSpike('check_content', ['content']);
const callListProfiles = declareSpike('list_profiles');
const callReadProfile = declareSpike('read_profile', ['name']);
const callWriteProfile = declareSpike('write_profile', ['name', 'content']);
const callCreateProfile = declareSpike('create_profile', ['name', 'content']);
const callDeleteProfile = declareSpike('delete_profile', ['name']);
const callUpdateSubscription = declareSpike('update_subscription', ['section']);
const callSubscriptions = declareSpike('subscriptions');
const callSubscriptionDiff = declareSpike('subscription_diff', ['section']);
const callSubscriptionRollback = declareSpike('subscription_rollback', ['section']);
const callReadLog = declareSpike('read_log', ['bytes']);
const callClearLog = declareSpike('clear_log');

let watchingTheme = false;

// Only protocol-owned values are translated; names, scripts and raw records stay intact.
function stateLabel(value) {
	if (value == null || value === '') return '—';
	const code = String(value).toLowerCase();
	// These appear on every connection. Avoid building the full label map per row.
	switch (code) {
	case 'not_required': return _('Not required', 'spike');
	case 'resolved': return _('Resolved', 'spike');
	case 'deferred': return _('Deferred', 'spike');
	case 'matched': return _('Matched', 'spike');
	case 'local': return _('Local device', 'spike');
	case 'host': return _('Host system', 'spike');
	case 'forwarded': return _('Forwarded traffic', 'spike');
	case 'not_found': return _('Not found', 'spike');
	case 'no_interface': return _('No interface', 'spike');
	case 'lookup_unavailable': return _('Lookup unavailable', 'spike');
	case 'lookup_task_failed':
	case 'lookup_failed':
	case 'worker_failed': return _('Lookup failed', 'spike');
	case 'timeout': return _('Timed out', 'spike');
	case 'busy': return _('Busy', 'spike');
	case 'unsupported_platform': return _('Unsupported platform', 'spike');
	case 'permission_denied': return _('Permission denied', 'spike');
	case 'proc_unavailable': return _('Process information unavailable', 'spike');
	case 'owner_not_found': return _('Socket owner not found', 'spike');
	case 'ambiguous_process': return _('Multiple matching processes', 'spike');
	case 'ambiguous_socket': return _('Multiple matching sockets', 'spike');
	case 'policy': return _('Policy');
	case 'underlying': return _('Underlying');
	}
	const labels = {
		queued: _('Queued', 'spike'), pending: _('Pending', 'spike'), running: _('Running', 'spike'),
		completed: _('Completed', 'spike'), succeeded: _('Succeeded', 'spike'), success: _('Succeeded', 'spike'),
		failed: _('Failed', 'spike'), cancelled: _('Cancelled', 'spike'), canceled: _('Cancelled', 'spike'),
		idle: _('Idle', 'spike'), ready: _('Ready', 'spike'), not_ready: _('Not ready', 'spike'), healthy: _('Healthy', 'spike'),
		ok: _('OK', 'spike'), passed: _('Passed', 'spike'), warning: _('Warning', 'spike'), warn: _('Warning', 'spike'),
		error: _('Error', 'spike'), info: _('Info', 'spike'), notify: _('Notify', 'spike'),
		trace: _('Trace', 'spike'), debug: _('Debug', 'spike'), verbose: _('Verbose', 'spike'),
		stopped: _('Stopped', 'spike'), starting: _('Starting', 'spike'), stopping: _('Stopping', 'spike'),
		preparing: _('Preparing', 'spike'), validating: _('Validating', 'spike'), rendering: _('Rendering', 'spike'),
		applying: _('Applying', 'spike'), reloading: _('Reloading', 'spike'), restarting: _('Restarting', 'spike'),
		committing: _('Committing', 'spike'), rolling_back: _('Rolling back', 'spike'),
		recovery_required: _('Recovery required', 'spike'), unavailable: _('Unavailable', 'spike'),
		direct: _('Direct', 'spike'), global: _('Global', 'spike'), rule: _('Rule', 'spike'),
		apply: _('Apply configuration', 'spike'), restart: _('Restart service', 'spike'),
		start: _('Start', 'spike'), stop: _('Stop', 'spike'), reload: _('Reload', 'spike'),
		none: _('None', 'spike'), unchanged: _('Unchanged', 'spike'), hot_applied: _('Hot applied', 'spike'),
		no_change: _('Unchanged', 'spike'), hot_apply: _('Hot reload', 'spike'), mixed: _('Mixed changes', 'spike'),
		invalid: _('Invalid candidate', 'spike'),
		restart_required: _('Restart required', 'spike'), invalid_candidate: _('Invalid candidate', 'spike'),
		revision_exhausted: _('Revision exhausted', 'spike'), real: _('Real address', 'spike'),
		'redir-host': _('Real address', 'spike'), 'fake-ip': _('Fake IP', 'spike'), fake: _('Fake IP', 'spike'),
		system: _('System DNS', 'spike'), plain: _('Plain DNS', 'spike'), encrypted: _('Encrypted DNS', 'spike'),
		cache: _('Cache', 'spike'), 'cache-stale': _('Stale cache', 'spike'),
		'static-host': _('Host mapping', 'spike'), 'domain-server': _('Domain DNS server', 'spike'),
		'etc-hosts': _('System hosts file', 'spike'), 'system-special': _('System hostname', 'spike'),
		'failed-server': _('Fallback DNS server', 'spike'), literal: _('IP literal', 'spike'),
		client: _('Client'), input: _('Query input', 'spike'), capture: _('Capture', 'spike'),
		'hit-deferred': _('Fake IP reused, lookup deferred', 'spike'),
		'allocated-deferred': _('Fake IP assigned, lookup deferred', 'spike'),
		'pool-full-real-fallback': _('Fake IP pool full, using real addresses', 'spike'),
		'aaaa-suppressed': _('AAAA response suppressed', 'spike'),
		'stale-refreshing': _('Stale cache, refreshing', 'spike'),
		'invalid-alias': _('Invalid host alias', 'spike'),
		bypassed: _('Bypassed', 'spike'), nxdomain: _('Domain does not exist', 'spike'),
		hit: _('Hit', 'spike'), miss: _('Miss', 'spike'), skipped: _('Skipped', 'spike'),
		disabled: _('Disabled', 'spike'), unconfigured: _('Not configured', 'spike'),
		'blocked-encrypted': _('Blocked by encrypted DNS policy', 'spike'),
		'rule_dns': _('Rule evaluation (including DNS)', 'spike'), establish: _('Establishing outbound connection', 'spike'),
		active: _('Active', 'spike'), runtime: _('Runtime', 'spike'), dns: _('DNS', 'spike'),
		provider: _('Provider', 'spike'), group: _('Group', 'spike'), network: _('Network', 'spike'),
		stable: _('Stable', 'spike'), prerelease: _('Prerelease', 'spike'), proxy: _('Proxy', 'spike'),
		mirror: _('Mirror', 'spike'), degraded: _('Degraded', 'spike'), recover: _('Recover', 'spike'),
		committed: _('Committed', 'spike'), interrupted: _('Interrupted', 'spike'),
		recovering: _('Recovering', 'spike'), recovering_capture: _('Recovering capture', 'spike'),
		recovery_failed: _('Recovery failed', 'spike'), rollback_failed: _('Rollback failed', 'spike'),
		rolled_back: _('Rolled back', 'spike'), waiting_ready: _('Waiting for readiness', 'spike'),
		checking_capture: _('Checking capture plan', 'spike'), checking_host: _('Checking host prerequisites', 'spike'),
		finishing: _('Finishing', 'spike'), awaiting_input: _('Waiting for Profile content', 'spike'),
		awaiting_uci: _('Waiting for settings commit', 'spike'), downloading: _('Downloading', 'spike'),
		downloading_metadata: _('Downloading release metadata', 'spike'), downloading_manifest: _('Downloading release manifest', 'spike'),
		downloading_core: _('Downloading Core', 'spike'), verifying_core: _('Verifying Core', 'spike'),
		checking_updates: _('Checking for updates', 'spike'), checked: _('Update check completed', 'spike'),
		prepared: _('Update downloaded and checked', 'spike'),
		downloading_luci: _('Downloading the LuCI release archive', 'spike'),
		validating_luci: _('Validating the LuCI update', 'spike'), installing_luci: _('Installing LuCI files', 'spike'),
		downloading_coordinator: _('Downloading spike-apply', 'spike'),
		validating_coordinator: _('Validating spike-apply', 'spike'), installing_coordinator: _('Installing spike-apply', 'spike'),
		validating_core: _('Validating Core', 'spike'), stopping_for_preflight: _('Stopping for preflight', 'spike'),
		previewing_reload: _('Previewing reload', 'spike'), syncing_subscriptions: _('Synchronizing subscriptions', 'spike'),
		finalize_failed: _('Finalization failed', 'spike'), hot_reload: _('Hot reload', 'spike'),
		pass: _('Passed', 'spike'), fail: _('Failed', 'spike'), outbound: _('Outbound', 'spike'),
		device: _('Device', 'spike'), script: _('Script', 'spike'), log: _('Log', 'spike'),
		platform: _('Platform', 'spike'), filesystem: _('Filesystem', 'spike'),
		profile: _('Profile', 'spike'), port: _('Port', 'spike'), data: _('Data', 'spike'),
		certificate: _('Certificate', 'spike'), api: _('Control API', 'spike'), linux: 'Linux',
		'script-server': _('Script DNS server', 'spike'),
		fallback: _('Continue with normal DNS resolution', 'spike'),
		'uci-apply': _('Apply configuration', 'spike'), 'core-install': _('Install Core', 'spike'),
		'check-updates': _('Check for updates', 'spike'),
		'core-prepare': _('Download and check Core', 'spike'), 'luci-prepare': _('Download and check LuCI', 'spike'),
		'luci-install': _('Install LuCI', 'spike'), 'luci-rollback': _('Roll back LuCI', 'spike'),
		'apply-prepare': _('Download and check spike-apply', 'spike'),
		'apply-install': _('Install spike-apply', 'spike'), 'apply-rollback': _('Roll back spike-apply', 'spike'),
		'core-rollback': _('Roll back Core', 'spike'), 'capture-recover': _('Recover capture', 'spike'),
		'config-recover': _('Recover configuration', 'spike'), 'profile-recover': _('Recover Profile', 'spike'),
		'profile-create': _('Create Profile', 'spike'),
		'profile-write': _('Save Profile', 'spike'), 'profile-delete': _('Delete Profile', 'spike'),
		subscription: _('Update subscription', 'spike'), 'subscription-rollback': _('Roll back subscription', 'spike'),
	};
	return Object.hasOwn(labels, code) ? labels[code] : _('Unknown', 'spike');
}

function fieldLabel(value) {
	const labels = {
		mode: _('Mode', 'spike'), source: _('Source', 'spike'), name: _('Name', 'spike'),
		server: _('Server', 'spike'), delay_ms: _('Delay (ms)', 'spike'), delay_us: _('Delay (µs)', 'spike'),
		latency_ms: _('Latency (ms)', 'spike'), elapsed_ms: _('Elapsed (ms)', 'spike'),
		cached: _('Cached', 'spike'), addresses: _('Addresses', 'spike'),
		count: _('Count', 'spike'), removed: _('Removed', 'spike'), removed_count: _('Removed', 'spike'),
		cache_entries_removed: _('Cache entries removed', 'spike'), fake_ip_entries_removed: _('Fake-IP entries removed', 'spike'),
		real_ip_mappings_removed: _('Real IP mappings removed', 'spike'), delay: _('Delay (ms)', 'spike'),
		platform: _('Platform', 'spike'), parsed: _('Parsed', 'spike'), issues: _('Issues', 'spike'),
		validation_warning_count: _('Warnings', 'spike'), validation_error_count: _('Errors', 'spike'),
		revision: _('Revision', 'spike'), status: _('Status', 'spike'), ready: _('Ready', 'spike'),
		interface: _('Interface', 'spike'), capture: _('Capture', 'spike'), gateway: _('Gateway', 'spike'),
		profile: _('Profile', 'spike'), enabled: _('Enabled', 'spike'), supported: _('Supported', 'spike'),
		changed: _('Changed', 'spike'), action: _('Action', 'spike'), phase: _('Phase', 'spike'),
		result: _('Result', 'spike'), dns_mode: _('DNS mode', 'spike'),
	};
	return Object.hasOwn(labels, value) ? labels[value] : _('Additional detail', 'spike');
}

const coreTemplates = {
	"network_unavailable": ["No usable physical network is available", () => _("No usable physical network is available", 'spike')],
	"provider_refresh_disabled": ["no remote policy or ruleset providers are configured", () => _("no remote policy or ruleset providers are configured", 'spike')],
	"provider_refresh_not_found": ["provider not found", () => _("provider not found", 'spike')],
	"provider_refresh_task_not_found": ["unknown external resource refresh task {id}", () => _("unknown external resource refresh task {id}", 'spike')],
	"provider_refresh.incomplete": ["{count} external resource(s) did not update", () => _("{count} external resource(s) did not update", 'spike')],
	"profile.document_too_large": ["The profile exceeds {limit} bytes", () => _("The profile exceeds {limit} bytes", 'spike')],
	"profile.content_outside_section": ["Content on line {line} is outside of any section", () => _("Content on line {line} is outside of any section", 'spike')],
	"profile.include_outside_section": ["#!include on line {line} is outside of any section", () => _("#!include on line {line} is outside of any section", 'spike')],
	"profile.include_not_found": ["The file included on line {line} was not found", () => _("The file included on line {line} was not found", 'spike')],
	"profile.include_cycle": ["The include on line {line} creates a cycle", () => _("The include on line {line} creates a cycle", 'spike')],
	"profile.include_escapes_base": ["The file included on line {line} is outside the profile directory", () => _("The file included on line {line} is outside the profile directory", 'spike')],
	"profile.include_depth_exceeded": ["The include on line {line} is nested more than {max} levels deep", () => _("The include on line {line} is nested more than {max} levels deep", 'spike')],
	"profile.remote_include_unavailable": ["The remote file included on line {line} has not been downloaded", () => _("The remote file included on line {line} has not been downloaded", 'spike')],
	"profile.section_line_invalid": ["Line {line} in [{section}] has an invalid format", () => _("Line {line} in [{section}] has an invalid format", 'spike')],
	"profile.section_key_unknown": ["Unknown key {key} in [{section}] on line {line}", () => _("Unknown key {key} in [{section}] on line {line}", 'spike')],
	"profile.section_key_duplicate": ["Key {key} in [{section}] on line {line} is already set", () => _("Key {key} in [{section}] on line {line} is already set", 'spike')],
	"profile.section_value_invalid": ["Invalid value for {key} in [{section}] on line {line}", () => _("Invalid value for {key} in [{section}] on line {line}", 'spike')],
	"profile.device_duplicate": ["Device {device} on line {line} is already defined", () => _("Device {device} on line {line} is already defined", 'spike')],
	"profile.device_mac_invalid": ["Line {line} in [Device] has an invalid MAC address", () => _("Line {line} in [Device] has an invalid MAC address", 'spike')],
	"profile.proxy_invalid": ["Proxy {proxy} is invalid", () => _("Proxy {proxy} is invalid", 'spike')],
	"profile.group_invalid": ["Policy group {group} is invalid", () => _("Policy group {group} is invalid", 'spike')],
	"profile.group_member_unavailable": ["Policy group {group} references unavailable policy {member}", () => _("Policy group {group} references unavailable policy {member}", 'spike')],
	"profile.smart_group_member_unknown": ["Smart group {group} references unknown proxy {member}", () => _("Smart group {group} references unknown proxy {member}", 'spike')],
	"profile.smart_group_in_auto_group": ["Smart group {member} cannot be a member of automatic testing group {group}", () => _("Smart group {member} cannot be a member of automatic testing group {group}", 'spike')],
	"profile.include_other_group_unknown": ["include-other-group references undefined policy group {group}", () => _("include-other-group references undefined policy group {group}", 'spike')],
	"profile.include_other_group_cycle": ["include-other-group cycle: {cycle}", () => _("include-other-group cycle: {cycle}", 'spike')],
	"profile.underlying_proxy_cycle": ["underlying-proxy cycle: {cycle}", () => _("underlying-proxy cycle: {cycle}", 'spike')],
	"profile.policy_path_failed": ["{count} policy-path resource(s) could not be loaded", () => _("{count} policy-path resource(s) could not be loaded", 'spike')],
	"profile.rule_policy_unavailable": ["Rule on line {line} references unavailable policy {policy}", () => _("Rule on line {line} references unavailable policy {policy}", 'spike')],
	"profile.rule_script_unavailable": ["Rule on line {line} references unavailable rule script {script}", () => _("Rule on line {line} references unavailable rule script {script}", 'spike')],
	"profile.ruleset_load_failed": ["{count} remote rule set(s) could not be loaded", () => _("{count} remote rule set(s) could not be loaded", 'spike')],
	"profile.ruleset_unfetched": ["{count} remote rule set(s) have not been downloaded", () => _("{count} remote rule set(s) have not been downloaded", 'spike')],
	"profile.ruleset_invalid": ["Rule set expansion failed with {count} error(s)", () => _("Rule set expansion failed with {count} error(s)", 'spike')],
	"editor.document_invalid": ["The configuration contains {count} invalid declaration(s) or reference(s)", () => _("The configuration contains {count} invalid declaration(s) or reference(s)", 'spike')],
	"core.panicked": ["The core hit an internal error and has stopped", () => _("The core hit an internal error and has stopped", 'spike')],
	"core.poisoned": ["The core stopped after an internal error and the app must be restarted", () => _("The core stopped after an internal error and the app must be restarted", 'spike')],
	"net.timeout": ["The operation timed out", () => _("The operation timed out", 'spike')],
	"net.connection_refused": ["The connection was refused", () => _("The connection was refused", 'spike')],
	"net.connection_reset": ["The connection was reset", () => _("The connection was reset", 'spike')],
	"net.dns_failed": ["The domain name could not be resolved", () => _("The domain name could not be resolved", 'spike')],
	"net.tls_failed": ["The TLS handshake failed", () => _("The TLS handshake failed", 'spike')],
	"net.auth_failed": ["Authentication failed", () => _("Authentication failed", 'spike')],
	"net.udp_unsupported": ["The policy does not support UDP", () => _("The policy does not support UDP", 'spike')],
	"policy.tailscale_private_only": ["Tailscale without an exit node only reaches tailnet peers", () => _("Tailscale without an exit node only reaches tailnet peers", 'spike')],
	"policy.wireguard_private_only": ["WireGuard without dns-server only reaches its private network", () => _("WireGuard without dns-server only reaches its private network", 'spike')],
};

const rejectPolicies = new Set([
	'REJECT', 'REJECT-UNSUPPORTED-UDP', 'REJECT-DROP', 'REJECT-NO-DROP', 'REJECT-TINYGIF',
	'REJECT-IMG', 'REJECT-DICT', 'REJECT-ARRAY', 'REJECT-VIDEO', 'REJECT-NOVIDEO'
]);

const detailCodes = new Set(['profile.proxy_invalid', 'profile.group_invalid', 'profile.ruleset_load_failed']);

function coreError(code, args, english) {
	const entry = Object.hasOwn(coreTemplates, code) ? coreTemplates[code] : null;
	if (!entry) return knownMessage(english) ?? english;
	const [source, translate] = entry;
	const template = translate();
	if (template === source && english) return knownMessage(english) ?? english;
	let missing = false;
	const text = template.replace(/\{([a-z0-9_]+)\}/g, (_, name) => {
		if (args && Object.hasOwn(args, name) && typeof args[name] === 'string') return args[name];
		missing = true;
		return '';
	});
	if (missing) return knownMessage(english) ?? english;
	return detailCodes.has(code) && english ? text + ' (' + english + ')' : text;
}

// The desktop menu bar meter's form: 1024-based from KB up, at most three
// significant digits and no trailing zeros.
function formatCompactBytes(bytes, separator, suffix) {
	const units = ['KB', 'MB', 'GB', 'TB', 'PB', 'EB'];
	const value = Number(bytes);
	let amount = (Number.isFinite(value) ? Math.max(0, value) : 0) / 1024;
	let unit = 0;
	while (unit < units.length - 1 && amount >= 1024) {
		amount /= 1024;
		unit++;
	}
	while (unit < units.length - 1 && Math.round(amount) >= 1000) {
		amount /= 1024;
		unit++;
	}
	return amount.toFixed(amount >= 100 ? 0 : 1).replace(/\.0$/, '') + (separator || '') + units[unit] + (suffix || '');
}

function statusError(record, field = 'error') {
	return coreError(record?.[field + '_code'], record?.[field + '_args'], record?.[field]);
}

// Match the worker's fixed messages before generic RPC error classification.
// A worker error can include a second, independently important recovery outcome.
function applyReason(text) {
	switch (text) {
	case 'Coordinator recovery is required':
		return _('Finish the pending recovery before changing spike-apply.', 'spike');
	case 'Core recovery is pending; run spike-apply submit core-rollback':
	case 'Core recovery is pending; no new transition was started':
	case 'An interrupted Core transition requires Core rollback first':
		return _('Roll back the interrupted Core update before continuing.', 'spike');
	case 'configuration recovery is pending; run spike-apply submit config-recover':
	case 'Configuration recovery is pending; no new transition was started':
		return _('Recover the interrupted configuration change before continuing.', 'spike');
	case 'Profile recovery is pending; run spike-apply submit profile-recover before another transition':
		return _('Recover the interrupted Profile change before continuing.', 'spike');
	case 'Reading recovery state failed; no new transition was started':
		return _('Could not read the recovery state. No new operation was started.', 'spike');
	case 'No rollback Core is available':
		return _('No Core rollback is available.', 'spike');
	case 'The rollback Core is not executable':
		return _('The saved Core cannot be run.', 'spike');
	case 'The live Profile does not match the applied snapshot; restore the applied configuration before updating Core':
		return _('The Profile has changed. Restore the applied configuration before updating Core.', 'spike');
	case 'The running service has no complete applied snapshot; apply a valid configuration before updating Core':
		return _('The running service has no complete snapshot. Apply a valid configuration before updating Core.', 'spike');
	case 'Preparing the candidate configuration failed; no runtime transition was started':
		return _('Could not prepare the new configuration. The runtime was not changed.', 'spike');
	case 'Spike could not be stopped for Core host preflight':
		return _('Could not stop Spike for the Core host check.', 'spike');
	case 'Candidate Core host preflight failed':
		return _('The new Core failed the host check.', 'spike');
	case 'Candidate Core could not be staged':
	case 'Candidate Core could not be prepared':
		return _('Could not prepare the new Core.', 'spike');
	case 'Candidate Core could not be installed':
		return _('Could not install the new Core.', 'spike');
	case 'Candidate Core could not start':
		return _('The new Core could not start.', 'spike');
	case 'Recording the rollback Core failed':
	case 'Recording the rollback Core version failed':
		return _('Could not record the Core rollback version.', 'spike');
	case 'Recording the Core commit failed':
		return _('Could not record the Core update.', 'spike');
	case 'The Core transition completed':
		return _('The Core change was completed.', 'spike');
	case 'Core recovery data could not be validated':
		return _('Core recovery data failed validation.', 'spike');
	case 'The previous Core was restored, but Spike did not become ready':
		return _('The previous Core was restored, but Spike is not ready.', 'spike');
	case 'The interrupted Core transition was recovered, but Spike did not start':
		return _('Core recovery completed, but Spike did not start.', 'spike');
	case 'The interrupted Core transition was recovered':
		return _('Core recovery completed.', 'spike');
	case 'Core recovery failed; its recovery copy was retained':
		return _('Core recovery failed. The recovery copy was retained.', 'spike');
	case 'The completed LuCI transition was finalized':
		return _('The previous LuCI change was finalized.', 'spike');
	case 'Update downloaded and checked':
		return _('Update downloaded and checked.', 'spike');
	case 'Update check completed':
		return _('Update check completed.', 'spike');
	case 'The apply worker exited unexpectedly':
	case 'The apply worker exited before configuration commit':
		return _('The apply worker exited unexpectedly.', 'spike');
	case 'The apply worker could not be started':
		return _('Could not start the apply worker.', 'spike');
	case 'Spike did not become ready before the deadline':
		return _('Timed out waiting for Spike to become ready.', 'spike');
	case 'Spike did not stop before the deadline':
	case 'Spike did not stop before the preflight deadline':
		return _('Timed out waiting for Spike to stop.', 'spike');
	case 'LuCI restored the previous UCI configuration; the runtime was not changed':
		return _('LuCI restored the previous UCI configuration. The runtime was not changed.', 'spike');
	case 'The LuCI UCI apply was not completed; the runtime was not changed':
		return _('LuCI did not finish applying the UCI configuration. The runtime was not changed.', 'spike');
	case 'Preparing configuration recovery failed; the runtime was not changed':
		return _('Could not prepare configuration recovery. The runtime was not changed.', 'spike');
	case 'Recording configuration mutation intent failed; the runtime was not changed':
		return _('Could not record the planned configuration change. The runtime was not changed.', 'spike');
	case 'The configuration was committed but could not be confirmed durable; recovery data was retained':
		return _('Configuration committed, but persistence is unconfirmed. Recovery data was retained.', 'spike');
	case 'TCP control requires a loopback address, a valid port and a bearer token':
		return _('TCP control requires a loopback address, a valid port and a bearer token.', 'spike');
	case 'Candidate validation failed':
		return _('The new configuration failed validation.', 'spike');
	case 'Profile sources changed during candidate preparation':
		return _('Profile sources changed while preparing the configuration.', 'spike');
	case 'Subscription schedule validation failed':
		return _('Subscription schedule validation failed.', 'spike');
	case 'Reload preview rejected the candidate':
		return _('Reload preview rejected the new configuration.', 'spike');
	case 'Spike rejected the runtime reload':
		return _('Spike rejected the configuration reload.', 'spike');
	case 'The candidate configuration could not be activated':
		return _('Could not activate the new configuration.', 'spike');
	case 'Host preflight failed':
		return _('The host check failed.', 'spike');
	case 'Capture preflight failed':
		return _('The capture check failed.', 'spike');
	case 'No applied runtime snapshot is available':
		return _('No applied runtime snapshot is available.', 'spike');
	case 'Spike could not restart the applied configuration':
		return _('Spike could not restart with the applied configuration.', 'spike');
	case 'Spike restarted with the last applied configuration':
		return _('Spike restarted with the last applied configuration.', 'spike');
	case 'Spike could not be stopped':
	case 'Spike could not be stopped for host preflight':
		return _('Could not stop Spike.', 'spike');
	case 'Spike could not be started':
		return _('Could not start Spike.', 'spike');
	case 'Spike could not restart':
		return _('Could not restart Spike.', 'spike');
	case 'The previous runtime configuration was restored':
		return _('The previous runtime configuration was restored.', 'spike');
	case 'Configuration recovery completed':
		return _('Configuration recovery completed.', 'spike');
	case 'The active Profile cannot be deleted':
		return _('The active Profile cannot be deleted.', 'spike');
	case 'Profile exceeds the 2 MiB limit':
		return _('The Profile exceeds the 2 MiB limit.', 'spike');
	case 'Profile was not found':
		return _('Profile not found.', 'spike');
	case 'The Profile already exists':
		return _('This Profile already exists.', 'spike');
	case 'Profile staging did not complete':
		return _('Profile staging did not complete.', 'spike');
	case 'The Profile file could not be changed':
		return _('Could not modify the Profile file.', 'spike');
	case 'The Profile file could not be created':
		return _('Could not create the Profile file.', 'spike');
	case 'Profile was saved without changing the active runtime':
		return _('Profile saved. The runtime was not changed.', 'spike');
	case 'The previous Profile and runtime state were restored':
		return _('The previous Profile and runtime state were restored.', 'spike');
	case 'Profile recovery outcome could not be recorded; recovery data was retained':
		return _('Could not record the Profile recovery result. Recovery data was retained.', 'spike');
	case 'The subscription Profile and cache state were committed':
		return _('The subscription Profile and cache were saved.', 'spike');
	case 'The previous subscription state was finalized; the runtime was not applied again':
		return _('The previous subscription was finalized without reapplying the configuration.', 'spike');
	case 'The subscription is disabled':
		return _('This subscription is disabled.', 'spike');
	case 'No previous subscription Profile is available':
		return _('No previous subscription Profile is available.', 'spike');
	case 'The previous subscription Profile is invalid':
		return _('The previous subscription Profile is invalid.', 'spike');
	case 'Subscription download failed; the previous Profile and cache were retained':
		return _('Subscription download failed. The previous Profile and cache were retained.', 'spike');
	case 'The configuration was applied but subscription state finalization failed; recovery data was retained':
		return _('Configuration applied, but subscription finalization failed. Recovery data was retained.', 'spike');
	case 'Multiple subscriptions use the same Profile file':
		return _('Multiple subscriptions use the same Profile file.', 'spike');
	case 'The local subscription Profile no longer matches the download':
		return _('The local subscription Profile no longer matches the download.', 'spike');
	case 'The subscription Profile is empty':
		return _('The subscription Profile is empty.', 'spike');
	case 'Installing the subscription Profile failed':
		return _('Could not install the subscription Profile.', 'spike');
	case 'Pending subscription state could not be read; no new transition was started':
		return _('Could not read the pending subscription. No new operation was started.', 'spike');
	case 'Pending subscription state finalization failed; no new transition was started':
		return _('Could not finalize the previous subscription. No new operation was started.', 'spike');
	case 'Profile validation failed':
		return _('Profile validation failed');
	}

	const exit = /^Spike exited before readiness \(exit code (-?\d{1,10})\)$/.exec(text);
	if (exit) return _('Spike exited before becoming ready (exit code %d).', 'spike').format(Number(exit[1]));
	return null;
}

function applyMessage(text) {
	if (typeof text !== 'string') return null;
	const exact = applyReason(text);
	if (exact) return exact;

	const success = /^Core (installed|rolled back) successfully: /.exec(text);
	if (success) {
		const result = success[1] === 'installed'
			? _('Core installed successfully', 'spike') : _('Core rolled back successfully', 'spike');
		// The binary supplies its own --version output. Never echo an arbitrary banner.
		const version = /^spike (\d{1,10}\.\d{1,10}\.\d{1,10}(?:-\d{12}(?:\d{2})?-[a-f0-9]{8}|-(?:alpha|beta|rc)[.-]?\d{0,10})?)(?: |$)/.exec(text.slice(success[0].length));
		return version ? result + ' (' + version[1] + ')' : result;
	}

	const split = text.lastIndexOf('; ');
	if (split < 0) return null;
	let outcome;
	switch (text.slice(split + 2)) {
	case 'the previous Core was restored, but Spike did not become ready':
		outcome = _('The previous Core was restored, but Spike is not ready.', 'spike');
		break;
	case 'the previous Core was restored':
		outcome = _('The previous Core was restored.', 'spike');
		break;
	case 'Core rollback failed':
		outcome = _('Core rollback failed.', 'spike');
		break;
	case 'the previous runtime configuration was restored':
		outcome = _('The previous runtime configuration was restored.', 'spike');
		break;
	case 'automatic rollback failed':
		outcome = _('Automatic rollback failed. Review recovery options.', 'spike');
		break;
	case 'the previous Profile was restored':
		outcome = _('The previous Profile was restored.', 'spike');
		break;
	case 'Profile rollback failed':
		outcome = _('Profile rollback failed.', 'spike');
		break;
	case 'the runtime was not changed':
		return _('The runtime was not changed.', 'spike');
	default:
		return null;
	}
	const reason = applyReason(text.slice(0, split));
	return reason ? _('%s %s').format(reason, outcome) : outcome;
}

function knownMessage(text) {
	const known = {
		'Profile source changed': _('The Profile changed. Reload it before retrying.', 'spike'),
		'another Spike transition is active': _('Another operation is in progress. Wait for it to finish.', 'spike'),
		'Profile name must end in .conf': _('Profile name must end in .conf', 'spike'),
		'invalid profile name': _('Invalid Profile name', 'spike'),
		'invalid Profile name': _('Invalid Profile name', 'spike'),
		'invalid Core version': _('Invalid Core version', 'spike'),
		'invalid LuCI version': _('Invalid LuCI version', 'spike'),
		'invalid coordinator version': _('Invalid spike-apply version', 'spike'),
		'invalid Core release channel': _('Invalid Core release channel', 'spike'),
		'invalid LuCI release channel': _('Invalid LuCI release channel', 'spike'),
		'invalid coordinator release channel': _('Invalid spike-apply release channel', 'spike'),
		'stable channel requires a stable Core version': _('The stable channel only accepts stable versions.'),
		'stable channel requires a stable LuCI version': _('The stable channel only accepts stable versions.'),
		'stable channel requires a stable coordinator version': _('The stable channel only accepts stable versions.'),
		'beta channel does not accept build metadata': _('The beta channel does not accept build metadata.'),
		'beta channel does not accept development builds': _('The beta channel does not accept development builds.'),
		'dev channel requires a timestamped development version': _('Enter a timestamped development version.'),
		'Update check failed': _('Update check failed. Check the network and GitHub access.', 'spike'),
		'The prepared update is missing or invalid': _('Download and check this version again before installing.', 'spike'),
		'Core download or release verification failed': _('Core download or verification failed.', 'spike'),
		'Candidate Core preflight failed; the runtime was not changed': _('Core preflight failed. Spike was not changed.', 'spike'),
		'Rollback Core preflight failed; the runtime was not changed': _('Core preflight failed. Spike was not changed.', 'spike'),
		'LuCI download or release verification failed': _('LuCI download or verification failed.', 'spike'),
		'LuCI preflight failed': _('LuCI preflight failed.', 'spike'),
		'LuCI installation failed; previous files restored': _('LuCI installation failed. The previous files were restored.', 'spike'),
		'LuCI recovery is required': _('Recover the interrupted LuCI update before continuing.', 'spike'),
		'LuCI recovery is pending; run spike-apply submit luci-rollback': _('Recover the interrupted LuCI update before continuing.', 'spike'),
		'LuCI rollback is unavailable': _('No LuCI rollback is available.', 'spike'),
		'LuCI installed successfully': _('LuCI installed successfully', 'spike'),
		'LuCI rolled back successfully': _('LuCI rolled back successfully', 'spike'),
		'Coordinator download or release verification failed': _('spike-apply download or verification failed.', 'spike'),
		'Coordinator preflight failed': _('spike-apply preflight failed.', 'spike'),
		'Coordinator activation failed': _('Failed to activate spike-apply.', 'spike'),
		'Coordinator rollback is unavailable': _('No spike-apply rollback is available.', 'spike'),
		'Coordinator installed successfully': _('spike-apply installed successfully', 'spike'),
		'Coordinator rolled back successfully': _('spike-apply rolled back successfully', 'spike'),
	};
	if (Object.hasOwn(known, text)) return known[text];
	const applied = applyMessage(text);
	if (applied) return applied;
	if (/permission denied|access denied/i.test(text)) return _('Permission denied. Check file and service permissions.', 'spike');
	if (/timed out|timeout|deadline/i.test(text)) return _('The operation timed out. Check the network and retry.', 'spike');
	if (/\bruntime (?:was not changed|did not change|is unchanged)\b/i.test(text)) return _('The runtime was not changed.', 'spike');
	if (/runtime.*\bchanged\b|namespace|generation/i.test(text)) return _('The runtime changed. Refresh its status before retrying.', 'spike');
	if (/recovery.*pending|recovery.*required|requires recovery/i.test(text)) return _('Recovery is required. Review the operation before continuing.', 'spike');
	if (/not running|runtime.*unavailable|could not connect|connection refused/i.test(text)) return _('The runtime is unavailable. Check that the service is running.', 'spike');
	return null;
}

function messageText(value, fallback) {
	const text = String(value || '');
	return knownMessage(text) ?? (fallback || _('Request failed', 'spike'));
}

function operationFailure(operation, fallback) {
	if (operation?.result !== 'failed')
		return _('The result of operation %s is unconfirmed. Check the operation history before retrying.').format(operation?.operation_id || '—');
	const detail = applyMessage(operation.message);
	if (detail) return detail;
	if (operation.phase === 'rolled_back')
		return _('The operation failed and the changes were rolled back.');
	if (operation.phase === 'rollback_failed')
		return _('The operation and automatic rollback failed. Review recovery options.');
	if (operation.phase === 'finalize_failed')
		return _('Changes were committed but finalization failed. Check the operation history.');
	return messageText(operation.message, fallback);
}

function operationOutcome(operation, id) {
	if (operation?.operation_id !== id || operation.ok === false || operation.error ||
		!['succeeded', 'failed'].includes(operation.result))
		return { operation_id: id, result: 'unconfirmed' };
	return operation;
}

function syncTheme() {
	const root = document.documentElement;
	const explicit = root.dataset.darkmode;
	let dark = explicit === 'true';
	if (explicit !== 'true' && explicit !== 'false') {
		let surface;
		for (const node of [document.body, root]) {
			const color = window.getComputedStyle(node).backgroundColor.match(/[\d.]+/g);
			if (color && color.length >= 3 && (color.length < 4 || +color[3] === 1)) {
				surface = color;
				break;
			}
		}
		dark = surface
			? (0.2126 * +surface[0] + 0.7152 * +surface[1] + 0.0722 * +surface[2]) < 128
			: window.matchMedia('(prefers-color-scheme: dark)').matches;
	}
	// Avoid observing our own class update repeatedly.
	if (root.classList.contains('spike-theme-dark') !== dark)
		root.classList.toggle('spike-theme-dark', dark);
}

function watchTheme() {
	syncTheme();
	if (watchingTheme)
		return;
	watchingTheme = true;
	const observer = new MutationObserver(syncTheme);
	observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-darkmode', 'class', 'style'] });
	observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
	window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncTheme);
}

return baseclass.extend({
	stateLabel,
	changeCountLabel: function (value) {
		const count = /^(\d+) (entries|fields|rules|configured)( \(modified\))?$/.exec(value);
		if (!count) return value;
		if (count[2] === 'fields') return _('%d fields', 'spike').format(count[1]);
		if (count[2] === 'rules') return _('%d rules', 'spike').format(count[1]);
		if (count[2] === 'configured') return _('%d configured', 'spike').format(count[1]);
		return count[3] ? _('%d entries (modified)', 'spike').format(count[1]) : _('%d entries', 'spike').format(count[1]);
	},
	selectionBasisLabel: function (basis) {
		switch (basis) {
		case 'manual_override':
		case 'manual_selection': return _('Selected manually');
		case 'configured_default': return _('Configured default');
		case 'first_member': return _('First member', 'spike');
		case 'first_usable_member': return _('First usable member');
		case 'network_condition': return _('Network condition');
		case 'first_available_member': return _('First available member');
		case 'retry_first_member': return _('Retrying in order');
		case 'url_test_winner': return _('Latency test winner');
		case 'last_smart_selection': return _('Latest smart choice');
		case 'per_connection_preview': return _('Chosen per connection');
		case 'empty_group_substitute': return _('Empty group substitute');
		case 'cyclic_group_substitute':
		case 'cycle_substitute': return _('Cycle substitute');
		case 'unavailable': return _('No usable member');
		case 'current_health_order': return _('Current health ranking', 'spike');
		case 'current_url_test_order': return _('Current latency ranking', 'spike');
		case 'current_smart_order': return _('Current smart ranking', 'spike');
		case 'existing_host_affinity': return _('Existing host affinity', 'spike');
		case 'host_hash_preview': return _('Host hash', 'spike');
		case 'random_candidate_preview': return _('Random candidate', 'spike');
		default: return '';
		}
	},
	fieldLabel,
	messageText,
	eventSummary: function (event) {
		const labels = {
			'core.panicked': _('The core hit an internal error and stopped', 'spike'),
			'capture.tun-stopped': _('Virtual network interface stopped accepting packets', 'spike'),
			'tailscale.auth-warning': _('Tailscale auth key needs attention', 'spike'),
			'tailscale.authorized': _('Tailscale node authorized', 'spike'),
			'runtime.reloaded': _('Runtime configuration reloaded', 'spike'),
			'runtime.reload-failed': _('Runtime configuration reload failed', 'spike'),
			'provider.refresh-requested': _('Provider refresh started', 'spike'),
			'provider.refresh-succeeded': _('Provider refresh completed', 'spike'),
			'provider.refresh-failed': _('Provider refresh failed', 'spike'),
			'group.selected': _('Policy group selection changed', 'spike'),
			'group.selection_cleared': _('Policy group resumed automatic selection', 'spike'),
			'group.test-completed': _('Policy group test completed', 'spike'),
			'dns.flushed': _('DNS cache flushed', 'spike'),
			'network.changed': _('Network environment changed', 'spike'),
			'outbound.changed': _('Outbound mode changed', 'spike'),
			'outbound.fallback': _('Outbound mode fell back to rule routing', 'spike'),
			'device.override-changed': _('LAN device override changed', 'spike'),
			'feature.changed': _('Runtime feature changed', 'spike'),
			'script.log': _('Script log entry', 'spike'),
			'script.logbook': _('Script log entry', 'spike'),
			'script.notification': _('Script notification', 'spike'),
			'rule.notification': _('Rule matched', 'spike'),
		};
		return Object.hasOwn(labels, event.kind) ? labels[event.kind] : event.summary === 'Runtime event'
			? _('Runtime event', 'spike') : event.summary || event.kind;
	},
	serviceName: 'spike',
	profileDir: '/etc/spike/profiles',

	ensureDesign: function () {
		if (!document.getElementById('spike-design')) {
			const revision = L.env.nodespec?.action?.spike_revision || L.env.resource_version || 'spike';
			for (const [id, file] of [['spike-tokens', 'design-tokens.css'], ['spike-design', 'spike.css']]) {
				const link = document.createElement('link');
				link.id = id;
				link.rel = 'stylesheet';
				link.href = L.resource(file) + '?v=' + encodeURIComponent(revision);
				document.head.appendChild(link);
			}
		}

		watchTheme();
	},

	decorate: function (node, kicker) {
		this.ensureDesign();
		node.classList.add('spike-app');
		if (kicker) {
			let heading = null;
			for (let i = 0; i < node.children.length; i++) {
				if (node.children[i].tagName === 'H2') {
					heading = node.children[i];
					break;
				}
			}
			node.insertBefore(E('div', { 'class': 'spike-kicker' }, kicker), heading || node.firstChild);
		}
		return node;
	},

	pageHeader: function (kicker, title, description, signals) {
		this.ensureDesign();
		return E('div', { 'class': 'spike-page-head' }, [
			E('div', { 'class': 'spike-page-head-copy' }, [
				E('div', { 'class': 'spike-kicker' }, kicker),
				E('h2', title),
				E('p', description)
			]),
			signals?.length ? E('div', { 'class': 'spike-signal-rack' }, signals) : ''
		]);
	},

	signal: function (value, label, tone) {
		return E('div', { 'class': 'spike-signal ' + (tone || '') }, [
			E('span', { 'class': 'spike-signal-value' }, value == null ? '—' : String(value)),
			E('span', { 'class': 'spike-signal-label' }, label)
		]);
	},

	configurationSignal: function (diff) {
		const synced = diff?.ok === true && !diff.source_error ? diff.in_sync : null;
		const label = synced === true ? _('In sync') : synced === false ? _('Apply required') : _('Unavailable');
		return this.signal(label, _('Configuration'), synced === true ? 'is-good' : 'is-warn');
	},

	status: async function () {
		try {
			const result = await callRunning();
			if (typeof result?.running === 'boolean')
				return result.running;
		}
		catch (err) {
			/* fall through to rc list */
		}
		try {
			const list = await callRCList('spike');
			return list?.spike?.running === true;
		}
		catch (err) {
			return false;
		}
	},

	applySubmit: function (action) { return callApplySubmit(action || 'apply'); },
	settingsSummary: function () { return callSettingsSummary(); },
	applyReserve: function () { return callApplyReserve(); },
	applyConfirm: function (id) { return callApplyConfirm(id || ''); },
	applyStatus: function (id) { return callApplyStatus(id || ''); },
	applyHistory: function (limit) { return callApplyHistory(String(limit || 20)); },
	configurationDiff: function () { return callConfigurationDiff(); },
	gatewayStatus: function () { return callGatewayStatus(); },
	gatewayPreflight: function () { return callGatewayPreflight(); },
	captureRecover: function () { return callCaptureRecover(); },
	coreStatus: function () { return callCoreStatus(); },
	updateStatus: function () { return callUpdateStatus(); },
	checkUpdates: function () { return callCheckUpdates(); },
	corePrepare: function (version) { return callCorePrepare(version || ''); },
	coreInstall: function (version) { return callCoreInstall(version || ''); },
	coreRollback: function () { return callCoreRollback(); },
	luciPrepare: function (version) { return callLuciPrepare(version || ''); },
	luciInstall: function (version) { return callLuciInstall(version || ''); },
	luciRollback: function () { return callLuciRollback(); },
	applyPrepare: function (version) { return callApplyPrepare(version || ''); },
	applyInstall: function (version) { return callApplyInstall(version || ''); },
	applyRollback: function () { return callApplyRollback(); },
	operationFailure,
	operationOutcome,
	waitApply: async function (id, interval) {
		while (true) {
			const operation = await callApplyStatus(id).catch(() => null);
			if (operation?.operation_id !== id || operation.result !== 'running' || operation.ok === false || operation.error)
				return operationOutcome(operation, id);
			await new Promise(resolve => window.setTimeout(resolve, interval || 750));
		}
	},
	handleSaveApply: async function (view, ev, mode) {
		await view.handleSave(ev);
		const changes = await uci.changes();
		if (!changes.spike?.length)
			return ui.changes.apply(mode == '0');

		const notify = (message, level) => ui.addNotification(null, E('p', message), level);
		const reservation = await callApplyReserve().catch(() => null);
		const id = reservation?.operation_id;
		if (reservation?.ok !== true || reservation.busy || typeof id !== 'string' || !/^[0-9-]+$/.test(id)) {
			notify(reservation?.busy ? _('Another operation is running. This request was not submitted.')
				: _('Unable to reserve the Spike apply transaction'), 'danger');
			return;
		}

		let confirmation;
		const confirm = () => {
			confirmation = callApplyConfirm(id).catch(() => null).then(reply => {
				if (reply?.ok !== true || reply.operation_id !== id)
					notify(_('Could not confirm UCI changes for operation %s. Checking its final status.').format(id), 'warning');
			});
		};
		document.addEventListener('uci-applied', confirm, { once: true });
		try {
			try {
				await ui.changes.apply(mode == '0');
			}
			catch {
				notify(_('LuCI could not confirm the changes. Checking operation %s.').format(id), 'warning');
			}
			const operation = operationOutcome(await this.waitApply(id).catch(() => null), id);
			await confirmation;
			if (operation.result !== 'succeeded')
				notify(operationFailure(operation, _('Configuration apply failed.')), 'danger');
			else if (operation.action_taken === 'none')
				notify(_('Configuration saved. The runtime did not change.'), 'info');
			else if (operation.action_taken === 'stop')
				notify(_('Configuration saved. Spike stopped.'), 'info');
			else if (['reload', 'restart', 'start'].includes(operation.action_taken))
				notify(_('Configuration applied.'), 'info');
			else
				notify(_('Configuration saved. The runtime change is unconfirmed.'), 'warning');
			return operation;
		}
		finally {
			document.removeEventListener('uci-applied', confirm);
		}
	},

	version: function () { return callVersion(); },
	running: function () { return callRunning(); },
	runtimeStatus: function () { return callStatus(); },
	ready: function () { return callReady(); },
	metrics: function () { return callMetrics(); },
	groups: function () { return callGroups(); },
	groupSelect: function (group, member) { return callGroupSelect(group, member); },
	groupAuto: function (group) { return callGroupAuto(group); },
	policyAvoid: function (action, policy) { return callPolicyAvoid(action, policy); },
	groupTestContext: function () { return callGroupTestContext(); },
	groupTest: function (group, member, namespace) { return callGroupTest(group, member || '', namespace || ''); },
	groupTestTask: function (id, namespace) { return callGroupTestTask(String(id), namespace || ''); },
	groupTestTasks: function (limit) { return callGroupTestTasks(String(limit || 100)); },
	groupTestCancel: function (id, namespace) { return callGroupTestCancel(String(id), namespace || ''); },
	connections: function (recentAfter) { return callConnections(recentAfter || ''); },
	connectionsChanges: function (since) { return callConnectionsChanges(since || ''); },
	refreshSummary: function () { return callRefreshSummary(); },
	connectionKill: function (id, namespace) { return callConnectionKill(String(id), namespace || ''); },
	devices: function () { return callDevices(); },
	deviceSet: function (mac, name) { return callDeviceSet(mac, name); },
	deviceClear: function (mac) { return callDeviceClear(mac); },
	outbound: function () { return callOutbound(); },
	outboundSet: function (mode, policy) { return callOutboundSet(mode, policy || ''); },
	policies: function () { return callPolicies(); },
	providers: function () { return callProviders(); },
	providerRefresh: function (id) { return callProviderRefresh(id || ''); },
	providerRefreshStart: function (id) {
		if (Array.isArray(id) && id.length === 0)
			return Promise.reject(new Error(_('Select at least one resource.')));
		return Array.isArray(id) ? callProviderRefreshStart('', id) : callProviderRefreshStart(id || '');
	},
	providerRefreshTask: function (id) { return callProviderRefreshTask(String(id)); },
	modules: function () { return callModules(); },
	moduleUpdateTasks: function () { return callModuleUpdateTasks(); },
	moduleUpdateStart: function (request) { return callModuleUpdateStart(request.id, request.task_namespace, request.changes); },
	moduleInstall: function (name, url) { return callModuleInstall(name, url); },
	moduleToggle: function (name, enabled) { return callModuleToggle(name, !!enabled); },
	moduleUninstall: function (name) { return callModuleUninstall(name); },
	runtimeReload: function () { return callReload(); },
	reloadPreview: function () { return callReloadPreview(); },
	dnsQuery: function (name, qtype, client) { return callDnsQuery(name, qtype || 'A', !!client); },
	dnsFlush: function () { return callDnsFlush(); },
	dnsCache: function () { return callDnsCache(); },
	dnsDelay: function () { return callDnsDelay(); },
	scripts: function () { return callScripts(); },
	panels: function () { return callPanels(); },
	throughputTasks: function () { return callThroughputTasks(); },
	throughputStart: function (direction, policy, namespace) { return callThroughputStart(direction, policy, namespace); },
	throughputTask: function (id, namespace) { return callThroughputTask(String(id), namespace); },
	throughputCancel: function (id, namespace) { return callThroughputCancel(String(id), namespace); },
	policyProbeContext: function () { return callPolicyProbeContext(); },
	policyProbe: function (names, url, namespace) { return callPolicyProbe(names, url, namespace); },
	panelRefresh: function (name, namespace) { return callPanelRefresh(encodeURIComponent(name).replace(/\./g, '%2E'), namespace); },
	scriptEvaluate: function (mode, name, scriptText, mockType) {
		return callScriptEvaluate(mode, name || '', scriptText || '', mockType || 'generic');
	},
	ruleMatch: function (host, port, protocol, sourceIp, inPort, destIp) {
		return callRuleMatch(host, String(port || 443), protocol || 'TCP', sourceIp || '', inPort || '', destIp || '');
	},
	routeExplain: function (context) {
		const value = context || {};
		return callRouteExplain(
			value.host || '', String(value.port ?? 443), value.protocol || 'TCP',
			value.source_ip || '', String(value.source_port ?? ''), String(value.in_port ?? ''),
			value.destination_ip || '', value.process_name || '', value.process_path || '',
			value.process_cgroup || '', value.url || '', value.user_agent || ''
		);
	},
	logs: function (limit) { return callLogs(String(limit || 80)); },
	events: function (limit, category, severity, excludeLogs) {
		return callEvents(String(limit || 200), category || '', severity || '', !!excludeLogs);
	},
	doctor: function (gateway) { return callDoctor(!!gateway); },
	check: function (name) { return callCheck(name || ''); },
	checkContent: function (content) { return callCheckContent(content || ''); },
	listProfiles: function () { return callListProfiles(); },
	readProfile: function (name) { return callReadProfile(name); },
	writeProfile: function (name, content) { return callWriteProfile(name, content); },
	createProfile: function (name, content) { return callCreateProfile(name, content); },
	deleteProfile: function (name) { return callDeleteProfile(name); },
	updateSubscription: function (section) { return callUpdateSubscription(section); },
	subscriptions: function () { return callSubscriptions(); },
	subscriptionDiff: function (section) { return callSubscriptionDiff(section); },
	subscriptionRollback: function (section) { return callSubscriptionRollback(section); },
	readLog: function (bytes) { return callReadLog(String(bytes || 65536)); },
	clearLog: function () { return callClearLog(); },

	loadConfig: function () {
		return uci.load('spike');
	},

	formatBytes: function (bytes) {
		const value = Number(bytes);
		if (!Number.isFinite(value) || value < 0)
			return '—';
		if (value < 1024)
			return '%d B'.format(Math.round(value));
		if (value < 1024 * 1024)
			return '%.1f KB'.format(value / 1024);
		if (value < 1024 * 1024 * 1024)
			return '%.1f MB'.format(value / (1024 * 1024));
		return '%.1f GB'.format(value / (1024 * 1024 * 1024));
	},

	formatCompactBytes,
	formatRate: bytesPerSecond => formatCompactBytes(bytesPerSecond, ' ', '/s'),

	coreError,
	statusError,
	isRejectPolicy: name => rejectPolicies.has(name),

	errorText: function (result, fallback) {
		if (!result)
			return fallback || _('Request failed');
		const english = typeof result.error === 'string' ? result.error
			: result instanceof Error || result.ok === false ? result.message : undefined;
		const error = coreError(result.code, result.args, english);
		if (error) return error;
		if (result.ok === false)
			return fallback || _('Request failed');
		return null;
	}
});
