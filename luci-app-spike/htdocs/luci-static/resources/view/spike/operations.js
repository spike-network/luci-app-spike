'use strict';
'require view';
'require poll';
'require ui';
'require tools.spike as spike';
'require tools.spike_tasks as taskState';
'require tools.spike_provider_refresh as providerView';

function displayTime(value) {
	const timestamp = Number(value);
	return Number.isFinite(timestamp) && timestamp > 0
		? new Date(timestamp * 1000).toLocaleString()
		: '—';
}

function operationTable(operations) {
	const table = E('table', { 'class': 'table spike-data-table spike-operations-table' }, [
		E('tr', { 'class': 'tr table-titles' }, [
			E('th', { 'class': 'th' }, _('Started')),
			E('th', { 'class': 'th' }, _('Action')),
			E('th', { 'class': 'th' }, _('Phase')),
			E('th', { 'class': 'th' }, _('Result')),
			E('th', { 'class': 'th' }, _('Runtime action')),
			E('th', { 'class': 'th' }, _('Message'))
		])
	]);
	(operations || []).forEach((operation, index) => {
		table.appendChild(E('tr', { 'class': 'tr cbi-rowstyle-%d'.format((index % 2) + 1) }, [
			E('td', { 'class': 'td', 'data-title': _('Started') }, displayTime(operation.started_at)),
			E('td', { 'class': 'td', 'data-title': _('Action') }, operation.action || '—'),
			E('td', { 'class': 'td', 'data-title': _('Phase') }, operation.phase || '—'),
			E('td', { 'class': 'td', 'data-title': _('Result') }, operation.result || '—'),
			E('td', { 'class': 'td', 'data-title': _('Runtime action') }, operation.action_taken || 'none'),
			E('td', { 'class': 'td', 'data-title': _('Message') }, operation.message || '—')
		]));
	});
	return table;
}

function backgroundTable(groupTasks, providerTasks) {
	function providerTaskSummary(task) {
		const progress = providerView.taskProgress(task);
		if (task.status === 'running')
			return progress.total
				? _('%d / %d finished').format(progress.completed, progress.total)
				: _('Updating');
		if (task.status === 'failed')
			return progress.failed
				? _('%d resources failed; active configuration unchanged.').format(progress.failed)
				: _('Provider refresh failed; active configuration unchanged.');
		return _('All resources updated.');
	}
	const rows = [
		...(groupTasks || []).map((task) => ({
			id: task.id,
			kind: _('Group test'),
			target: task.group || '—',
			status: task.status || '—',
			detail: '%d / %d'.format(task.completed || 0, task.total || 0),
			page: 'groups'
		})),
		...(providerTasks || []).map((task) => ({
			id: task.id,
			kind: _('Provider refresh'),
			target: task.provider_id || _('All providers'),
			status: task.status || '—',
			detail: providerTaskSummary(task),
			detailTitle: task.error || '',
			page: 'providers'
		}))
	].sort((a, b) => {
		const aRunning = a.status === 'running' ? 1 : 0;
		const bRunning = b.status === 'running' ? 1 : 0;
		return bRunning - aRunning || b.id - a.id;
	}).slice(0, 20);
	const table = E('table', { 'class': 'table spike-data-table spike-task-table' }, [
		E('tr', { 'class': 'tr table-titles' }, [
			E('th', { 'class': 'th' }, _('Task')),
			E('th', { 'class': 'th' }, _('Type')),
			E('th', { 'class': 'th' }, _('Target')),
			E('th', { 'class': 'th' }, _('Status')),
			E('th', { 'class': 'th' }, _('Detail')),
			E('th', { 'class': 'th' }, _('Open'))
		])
	]);
	rows.forEach((task, index) => table.appendChild(E('tr', {
		'class': 'tr cbi-rowstyle-%d'.format((index % 2) + 1)
	}, [
		E('td', { 'class': 'td', 'data-title': _('Task') }, '#%d'.format(task.id)),
		E('td', { 'class': 'td', 'data-title': _('Type') }, task.kind),
		E('td', { 'class': 'td', 'data-title': _('Target') }, task.target),
		E('td', { 'class': 'td', 'data-title': _('Status') }, task.status),
		E('td', { 'class': 'td', 'data-title': _('Detail'), 'title': task.detailTitle || '' }, task.detail),
		E('td', { 'class': 'td', 'data-title': _('Open') }, E('a', {
			'href': L.url('admin/services/spike/' + (task.page === 'groups' ? 'groups' : 'resources/providers'))
		}, _('Details')))
	])));
	return rows.length ? table : E('p', _('No recoverable background tasks.'));
}

