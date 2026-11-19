'use strict';
'require view';
'require ui';
'require tools.spike as spike';
'require tools.spike_throughput as throughput';

function throughputUnsupported(policy) {
	const capability = policy?.test_capabilities;
	if (capability?.throughput !== false) return '';
	return spike.coreError(capability.unsupported_code, undefined, capability.unsupported_reason) || '';
}

function bytes(value) {
	const units = ['B', 'KiB', 'MiB', 'GiB']; let amount = Math.max(0, Number(value) || 0), index = 0;
	while (amount >= 1024 && index < units.length - 1) { amount /= 1024; index++; }
	return amount.toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' ' + units[index];
}
function stateLabel(value) {
	switch (value) {
	case 'queued': return _('Queued'); case 'running': return _('Running'); case 'completed': return _('Completed');
	case 'cancelled': return _('Cancelled'); case 'failed': return _('Failed');
	case 'download': return _('Download'); case 'upload': return _('Upload'); default: return value;
	}
}
function errorText(value) {
	switch (value) {
	case 'Unable to read throughput tasks. Retry checks status only.': return _('Unable to read throughput tasks. Retry checks status only.');
	case 'Start result is unconfirmed. Check recent tasks before starting again.': return _('Start result is unconfirmed. Check recent tasks before starting again.');
	case 'Unable to start throughput test. Check the policy, runtime and configured Testing URL.': return _('Unable to start throughput test. Check the policy, runtime and configured Testing URL.');
	case 'Unable to observe throughput test. Check status to resume; no test is resubmitted.': return _('Unable to observe throughput test. Check status to resume; no test is resubmitted.');
	case 'Cancellation is unconfirmed. Check task status before retrying.': return _('Cancellation is unconfirmed. Check task status before retrying.');
	default: return _('Unable to observe throughput test. Check status to resume; no test is resubmitted.');
	}
}
async function receipt(promise) {
	const result = await promise;
	if (result?.ok === false) throw Object.assign(new Error('Throughput request failed'), { status: result.http_status, detail: spike.errorText(result) });
	return { value: result, namespace: result?.event_namespace };
}

