'use strict';
'require view';
'require ui';
'require uci';
'require poll';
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

function actionButton(id, label, handler, style, disabled) {
	return E('button', {
		'class': 'btn ' + (style || 'cbi-button-apply'),
		'click': ui.createHandlerFn(this, handler),
		'id': id,
		'disabled': disabled ? '' : null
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
			spike.outbound().catch(() => null),
			spike.applyStatus('').catch(() => ({ phase: 'idle', result: 'idle' }))
		]);
	},

	render: function (data) {
		const version = data[1] || {};
		const running = data[2] === true || version.running === true;
		const status = data[3] && !data[3].error ? data[3] : null;
		const metrics = data[4] && !data[4].error ? data[4] : null;
		const outbound = data[5] && !data[5].error ? data[5] : null;
		const operation = data[6] || { phase: 'idle', result: 'idle' };
		const transitioning = operation.result === 'running';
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
				,[ _('Configuration operation'), operation.phase === 'idle'
					? _('Idle')
					: '%s · %s · %s'.format(
						operation.action || 'apply',
						operation.phase || '—',
						operation.action_taken || 'none'
					) ]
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
				actionButton.call(this, 'btn-start', _('Start'), this.handleStart, 'cbi-button-save', transitioning),
				' ',
				actionButton.call(this, 'btn-stop', _('Stop'), this.handleStop, 'cbi-button-reset', transitioning),
				' ',
				actionButton.call(this, 'btn-restart', _('Restart'), this.handleRestart, 'cbi-button-action', transitioning),
				' ',
				actionButton.call(this, 'btn-reload', _('Reload profile'), this.handleReload, 'cbi-button-apply', transitioning),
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
		if (transitioning) {
			poll.add(L.bind(function () {
				return spike.applyStatus(operation.operation_id || '').then((next) => {
					if (next.result !== 'running')
						location.reload();
				});
			}, this), 1);
		}
		return body;
	},

	runTransition: function (action) {
		ui.addNotification(null, E('p', _('Submitting Spike configuration operation…')), 'info');
		return spike.applySubmit(action).then((result) => {
			if ((!result || result.ok === false) && !result?.busy) {
				ui.addNotification(null, E('p', result?.error || _('Operation submission failed')), 'danger');
				return;
			}
			location.reload();
		}).catch((err) => {
			ui.addNotification(null, E('p', err?.message || String(err)), 'danger');
		});
	},

	handleStart: function () {
		return this.runTransition('start');
	},

	handleStop: function () {
		return this.runTransition('stop');
	},

	handleRestart: function () {
		return this.runTransition('restart');
	},

	handleReload: function () {
		return this.runTransition('reload');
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
