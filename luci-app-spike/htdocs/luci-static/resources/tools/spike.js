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
const callCoreInstall = declareSpike('core_install', ['version']);
const callCoreRollback = declareSpike('core_rollback');
const callStatus = declareSpike('status');
const callReady = declareSpike('ready');
const callMetrics = declareSpike('metrics');
const callGroups = declareSpike('groups');
const callGroupSelect = declareSpike('group_select', ['group', 'member']);
const callGroupAuto = declareSpike('group_auto', ['group']);
const callGroupTestContext = declareSpike('group_test_context');
const callGroupTest = declareSpike('group_test', ['group', 'member', 'namespace']);
const callGroupTestTask = declareSpike('group_test_task', ['id', 'namespace']);
const callGroupTestTasks = declareSpike('group_test_tasks', ['limit']);
const callGroupTestCancel = declareSpike('group_test_cancel', ['id', 'namespace']);
const callConnections = declareSpike('connections', ['recent_after']);
const callConnectionKill = declareSpike('connection_kill', ['id']);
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
const callEvents = declareSpike('events', ['limit', 'category', 'severity']);
const callDoctor = declareSpike('doctor', ['gateway']);
const callCheck = declareSpike('check', ['name']);
const callCheckContent = declareSpike('check_content', ['content']);
const callListProfiles = declareSpike('list_profiles');
const callReadProfile = declareSpike('read_profile', ['name']);
const callWriteProfile = declareSpike('write_profile', ['name', 'content']);
const callDeleteProfile = declareSpike('delete_profile', ['name']);
const callUpdateSubscription = declareSpike('update_subscription', ['section']);
const callSubscriptions = declareSpike('subscriptions');
const callSubscriptionDiff = declareSpike('subscription_diff', ['section']);
const callSubscriptionRollback = declareSpike('subscription_rollback', ['section']);
const callReadLog = declareSpike('read_log', ['bytes']);
const callClearLog = declareSpike('clear_log');

let watchingTheme = false;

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
			if (result && result.running === true)
				return true;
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
	coreInstall: function (version) { return callCoreInstall(version || ''); },
	coreRollback: function () { return callCoreRollback(); },
	waitApply: function (id, interval) {
		const delay = interval || 750;
		return new Promise((resolve, reject) => {
			const check = () => callApplyStatus(id || '').then((operation) => {
				if (operation && operation.result === 'running') {
					window.setTimeout(check, delay);
					return;
				}
				resolve(operation);
			}).catch(reject);
			check();
		});
	},
	handleSaveApply: function (view, ev, mode) {
		return view.handleSave(ev).then(() => uci.changes()).then((changes) => {
			if (!changes.spike || changes.spike.length === 0) {
				ui.changes.apply(mode == '0');
				return;
			}
			return callApplyReserve().then((operation) => {
				if (!operation || operation.ok === false)
					throw new Error(operation?.error || _('Unable to reserve the Spike apply transaction'));
				const id = operation.operation_id;
				const confirm = () => callApplyConfirm(id).catch((error) => {
					console.warn('Unable to confirm Spike UCI apply operation', error);
				});
				const cleanup = () => document.removeEventListener('uci-applied', confirm);
				document.addEventListener('uci-applied', confirm, { once: true });
				this.waitApply(id).then(cleanup, cleanup);
				ui.changes.apply(mode == '0');
				return operation;
			});
		});
	},

	version: function () { return callVersion(); },
	running: function () { return callRunning(); },
	runtimeStatus: function () { return callStatus(); },
	ready: function () { return callReady(); },
	metrics: function () { return callMetrics(); },
	groups: function () { return callGroups(); },
	groupSelect: function (group, member) { return callGroupSelect(group, member); },
	groupAuto: function (group) { return callGroupAuto(group); },
	groupTestContext: function () { return callGroupTestContext(); },
	groupTest: function (group, member, namespace) { return callGroupTest(group, member || '', namespace || ''); },
	groupTestTask: function (id, namespace) { return callGroupTestTask(String(id), namespace || ''); },
	groupTestTasks: function (limit) { return callGroupTestTasks(String(limit || 100)); },
	groupTestCancel: function (id, namespace) { return callGroupTestCancel(String(id), namespace || ''); },
	connections: function (recentAfter) { return callConnections(recentAfter || ''); },
	connectionKill: function (id) { return callConnectionKill(String(id)); },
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
		return Array.isArray(id) ? callProviderRefreshStart('', id) : callProviderRefreshStart(id || '', []);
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
	events: function (limit, category, severity) {
		return callEvents(String(limit || 200), category || '', severity || '');
	},
	doctor: function (gateway) { return callDoctor(!!gateway); },
	check: function (name) { return callCheck(name || ''); },
	checkContent: function (content) { return callCheckContent(content || ''); },
	listProfiles: function () { return callListProfiles(); },
	readProfile: function (name) { return callReadProfile(name); },
	writeProfile: function (name, content) { return callWriteProfile(name, content); },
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

	formatRate: function (bytesPerSecond) {
		return '%s/s'.format(this.formatBytes(bytesPerSecond || 0));
	},

	errorText: function (result, fallback) {
		if (!result)
			return fallback || _('Request failed');
		if (typeof result.error === 'string' && result.error)
			return result.error;
		if (result.ok === false)
			return fallback || _('Request failed');
		return null;
	}
});
