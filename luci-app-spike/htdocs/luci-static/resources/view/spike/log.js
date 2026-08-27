'use strict';
'require view';
'require poll';
'require ui';
'require tools.spike as spike';

function formatFields(fields) {
	if (!fields || typeof fields !== 'object')
		return '';
	return Object.keys(fields).sort().map((key) => '%s=%s'.format(key, JSON.stringify(fields[key]))).join(' ');
}

function formatEntry(entry) {
	const timestamp = entry.occurred_at_unix_ms
		? new Date(entry.occurred_at_unix_ms).toLocaleString()
		: '—';
	const fields = formatFields(entry.fields);
	return '%s [%s] %s %s%s'.format(
		timestamp,
		entry.level || '',
		entry.target || '',
		entry.message || '',
		fields ? ' ' + fields : ''
	);
}

function isProblem(entry) {
	const level = (entry.level || '').toLowerCase();
	return level === 'warn' || level === 'error' || entry.fields?.error != null;
}

return view.extend({
	load: function () {
		return Promise.all([
			spike.readLog(131072).catch(() => ({ content: '' })),
			spike.logs(500).catch(() => ({ entries: [] }))
		]);
	},

	render: function (data) {
		const fileLog = data[0]?.content || '';
		const apiLog = data[1]?.entries || [];
		this.fileLog = fileLog;
		this.apiLog = apiLog;
		const fileNode = E('textarea', {
			'id': 'spike-file-log',
			'readonly': 'readonly',
			'wrap': 'off',
			'style': 'width:100%;min-height:18em;font-family:monospace;font-size:12px'
		});
		const apiNode = E('pre', {
			'id': 'spike-api-log',
			'style': 'white-space:pre-wrap;max-height:30em;overflow:auto'
		});
		const countNode = E('span', { 'id': 'spike-log-count', 'style': 'margin-left:1em' });
		this.apiLogNode = apiNode;
		this.apiLogCountNode = countNode;
		fileNode.value = fileLog;
		const box = E('div', { 'class': 'cbi-map' }, [
			E('h2', _('Log')),
			E('div', { 'class': 'cbi-page-actions', 'style': 'text-align:left;margin:0 0 1em 0' }, [
				E('button', {
					'class': 'btn cbi-button-action',
					'click': ui.createHandlerFn(this, 'handleRefresh')
				}, _('Refresh')),
				' ',
				E('button', {
					'class': 'btn cbi-button-negative',
					'click': ui.createHandlerFn(this, 'handleClear')
				}, _('Clear service log'))
				, countNode
			]),
			E('div', { 'class': 'cbi-section', 'style': 'display:flex;gap:0.75em;align-items:end;flex-wrap:wrap' }, [
				E('label', [ _('Keyword'), E('br'), E('input', {
					'id': 'spike-log-keyword',
					'type': 'search',
					'input': L.bind(this.handleFilter, this),
					'placeholder': _('message, target or field')
				}) ]),
				E('label', [ _('Text match'), E('br'), E('select', {
					'id': 'spike-log-match',
					'change': L.bind(this.handleFilter, this)
				}, [
					E('option', { 'value': 'include' }, _('Include matches')),
					E('option', { 'value': 'exclude' }, _('Exclude matches'))
				]) ]),
				E('label', [ _('Level'), E('br'), E('select', {
					'id': 'spike-log-level',
					'change': L.bind(this.handleFilter, this)
				}, [
					E('option', { 'value': 'all' }, _('All levels')),
					E('option', { 'value': 'trace' }, 'trace'),
					E('option', { 'value': 'debug' }, 'debug'),
					E('option', { 'value': 'info' }, 'info'),
					E('option', { 'value': 'warn' }, 'warn'),
					E('option', { 'value': 'error' }, 'error')
				]) ]),
				E('label', [ _('Status'), E('br'), E('select', {
					'id': 'spike-log-status',
					'change': L.bind(this.handleFilter, this)
				}, [
					E('option', { 'value': 'all' }, _('All statuses')),
					E('option', { 'value': 'problem' }, _('Warnings / errors')),
					E('option', { 'value': 'normal' }, _('Without warnings / errors'))
				]) ])
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', _('Service log')),
				fileNode
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', _('Control API log')),
				apiNode
			])
		]);

		this.handleFilter();
		poll.add(L.bind(this.handleRefresh, this), 6);
		return box;
	},

	handleFilter: function () {
		const keywordNode = document.getElementById('spike-log-keyword');
		const matchNode = document.getElementById('spike-log-match');
		const levelNode = document.getElementById('spike-log-level');
		const statusNode = document.getElementById('spike-log-status');
		const output = document.getElementById('spike-api-log') || this.apiLogNode;
		const count = document.getElementById('spike-log-count') || this.apiLogCountNode;
		if (!output)
			return;
		const keyword = (keywordNode?.value || '').trim().toLowerCase();
		const exclude = matchNode?.value === 'exclude';
		const level = levelNode?.value || 'all';
		const status = statusNode?.value || 'all';
		const filtered = (this.apiLog || []).filter((entry) => {
			if (level !== 'all' && (entry.level || '').toLowerCase() !== level)
				return false;
			const problem = isProblem(entry);
			if (status === 'problem' && !problem)
				return false;
			if (status === 'normal' && problem)
				return false;
			if (!keyword)
				return true;
			const matches = formatEntry(entry).toLowerCase().includes(keyword);
			return exclude ? !matches : matches;
		});
		output.textContent = filtered.length
			? filtered.map(formatEntry).join('\n')
			: _('No Control API log entries match the filters.');
		if (count)
			count.textContent = _('%d of %d entries').format(filtered.length, (this.apiLog || []).length);
	},

	handleRefresh: function () {
		return this.load().then((data) => {
			const file = document.getElementById('spike-file-log');
			const api = document.getElementById('spike-api-log');
			if (file)
				file.value = data[0]?.content || '';
			if (api)
				this.apiLog = data[1]?.entries || [];
			this.handleFilter();
		});
	},

	handleClear: function () {
		return spike.clearLog().then(() => this.handleRefresh());
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
