'use strict';
'require view';
'require ui';
'require tools.spike as spike';
'require tools.spike_dns as dnsActions';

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
			E('th', { 'class': 'th' }, _('Expires', 'spike'))
		]), ...rows
	]) : E('p', _('DNS cache is empty.'));
}

function label(key) {
	return spike.fieldLabel(key);
}

function resultFacts(value, prefix, rows) {
	if (!value || typeof value !== 'object')
		return rows;
	Object.entries(value).forEach(([ key, item ]) => {
		if (['ok', 'raw', 'error', 'code', 'args', 'schema_version', 'event_namespace', 'http_status', 'exit_code'].includes(key))
			return;
		const path = prefix ? '%s · %s'.format(prefix, label(key)) : label(key);
		if (item != null && typeof item === 'object' && !Array.isArray(item))
			resultFacts(item, path, rows);
		else if (['string', 'number', 'boolean'].includes(typeof item))
			rows.push([path, typeof item === 'boolean' ? (item ? _('Yes') : _('No', 'spike')) : (['mode', 'source', 'status'].includes(key) ? spike.stateLabel(item) : String(item))]);
	});
	return rows;
}

function resultPanel(result) {
	const failed = result?.ok === false || !!result?.error;
	const facts = resultFacts(result, '', []).slice(0, 12);
	return E('div', { 'class': 'cbi-section spike-dns-result' }, [
		E('div', { 'class': 'alert-message ' + (failed ? 'warning' : 'success') }, [
			E('strong', failed ? _('DNS operation needs attention') : _('DNS operation completed')),
			result?.error ? E('p', spike.errorText(result)) : ''
		]),
		facts.length ? E('table', { 'class': 'table spike-kv-table' }, facts.map(([ key, value ]) =>
			E('tr', [E('td', key), E('td', value)]))) : '',
		E('details', { 'class': 'spike-technical-details' }, [
			E('summary', _('Technical details')),
			E('pre', { 'class': 'spike-output' }, JSON.stringify(result, null, 2))
		])
	]);
}

return view.extend({
	load: function () {
		return dnsActions.readCache();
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
		this.resultBox = E('div');
		this.cacheBox = E('div', { 'class': 'cbi-section' }, [ E('h3', _('DNS cache')),
			Array.isArray(data?.dnsCache) ? cacheTable(data.dnsCache)
				: E('p', { 'class': 'alert-message warning', 'role': 'alert' }, _('Request failed')) ]);
		body.appendChild(this.resultBox);
		body.appendChild(this.cacheBox);
		return body;
	},

	setResult: function (result) {
		this.resultBox.replaceChildren(resultPanel(result));
	},

	handleDelay: function () {
		return spike.dnsDelay().then(L.bind(this.setResult, this));
	},

	handleRefresh: function () {
		const box = this.cacheBox;
		return dnsActions.readCache().then((result) => {
			if (!result || box !== this.cacheBox || box.isConnected === false) return;
			if (result.error) {
				if (result.code === 'runtime_changed') box.replaceChildren(E('h3', _('DNS cache')));
				return this.setResult(result);
			}
			box.replaceChildren(E('h3', _('DNS cache')), cacheTable(result.dnsCache));
			this.resultBox.replaceChildren();
		});
	},

	handleFlush: function () {
		let flushed;
		return dnsActions.confirmFlush({
			root: this.cacheBox,
			onFlushed: (result) => {
				flushed = result;
				this.setResult(result);
				this.cacheBox.replaceChildren(E('h3', _('DNS cache')));
			},
			onCache: (cache) => {
				this.cacheBox.replaceChildren(E('h3', _('DNS cache')), cacheTable(cache.dnsCache));
				this.setResult(flushed);
			},
			onError: (result, retry) => {
				if (result.code === 'runtime_changed') this.cacheBox.replaceChildren(E('h3', _('DNS cache')));
				this.setResult(result);
				if (retry) this.resultBox.appendChild(E('button', { class: 'btn', click: retry }, _('Refresh cache')));
			}
		});
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
