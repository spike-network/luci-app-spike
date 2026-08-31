'use strict';
'require view';
'require poll';
'require tools.spike as spike';

function eventText(event) {
	return [ event.category, event.severity, event.kind, event.summary ].join(' ').toLowerCase();
}

function eventRow(event) {
	return E('tr', { 'class': 'spike-event-' + (event.severity || 'info') }, [
		E('td', new Date(event.occurred_at_unix_ms || 0).toLocaleString()),
		E('td', event.severity || 'info'),
		E('td', event.category || 'runtime'),
		E('td', [ E('strong', event.summary || event.kind), E('br'), E('code', event.kind) ]),
		E('td', event.action?.label || '—')
	]);
}

return view.extend({
	load: function () {
		return spike.events(500);
	},

	render: function (data) {
		this.events = (data?.events || []).filter((event) => event.kind !== 'log').reverse();
		this.body = E('tbody');
		const box = E('div', { 'class': 'cbi-map' }, [
			spike.pageHeader(_('Observability'), _('Events'),
				_('A bounded operational timeline classified by the Core. Runtime logs remain on the Log page.')),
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
				]) ])
			]),
			E('div', { 'class': 'table cbi-section' }, E('table', { 'class': 'table' }, [
				E('thead', E('tr', [ _('Time'), _('Severity'), _('Category'), _('Event'), _('Action') ].map((label) => E('th', label)))),
				this.body
			]))
		]);
		spike.decorate(box, _('Event center'));
		this.renderRows();
		poll.add(L.bind(this.refresh, this), 5);
		return box;
	},

	renderRows: function () {
		const keyword = (document.getElementById('spike-event-keyword')?.value || '').trim().toLowerCase();
		const severity = document.getElementById('spike-event-severity')?.value || 'all';
		const filtered = this.events.filter((event) =>
			(severity === 'all' || event.severity === severity) && (!keyword || eventText(event).includes(keyword)));
		this.body.replaceChildren(...(filtered.length ? filtered.map(eventRow) : [
			E('tr', E('td', { 'colspan': 5 }, _('No operational events match the current filter.')))
		]));
	},

	refresh: function () {
		return spike.events(500).then((data) => {
			this.events = (data?.events || []).filter((event) => event.kind !== 'log').reverse();
			this.renderRows();
		});
	}
});
