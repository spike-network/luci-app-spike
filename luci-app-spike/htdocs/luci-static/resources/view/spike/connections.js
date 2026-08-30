'use strict';
'require view';
'require ui';
'require tools.spike as spike';

function duration(ms) {
	if (ms == null)
		return _('live');
	if (ms < 1000)
		return '%d ms'.format(ms);
	if (ms < 60000)
		return '%.1f s'.format(ms / 1000);
	return '%dm %ds'.format(Math.floor(ms / 60000), Math.round((ms % 60000) / 1000));
}

function decisionTrace(row) {
	const trace = row.decision_trace;
	if (!trace)
		return '—';
	const chain = Array.isArray(trace.route?.policy_chain) ? trace.route.policy_chain.join(' → ') : (trace.rule_policy || '—');
	const addresses = Array.isArray(trace.dns?.addresses) && trace.dns.addresses.length ? ' (%s)'.format(trace.dns.addresses.join(', ')) : '';
	const underlying = Array.isArray(trace.route?.underlying_chain) && trace.route.underlying_chain.length ? ' · %s %s'.format(_('underlying'), trace.route.underlying_chain.join(' → ')) : '';
	return '%s · DNS %s%s · %s%s'.format(trace.rule || _('unknown rule'), trace.dns?.mode || _('unknown'), addresses, chain, underlying);
}

function clientLabel(row) {
	const client = row.client;
	if (!client)
		return '—';
	return client.device_name || client.mac_address || client.lookup || '—';
}

function renderTable(title, rows, killable) {
	const table = E('table', { 'class': 'table spike-data-table' });
	table.appendChild(E('tr', { 'class': 'tr table-titles' }, [
		E('th', { 'class': 'th' }, _('ID')),
		E('th', { 'class': 'th' }, _('Peer')),
		E('th', { 'class': 'th' }, _('Client')),
		E('th', { 'class': 'th' }, _('Host')),
		E('th', { 'class': 'th' }, _('Policy')),
		E('th', { 'class': 'th' }, _('Decision')),
		E('th', { 'class': 'th' }, _('Kind')),
		E('th', { 'class': 'th' }, _('Duration')),
		E('th', { 'class': 'th' }, _('Status')),
		killable ? E('th', { 'class': 'th' }, _('Action')) : E('th', { 'class': 'th' }, '')
	]));

	if (!rows.length) {
		table.appendChild(E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td', 'colspan': 10 }, _('None'))
		]));
	}

	rows.forEach((row, index) => {
		table.appendChild(E('tr', { 'class': 'tr cbi-rowstyle-%d'.format((index % 2) + 1) }, [
			E('td', { 'class': 'td' }, String(row.id)),
			E('td', { 'class': 'td' }, row.peer || '—'),
			E('td', { 'class': 'td' }, clientLabel(row)),
			E('td', { 'class': 'td' }, '%s:%s'.format(row.host || '', row.port || '')),
			E('td', { 'class': 'td' }, row.policy || '—'),
			E('td', { 'class': 'td' }, decisionTrace(row)),
			E('td', { 'class': 'td' }, row.kind || '—'),
			E('td', { 'class': 'td' }, duration(row.duration_ms)),
			E('td', { 'class': 'td' }, row.ok === false ? (row.error || _('failed')) : _('ok')),
			killable ? E('td', { 'class': 'td' }, [
				E('button', {
					'class': 'btn cbi-button-negative',
					'click': ui.createHandlerFn(this, 'handleKill', row.id)
				}, _('Kill'))
			]) : E('td', { 'class': 'td' }, '')
		]));
	});

	return E('div', { 'class': 'cbi-section spike-data-section' }, [
		E('h3', title),
		table
	]);
}

return view.extend({
	load: function () {
		return spike.connections().catch(() => ({ live: [], recent: [] }));
	},

	render: function (data) {
		const client = new URLSearchParams(window.location.search).get('client');
		const matchesClient = (row) => !client || row.client?.mac_address?.toLowerCase() === client.toLowerCase();
		const live = (data?.live || []).filter(matchesClient);
		const recent = (data?.recent || []).filter(matchesClient);
		const box = E('div', { 'class': 'cbi-map' }, [
			E('h2', _('Connections')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Live and recently finished connections from the Spike Control API.'))
		]);
		spike.decorate(box, _('Traffic sessions'));
		if (client)
			box.appendChild(E('p', _('Filtered by client %s').format(client)));
		if (data?.error) {
			box.appendChild(E('p', data.error));
			return box;
		}
		box.appendChild(E('div', { 'class': 'cbi-page-actions spike-action-row' }, [
			E('button', {
				'class': 'btn cbi-button-action',
				'click': ui.createHandlerFn(this, function () { window.location.reload(); })
			}, _('Refresh'))
		]));
		box.appendChild(renderTable.call(this, _('Live (%d)').format(live.length), live, true));
		box.appendChild(renderTable.call(this, _('Recent (%d)').format(recent.length), recent, false));
		return box;
	},

	handleKill: function (id) {
		return spike.connectionKill(id).then((result) => {
			const err = spike.errorText(result);
			if (err)
				ui.addNotification(null, E('p', err), 'danger');
		});
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
