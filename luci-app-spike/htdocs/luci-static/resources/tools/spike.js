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
	if (value == null || value === '') return '—';
	return Object.hasOwn(labels, String(value).toLowerCase()) ? labels[String(value).toLowerCase()] : _('Unknown', 'spike');
}

function fieldLabel(value) {
	const labels = {
		mode: _('Mode', 'spike'), source: _('Source', 'spike'), name: _('Name', 'spike'),
		server: _('Server', 'spike'), delay_ms: _('Delay (ms)', 'spike'), delay_us: _('Delay (µs)', 'spike'),
		latency_ms: _('Latency (ms)', 'spike'), elapsed_ms: _('Elapsed (ms)', 'spike'),
		cached: _('Cached', 'spike'), addresses: _('Addresses', 'spike'),
		count: _('Count', 'spike'), removed: _('Removed', 'spike'), removed_count: _('Removed', 'spike'),
		cache_entries_removed: _('Cache entries removed', 'spike'), fake_ip_entries_removed: _('Fake-IP entries removed', 'spike'),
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
		'Coordinator recovery is required': _('Recover the interrupted spike-apply update before continuing.', 'spike'),
		'Coordinator rollback is unavailable': _('No spike-apply rollback is available.', 'spike'),
		'Coordinator installed successfully': _('spike-apply installed successfully', 'spike'),
		'Coordinator rolled back successfully': _('spike-apply rolled back successfully', 'spike'),
	};
	if (Object.hasOwn(known, text)) return known[text];
	if (/permission denied|access denied/i.test(text)) return _('Permission denied. Check file and service permissions.', 'spike');
	if (/timed out|timeout|deadline/i.test(text)) return _('The operation timed out. Check the network and retry.', 'spike');
	if (/runtime.*changed|namespace|generation/i.test(text)) return _('The runtime changed. Refresh its status before retrying.', 'spike');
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
	fieldLabel,
	messageText,
	eventSummary: function (event) {
		const labels = {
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
			const link = document.createElement('link');
			link.id = 'spike-design';
			link.rel = 'stylesheet';
			link.href = L.resource('spike.css') + '?v=' + encodeURIComponent(L.env.resource_version || 'spike');
			document.head.appendChild(link);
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
