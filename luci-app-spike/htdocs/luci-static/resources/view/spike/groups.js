'use strict';
'require view';
'require ui';
'require tools.spike as spike';

function latencyLabel(ms) {
	if (ms == null)
		return '—';
	return '%d ms'.format(ms);
}

function resultId(group, member) {
	return 'rtt-' + [group, member].map((part) =>
		String(part).replace(/[^A-Za-z0-9._-]/g, '_')
	).join('--');
}

return view.extend({
	load: function () {
		return Promise.all([
			spike.groups().catch(() => ({ groups: [] })),
			spike.policies().catch(() => ({ policies: [] }))
		]);
	},

	render: function (data) {
		const groups = data[0]?.groups || [];
		const box = E('div', { 'class': 'cbi-map spike-groups' }, [
			E('h2', _('Groups')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Selections are sent to Spike and apply to new connections. Existing connections keep their established chain.'))
		]);
		spike.decorate(box, _('Policy control'));

		if (!groups.length) {
			box.appendChild(E('p', _('No groups. Start Spike or wait until the Control API is up.')));
			return box;
		}

		groups.filter((group) => !group.hidden).forEach((group) => {
			const table = E('table', { 'class': 'table spike-data-table' });
			table.appendChild(E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, _('Member')),
				E('th', { 'class': 'th' }, _('Type')),
				E('th', { 'class': 'th' }, _('Latency')),
				E('th', { 'class': 'th' }, _('Action'))
			]));

			(group.members || []).forEach((member, index) => {
				const info = (group.member_info || []).find((item) => item.name === member);
				const selected = group.selected === member || group.override_member === member;
				table.appendChild(E('tr', { 'class': 'tr cbi-rowstyle-%d'.format((index % 2) + 1) }, [
					E('td', { 'class': 'td' }, [
						member,
						selected ? E('span', { 'class': 'spike-selected-pill', 'style': 'margin-left:6px' }, _('selected')) : ''
					]),
					E('td', { 'class': 'td' }, info ? (info.udp ? '%s/UDP'.format(info.type) : info.type) : '—'),
					E('td', {
						'class': 'td',
						'id': resultId(group.name, member),
						'data-member': member
					}, latencyLabel(info?.last_test_ms)),
					E('td', { 'class': 'td' }, [
						E('button', {
							'class': 'btn cbi-button-apply',
							'disabled': selected ? 'disabled' : null,
							'click': ui.createHandlerFn(this, 'handleSelect', group.name, member)
						}, _('Select')),
						' ',
						E('button', {
							'class': 'btn cbi-button-action',
							'click': ui.createHandlerFn(this, 'handleTest', group.name, member)
						}, _('Test'))
					])
				]));
			});

			box.appendChild(E('div', { 'class': 'cbi-section spike-group-card' }, [
				E('h3', '%s (%s)'.format(group.name, group.kind || 'group')),
				E('div', { 'class': 'spike-action-row spike-group-actions' }, [
					E('button', {
						'class': 'btn cbi-button-action',
						'click': ui.createHandlerFn(this, 'handleTest', group.name, '')
					}, _('Test all')),
					' ',
					E('button', {
						'class': 'btn cbi-button-reset',
						'click': ui.createHandlerFn(this, 'handleAuto', group.name)
					}, _('Resume automatic'))
				]),
				table
			]));
		});

		return box;
	},

	handleSelect: function (group, member) {
		return spike.groupSelect(group, member).then((result) => {
			const err = spike.errorText(result);
			if (err)
				return ui.addNotification(null, E('p', err), 'danger');
			return this.load().then(L.bind(function (data) {
				const node = this.render(data);
				const current = document.querySelector('#view > div');
				if (current && current.parentNode)
					current.parentNode.replaceChild(node, current);
			}, this));
		});
	},

	handleAuto: function (group) {
		return spike.groupAuto(group).then((result) => {
			const err = spike.errorText(result);
			if (err)
				return ui.addNotification(null, E('p', err), 'danger');
			window.location.reload();
		});
	},

	handleTest: function (group, member) {
		return spike.groupTest(group, member).then((task) => {
			const err = spike.errorText(task);
			if (err)
				return ui.addNotification(null, E('p', err), 'danger');
			if (!task?.id)
				return ui.addNotification(null, E('p', _('Test started.')), 'info');
			return this.pollTask(task.id);
		});
	},

	pollTask: function (id) {
		const tick = () => spike.groupTestTask(id).then((task) => {
			(task.results || []).forEach((row) => {
				document.querySelectorAll('td[data-member]').forEach((node) => {
					if (node.getAttribute('data-member') === row.member)
						node.textContent = row.ok ? latencyLabel(row.latency_ms) : (row.error || _('fail'));
				});
			});
			if ([ 'completed', 'failed', 'cancelled' ].includes(task.status)) {
				ui.addNotification(null, E('p', _('Group test %s.').format(task.status)), 'info');
				return;
			}
			window.setTimeout(tick, 700);
		});
		return tick();
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
