'use strict';
'require view';
'require ui';
'require tools.spike as spike';

function cacheTable(entries) {
	const rows = entries.map((entry, index) => E('tr', { 'class': 'tr cbi-rowstyle-%d'.format((index % 2) + 1) }, [
		E('td', { 'class': 'td' }, entry.domain || '—'),
		E('td', { 'class': 'td' }, entry.address || '—'),
		E('td', { 'class': 'td' }, entry.expires == null ? '—' : String(entry.expires))
	]));
	return rows.length ? E('table', { 'class': 'table spike-data-table' }, [
		E('tr', { 'class': 'tr table-titles' }, [
			E('th', { 'class': 'th' }, _('Domain')),
			E('th', { 'class': 'th' }, _('Address')),
			E('th', { 'class': 'th' }, _('Expires'))
		]), ...rows
	]) : E('p', _('DNS cache is empty.'));
}

return view.extend({
	load: function () {
		return spike.dnsCache().catch(() => ({ dnsCache: [] }));
	},

	render: function (data) {
		const body = E('div', { 'class': 'cbi-map' }, [
			spike.pageHeader(
				_('Resolver state'),
				_('DNS'),
				_('Measure Core DNS delay and inspect the bounded runtime cache.'),
				[]
			),
			E('div', { 'class': 'spike-action-row' }, [
				E('button', { 'class': 'btn cbi-button-action', 'click': ui.createHandlerFn(this, 'handleDelay') }, _('Measure delay')),
				E('button', { 'class': 'btn cbi-button-neutral', 'click': ui.createHandlerFn(this, 'handleRefresh') }, _('Refresh cache')),
				E('button', { 'class': 'btn cbi-button-negative', 'click': ui.createHandlerFn(this, 'handleFlush') }, _('Flush cache'))
			])
		]);
		spike.decorate(body);
		this.resultBox = E('pre', { 'class': 'spike-json-output' });
		this.cacheBox = E('div', { 'class': 'cbi-section' }, [ E('h3', _('DNS cache')), cacheTable(data?.dnsCache || []) ]);
		body.appendChild(this.resultBox);
		body.appendChild(this.cacheBox);
		return body;
	},

	setResult: function (result) {
		this.resultBox.textContent = JSON.stringify(result, null, 2);
	},

	handleDelay: function () {
		return spike.dnsDelay().then(L.bind(this.setResult, this));
	},

	handleRefresh: function () {
		return spike.dnsCache().then((result) => {
			this.cacheBox.replaceChildren(E('h3', _('DNS cache')), cacheTable(result?.dnsCache || []));
		});
	},

	handleFlush: function () {
		return spike.dnsFlush().then((result) => {
			this.setResult(result);
			return this.handleRefresh();
		});
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
