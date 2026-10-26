'use strict';
'require view';
'require ui';
'require tools.spike as spike';
'require tools.spike_tasks as taskState';
'require tools.spike_provider_refresh as providerView';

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
	if (state === 'refreshing') return _('Updating…');
	if (state === 'queued') return _('Waiting…');
	if (state === 'refresh_succeeded') return _('Updated');
	if (state === 'update_failed') return _('Update failed');
	if (state === 'idle') return _('Idle');
	return _('Unknown');
}

function statePill(state) {
	const tone = state === 'update_failed'
		? ' is-bad'
		: state === 'refresh_succeeded'
			? ' is-ok'
			: '';
	return E('span', { 'class': 'spike-status-pill' + tone }, stateLabel(state));
}

function localizedErrorSummary(error) {
	const summary = providerView.summarizeError(error);
	const timeout = summary.match(/^Download timed out(?: \((.+)\))?$/);
	if (!timeout)
		return summary;
	return timeout[1]
		? _('Download timed out (%s)').format(timeout[1])
		: _('Download timed out');
}

function taskSummary(task) {
	const progress = providerView.taskProgress(task);
	if (task.status === 'running')
		return refreshTaskProgressLabel(progress);
	if (task.status === 'failed')
		return progress.failed
			? _('%d resources failed.').format(progress.failed)
			: _('Provider refresh failed.');
	if (task.status === 'succeeded')
		return _('All resources updated.');
	return task.status || '—';
}

function refreshTaskProgressLabel(progress) {
	if (!progress.total)
		return _('Updating');
	if (progress.failed)
		return _('%d failed, %d / %d finished').format(
			progress.failed,
			progress.completed,
			progress.total
		);
	return _('%d / %d finished').format(progress.completed, progress.total);
}

