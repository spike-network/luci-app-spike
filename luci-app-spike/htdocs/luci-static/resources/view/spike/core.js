'use strict';
'require view';
'require poll';
'require ui';
'require tools.spike as spike';

function text(value) {
	return document.createTextNode(value == null || value === '' ? '—' : String(value));
}

function row(label, value) {
	return E('tr', { 'class': 'tr' }, [
		E('td', { 'class': 'td left', 'style': 'width:220px' }, [ text(label) ]),
		E('td', { 'class': 'td left' }, [ text(value) ])
	]);
}

return view.extend({
	load: function () {
		return Promise.all([
			spike.coreStatus(),
			spike.applyStatus('').catch(() => ({ phase: 'idle', result: 'idle' }))
		]);
	},

	render: function (data) {
		const core = data[0] || {};
		this.core = core;
		const operation = data[1] || { phase: 'idle', result: 'idle' };
		const transitioning = operation.result === 'running';
		const versionInput = E('input', {
			'id': 'spike-core-version',
			'type': 'text',
			'placeholder': '0.1.0-beta.1',
			'disabled': transitioning ? '' : null
		});
		const table = E('table', { 'class': 'table spike-kv-table' }, [
			row(_('Installed'), core.installed),
			row(_('Architecture'), core.architecture),
			row(_('Supported architecture'), core.supported ? _('Yes') : _('No')),
			row(_('Release channel'), core.release_channel),
			row(_('Download path'), core.download_source),
			row(_('GitHub token'), core.token_configured ? _('Configured') : _('Not configured')),
			row(_('Control API'), core.control_api?.ok
				? '%d (minimum %d)'.format(core.control_api.api_version, core.control_api.minimum_supported_api_version)
				: _('Unavailable')),
			row(_('LuCI API compatibility'), core.api_compatible ? _('Compatible') : _('Incompatible or unavailable')),
			row(_('Control API features'), Object.entries(core.control_api?.features || {})
				.map(([ name, version ]) => '%s@%s'.format(name, version)).join(', ')),
			row(_('Rollback Core'), core.rollback_available ? core.rollback : _('Unavailable'))
		]);
		const operationBox = operation.phase === 'idle' ? '' : E('div', { 'class': 'cbi-section spike-operation-card' }, [
			E('h3', _('Latest operation')),
			E('table', { 'class': 'table' }, [
				row(_('Operation ID'), operation.operation_id),
				row(_('Action'), operation.action),
				row(_('Phase'), operation.phase),
				row(_('Result'), operation.result),
				row(_('Message'), operation.message)
			])
		]);
		const body = E('div', { 'class': 'cbi-map' }, [
			E('h2', _('Spike Core')),
			E('div', { 'class': 'cbi-section' }, [ table ]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', _('Install release')),
				E('p', [ text(_('Enter an exact version allowed by the configured release channel. The transaction verifies the release manifest and keeps one rollback binary.')) ]),
				core.api_compatible ? '' : E('p', { 'class': 'alert-message warning' },
					_('The running Core API is unavailable or outside the LuCI-supported version range. Upgrade or roll back Core to restore management features.')),
				versionInput,
				' ',
				E('button', {
					'class': 'btn cbi-button-action important',
					'disabled': transitioning || !core.supported ? '' : null,
					'click': ui.createHandlerFn(this, 'handleInstall')
				}, _('Download and install')),
				' ',
				E('button', {
					'class': 'btn cbi-button-negative important',
					'disabled': transitioning || !core.rollback_available ? '' : null,
					'click': ui.createHandlerFn(this, 'handleRollback')
				}, _('Roll back Core'))
			]),
			operationBox
		]);
		spike.decorate(body, _('Binary lifecycle'));
		if (transitioning) {
			poll.add(() => spike.applyStatus(operation.operation_id || '').then((next) => {
				if (next.result !== 'running')
					location.reload();
			}), 1);
		}
		return body;
	},

	runOperation: function (promise) {
		return promise.then((result) => {
			if (!result || result.ok === false) {
				ui.addNotification(null, E('p', [ text(result?.error || _('Operation submission failed')) ]), 'danger');
				return;
			}
			location.reload();
		}).catch((error) => {
			ui.addNotification(null, E('p', [ text(error?.message || String(error)) ]), 'danger');
		});
	},

	handleInstall: function () {
		const version = (document.getElementById('spike-core-version')?.value || '').trim();
		if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?(?:\+[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/.test(version)) {
			ui.addNotification(null, E('p', [ text(_('Enter a canonical semantic version.')) ]), 'danger');
			return;
		}
		const channel = this.core?.release_channel || 'stable';
		if (channel === 'stable' && /[-+]/.test(version)) {
			ui.addNotification(null, E('p', [ text(_('The stable channel only accepts stable versions.')) ]), 'danger');
			return;
		}
		if (channel === 'beta' && /\+/.test(version)) {
			ui.addNotification(null, E('p', [ text(_('The beta channel does not accept build metadata.')) ]), 'danger');
			return;
		}
		return this.runOperation(spike.coreInstall(version));
	},

	handleRollback: function () {
		return this.runOperation(spike.coreRollback());
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
