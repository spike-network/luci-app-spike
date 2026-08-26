'use strict';
'require baseclass';
'require rpc';
'require uci';

const callRCList = rpc.declare({
	object: 'rc',
	method: 'list',
	params: ['name'],
	expect: { '': {} }
});

const callRCInit = rpc.declare({
	object: 'rc',
	method: 'init',
	params: ['name', 'action']
});

const declareSpike = (method, params) => rpc.declare({
	object: 'luci.spike',
	method,
	params: params || []
});

const callVersion = declareSpike('version');
const callRunning = declareSpike('running');
const callStartNow = declareSpike('start_now');
const callStopNow = declareSpike('stop_now');
const callStatus = declareSpike('status');
const callReady = declareSpike('ready');
const callMetrics = declareSpike('metrics');
const callGroups = declareSpike('groups');
const callGroupSelect = declareSpike('group_select', ['group', 'member']);
const callGroupAuto = declareSpike('group_auto', ['group']);
const callGroupTest = declareSpike('group_test', ['group', 'member']);
const callGroupTestTask = declareSpike('group_test_task', ['id']);
const callConnections = declareSpike('connections');
const callConnectionKill = declareSpike('connection_kill', ['id']);
const callOutbound = declareSpike('outbound');
const callOutboundSet = declareSpike('outbound_set', ['mode', 'policy']);
const callPolicies = declareSpike('policies');
const callProviders = declareSpike('providers');
const callProviderRefresh = declareSpike('provider_refresh', ['id']);
const callReload = declareSpike('reload');
const callReloadPreview = declareSpike('reload_preview');
const callDnsQuery = declareSpike('dns_query', ['name', 'qtype', 'client']);
const callDnsFlush = declareSpike('dns_flush');
const callRuleMatch = declareSpike('rule_match', [
	'host', 'port', 'protocol', 'source_ip', 'in_port', 'destination_ip'
]);
const callLogs = declareSpike('logs', ['limit']);
const callDoctor = declareSpike('doctor', ['gateway']);
const callCheck = declareSpike('check', ['name']);
const callListProfiles = declareSpike('list_profiles');
const callReadProfile = declareSpike('read_profile', ['name']);
const callWriteProfile = declareSpike('write_profile', ['name', 'content']);
const callDeleteProfile = declareSpike('delete_profile', ['name']);
const callUpdateSubscription = declareSpike('update_subscription', ['section']);
const callReadLog = declareSpike('read_log', ['bytes']);
const callClearLog = declareSpike('clear_log');

return baseclass.extend({
	serviceName: 'spike',
	profileDir: '/etc/spike/profiles',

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

	init: function (action) {
		return callRCInit('spike', action);
	},

	start: function () { return this.init('start'); },
	stop: function () { return this.init('stop'); },
	restart: function () { return this.init('restart'); },
	reload: function () { return this.init('reload'); },
	startNow: function () { return callStartNow(); },
	stopNow: function () { return callStopNow(); },

	version: function () { return callVersion(); },
	running: function () { return callRunning(); },
	runtimeStatus: function () { return callStatus(); },
	ready: function () { return callReady(); },
	metrics: function () { return callMetrics(); },
	groups: function () { return callGroups(); },
	groupSelect: function (group, member) { return callGroupSelect(group, member); },
	groupAuto: function (group) { return callGroupAuto(group); },
	groupTest: function (group, member) { return callGroupTest(group, member || ''); },
	groupTestTask: function (id) { return callGroupTestTask(String(id)); },
	connections: function () { return callConnections(); },
	connectionKill: function (id) { return callConnectionKill(String(id)); },
	outbound: function () { return callOutbound(); },
	outboundSet: function (mode, policy) { return callOutboundSet(mode, policy || ''); },
	policies: function () { return callPolicies(); },
	providers: function () { return callProviders(); },
	providerRefresh: function (id) { return callProviderRefresh(id || ''); },
	runtimeReload: function () { return callReload(); },
	reloadPreview: function () { return callReloadPreview(); },
	dnsQuery: function (name, qtype, client) { return callDnsQuery(name, qtype || 'A', !!client); },
	dnsFlush: function () { return callDnsFlush(); },
	ruleMatch: function (host, port, protocol, sourceIp, inPort, destIp) {
		return callRuleMatch(host, String(port || 443), protocol || 'TCP', sourceIp || '', inPort || '', destIp || '');
	},
	logs: function (limit) { return callLogs(String(limit || 80)); },
	doctor: function (gateway) { return callDoctor(!!gateway); },
	check: function (name) { return callCheck(name || ''); },
	listProfiles: function () { return callListProfiles(); },
	readProfile: function (name) { return callReadProfile(name); },
	writeProfile: function (name, content) { return callWriteProfile(name, content); },
	deleteProfile: function (name) { return callDeleteProfile(name); },
	updateSubscription: function (section) { return callUpdateSubscription(section); },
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
