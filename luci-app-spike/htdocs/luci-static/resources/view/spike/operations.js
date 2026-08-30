'use strict';
'require view';
'require poll';
'require ui';
'require tools.spike as spike';

function displayTime(value) {
	const timestamp = Number(value);
	return Number.isFinite(timestamp) && timestamp > 0
		? new Date(timestamp * 1000).toLocaleString()
		: '—';
}

function operationTable(operations) {
	const table = E('table', { 'class': 'table spike-data-table' }, [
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
			E('td', { 'class': 'td' }, displayTime(operation.started_at)),
			E('td', { 'class': 'td' }, operation.action || '—'),
			E('td', { 'class': 'td' }, operation.phase || '—'),
			E('td', { 'class': 'td' }, operation.result || '—'),
			E('td', { 'class': 'td' }, operation.action_taken || 'none'),
			E('td', { 'class': 'td' }, operation.message || '—')
		]));
	});
	return table;
}

return view.extend({
	load: function () {
		return Promise.all([
			spike.applyStatus('').catch(() => ({ phase: 'idle', result: 'idle' })),
			spike.applyHistory(20).catch(() => ({ operations: [] })),
			spike.configurationDiff().catch(() => null),
			spike.ready().catch(() => null)
		]);
	},

	render: function (data) {
		const current = data[0] || { phase: 'idle', result: 'idle' };
		const operations = data[1]?.operations || [];
		const diff = data[2];
		const readiness = data[3];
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
				E('h3', _('Recent operations')),
				operations.length ? operationTable(operations) : E('p', _('No operation history.'))
			])
		]);
		if (transitioning) {
			poll.add(() => spike.applyStatus(current.operation_id || '').then((next) => {
				if (next.result !== 'running')
					location.reload();
			}), 1);
		}
		return body;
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