return view.extend({
	load: function () { return spike.policies().catch(() => ({ ok: false })); },

	render: function (data) {
		this.transfer?.dispose();
		this.direction = E('select', { 'aria-label': _('Transfer direction') }, [
			E('option', { value: 'download' }, _('Download')), E('option', { value: 'upload' }, _('Upload'))
		]);
		const policies = (data?.policies || []).filter(item => !spike.isRejectPolicy(item.name));
		const names = [...new Set(['DIRECT', ...policies.map(item => item.name)])];
		this.policy = E('select', { 'aria-label': _('Throughput policy') }, names.map(name => {
			const reason = throughputUnsupported(policies.find(item => item.name === name));
			return E('option', { value: name, title: reason }, reason ? name + ' — ' + reason : name);
		}));
		this.startButton = E('button', { 'class': 'btn cbi-button-action', 'click': () => this.transfer.start(this.direction.value, this.policy.value) }, _('Start throughput test'));
		this.cancelButton = E('button', { 'class': 'btn', 'click': () => this.transfer.cancel() }, _('Cancel throughput test'));
		this.reloadButton = E('button', { 'class': 'btn', 'click': () => this.transfer.load() }, _('Reload recent tests'));
		this.result = E('div', { 'aria-live': 'polite' }); this.history = E('div');
		const root = E('div', { 'class': 'cbi-map' }, [
			spike.pageHeader(_('Diagnostics', 'spike'), _('Policy throughput test'),
				_('Measure bounded transfer throughput using the configured Testing URL. Tests continue in Core when this page closes.')),
			E('div', { 'class': 'spike-filter-bar' }, [
				E('label', [_('Direction'), this.direction]), E('label', [_('Policy'), this.policy]), this.startButton, this.cancelButton
			]),
			data?.ok === false ? E('p', { 'role': 'alert' }, _('Unable to load throughput policies. Reopen the page to retry.')) : '',
			this.result, E('details', [E('summary', _('Recent throughput tests')), this.reloadButton, this.history])
		]);
		let mounted = false;
		const session = throughput.create({
			list: () => receipt(spike.throughputTasks()),
			start: (request, namespace) => receipt(spike.throughputStart(request.direction, request.policy, namespace)),
			get: (id, namespace) => receipt(spike.throughputTask(id, namespace)),
			cancel: (id, namespace) => receipt(spike.throughputCancel(id, namespace))
		}, () => {
			if (this.transfer !== session) return;
			if (mounted && !root.isConnected) { session.dispose(); return; }
			mounted ||= root.isConnected;
			this.renderTransfer();
		});
		this.transfer = session;
		window.addEventListener('pagehide', () => session.dispose(), { once: true });
		spike.decorate(root, _('Diagnostics', 'spike')); this.renderTransfer(); void session.load(); return root;
	},

	confirm: function (title, message, action) {
		ui.showModal(title, [E('p', message), E('div', { 'class': 'right' }, [
			E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')),
			E('button', { 'class': 'btn cbi-button-negative', 'click': () => { ui.hideModal(); action(); } }, title)
		])]);
	},

	renderTransfer: function () {
		const transfer = this.transfer;
		this.startButton.disabled = transfer.busy || transfer.reading || !transfer.namespace;
		this.direction.disabled = this.policy.disabled = transfer.busy || transfer.reading;
		this.cancelButton.disabled = !transfer.busy || transfer.uncertain || transfer.cancelling || transfer.starting && transfer.cancelRequested;
		this.reloadButton.disabled = transfer.reading || transfer.starting || transfer.cancelling;
		const rows = [];
		if (transfer.starting) rows.push(E('p', { 'role': 'status' }, transfer.cancelRequested ? _('Cancellation will be sent when the task starts.') : _('Starting throughput test…')));
		if (transfer.error || transfer.uncertain) rows.push(E('p', { 'role': 'alert' }, transfer.detail || errorText(transfer.error || 'Start result is unconfirmed. Check recent tasks before starting again.')));
		if (transfer.uncertain) rows.push(E('button', { 'class': 'btn', 'click': () => this.confirm(
			_('Forget unconfirmed start'),
			_('Forget the unconfirmed start? This does not cancel or confirm any Core task.'), () => transfer.dismissUnconfirmed()) }, _('Forget unconfirmed start')));
		if (transfer.task) {
			const task = transfer.task;
			rows.push(E('p', stateLabel(task.status) + ' · ' + stateLabel(task.direction) + ' · ' + spike.formatRate(task.bytes_per_second) + ' · ' + bytes(task.bytes) + ' / ' + bytes(task.byte_limit)),
				E('p', task.policy), E('progress', { 'aria-label': _('Transferred bytes'), 'max': Math.max(1, task.byte_limit), 'value': Math.min(task.bytes, task.byte_limit) }));
			if (task.status === 'failed') rows.push(E('p', { 'role': 'alert' }, spike.statusError(task) || _('Throughput test failed. Check the policy and configured Testing URL.')));
			if (task.cancel_requested && ['queued', 'running'].includes(task.status)) rows.push(E('p', { 'role': 'status' }, _('Cancellation requested')));
			rows.push(E('button', { 'class': 'btn', 'disabled': transfer.polling || transfer.starting || transfer.cancelling, 'click': () => transfer.check() }, _('Check task status')),
				E('button', { 'class': 'btn', 'disabled': transfer.starting || transfer.cancelling, 'click': () => this.confirm(
					_('Stop observing'),
					_('Stop observing this task? It may continue in Core.'), () => transfer.stopObserving()) }, _('Stop observing')));
		}
		if (transfer.reading) rows.push(E('p', { 'role': 'status' }, _('Reading throughput tasks…')));
		this.result.replaceChildren(...rows);
		this.history.replaceChildren(...(transfer.tasks.length ? transfer.tasks.map(task => E('div', { 'class': 'cbi-section' }, [
			E('time', new Date(task.created_at_unix_ms).toLocaleString()), E('span', ' · ' + stateLabel(task.direction) + ' · ' + stateLabel(task.status)),
			E('p', task.policy), E('p', bytes(task.bytes) + ' · ' + spike.formatRate(task.bytes_per_second)),
			E('button', { 'class': 'btn', 'aria-label': _('Observe throughput task') + ' ' + task.id,
				'disabled': transfer.reading || transfer.starting || transfer.cancelling || !transfer.namespace,
				'click': () => transfer.observe(task) }, _('Observe'))
		])) : transfer.reading ? [] : [E('p', _('No recent throughput tests'))]));
	},

	handleSaveApply: null, handleSave: null, handleReset: null
});