function providerTasks() {
	const refs = taskState.providerRefreshTasks();
	return Promise.all(refs.map((ref) =>
		spike.providerRefreshTask(ref.id).catch(() => null)
	)).then((tasks) => tasks
		.map((task, index) => providerView.taskSnapshot(task, refs[index].task_namespace))
		.filter(Boolean));
}

return view.extend({
	load: function () {
		return Promise.all([
			spike.applyStatus('').catch(() => ({ phase: 'idle', result: 'idle' })),
			spike.applyHistory(20).catch(() => ({ operations: [] })),
			spike.configurationDiff().catch(() => null),
			spike.ready().catch(() => null),
			spike.groupTestTasks(100).catch(() => ({ tasks: [] })),
			providerTasks()
		]);
	},

	render: function (data) {
		const current = data[0] || { phase: 'idle', result: 'idle' };
		const operations = data[1]?.operations || [];
		const diff = data[2];
		const readiness = data[3];
		this.groupTasks = data[4]?.tasks || [];
		this.providerTasks = data[5] || [];
		const transitioning = current.result === 'running';
		const body = E('div', { 'class': 'cbi-map spike-operations' }, [
			spike.pageHeader(
				_('Lifecycle coordinator'),
				_('Operations'),
				_('One transaction lock coordinates UCI apply, runtime lifecycle, Profile changes and Core replacement.'),
				[
					spike.signal(transitioning ? current.phase : _('Idle'), _('Transaction'), transitioning ? 'is-warn' : 'is-good'),
					spike.signal(readiness?.status || '—', _('Readiness'), readiness?.ok ? 'is-good' : 'is-warn'),
					spike.signal(diff?.in_sync ? _('In sync') : _('Pending'), _('Configuration'), diff?.in_sync ? 'is-good' : 'is-warn')
				]
			),
			E('div', { 'class': 'cbi-section spike-operation-card' }, [
				E('h3', transitioning ? _('Active operation') : _('Lifecycle control')),
				transitioning ? E('p', '%s · %s'.format(current.action || 'apply', current.message || current.phase)) : E('p', _('No transition currently owns the operation lock.')),
				E('div', { 'class': 'cbi-page-actions spike-action-row' }, [
					this.button(_('Start'), 'start', transitioning),
					this.button(_('Stop'), 'stop', transitioning, 'cbi-button-negative'),
					this.button(_('Restart'), 'restart', transitioning),
					this.button(_('Reload profile'), 'reload', transitioning)
				])
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', _('Background tasks')),
				E('p', _('Core-owned tests and refreshes continue after their source page closes.')),
				E('div', { 'id': 'spike-background-tasks' }, backgroundTable(this.groupTasks, this.providerTasks))
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', _('Recent operations')),
				operations.length ? operationTable(operations) : E('p', _('No operation history.'))
			])
		]);
		spike.decorate(body);
		if (transitioning) {
			poll.add(() => spike.applyStatus(current.operation_id || '').then((next) => {
				if (next.result !== 'running')
					location.reload();
			}), 1);
		}
		poll.add(L.bind(this.refreshBackgroundTasks, this));
		return body;
	},

	refreshBackgroundTasks: function () {
		return Promise.all([
			spike.groupTestTasks(100).catch(() => ({ tasks: [] })),
			providerTasks()
		]).then((data) => {
			this.groupTasks = data[0]?.tasks || [];
			this.providerTasks = data[1] || [];
			const box = document.getElementById('spike-background-tasks');
			if (box)
				box.replaceChildren(backgroundTable(this.groupTasks, this.providerTasks));
		});
	},

	button: function (label, action, disabled, style) {
		return E('button', {
			'class': 'btn spike-button ' + (style || 'cbi-button-action'),
			'disabled': disabled ? '' : null,
			'click': ui.createHandlerFn(this, 'runTransition', action)
		}, label);
	},

	runTransition: function (action) {
		return spike.applySubmit(action).then((result) => {
			const error = spike.errorText(result);
			if (error)
				return ui.addNotification(null, E('p', error), 'danger');
			location.reload();
		});
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
