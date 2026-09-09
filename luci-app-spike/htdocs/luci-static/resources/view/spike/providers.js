'use strict';
'require view';
'require ui';
'require poll';
'require tools.spike as spike';
'require tools.spike_tasks as taskState';

function table(headers, rows) {
	return E('table', { 'class': 'table spike-data-table spike-providers-table' }, [
		E('tr', { 'class': 'tr table-titles' }, headers.map((header) => E('th', { 'class': 'th' }, header))),
		...rows
	]);
}

function providerAvailability(provider) {
	if (provider.availability)
		return provider.availability;
	return provider.status === 'missing' ? 'missing' : 'available';
}

function providerFreshness(provider) {
	return provider.freshness || 'unknown';
}

function stateLabel(state) {
	if (state === 'available') return _('Available');
	if (state === 'missing') return _('Missing');
	if (state === 'fresh') return _('Fresh');
	if (state === 'stale') return _('Stale');
	if (state === 'unmanaged') return _('Unmanaged');
	if (state === 'refreshing') return _('Updating');
	if (state === 'idle') return _('Idle');
	return _('Unknown');
}

return view.extend({
	load: function () {
		this.taskIds = taskState.providerRefreshIds();
		return Promise.all([
			spike.providers().catch(() => ({ providers: [], refreshing: false })),
			Promise.all(this.taskIds.map((id) => spike.providerRefreshTask(id).catch(() => null)))
		]);
	},

	render: function (data) {
		this.inventory = data[0] || { providers: [], refreshing: false };
		this.tasks = (data[1] || []).filter(Boolean);
		this.activeTaskIds = new Set(
			this.tasks.filter((task) => task.status === 'running').map((task) => task.id)
		);
		const body = E('div', { 'class': 'cbi-map' }, [
			spike.pageHeader(
				_('Remote resources'),
				_('Providers'),
				_('Inspect policy-path, RULE-SET, and DOMAIN-SET state. Refresh tasks continue in Spike when this page closes.'),
				[]
			),
			E('div', { 'class': 'spike-action-row' }, [
				E('button', { 'class': 'btn cbi-button-action', 'click': ui.createHandlerFn(this, 'handleRefresh', '') }, _('Update all')),
				E('button', { 'class': 'btn cbi-button-neutral', 'click': ui.createHandlerFn(this, 'reloadInventory') }, _('Refresh status'))
			])
		]);
		spike.decorate(body);
		this.taskBox = E('div', { 'class': 'cbi-section' });
		this.providerBox = E('div', { 'class': 'cbi-section' });
		body.appendChild(this.taskBox);
		body.appendChild(this.providerBox);
		this.renderTasks();
		this.renderProviders();
		poll.add(L.bind(this.pollTasks, this));
		return body;
	},

	renderProviders: function () {
		const providers = this.inventory?.providers || [];
		const rows = providers.map((provider, index) => E('tr', { 'class': 'tr cbi-rowstyle-%d'.format((index % 2) + 1) }, [
			E('td', { 'class': 'td', 'data-title': _('ID') }, provider.id),
			E('td', { 'class': 'td', 'data-title': _('Type') }, provider.type || '—'),
			E('td', { 'class': 'td', 'data-title': _('Availability') }, stateLabel(providerAvailability(provider))),
			E('td', { 'class': 'td', 'data-title': _('Freshness') }, stateLabel(providerFreshness(provider))),
			E('td', { 'class': 'td', 'data-title': _('Activity') }, stateLabel(provider.refreshing || provider.status === 'refreshing' ? 'refreshing' : 'idle')),
			E('td', { 'class': 'td', 'data-title': _('Last updated') }, provider.last_updated_unix ? new Date(provider.last_updated_unix * 1000).toLocaleString() : '—'),
			E('td', { 'class': 'td', 'data-title': _('Source') }, provider.source || '—'),
			E('td', { 'class': 'td', 'data-title': _('Action') }, E('button', {
				'class': 'btn cbi-button-action',
				'click': ui.createHandlerFn(this, 'handleRefresh', provider.id)
			}, _('Update')))
		]));
		this.providerBox.replaceChildren(
			E('h3', _('Provider inventory')),
			providers.length
				? table([ _('ID'), _('Type'), _('Availability'), _('Freshness'), _('Activity'), _('Last updated'), _('Source'), _('Action') ], rows)
				: E('p', _('No external providers.'))
		);
	},

	renderTasks: function () {
		const tasks = (this.tasks || []).slice().sort((a, b) => b.id - a.id);
		const rows = tasks.map((task, index) => E('tr', { 'class': 'tr cbi-rowstyle-%d'.format((index % 2) + 1) }, [
			E('td', { 'class': 'td', 'data-title': _('Task') }, '#%d'.format(task.id)),
			E('td', { 'class': 'td', 'data-title': _('Target') }, task.provider_id || _('All providers')),
			E('td', { 'class': 'td', 'data-title': _('Status') }, task.status || '—'),
			E('td', { 'class': 'td', 'data-title': _('Results') }, (task.provider_results || []).map((item) => '%s: %s'.format(item.provider_id, item.status)).join(', ') || '—'),
			E('td', { 'class': 'td', 'data-title': _('Error') }, task.error || '—')
		]));
		this.taskBox.hidden = tasks.length === 0;
		this.taskBox.replaceChildren(
			E('h3', _('Refresh tasks')),
			tasks.length ? table([ _('Task'), _('Target'), _('Status'), _('Results'), _('Error') ], rows) : ''
		);
	},

	reloadInventory: function () {
		return spike.providers().then((inventory) => {
			this.inventory = inventory;
			this.renderProviders();
		});
	},

	pollTasks: function () {
		const activeIds = Array.from(this.activeTaskIds || []);
		if (!activeIds.length)
			return Promise.resolve();
		return Promise.all(activeIds.map((id) => spike.providerRefreshTask(id).catch(() => null))).then((tasks) => {
			const updates = tasks.filter(Boolean);
			const byId = new Map((this.tasks || []).map((task) => [ task.id, task ]));
			let completed = false;
			activeIds.forEach((id, index) => {
				if (tasks[index])
					return;
				this.activeTaskIds.delete(id);
				byId.delete(id);
			});
			updates.forEach((task) => {
				byId.set(task.id, task);
				if (task.status !== 'running') {
					this.activeTaskIds.delete(task.id);
					completed = true;
				}
			});
			this.tasks = Array.from(byId.values());
			this.taskIds = this.tasks.map((task) => task.id).slice(-20);
			taskState.persistProviderRefreshIds(this.taskIds);
			this.renderTasks();
			if (completed)
				return this.reloadInventory();
		});
	},

	handleRefresh: function (id) {
		return spike.providerRefreshStart(id).then((task) => {
			const err = spike.errorText(task);
			if (err)
				return ui.addNotification(null, E('p', err), 'danger');
			if (!task?.id)
				return;
			this.taskIds = taskState.rememberProviderRefresh(task.id);
			this.tasks = [ ...(this.tasks || []).filter((item) => item.id !== task.id), task ];
			this.activeTaskIds.add(task.id);
			this.renderTasks();
		});
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
