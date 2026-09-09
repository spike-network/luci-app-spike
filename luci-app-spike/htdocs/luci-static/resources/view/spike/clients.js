'use strict';
'require view';
'require form';
'require ui';
'require uci';
'require tools.spike as spike';

function aggregate(devices, connections) {
	const rows = new Map();
	(devices || []).forEach((device) => rows.set(device.mac_address.toLowerCase(), {
		mac: device.mac_address,
		name: device.name,
		source: device.source,
		ips: new Set(),
		live: 0,
		recent: 0,
		upload: 0,
		download: 0
	}));
	const observe = (list, live) => (list || []).forEach((connection) => {
		const client = connection.client;
		if (!client?.mac_address)
			return;
		const key = client.mac_address.toLowerCase();
		const row = rows.get(key) || {
			mac: client.mac_address,
			name: client.device_name || '',
			source: client.lookup || 'observed',
			ips: new Set(),
			live: 0,
			recent: 0,
			upload: 0,
			download: 0
		};
		const peer = String(connection.peer || '');
		const address = peer.startsWith('[')
			? peer.slice(1, peer.indexOf(']'))
			: peer.replace(/:[0-9]+$/u, '');
		if (address)
			row.ips.add(address);
		if (live)
			row.live++;
		else
			row.recent++;
		row.upload += Number(connection.upload_bytes || 0);
		row.download += Number(connection.download_bytes || 0);
		rows.set(key, row);
	});
	observe(connections.live, true);
	observe(connections.recent, false);
	return Array.from(rows.values()).sort((a, b) => (a.name || a.mac).localeCompare(b.name || b.mac));
}

return view.extend({
	load: function () {
		return Promise.all([
			uci.load('spike'),
			spike.devices().catch(() => ({ devices: [] })),
			spike.connections().catch(() => ({ live: [], recent: [] })),
			spike.policies().catch(() => ({ policies: [] }))
		]);
	},

	render: function (data) {
		const rows = aggregate(data[1]?.devices || [], data[2] || {});
		const policyNames = Array.from(new Set([
			'DIRECT', 'REJECT', ...(data[3]?.policies || []).map((policy) => policy.name).filter(Boolean)
		]));
		const m = new form.Map('spike', _('LAN client policies'),
			_('Ordered source policies are compiled into an auditable local Profile module. They affect new connections only.'));
		const policySection = m.section(form.GridSection, 'client_policy', _('Source policies'));
		policySection.anonymous = true;
		policySection.addremove = true;
		policySection.sortable = true;
		policySection.nodescriptions = true;
		policySection.option(form.Flag, 'enabled', _('Enable')).default = '1';
		policySection.option(form.Value, 'name', _('Device label'));
		const mac = policySection.option(form.Value, 'mac', _('MAC'), _('Inventory reference only; routing matches the source IP/CIDR.'));
		mac.datatype = 'macaddr';
		const source = policySection.option(form.Value, 'source', _('Source IP / CIDR'));
		source.rmempty = false;
		const policy = policySection.option(form.ListValue, 'policy', _('Policy'));
		policy.rmempty = false;
		policyNames.forEach((name) => policy.value(name, name));
		const table = E('table', { 'class': 'table spike-data-table' }, [
			E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, _('Device')),
				E('th', { 'class': 'th' }, _('MAC / IP')),
				E('th', { 'class': 'th' }, _('Source')),
				E('th', { 'class': 'th' }, _('Connections')),
				E('th', { 'class': 'th' }, _('Traffic')),
				E('th', { 'class': 'th' }, _('Action'))
			])
		]);
		rows.forEach((row, index) => table.appendChild(E('tr', { 'class': 'tr cbi-rowstyle-%d'.format((index % 2) + 1) }, [
			E('td', { 'class': 'td' }, row.name || _('Unnamed device')),
			E('td', { 'class': 'td' }, [ row.mac, E('small', row.ips.size ? Array.from(row.ips).join(', ') : '—') ]),
			E('td', { 'class': 'td' }, row.source || '—'),
			E('td', { 'class': 'td' }, [
				E('a', {
					'href': L.url('admin/services/spike/traffic/connections') + '?client=' + encodeURIComponent(row.mac)
				}, _('%d live / %d recent').format(row.live, row.recent))
			]),
			E('td', { 'class': 'td' }, '%s ↑ / %s ↓'.format(spike.formatBytes(row.upload), spike.formatBytes(row.download))),
			E('td', { 'class': 'td' }, [
				E('button', { 'class': 'btn cbi-button-action', 'click': ui.createHandlerFn(this, 'handleRename', row.mac, row.name) }, _('Name')), ' ',
				E('button', { 'class': 'btn cbi-button-reset', 'disabled': row.source !== 'override' ? '' : null, 'click': ui.createHandlerFn(this, 'handleClear', row.mac) }, _('Clear override'))
			])
		])));
		const inventory = E('div', { 'class': 'cbi-map' }, [
			spike.pageHeader(
				_('Gateway inventory'),
				_('LAN clients'),
				_('Names and traffic are read from Core connection metadata; naming overrides remain bounded Core state.'),
				[ spike.signal(rows.length, _('Observed devices')), spike.signal(rows.reduce((sum, row) => sum + row.live, 0), _('Live connections'), 'is-good') ]
			),
			E('div', { 'class': 'cbi-section' }, rows.length ? [ table ] : [ E('p', _('No LAN client metadata is available yet.')) ])
		]);
		spike.decorate(inventory);
		return m.render().then((node) => {
			spike.decorate(node, _('Policy source'));
			node.appendChild(inventory);
			return node;
		});
	},

	handleRename: function (mac, current) {
		const input = E('input', { 'type': 'text', 'value': current || '', 'maxlength': 64, 'style': 'width:100%' });
		return ui.showModal(_('Name device'), [
			E('p', mac),
			input,
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')), ' ',
				E('button', { 'class': 'btn cbi-button-apply', 'click': ui.createHandlerFn(this, function () {
					return spike.deviceSet(mac, input.value.trim()).then((result) => {
						const error = spike.errorText(result);
						if (error)
							return ui.addNotification(null, E('p', error), 'danger');
						ui.hideModal();
						location.reload();
					});
				}) }, _('Save'))
			])
		]);
	},

	handleClear: function (mac) {
		return spike.deviceClear(mac).then((result) => {
			const error = spike.errorText(result);
			if (error)
				return ui.addNotification(null, E('p', error), 'danger');
			location.reload();
		});
	},

	handleSaveApply: function (ev, mode) {
		return spike.handleSaveApply(this, ev, mode);
	}
});
