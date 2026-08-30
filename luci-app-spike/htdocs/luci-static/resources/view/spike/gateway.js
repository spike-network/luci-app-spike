'use strict';
'require view';
'require form';
'require uci';
'require network';
'require ui';
'require tools.spike as spike';

function output(value) {
	return E('pre', { 'class': 'spike-output' }, JSON.stringify(value, null, 2));
}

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
		s.option(form.Flag, 'tun_auto_route', _('Install TUN policy routes')).depends('capture', 'tun');
		const tproxyPort = s.option(form.Value, 'tproxy_port', _('TPROXY port'));
		tproxyPort.depends('capture', 'tproxy');
		tproxyPort.datatype = 'port';
		const tproxyMode = s.option(form.ListValue, 'tproxy_mode', _('TPROXY ownership'));
		tproxyMode.depends('capture', 'tproxy');
		tproxyMode.value('managed', _('Managed by Spike'));
		tproxyMode.value('manual', _('External owner'));

		return m.render().then((node) => {
			const panel = E('div', { 'class': 'cbi-section spike-tool-card' }, [
				E('h3', _('Preflight and recovery')),
				E('p', _('Preflight renders the pending UCI values and runs Core validation, capture planning and host doctor checks without activating them.')),
				E('div', { 'class': 'spike-signal-rack' }, [
					spike.signal(gateway.running ? _('Running') : _('Stopped'), _('Runtime'), gateway.running ? 'is-good' : ''),
					spike.signal(gateway.guard_ready ? _('Ready') : _('Inactive'), _('Gateway guard'), gateway.guard_ready ? 'is-good' : ''),
					spike.signal(gateway.ipv4_forwarding ? _('Enabled') : _('Disabled'), _('IPv4 forwarding'), gateway.ipv4_forwarding ? 'is-good' : 'is-warn')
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
			return spike.decorate(node, _('Safe gateway activation'));
		});
	},

	handlePreflight: function () {
		const result = document.getElementById('spike-gateway-result');
		result.replaceChildren(E('p', _('Running preflight…')));
		return this.map.save().then(() => spike.gatewayPreflight()).then((report) => {
			result.replaceChildren(output(report));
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
							location.href = L.url('admin/services/spike/operations');
						});
					})
				}, _('Recover'))
			])
		]);
	}
});
