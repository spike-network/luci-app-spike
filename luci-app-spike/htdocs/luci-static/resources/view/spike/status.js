'use strict';
'require view';
'require ui';
'require uci';
'require tools.spike as spike';

function badge(ok, okText, failText) {
	return E('span', {
		'class': 'label',
		'style': ok
			? 'background:#46a546;color:#fff;padding:2px 8px;border-radius:3px'
			: 'background:#c43c35;color:#fff;padding:2px 8px;border-radius:3px'
	}, ok ? okText : failText);
}

function kvTable(rows) {
	const table = E('table', { 'class': 'table' });
	rows.forEach((row, index) => {
		table.appendChild(E('tr', { 'class': index % 2 ? 'tr cbi-rowstyle-2' : 'tr cbi-rowstyle-1' }, [
			E('td', { 'class': 'td left', 'style': 'width:220px' }, [ row[0] ]),
			E('td', { 'class': 'td left' }, [ row[1] ?? '—' ])
		]));
	});
	return table;
}

function actionButton(id, label, handler, style) {
	return E('button', {
		'class': 'btn ' + (style || 'cbi-button-apply'),
		'click': ui.createHandlerFn(this, handler),
		'id': id
	}, [ label ]);
}

return view.extend({
	load: function () {
		return Promise.all([
			uci.load('spike'),
			spike.version().catch(() => ({})),
			spike.status(),
			spike.runtimeStatus().catch(() => null),
			spike.metrics().catch(() => null),
			spike.outbound().catch(() => null)
		]);
	},

	render: function (data) {
		const version = data[1] || {};
		const running = data[2] === true || version.running === true;
		const status = data[3] && !data[3].error ? data[3] : null;
		const metrics = data[4] && !data[4].error ? data[4] : null;
		const outbound = data[5] && !data[5].error ? data[5] : null;
		const enabled = uci.get('spike', 'main', 'enabled') === '1';
		const profile = uci.get('spike', 'main', 'profile') || 'example.conf';
		const capture = uci.get('spike', 'main', 'capture') || 'none';

		const body = E('div');
		const overview = E('div', { 'class': 'cbi-section' }, [
			E('h3', _('Overview')),
			kvTable([
				[ _('Service'), badge(running, _('Running'), _('Stopped')) ],
				[ _('Enabled at boot'), enabled ? _('Yes') : _('No') ],
				[ _('Version'), version.version || _('Not installed') ],
				[ _('Profile'), profile ],
				[ _('Capture'), capture ],
				[ _('Revision'), status?.revision != null ? String(status.revision) : '—' ],
				[ _('Groups / leaves / rules'), status
					? '%d / %d / %d'.format(status.groups || 0, status.leaves || 0, status.rules || 0)
					: '—' ],
				[ _('GeoIP'), status ? (status.geoip_loaded ? _('Loaded') : _('Not loaded')) : '—' ],
				[ _('Outbound mode'), outbound?.mode || '—' ]
			])
		]);

		const listeners = E('div', { 'class': 'cbi-section' }, [
			E('h3', _('Listeners')),
			(status?.listeners && status.listeners.length)
				? kvTable(status.listeners.map((item) => [ item.kind, item.address ]))
				: E('p', _('No active listeners. Start Spike with a valid profile.'))
		]);

		const traffic = E('div', { 'class': 'cbi-section' }, [
			E('h3', _('Runtime')),
			metrics ? kvTable([
				[ _('Uptime'), '%d s'.format(metrics.uptime_seconds || 0) ],
				[ _('Live connections'), String(metrics.connections?.live ?? '—') ],
				[ _('Started / finished'), '%s / %s'.format(
					metrics.connections?.started_total ?? '—',
					metrics.connections?.finished_total ?? '—'
				) ],
				[ _('Upload'), spike.formatBytes(metrics.traffic?.upload_bytes_total) ],
				[ _('Download'), spike.formatBytes(metrics.traffic?.download_bytes_total) ],
				[ _('Upload rate'), spike.formatRate(metrics.traffic?.upload_bytes_per_second) ],
				[ _('Download rate'), spike.formatRate(metrics.traffic?.download_bytes_per_second) ],
				[ _('DNS cache / fake-IP'), '%s / %s'.format(
					metrics.dns?.cache_entries ?? '—',
					metrics.dns?.fake_ip_entries ?? '—'
				) ]
			]) : E('p', _('Metrics are unavailable while Spike is stopped.'))
		]);

		const controls = E('div', { 'class': 'cbi-section' }, [
			E('h3', _('Control')),
			E('div', { 'class': 'cbi-page-actions', 'style': 'text-align:left;margin:0' }, [
				actionButton.call(this, 'btn-start', _('Start'), this.handleStart, 'cbi-button-save'),
				' ',
				actionButton.call(this, 'btn-stop', _('Stop'), this.handleStop, 'cbi-button-reset'),
				' ',
				actionButton.call(this, 'btn-restart', _('Restart'), this.handleRestart, 'cbi-button-action'),
				' ',
				actionButton.call(this, 'btn-reload', _('Reload profile'), this.handleReload, 'cbi-button-apply'),
				' ',
				actionButton.call(this, 'btn-refresh', _('Refresh'), this.handleRefresh, 'cbi-button-action')
			]),
			E('div', { 'style': 'margin-top:1em' }, [
				E('label', { 'style': 'margin-right:8px' }, _('Outbound')),
				E('select', { 'id': 'spike-outbound-mode', 'style': 'margin-right:8px' }, [
					E('option', { 'value': 'rule', 'selected': outbound?.mode === 'rule' ? '' : null }, _('Rule')),
					E('option', { 'value': 'direct', 'selected': outbound?.mode === 'direct' ? '' : null }, _('Direct')),
					E('option', { 'value': 'global', 'selected': outbound?.mode === 'global' ? '' : null }, _('Global'))
				]),
				E('input', {
					'id': 'spike-outbound-policy',
					'type': 'text',
					'placeholder': _('Global policy name'),
					'value': outbound?.global_policy || '',
					'style': 'margin-right:8px'
				}),
				actionButton.call(this, 'btn-outbound', _('Apply mode'), this.handleOutbound, 'cbi-button-apply')
			])
		]);

		body.appendChild(overview);
		body.appendChild(controls);
		body.appendChild(listeners);
		body.appendChild(traffic);
		return body;
	},

	handleStart: function () {
		ui.addNotification(null, E('p', _('Starting Spike…')), 'info');
		return spike.startNow().then((result) => {
			if (!result || result.ok === false || result.running !== true) {
				ui.addNotification(null, E('pre', {
					'style': 'white-space:pre-wrap'
				}, result && result.error ? result.error : _('Start failed')), 'danger');
				return;
			}
			ui.addNotification(null, E('p', _('Spike is running.')), 'info');
			location.reload();
		}).catch((err) => {
			ui.addNotification(null, E('p', err && err.message ? err.message : String(err)), 'danger');
		});
	},

	handleStop: function () {
		return spike.stopNow().then((result) => {
			if (result && result.ok === false) {
				ui.addNotification(null, E('p', result.error || _('Stop failed')), 'danger');
				return;
			}
			location.reload();
		}).catch((err) => {
			ui.addNotification(null, E('p', err && err.message ? err.message : String(err)), 'danger');
		});
	},

	handleRestart: function () {
		return spike.stopNow().then((stopResult) => {
			if (stopResult && stopResult.ok === false)
				return stopResult;
			return spike.startNow();
		}).then((result) => {
			if (result && (result.ok === false || result.running === false)) {
				ui.addNotification(null, E('pre', {
					'style': 'white-space:pre-wrap'
				}, result.error || _('Restart failed')), 'danger');
				return;
			}
			location.reload();
		});
	},

	handleReload: function () {
		return spike.runtimeReload().then((result) => {
			const err = spike.errorText(result);
			if (err)
				ui.addNotification(null, E('p', err), 'danger');
			else
				ui.addNotification(null, E('p', _('Profile reloaded (revision %s).').format(result.revision ?? '—')), 'info');
		});
	},

	handleRefresh: function () {
		return this.load().then(L.bind(function (data) {
			const node = this.render(data);
			const current = document.querySelector('#view > div');
			if (current && current.parentNode)
				current.parentNode.replaceChild(node, current);
		}, this));
	},

	handleOutbound: function () {
		const mode = document.getElementById('spike-outbound-mode').value;
		const policy = document.getElementById('spike-outbound-policy').value;
		return spike.outboundSet(mode, policy).then((result) => {
			const err = spike.errorText(result);
			if (err)
				ui.addNotification(null, E('p', err), 'danger');
			else
				ui.addNotification(null, E('p', _('Outbound mode updated.')), 'info');
		});
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
