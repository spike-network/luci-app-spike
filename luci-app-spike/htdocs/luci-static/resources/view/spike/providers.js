'use strict';
'require view';
'require ui';
'require poll';
'require tools.spike as spike';

const TASK_IDS_KEY = 'spike.luci.provider-refresh-task-ids';

function storedTaskIds() {
	try {
		const ids = JSON.parse(window.localStorage.getItem(TASK_IDS_KEY) || '[]');
		return Array.isArray(ids) ? ids.filter((id) => Number.isSafeInteger(id) && id > 0).slice(-20) : [];
	}
	catch (err) {
		return [];
	}
}

function persistTaskIds(ids) {
	try {
		window.localStorage.setItem(TASK_IDS_KEY, JSON.stringify(ids.slice(-20)));
	}
	catch (err) {
		/* Recovery remains available for the lifetime of this page. */
	}
}

function table(headers, rows) {
	return E('table', { 'class': 'table spike-data-table' }, [
		E('tr', { 'class': 'tr table-titles' }, headers.map((header) => E('th', { 'class': 'th' }, header))),
		...rows
	]);
}

return view.extend({
	load: function () {
		this.taskIds = storedTaskIds();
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
			E('td', { 'class': 'td' }, provider.id),
			E('td', { 'class': 'td' }, provider.type || '—'),
			E('td', { 'class': 'td' }, provider.status || '—'),
			E('td', { 'class': 'td' }, provider.last_updated_unix ? new Date(provider.last_updated_unix * 1000).toLocaleString() : '—'),
			E('td', { 'class': 'td' }, provider.source || '—'),
			E('td', { 'class': 'td' }, E('button', {
				'class': 'btn cbi-button-action',
				'click': ui.createHandlerFn(this, 'handleRefresh', provider.id)
			}, _('Update')))
		]));
		this.providerBox.replaceChildren(
			E('h3', _('Provider inventory')),
			providers.length
				? table([ _('ID'), _('Type'), _('Status'), _('Last updated'), _('Source'), _('Action') ], rows)
				: E('p', _('No external providers.'))
		);
	},

	renderTasks: function () {
		const tasks = (this.tasks || []).slice().sort((a, b) => b.id - a.id);
		const rows = tasks.map((task, index) => E('tr', { 'class': 'tr cbi-rowstyle-%d'.format((index % 2) + 1) }, [
			E('td', { 'class': 'td' }, '#%d'.format(task.id)),
			E('td', { 'class': 'td' }, task.provider_id || _('All providers')),
			E('td', { 'class': 'td' }, task.status || '—'),
			E('td', { 'class': 'td' }, (task.provider_results || []).map((item) => '%s: %s'.format(item.provider_id, item.status)).join(', ') || '—'),
			E('td', { 'class': 'td' }, task.error || '—')
		]));
		this.taskBox.replaceChildren(
			E('h3', _('Refresh tasks')),
			tasks.length
				? table([ _('Task'), _('Target'), _('Status'), _('Results'), _('Error') ], rows)
				: E('p', _('No provider refresh tasks.'))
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
			persistTaskIds(this.taskIds);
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
			this.taskIds = Array.from(new Set([ ...(this.taskIds || []), task.id ])).slice(-20);
			this.tasks = [ ...(this.tasks || []).filter((item) => item.id !== task.id), task ];
			this.activeTaskIds.add(task.id);
			persistTaskIds(this.taskIds);
			this.renderTasks();
		});
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
