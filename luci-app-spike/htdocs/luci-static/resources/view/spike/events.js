'use strict';
'require view';
'require poll';
'require ui';
'require tools.spike as spike';
'require tools.spike_journal as journal';

function eventText(event) {
	return [ event.category, event.severity, event.kind, event.summary ].join(' ').toLowerCase();
}

function eventDestination(target) {
	switch (target) {
	case 'overview': return ['status'];
	case 'groups': return ['groups'];
	case 'providers': return ['resources', 'providers'];
	case 'config': return ['resources', 'profile'];
	case 'connections': return ['traffic', 'connections'];
	case 'diagnostics': return ['troubleshooting', 'diagnostics'];
	case 'events': return ['troubleshooting', 'events'];
	case 'logs': return ['troubleshooting', 'log'];
	default: return null;
	}
}

function actionLabel(target) {
	switch (target) {
	case 'overview': return _('Open overview');
	case 'groups': return _('Open groups');
	case 'providers': return _('Open providers');
	case 'config': return _('Open config');
	case 'connections': return _('Open connections');
	case 'diagnostics': return _('Open diagnostics');
	case 'events': return _('Open events');
	case 'logs': return _('Open logs');
	}
}

function eventRow(event) {
	const destination = eventDestination(event.action?.target);
	const occurred = event.occurred_at_unix_ms
		? new Date(event.occurred_at_unix_ms).toLocaleString()
		: '—';
	const technical = event.details || event.context || event.data;
	return E('tr', { 'class': 'spike-event-' + (event.severity || 'info') }, [
		E('td', { 'data-title': _('Time') }, occurred),
		E('td', { 'data-title': _('Severity') },
			E('span', { 'class': 'spike-status-pill ' + (event.severity === 'error' ? 'is-bad' : event.severity === 'warning' ? 'is-warn' : 'is-ok') }, spike.stateLabel(event.severity || 'info'))),
		E('td', { 'data-title': _('Category') }, spike.stateLabel(event.category || 'runtime')),
		E('td', { 'data-title': _('Event') }, [
			E('strong', spike.eventSummary(event)),
			E('div', { 'class': 'spike-event-kind' }, event.kind || '—'),
			technical ? E('details', { 'class': 'spike-event-details' }, [
				E('summary', _('Details')),
				E('pre', { 'class': 'spike-output' }, JSON.stringify(technical, null, 2))
			]) : ''
		]),
		E('td', { 'data-title': _('Action') }, event.action ? [
			destination ? E('a', { 'class': 'btn', 'href': L.url('admin', 'services', 'spike', ...destination) }, actionLabel(event.action.target)) :
				E('strong', event.action.label || _('Recommended action')),
			event.action.description ? E('div', { 'class': 'spike-event-action-note' }, event.action.description) : ''
		] : E('span', { 'class': 'spike-event-action-note' }, _('No action required')))
	]);
}

return view.extend({
	load: function () {
		return spike.events(500, '', '', true).catch(() => null);
	},

	render: function (data) {
		this.journal = journal.create();
		this.readWarning = E('p', { 'role': 'status' });
		this.updateSnapshot(data);
		this.body = E('tbody');
		this.pauseButton = E('button', { 'class': 'btn', 'click': () => {
			this.journal.toggle(); this.renderRows();
		} }, _('Pause observation'));
		const box = E('div', { 'class': 'cbi-map' }, [
			spike.pageHeader(_('Observability'), _('Events'),
				_('A bounded operational timeline classified by the Core. Runtime logs remain on the Log page.')),
			E('div', { 'class': 'spike-action-row' }, [
				E('button', { 'class': 'btn', 'click': () => this.refresh() }, _('Refresh')),
				this.pauseButton,
				E('button', { 'class': 'btn', 'click': () => { this.journal.clear(); this.renderRows(); } }, _('Clear current view')),
				E('button', { 'class': 'btn', 'click': () => this.exportRecords(true) }, _('Export JSONL')),
				E('button', { 'class': 'btn', 'click': () => this.exportRecords(false) }, _('Export Text'))
			]),
			E('div', { 'class': 'cbi-section spike-filter-bar' }, [
				E('label', [ _('Keyword'), E('br'), E('input', {
					'id': 'spike-event-keyword', 'type': 'search',
					'input': L.bind(this.renderRows, this)
				}) ]),
				E('label', [ _('Severity'), E('br'), E('select', {
					'id': 'spike-event-severity', 'change': L.bind(this.renderRows, this)
				}, [
					E('option', { 'value': 'all' }, _('All severities')),
					E('option', { 'value': 'info' }, _('Info')),
					E('option', { 'value': 'warning' }, _('Warning')),
					E('option', { 'value': 'error' }, _('Error'))
				]) ]),
				E('label', [ _('Display order'), E('br'), E('select', {
					'id': 'spike-event-order', 'change': L.bind(this.renderRows, this)
				}, [ E('option', { 'value': 'newest' }, _('Newest first')), E('option', { 'value': 'oldest' }, _('Oldest first')) ]) ])
			]),
			this.readWarning,
			E('div', { 'class': 'table cbi-section' }, E('table', { 'class': 'table spike-events-table' }, [
				E('thead', E('tr', [ _('Time'), _('Severity'), _('Category'), _('Event'), _('Action') ].map((label) => E('th', label)))),
				this.body
			]))
		]);
		spike.decorate(box, _('Event center'));
		this.renderRows();
		poll.add(L.bind(this.refresh, this), 5);
		return box;
	},

	updateSnapshot: function (data) {
		this.readFailed = !this.journal.update(data, 'events');
		this.readWarning.textContent = this.readFailed ? _('Unable to update events. Refresh to retry.') : '';
	},

	renderRows: function () {
		const keyword = (document.getElementById('spike-event-keyword')?.value || '').trim().toLowerCase();
		const severity = document.getElementById('spike-event-severity')?.value || 'all';
		const filtered = journal.ordered(this.journal.rows().filter((event) =>
			(severity === 'all' || event.severity === severity) && (!keyword || eventText(event).includes(keyword))),
			document.getElementById('spike-event-order')?.value === 'oldest');
		this.visibleRecords = filtered;
		this.pauseButton.textContent = this.journal.frozen === null ? _('Pause observation') : _('Resume observation');
		this.body.replaceChildren(...(filtered.length ? filtered.map(eventRow) : [
			E('tr', E('td', { 'colspan': 5 }, this.readFailed ? _('Unavailable') : _('No operational events match the current filter.')))
		]));
	},

	refresh: function () {
		const read = this.readGeneration = (this.readGeneration || 0) + 1;
		return this.load().then((data) => {
			if (read !== this.readGeneration) return;
			const frozen = this.journal.frozen;
			this.updateSnapshot(data);
			if (this.journal.frozen === null || frozen !== this.journal.frozen) this.renderRows();
		});
	},

	exportRecords: function (json) {
		try { journal.download(this.visibleRecords || [], json, 'spike-events'); }
		catch { ui.addNotification(null, E('p', _('Unable to export the selected records.')), 'error'); }
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
