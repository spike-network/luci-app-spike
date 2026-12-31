'use strict';
'require view';
'require form';
'require uci';
'require network';
'require ui';
'require tools.spike as spike';

function output(value) {
	return E('details', { 'class': 'spike-technical-details' }, [
		E('summary', _('Technical details')),
		E('pre', { 'class': 'spike-output' }, JSON.stringify(value, null, 2))
	]);
}

function preflightFacts(value) {
	if (!value || typeof value !== 'object')
		return [];
	const facts = Object.entries(value).filter(([key, item]) =>
		['mode', 'status', 'platform', 'profile', 'gateway', 'interface', 'supported', 'enabled', 'parsed',
			'validation_warning_count', 'validation_error_count'].includes(key) && ['string', 'number', 'boolean'].includes(typeof item));
	if (Array.isArray(value.issues))
		facts.push(['issues', value.issues.length]);
	return facts
		.slice(0, 4)
		.map(([ key, item ]) => E('li', [
			E('span', spike.fieldLabel(key)),
			E('strong', typeof item === 'boolean' ? (item ? _('Yes') : _('No', 'spike')) : ['mode', 'status'].includes(key) ? spike.stateLabel(item) : String(item))
		]));
}

function preflightStep(title, value, state) {
	const missing = state === 'not-run';
	const ok = state === 'passed';
	const facts = preflightFacts(value);
	return E('div', { 'class': 'spike-preflight-step ' + (missing ? 'is-muted' : ok ? 'is-good' : 'is-bad') }, [
		E('div', { 'class': 'spike-preflight-step-head' }, [
			E('h4', title),
			E('span', missing ? _('Not run') : ok ? _('Passed') : _('Needs attention'))
		]),
		value?.error ? E('p', spike.messageText(value.error)) : '',
		facts.length ? E('ul', facts) : E('p', missing ? _('This step was not reached.') : _('No additional summary was reported.'))
	]);
}

function preflightState(step, report) {
	if (report?.ok === true)
		return 'passed';
	const order = ['check', 'capture', 'doctor'];
	const failed = report?.failed_step === 'render' ? 'check' : report?.failed_step;
	if (order.includes(failed)) {
		if (order.indexOf(step) < order.indexOf(failed))
			return 'passed';
		if (step === failed)
			return 'failed';
		return 'not-run';
	}
	const value = report?.[step];
	return value == null ? 'not-run' : value.ok === false || value.error ? 'failed' : 'passed';
}

function renderPreflight(report) {
	const ok = report?.ok === true;
	return E('div', { 'class': 'spike-preflight-result' }, [
		E('div', { 'class': 'alert-message ' + (ok ? 'success' : 'warning') }, [
			E('strong', ok ? _('Preflight passed') : _('Preflight needs attention')),
			E('p', ok
				? _('The staged gateway configuration is ready to apply.')
				: spike.messageText(report?.error, _('Review the failed or incomplete step before applying.')))
		]),
		E('div', { 'class': 'spike-preflight-grid' }, [
			preflightStep(_('Profile validation'), report?.check, preflightState('check', report)),
			preflightStep(_('Capture plan'), report?.capture, preflightState('capture', report)),
			preflightStep(_('Host prerequisites'), report?.doctor, preflightState('doctor', report))
		]),
		output(report)
	]);
}

const GATEWAY_RECIPES = {
	'tproxy-fake-ip': {
		label: _('TPROXY · Fake IP'),
		description: _('Recommended transparent gateway. Managed capture with fake-IP DNS responses.'),
		values: { capture: 'tproxy', gateway_enabled: '1', tproxy_mode: 'managed', dns_mode: 'fake-ip', ensure_forwarding: '1', disable_skip_proxy: '1' }
	},
	'tproxy-redir-host': {
		label: _('TPROXY · Redir Host'),
		description: _('Managed transparent capture while LAN clients receive real DNS addresses.'),
		values: { capture: 'tproxy', gateway_enabled: '1', tproxy_mode: 'managed', dns_mode: 'redir-host', ensure_forwarding: '1', disable_skip_proxy: '1' }
	},
	'tun-fake-ip': {
		label: _('TUN · Fake IP'),
		description: _('Route admitted LAN clients through the Core-managed TUN policy routes.'),
		values: { capture: 'tun', gateway_enabled: '1', tun_auto_route: '1', dns_mode: 'fake-ip', ensure_forwarding: '1', disable_skip_proxy: '1' }
	},
	explicit: {
		label: _('Explicit proxy only'),
		description: _('Disable transparent capture and LAN gateway admission; keep explicit listeners.'),
		values: { capture: 'none', gateway_enabled: '0', dns_mode: 'profile' }
	}
};

