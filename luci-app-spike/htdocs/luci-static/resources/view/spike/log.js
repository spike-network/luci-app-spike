'use strict';
'require view';
'require poll';
'require ui';
'require tools.spike as spike';

return view.extend({
	load: function () {
		return Promise.all([
			spike.readLog(131072).catch(() => ({ content: '' })),
			spike.logs(50).catch(() => ({ entries: [] }))
		]);
	},

	render: function (data) {
		const fileLog = data[0]?.content || '';
		const apiLog = data[1]?.entries || [];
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
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', _('Service log')),
				E('textarea', {
					'id': 'spike-file-log',
					'readonly': 'readonly',
					'wrap': 'off',
					'style': 'width:100%;min-height:18em;font-family:monospace;font-size:12px'
				}, [ fileLog ])
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', _('Control API log')),
				E('pre', {
					'id': 'spike-api-log',
					'style': 'white-space:pre-wrap;max-height:22em;overflow:auto'
				}, apiLog.length
					? apiLog.map((entry) => '[%s] %s %s'.format(
						entry.level || '',
						entry.target || '',
						entry.message || ''
					)).join('\n')
					: _('No API log entries. Spike may be stopped, or logs are only in the service log.'))
			])
		]);

		poll.add(L.bind(this.handleRefresh, this), 6);
		return box;
	},

	handleRefresh: function () {
		return this.load().then((data) => {
			const file = document.getElementById('spike-file-log');
			const api = document.getElementById('spike-api-log');
			if (file)
				file.value = data[0]?.content || '';
			if (api) {
				const entries = data[1]?.entries || [];
				api.textContent = entries.length
					? entries.map((entry) => '[%s] %s %s'.format(entry.level || '', entry.target || '', entry.message || '')).join('\n')
					: _('No API log entries.');
			}
		});
	},

	handleClear: function () {
		return spike.clearLog().then(() => this.handleRefresh());
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