return view.extend({
	load: function () {
		this.taskRefs = taskState.providerRefreshTasks();
		return Promise.all([
			spike.providers().catch(() => ({ error: _('Request failed') })),
			Promise.all(this.taskRefs.map((ref) => spike.providerRefreshTask(ref.id).catch(() => undefined)))
		]);
	},

	render: function (data) {
		this.inventory = data[0] || { providers: [], refreshing: false };
		this.inventoryError = !Array.isArray(this.inventory.providers) || !!this.inventory.error;
		this.observations = providerView.observeActivations(new Map(), this.inventory.providers || []);
		this.pendingRequests = 0;
		const refs = this.taskRefs || [];
		const responses = data[1] || [];
		const snapshots = refs.map((ref, index) => providerView.taskSnapshot(responses[index], ref.task_namespace));
		this.tasks = snapshots.filter(Boolean);
		// Keep references whose lookup failed in transit; drop lost or reused IDs.
		this.taskRefs = taskState.persistProviderRefreshTasks(
			refs.flatMap((ref, index) => responses[index] === undefined ? [ ref ] : (snapshots[index] ? [ snapshots[index] ] : []))
		);
		this.activeTaskIds = new Set(
			this.tasks.filter((task) => task.status === 'running').map((task) => task.id)
		);
		this.refreshAllButton = E('button', {
			'class': 'btn cbi-button-action',
			'click': ui.createHandlerFn(this, 'handleRefresh', '')
		}, _('Update all'));
		const body = E('div', { 'class': 'cbi-map' }, [
			spike.pageHeader(
				_('Remote resources'),
				_('Providers'),
				_('Inspect policy-path, RULE-SET, and DOMAIN-SET state. Refresh tasks continue in Spike when this page closes.'),
				[]
			),
			E('div', { 'class': 'spike-action-row' }, [
				this.refreshAllButton,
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
		this.updateRefreshControls();
		this.scheduleRefreshPoll();
		return body;
	},

	renderProviders: function () {
		clearTimeout(this.flashTimer);
		const until = Math.min(...Array.from(this.observations?.values() || []).map((row) => row.updatedUntil).filter((time) => time > Date.now()));
		if (Number.isFinite(until)) this.flashTimer = setTimeout(() => this.renderProviders(), until - Date.now() + 5);
		const providers = this.inventory?.providers || [];
		const rows = providers.map((provider, index) => {
			const activity = providerView.displayStatus(provider, this.observations?.get(provider.id));
			const refreshError = providerView.refreshError(provider);
			return E('tr', {
				'class': 'tr cbi-rowstyle-%d'.format((index % 2) + 1),
				'data-provider-id': provider.id
			}, [
			E('td', { 'class': 'td', 'data-title': _('ID') }, provider.id),
			E('td', { 'class': 'td', 'data-title': _('Type') }, provider.type || '—'),
			E('td', { 'class': 'td', 'data-title': _('Availability') }, stateLabel(providerAvailability(provider))),
			E('td', { 'class': 'td', 'data-title': _('Freshness') }, stateLabel(providerFreshness(provider))),
			E('td', { 'class': 'td', 'data-title': _('Activity') }, statePill(activity)),
			E('td', { 'class': 'td', 'data-title': _('Last updated') }, provider.last_updated_unix ? new Date(provider.last_updated_unix * 1000).toLocaleString() : '—'),
			E('td', { 'class': 'td spike-provider-source', 'data-title': _('Source') }, [
				E('span', { 'class': 'spike-provider-source-path', 'title': provider.source || '' }, provider.source || '—'),
				refreshError ? E('span', {
					'class': 'spike-provider-error',
					'title': refreshError
				}, localizedErrorSummary(refreshError)) : ''
			]),
			E('td', { 'class': 'td', 'data-title': _('Action') }, E('button', {
				'class': 'btn cbi-button-action',
				'disabled': providerView.refreshState(provider) !== 'idle' ? '' : null,
				'click': ui.createHandlerFn(this, 'handleRefresh', provider.id)
			}, _('Update')))
			]);
		});
		this.providerBox.replaceChildren(
			E('h3', _('Provider inventory')),
			this.inventoryError ? E('p', { 'class': 'alert-message warning', 'role': 'alert' }, _('Request failed')) : '',
			providers.length
				? table([ _('ID'), _('Type'), _('Availability'), _('Freshness'), _('Activity'), _('Last updated'), _('Source'), _('Action') ], rows)
				: this.inventoryError ? '' : E('p', _('No external providers.'))
		);
	},

	renderTasks: function () {
		const tasks = (this.tasks || []).slice().sort((a, b) => b.id - a.id);
		const rows = tasks.map((task, index) => E('tr', { 'class': 'tr cbi-rowstyle-%d'.format((index % 2) + 1) }, [
			E('td', { 'class': 'td', 'data-title': _('Task') }, '#%d'.format(task.id)),
			E('td', { 'class': 'td', 'data-title': _('Target') }, task.provider_id || _('All providers')),
			E('td', { 'class': 'td', 'data-title': _('Status') }, task.status || '—'),
			E('td', {
				'class': 'td spike-provider-task-summary',
				'data-title': _('Result'),
				'title': task.error || ''
			}, taskSummary(task))
		]));
		this.taskBox.hidden = tasks.length === 0;
		this.taskBox.replaceChildren(
			E('h3', _('Refresh tasks')),
			tasks.length ? table([ _('Task'), _('Target'), _('Status'), _('Result') ], rows) : ''
		);
		this.updateRefreshControls();
	},

	updateRefreshControls: function () {
		if (!this.refreshAllButton)
			return;
		this.refreshAllButton.disabled = !(this.inventory?.providers || []).some((provider) => providerView.refreshState(provider) === 'idle');
		this.refreshAllButton.textContent = _('Update all');
	},

	reloadInventory: function () {
		const read = this.inventoryReadSequence = (this.inventoryReadSequence || 0) + 1;
		return spike.providers().then((inventory) => {
			if (read !== this.inventoryReadSequence) return;
			if (!Array.isArray(inventory?.providers) || inventory?.error) throw new Error('Invalid provider inventory');
			this.inventory = inventory;
			this.inventoryError = false;
			this.observations = providerView.observeActivations(this.observations || new Map(), inventory.providers || []);
			this.renderProviders();
			this.updateRefreshControls();
			this.scheduleRefreshPoll();
		}).catch(() => {
			if (read !== this.inventoryReadSequence) return;
			this.inventoryError = true;
			this.renderProviders();
		});
	},

	scheduleRefreshPoll: function () {
		if (this.refreshTimer || !(this.pendingRequests || this.activeTaskIds?.size || (this.inventory?.providers || []).some((provider) => providerView.refreshState(provider) !== 'idle')))
			return;
		this.refreshTimer = setTimeout(() => {
			this.refreshTimer = null;
			this.pollTasks().catch(() => {}).finally(() => this.scheduleRefreshPoll());
		}, 350);
	},

	pollTasks: function () {
		if (this.pollRequest) return this.pollRequest;
		this.pollRequest = this.readTasks().finally(() => { this.pollRequest = null; });
		return this.pollRequest;
	},

	readTasks: function () {
		const activeIds = Array.from(this.activeTaskIds || []);
		if (!activeIds.length)
			return this.reloadInventory();
		const namespaces = new Map((this.tasks || []).map((task) => [ task.id, task.task_namespace ]));
		return Promise.all(activeIds.map((id) =>
			spike.providerRefreshTask(id).then((task) => providerView.taskSnapshot(task, namespaces.get(id)), () => undefined)
		)).then((tasks) => {
			const updates = tasks.filter(Boolean);
			const byId = new Map((this.tasks || []).map((task) => [ task.id, task ]));
			const lostIds = new Set();
			activeIds.forEach((id, index) => {
				if (tasks[index] || tasks[index] === undefined)
					return;
				this.activeTaskIds.delete(id);
				byId.delete(id);
				lostIds.add(id);
			});
			updates.forEach((task) => {
				byId.set(task.id, task);
				if (task.status !== 'running') {
					this.activeTaskIds.delete(task.id);
				}
			});
			this.tasks = Array.from(byId.values());
			this.taskRefs = taskState.persistProviderRefreshTasks([
				...(this.taskRefs || []).filter((ref) => !lostIds.has(ref.id)),
				...this.tasks
			]);
			this.renderTasks();
			this.renderProviders();
			return this.reloadInventory();
		});
	},

	handleRefresh: function (id) {
		this.pendingRequests++;
		this.scheduleRefreshPoll();
		return spike.providerRefreshStart(id).then((task) => {
			const err = spike.errorText(task);
			if (err)
				return ui.addNotification(null, E('p', err), 'danger');
			if (!task?.id)
				return;
			this.taskRefs = taskState.rememberProviderRefresh(task);
			this.tasks = [ ...(this.tasks || []).filter((item) => item.id !== task.id), task ];
			this.activeTaskIds.add(task.id);
			this.renderTasks();
			this.renderProviders();
			return this.reloadInventory();
		}).finally(() => {
			this.pendingRequests--;
			this.scheduleRefreshPoll();
		});
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