return view.extend({
	handleSaveApply: function (ev, mode) {
		return spike.handleSaveApply(this, ev, mode);
	},

	load: function () {
		return Promise.all([
			uci.load('spike'),
			network.getNetworks(),
			spike.gatewayStatus().catch(() => ({})),
			spike.runtimeStatus().catch(() => null),
			spike.applyStatus('').catch(() => ({ phase: 'idle', result: 'idle' }))
		]);
	},

	render: function (data) {
		const networks = data[1] || [];
		const gateway = data[2] || {};
		const runtime = data[3];
		const operation = data[4] || { phase: 'idle', result: 'idle' };
		const transitioning = operation.result === 'running';
		const m = new form.Map('spike', _('Transparent gateway'),
			_('Stage a TUN or TPROXY gateway configuration, inspect the exact Core preflight evidence, then apply it through the shared transaction lock.'));
		this.map = m;
		const s = m.section(form.NamedSection, 'main', 'spike', _('Gateway mode'));
		s.addremove = false;

		const capture = s.option(form.ListValue, 'capture', _('Capture mode'));
		capture.value('none', _('Explicit proxy only'));
		capture.value('tun', _('TUN gateway'));
		capture.value('tproxy', _('Managed TPROXY gateway'));

		const enabled = s.option(form.Flag, 'gateway_enabled', _('Admit LAN clients'));
		enabled.default = '0';
		const iface = s.option(form.ListValue, 'gateway_interface', _('LAN interface'));
		iface.depends('gateway_enabled', '1');
		networks.forEach((net) => {
			const device = net.getDevice();
			if (device)
				iface.value(device.getName(), '%s (%s)'.format(device.getName(), net.getName()));
		});
		iface.value('br-lan', 'br-lan');

		const cidr = s.option(form.DynamicList, 'gateway_client_cidr', _('Client CIDRs'));
		cidr.depends('gateway_enabled', '1');
		cidr.datatype = 'or(cidr4,cidr6)';
		s.option(form.Flag, 'ensure_forwarding', _('Ensure IP forwarding')).depends('gateway_enabled', '1');
		const autoRoute = s.option(form.Flag, 'tun_auto_route', _('Install TUN policy routes'));
		autoRoute.default = '1';
		autoRoute.depends('capture', 'tun');
		autoRoute.validate = function (sectionId, value) {
			if (capture.formvalue(sectionId) === 'tun' && enabled.formvalue(sectionId) === '1' && value !== '1')
				return _('Enable TUN policy routes to admit LAN clients.');
			return true;
		};
		const tunName = s.option(form.Value, 'tun_name', _('TUN name'));
		tunName.depends('capture', 'tun');
		const tunMtu = s.option(form.Value, 'tun_mtu', _('TUN MTU'));
		tunMtu.depends('capture', 'tun');
		tunMtu.datatype = 'range(576,65535)';
		const tproxyPort = s.option(form.Value, 'tproxy_port', _('TPROXY port'));
		tproxyPort.depends('capture', 'tproxy');
		tproxyPort.datatype = 'port';
		const tproxyMode = s.option(form.ListValue, 'tproxy_mode', _('TPROXY ownership'));
		tproxyMode.depends('capture', 'tproxy');
		tproxyMode.value('managed', _('Managed by Spike'));
		tproxyMode.value('manual', _('External owner'));
		tproxyMode.default = 'managed';
		tproxyPort.validate = function (sectionId, value) {
			if (tproxyMode.formvalue(sectionId) === 'managed' && Number(value) === 5353)
				return _('Managed TPROXY reserves port 5353 for DNS. Choose another port.');
			return true;
		};
		const dnsMode = s.option(form.ListValue, 'dns_mode', _('DNS response mode'));
		dnsMode.value('profile', _('Use Profile setting'));
		dnsMode.value('fake-ip', _('Fake IP'));
		dnsMode.value('redir-host', _('Redir host'));
		const disableSkipProxy = s.option(
			form.Flag,
			'disable_skip_proxy',
			_('Disable skip-proxy'),
			_('Recommended for transparent capture so matching traffic still reaches Profile rules.')
		);
		disableSkipProxy.depends('capture', 'tun');
		disableSkipProxy.depends('capture', 'tproxy');

		return m.render().then((node) => {
			const recipeSelect = E('select', { 'id': 'spike-gateway-recipe' },
				Object.entries(GATEWAY_RECIPES).map(([ value, recipe ]) =>
					E('option', { 'value': value }, recipe.label)));
			const recipeChanges = E('div', { 'id': 'spike-gateway-recipe-changes', 'class': 'spike-recipe-changes' });
			const recipePanel = E('div', { 'class': 'cbi-section spike-tool-card spike-gateway-wizard' }, [
				E('div', { 'class': 'spike-kicker' }, _('Guided setup')),
				E('h3', _('Gateway mode wizard')),
				E('p', _('Choose a known-safe starting point. The wizard stages existing UCI fields only; it does not apply or bypass preflight.')),
				E('div', { 'class': 'spike-recipe-controls' }, [
					recipeSelect,
					E('button', {
						'class': 'btn cbi-button-action',
						'disabled': transitioning ? '' : null,
						'click': ui.createHandlerFn(this, 'handleStageRecipe')
					}, _('Stage recipe'))
				]),
				recipeChanges,
				E('p', { 'class': 'spike-recipe-next' }, _('Next: run preflight below, inspect the evidence, then Save & Apply.'))
			]);
			recipeSelect.addEventListener('change', L.bind(this.renderRecipeChanges, this));
			node.insertBefore(recipePanel, node.firstChild);
			const panel = E('div', { 'class': 'cbi-section spike-tool-card' }, [
				E('h3', _('Preflight and recovery')),
				E('p', _('Preflight renders the pending UCI values and runs Core validation, capture planning and host doctor checks without activating them.')),
				E('div', { 'class': 'spike-signal-rack' }, [
					spike.signal(gateway.running ? _('Running') : _('Stopped'), _('Runtime'), gateway.running ? 'is-good' : ''),
					spike.signal(gateway.guard_ready ? _('Ready') : _('Inactive'), _('Gateway guard'), gateway.guard_ready ? 'is-good' : ''),
					spike.signal(gateway.ipv4_forwarding ? _('Enabled') : _('Disabled', 'spike'), _('IPv4 forwarding'), gateway.ipv4_forwarding ? 'is-good' : 'is-warn')
				]),
				E('div', { 'class': 'cbi-page-actions spike-action-row' }, [
					E('button', {
						'class': 'btn cbi-button-action',
						'disabled': transitioning ? '' : null,
						'click': ui.createHandlerFn(this, 'handlePreflight')
					}, _('Run preflight')),
					E('button', {
						'class': 'btn cbi-button-negative',
						'disabled': transitioning || gateway.running ? '' : null,
						'click': ui.createHandlerFn(this, 'handleRecover')
					}, _('Recover capture state'))
				]),
				E('div', { 'id': 'spike-gateway-result' }, runtime?.gateway
					? output({ active_gateway: runtime.gateway })
					: '')
			]);
			node.appendChild(panel);
			this.renderRecipeChanges();
			return spike.decorate(node, _('Safe gateway activation'));
		});
	},

	renderRecipeChanges: function () {
		const select = document.getElementById('spike-gateway-recipe');
		const target = document.getElementById('spike-gateway-recipe-changes');
		const recipe = GATEWAY_RECIPES[select?.value || 'tproxy-fake-ip'];
		if (!target || !recipe)
			return;
		const changes = Object.entries(recipe.values).map(([ key, value ]) => {
			const current = String(uci.get('spike', 'main', key) ?? '');
			return E('li', { 'class': current === value ? 'is-same' : 'is-change' }, [
				E('code', key),
				E('span', current || '—'),
				E('strong', '→'),
				E('span', value)
			]);
		});
		target.replaceChildren(E('p', recipe.description), E('ul', changes));
	},

	handleStageRecipe: function () {
		const select = document.getElementById('spike-gateway-recipe');
		const recipe = GATEWAY_RECIPES[select?.value || 'tproxy-fake-ip'];
		if (!recipe)
			return;
		return this.map.save().then(() => {
			Object.entries(recipe.values).forEach(([ key, value ]) => uci.set('spike', 'main', key, value));
			return uci.save();
		}).then(() => {
			ui.addNotification(null, E('p', _('Gateway recipe staged. Run preflight before applying.')), 'info');
			window.setTimeout(() => location.reload(), 350);
		});
	},

	handlePreflight: function () {
		const result = document.getElementById('spike-gateway-result');
		result.replaceChildren(E('p', _('Running preflight…')));
		return this.map.save().then(() => spike.gatewayPreflight()).then((report) => {
			result.replaceChildren(renderPreflight(report));
		}).catch((err) => {
			result.replaceChildren(E('p', { 'class': 'alert-message warning', 'role': 'alert' }, spike.messageText(err?.message)));
		});
	},

	handleRecover: function () {
		return ui.showModal(_('Recover capture state'), [
			E('p', _('Spike must be stopped. Only journaled routes and nftables state owned by this instance are removed.')),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')),
				E('button', {
					'class': 'btn cbi-button-negative',
					'click': ui.createHandlerFn(this, function () {
						return spike.captureRecover().then((operation) => {
							ui.hideModal();
							const error = spike.errorText(operation);
							if (error)
								return ui.addNotification(null, E('p', error), 'danger');
							location.href = L.url('admin/services/spike/troubleshooting/operations');
						});
					})
				}, _('Recover'))
			])
		]);
	}
});
