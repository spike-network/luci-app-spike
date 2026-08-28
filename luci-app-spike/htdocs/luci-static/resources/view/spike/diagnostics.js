'use strict';
'require view';
'require ui';
'require tools.spike as spike';

function pre(value) {
	return E('pre', { 'class': 'spike-output' },
		typeof value === 'string' ? value : JSON.stringify(value, null, 2));
}

return view.extend({
	render: function () {
		const box = E('div', { 'class': 'cbi-map spike-diagnostics' }, [
			E('h2', _('Diagnostics')),
			E('div', { 'class': 'cbi-map-descr' },
				_('These actions query the running Spike instance. They do not reimplement routing or DNS.')),

			E('div', { 'class': 'cbi-section spike-tool-card' }, [
				E('h3', _('Explain route')),
				E('div', { 'class': 'spike-tool-row' }, [
					E('input', { 'id': 'diag-host', 'placeholder': 'example.com', 'style': 'width:16em;margin-right:8px' }),
					E('input', { 'id': 'diag-port', 'value': '443', 'style': 'width:5em;margin-right:8px' }),
					E('select', { 'id': 'diag-proto', 'style': 'margin-right:8px' }, [
						E('option', { 'value': 'TCP' }, 'TCP'),
						E('option', { 'value': 'UDP' }, 'UDP'),
						E('option', { 'value': 'HTTP' }, 'HTTP'),
						E('option', { 'value': 'HTTPS' }, 'HTTPS'),
						E('option', { 'value': 'QUIC' }, 'QUIC')
					]),
					E('input', { 'id': 'diag-src', 'placeholder': _('source IP'), 'style': 'width:10em;margin-right:8px' }),
					E('button', {
						'class': 'btn cbi-button-apply',
						'click': ui.createHandlerFn(this, 'handleExplain')
					}, _('Explain'))
				]),
				E('div', { 'id': 'diag-explain-out' })
			]),

			E('div', { 'class': 'cbi-section spike-tool-card' }, [
				E('h3', _('DNS')),
				E('div', { 'class': 'spike-tool-row' }, [
					E('input', { 'id': 'diag-dns', 'placeholder': 'example.com', 'style': 'width:16em;margin-right:8px' }),
					E('select', { 'id': 'diag-qtype', 'style': 'margin-right:8px' }, [
						E('option', { 'value': 'A' }, 'A'),
						E('option', { 'value': 'AAAA' }, 'AAAA')
					]),
					E('label', { 'style': 'margin-right:8px' }, [
						E('input', { 'id': 'diag-client', 'type': 'checkbox' }),
						' ',
						_('client / fake-IP mode')
					]),
					E('button', {
						'class': 'btn cbi-button-apply',
						'click': ui.createHandlerFn(this, 'handleDns')
					}, _('Query')),
					' ',
					E('button', {
						'class': 'btn cbi-button-negative',
						'click': ui.createHandlerFn(this, 'handleFlush')
					}, _('Flush cache'))
				]),
				E('div', { 'id': 'diag-dns-out' })
			]),

			E('div', { 'class': 'cbi-section spike-tool-card' }, [
				E('h3', _('Doctor / reload preview')),
				E('div', { 'class': 'spike-tool-row' }, [
					E('label', { 'style': 'margin-right:8px' }, [
						E('input', { 'id': 'diag-gateway', 'type': 'checkbox' }),
						' ',
						_('include gateway checks')
					]),
					E('button', {
						'class': 'btn cbi-button-action',
						'click': ui.createHandlerFn(this, 'handleDoctor')
					}, _('Run doctor')),
					' ',
					E('button', {
						'class': 'btn cbi-button-action',
						'click': ui.createHandlerFn(this, 'handlePreview')
					}, _('Preview reload')),
					' ',
					E('button', {
						'class': 'btn cbi-button-apply',
						'click': ui.createHandlerFn(this, 'handleProviders')
					}, _('Refresh providers'))
				]),
				E('div', { 'id': 'diag-misc-out' })
			])
		]);
		return spike.decorate(box, _('Runtime instruments'));
	},

	handleExplain: function () {
		const host = document.getElementById('diag-host').value.trim();
		const port = document.getElementById('diag-port').value.trim();
		const proto = document.getElementById('diag-proto').value;
		const src = document.getElementById('diag-src').value.trim();
		const out = document.getElementById('diag-explain-out');
		out.replaceChildren(E('p', _('Querying…')));
		return spike.ruleMatch(host, port, proto, src).then((result) => {
			out.replaceChildren(pre(result));
		});
	},

	handleDns: function () {
		const name = document.getElementById('diag-dns').value.trim();
		const qtype = document.getElementById('diag-qtype').value;
		const client = document.getElementById('diag-client').checked;
		const out = document.getElementById('diag-dns-out');
		out.replaceChildren(E('p', _('Querying…')));
		return spike.dnsQuery(name, qtype, client).then((result) => {
			out.replaceChildren(pre(result));
		});
	},

	handleFlush: function () {
		return ui.showModal(_('Flush DNS cache'), [
			E('p', _('This clears Spike DNS cache and fake-IP mappings.')),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')),
				' ',
				E('button', {
					'class': 'btn cbi-button-negative',
					'click': ui.createHandlerFn(this, function () {
						return spike.dnsFlush().then((result) => {
							ui.hideModal();
							document.getElementById('diag-dns-out').replaceChildren(pre(result));
						});
					})
				}, _('Flush'))
			])
		]);
	},

	handleDoctor: function () {
		const gateway = document.getElementById('diag-gateway').checked;
		const out = document.getElementById('diag-misc-out');
		out.replaceChildren(E('p', _('Running doctor…')));
		return spike.doctor(gateway).then((result) => out.replaceChildren(pre(result)));
	},

	handlePreview: function () {
		const out = document.getElementById('diag-misc-out');
		out.replaceChildren(E('p', _('Previewing…')));
		return spike.reloadPreview().then((result) => out.replaceChildren(pre(result)));
	},

	handleProviders: function () {
		const out = document.getElementById('diag-misc-out');
		return spike.providerRefresh('').then((result) => out.replaceChildren(pre(result)));
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
