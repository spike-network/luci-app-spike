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
	if (state === 'unmanaged') return _('Unmanaged', 'spike');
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
	return spike.stateLabel(task.status);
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

function taskIssueLabel(issue) {
	if (issue === 'missing') return _('The refresh task is no longer retained. Its result is unconfirmed.');
	if (issue === 'changed') return _('The runtime changed. The original refresh result is unconfirmed.');
	return _('Unable to query the refresh task. Retry checks its status without starting another update.');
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
		const snapshots = refs.map((ref, index) => providerView.taskObservation(responses[index], ref));
		this.taskIssues = new Map(refs.flatMap((ref, index) => snapshots[index].issue ? [[ref.id, snapshots[index].issue]] : []));
		this.queryFailures = new Map(refs.filter((ref) => this.taskIssues.has(ref.id)).map((ref) => [ref.id, 1]));
		this.retryIds = new Set();
		this.inventoryFailures = this.inventoryError ? 1 : 0;
		this.tasks = snapshots.flatMap((snapshot) => snapshot.task ? [snapshot.task] : []);
		this.taskRefs = taskState.persistProviderRefreshTasks(
			[...refs, ...this.tasks]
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
		this.root = body;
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
			E('td', { 'class': 'td spike-provider-source', 'data-title': _('Source', 'spike') }, [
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
				? table([ _('ID'), _('Type'), _('Availability'), _('Freshness'), _('Activity'), _('Last updated'), _('Source', 'spike'), _('Action') ], rows)
				: this.inventoryError ? '' : E('p', _('No external providers.'))
		);
	},

	renderTasks: function () {
		const tasks = (this.tasks || []).slice().sort((a, b) => b.id - a.id);
		for (const ref of this.taskRefs || [])
			if (this.taskIssues?.has(ref.id) && !tasks.some((task) => task.id === ref.id)) tasks.push({ id: ref.id });
		const rows = tasks.map((task, index) => E('tr', { 'class': 'tr cbi-rowstyle-%d'.format((index % 2) + 1) }, [
			E('td', { 'class': 'td', 'data-title': _('Task') }, '#%d'.format(task.id)),
			E('td', { 'class': 'td', 'data-title': _('Target') }, task.provider_id || _('All providers')),
			E('td', { 'class': 'td', 'data-title': _('Status') }, this.taskIssues?.has(task.id) ? _('Result unconfirmed') : spike.stateLabel(task.status)),
			E('td', {
				'class': 'td spike-provider-task-summary',
				'data-title': _('Result'),
				'title': spike.statusError(task) || ''
			}, this.taskIssues?.has(task.id) ? [
				E('span', { role: 'alert' }, taskIssueLabel(this.taskIssues.get(task.id))),
				E('button', { class: 'btn', click: ui.createHandlerFn(this, 'retryTask', task.id) }, _('Retry status query')),
				E('button', { class: 'btn', click: ui.createHandlerFn(this, 'forgetTask', task.id) }, _('Forget task'))
			] : [taskSummary(task), ...(task.provider_results || []).filter(item => item.status === 'failed').map(item =>
				E('div', [item.provider_id + ': ', spike.statusError(item) || _('Failed')]))])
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

	reloadInventory: function (automatic) {
		if (automatic !== true) this.inventoryFailures = 0;
		const read = this.inventoryReadSequence = (this.inventoryReadSequence || 0) + 1;
		return spike.providers().then((inventory) => {
			if (read !== this.inventoryReadSequence) return;
			if (!Array.isArray(inventory?.providers) || inventory?.error) throw new Error('Invalid provider inventory');
			this.inventory = inventory;
			this.inventoryError = false;
			this.inventoryFailures = 0;
			this.observations = providerView.observeActivations(this.observations || new Map(), inventory.providers || []);
			this.renderProviders();
			this.updateRefreshControls();
			this.scheduleRefreshPoll();
		}).catch(() => {
			if (read !== this.inventoryReadSequence) return;
			this.inventoryError = true;
			this.inventoryFailures = (this.inventoryFailures || 0) + 1;
			this.renderProviders();
		});
	},

	scheduleRefreshPoll: function () {
		if (this.refreshTimer || !(this.pendingRequests || this.observationIds().length ||
			(this.inventoryFailures < 3 && (this.inventory?.providers || []).some((provider) => providerView.refreshState(provider) !== 'idle'))))
			return;
		this.refreshTimer = setTimeout(() => {
			this.refreshTimer = null;
			if (this.root?.isConnected === false) return;
			this.pollTasks().finally(() => this.scheduleRefreshPoll());
		}, 350);
	},

	observationIds: function () {
		return Array.from(new Set([
			...(this.activeTaskIds || []), ...(this.retryIds || []),
			...Array.from(this.taskIssues || []).filter(([, issue]) => issue === 'query').map(([id]) => id)
		])).filter((id) => this.retryIds?.has(id) ||
			(!['changed', 'missing'].includes(this.taskIssues?.get(id)) && (this.queryFailures?.get(id) || 0) < 3));
	},

	retryTask: function (id) {
		this.retryIds.add(id);
		this.queryFailures.set(id, 0);
		return this.pollTasks().finally(() => this.scheduleRefreshPoll());
	},

	// Only the local reference is removed; Core keeps or expires the task on its own.
	forgetTask: function (id) {
		taskState.forgetProviderRefresh(id);
		this.taskRefs = (this.taskRefs || []).filter((ref) => ref.id !== id);
		this.tasks = (this.tasks || []).filter((task) => task.id !== id);
		this.taskIssues?.delete(id);
		this.queryFailures?.delete(id);
		this.retryIds?.delete(id);
		this.activeTaskIds?.delete(id);
		this.renderTasks();
	},

	pollTasks: function () {
		if (this.pollRequest) return this.pollRequest;
		this.pollRequest = this.readTasks().finally(() => { this.pollRequest = null; });
		return this.pollRequest;
	},

	readTasks: function () {
		const activeIds = this.observationIds();
		if (!activeIds.length)
			return this.reloadInventory(true);
		const refs = new Map([...(this.taskRefs || []), ...(this.tasks || [])].map((task) => [ task.id, task ]));
		this.taskIssues ||= new Map();
		this.queryFailures ||= new Map();
		this.retryIds ||= new Set();
		return Promise.all(activeIds.map((id) =>
			spike.providerRefreshTask(id).then((task) => providerView.taskObservation(task, refs.get(id) || { id }), () => ({ issue: 'query' }))
		)).then((tasks) => {
			const updates = [];
			const byId = new Map((this.tasks || []).map((task) => [ task.id, task ]));
			const currentRefs = new Map([...(this.taskRefs || []), ...(this.tasks || [])].map((task) => [task.id, task]));
			activeIds.forEach((id, index) => {
				if (currentRefs.get(id)?.task_namespace !== refs.get(id)?.task_namespace) return;
				this.retryIds.delete(id);
				if (tasks[index].issue) {
					this.taskIssues.set(id, tasks[index].issue);
					this.queryFailures.set(id, (this.queryFailures.get(id) || 0) + 1);
				} else {
					this.taskIssues.delete(id);
					this.queryFailures.delete(id);
					updates.push(tasks[index].task);
				}
			});
			updates.forEach((task) => {
				byId.set(task.id, task);
				if (task.status === 'running') this.activeTaskIds.add(task.id);
				else this.activeTaskIds.delete(task.id);
			});
			this.tasks = Array.from(byId.values());
			this.taskRefs = taskState.persistProviderRefreshTasks([
				...(this.taskRefs || []),
				...this.tasks
			]);
			this.renderTasks();
			this.renderProviders();
			return this.reloadInventory(true);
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
			this.taskIssues.delete(task.id);
			this.queryFailures.delete(task.id);
			this.retryIds.delete(task.id);
			if (task.status === 'running') this.activeTaskIds.add(task.id);
			else this.activeTaskIds.delete(task.id);
			this.renderTasks();
			this.renderProviders();
			return this.reloadInventory(true);
		}).catch(() => ui.addNotification(null, E('p', _('Request failed')), 'danger')).finally(() => {
			this.pendingRequests--;
			this.scheduleRefreshPoll();
		});
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
