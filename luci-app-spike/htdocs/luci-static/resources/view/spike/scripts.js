'use strict';
'require view';
'require ui';
'require tools.spike as spike';

return view.extend({
	load: function () {
		return spike.scripts().catch(() => ({ scripts: [] }));
	},

	render: function (data) {
		const scripts = data?.scripts || [];
		const rows = scripts.map((script, index) => E('tr', { 'class': 'tr cbi-rowstyle-%d'.format((index % 2) + 1) }, [
			E('td', { 'class': 'td' }, script.name),
			E('td', { 'class': 'td' }, script.type || '—'),
			E('td', { 'class': 'td' }, script.cronexp || script.event_name || '—'),
			E('td', { 'class': 'td' }, [
				E('button', { 'class': 'btn cbi-button-action', 'click': ui.createHandlerFn(this, 'handleNamed', script.name) }, _('Evaluate')),
				script.type === 'cron' ? E('button', { 'class': 'btn cbi-button-neutral', 'click': ui.createHandlerFn(this, 'handleCron', script.name) }, _('Run cron')) : ''
			])
		]));
		const body = E('div', { 'class': 'cbi-map' }, [
			spike.pageHeader(
				_('Runtime automation'),
				_('Scripts'),
				_('Evaluate configured scripts or temporary text against the current immutable snapshot.'),
				[]
			),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', _('Configured scripts')),
				rows.length ? E('table', { 'class': 'table spike-data-table' }, [
					E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th' }, _('Name')),
						E('th', { 'class': 'th' }, _('Type')),
						E('th', { 'class': 'th' }, _('Schedule / event')),
						E('th', { 'class': 'th' }, _('Action'))
					]), ...rows
				]) : E('p', _('No configured scripts.'))
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', _('Evaluate temporary text')),
				E('select', { 'id': 'script-mock-type' }, [
					...['cron', 'generic', 'http-request', 'http-response', 'rule', 'dns', 'event'].map((value) => E('option', { 'value': value }, value))
				]),
				E('textarea', { 'id': 'script-text', 'rows': 8, 'style': 'width:100%' }, '$done({trigger: $trigger, cron: $cronexp});'),
				E('button', { 'class': 'btn cbi-button-action', 'click': ui.createHandlerFn(this, 'handleText') }, _('Evaluate text'))
			])
		]);
		spike.decorate(body);
		this.output = E('pre', { 'class': 'spike-json-output' });
		body.appendChild(this.output);
		return body;
	},

	show: function (result) {
		this.output.textContent = JSON.stringify(result, null, 2);
	},

	handleNamed: function (name) {
		return spike.scriptEvaluate('named', name).then(L.bind(this.show, this));
	},

	handleCron: function (name) {
		return spike.scriptEvaluate('cron', name).then(L.bind(this.show, this));
	},

	handleText: function () {
		return spike.scriptEvaluate(
			'text',
			'',
			document.getElementById('script-text').value,
			document.getElementById('script-mock-type').value
		).then(L.bind(this.show, this));
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
