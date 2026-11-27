'use strict';
'require view';
'require form';
'require uci';
'require poll';
'require ui';
'require tools.spike as spike';

function text(value) {
	return document.createTextNode(value == null || value === '' ? '—' : String(value));
}

function row(label, value) {
	return E('tr', { 'class': 'tr' }, [
		E('td', { 'class': 'td left spike-kv-label' }, [ text(label) ]),
		E('td', { 'class': 'td left' }, [ text(value) ])
	]);
}

return view.extend({
	handleSaveApply: function (ev, mode) {
		return spike.handleSaveApply(this, ev, mode);
	},

	load: function () {
		return Promise.all([
			uci.load('spike'),
			spike.coreStatus(),
			spike.applyStatus('').catch(() => ({ phase: 'idle', result: 'idle' }))
		]);
	},

	render: function (data) {
		const core = data[1] || {};
		this.core = core;
		const operation = data[2] || { phase: 'idle', result: 'idle' };
		const transitioning = operation.result === 'running';
		const m = new form.Map('spike');
		const settings = m.section(
			form.NamedSection,
			'main',
			'spike',
			_('Core update settings'),
			_('Choose which releases are allowed and how verified archives are downloaded.')
		);
		settings.addremove = false;

		const coreChannel = settings.option(
			form.ListValue,
			'core_release_channel',
			_('Core release channel'),
			_('Controls which exact semantic versions may be installed. It does not update Core automatically.')
		);
		coreChannel.value('stable', _('Stable releases'));
		coreChannel.value('beta', _('Stable and pre-release'));
		coreChannel.value('manual', _('Any exact semantic version'));
		coreChannel.default = 'stable';
		this.coreChannelOption = coreChannel;

		const coreSource = settings.option(
			form.ListValue,
			'core_download_source',
			_('Core download path'),
			_('Direct uses GitHub. Through Spike uses the running mixed proxy. ghfast only accelerates public archives.')
		);
		coreSource.value('direct', _('Direct GitHub'));
		coreSource.value('spike', _('Through running Spike'));
		coreSource.value('ghfast', _('ghfast public mirror'));
		coreSource.default = 'direct';

		const githubToken = settings.option(
			form.Value,
			'core_github_token',
			_('GitHub token'),
			_('Optional token for a private release repository. It is never returned by the API or written to operation logs.')
		);
		githubToken.password = true;
		githubToken.datatype = 'and(minlength(1),maxlength(255))';

		const versionInput = E('input', {
			'id': 'spike-core-version',
			'type': 'text',
			'placeholder': '0.1.0-beta.1',
			'disabled': transitioning || core.recovery_pending ? '' : null
		});
		const statusTable = E('table', { 'class': 'table spike-kv-table' }, [
			row(_('Installed'), core.installed),
			row(_('Architecture'), core.architecture),
			row(_('Supported architecture'), core.supported ? _('Yes') : _('No', 'spike')),
			row(_('Release channel'), ({ stable: _('Stable releases'), beta: _('Stable and pre-release'), manual: _('Any exact semantic version') })[core.release_channel] || _('Unknown', 'spike')),
			row(_('Download path'), ({ direct: _('Direct GitHub'), spike: _('Through running Spike'), ghfast: _('ghfast public mirror') })[core.download_source] || _('Unknown', 'spike')),
			row(_('GitHub token'), core.token_configured ? _('Configured') : _('Not configured')),
			row(_('Control API'), core.control_api?.ok
				? _('%d (minimum %d)', 'spike').format(core.control_api.api_version, core.control_api.minimum_supported_api_version)
				: _('Unavailable')),
			row(_('LuCI API compatibility'), core.api_compatible ? _('Compatible') : _('Incompatible or unavailable')),
			row(_('Control API features'), Object.entries(core.control_api?.features || {})
				.map(([ name, version ]) => '%s@%s'.format(name, version)).join(', ')),
			row(_('Rollback Core'), core.rollback || _('Unavailable')),
			row(_('Core recovery'), core.recovery_pending ? _('Required', 'spike') : _('Not required'))
		]);
		const operationBox = operation.phase === 'idle' ? '' : E('div', { 'class': 'cbi-section spike-operation-card' }, [
			E('h3', _('Latest operation')),
			E('table', { 'class': 'table spike-kv-table' }, [
				row(_('Operation ID'), operation.operation_id),
				row(_('Action'), spike.stateLabel(operation.action)),
				row(_('Phase'), spike.stateLabel(operation.phase)),
				row(_('Result'), spike.stateLabel(operation.result)),
				row(_('Message'), spike.messageText(operation.message, spike.stateLabel(operation.phase)))
			])
		]);

		return m.render().then((settingsNode) => {
			const body = E('div', { 'class': 'cbi-map' }, [
				spike.pageHeader(
					_('Binary lifecycle'),
					_('Spike Core'),
					_('Inspect API compatibility, configure verified downloads, and replace or restore the Core binary.'),
					[
						spike.signal(core.installed || _('Not installed'), _('Installed')),
						spike.signal(
							core.api_compatible ? _('Compatible') : _('Needs attention'),
							_('LuCI API'),
							core.api_compatible ? 'is-good' : 'is-warn'
						)
					]
				),
				E('div', { 'class': 'cbi-section' }, [
					E('h3', _('Current Core')),
					statusTable
				]),
				settingsNode,
				E('div', { 'class': 'cbi-section' }, [
					E('h3', _('Install release')),
					E('p', [ text(_('Enter an exact version allowed by the configured release channel. The transaction verifies the release manifest and keeps one rollback binary.')) ]),
					core.recovery_pending ? E('p', { 'class': 'alert-message warning' },
						_('An interrupted Core transition must be recovered before another installation.')) : '',
					core.api_compatible ? '' : E('p', { 'class': 'alert-message warning' },
						_('The running Core API is unavailable or outside the LuCI-supported version range. Upgrade or roll back Core to restore management features.')),
					E('div', { 'class': 'spike-action-row' }, [
						versionInput,
						E('button', {
							'class': 'btn cbi-button-action important',
							'disabled': transitioning || core.recovery_pending || !core.supported ? '' : null,
							'click': ui.createHandlerFn(this, 'handleInstall')
						}, _('Download and install')),
						E('button', {
							'class': 'btn cbi-button-negative important',
							'disabled': transitioning || !core.rollback_available ? '' : null,
							'click': ui.createHandlerFn(this, 'handleRollback')
						}, core.recovery_pending ? _('Recover Core') : _('Roll back Core'))
					])
				]),
				operationBox
			]);
			spike.decorate(body);
			if (transitioning) {
				poll.add(() => spike.applyStatus(operation.operation_id || '').catch(() => null).then((next) => {
					if (next && next.result !== 'running')
						location.reload();
				}), 1);
			}
			return body;
		});
	},

	runOperation: function (promise) {
		return promise.then((result) => {
			if (result?.busy) {
				ui.addNotification(null, E('p', [ text(_('Another operation is running. This request was not submitted.')) ]), 'warning');
				return;
			}
			if (!result || result.ok === false || !result.operation_id) {
				ui.addNotification(null, E('p', [ text(spike.errorText(result, _('Operation submission failed')) || _('Operation submission failed')) ]), 'danger');
				return;
			}
			location.reload();
		}).catch((error) => {
			ui.addNotification(null, E('p', [ text(spike.messageText(error?.message)) ]), 'danger');
		});
	},

	handleInstall: function () {
		if (this.core?.recovery_pending) {
			ui.addNotification(null, E('p', _('An interrupted Core transition must be recovered before another installation.')), 'warning');
			return;
		}
		const version = (document.getElementById('spike-core-version')?.value || '').trim();
		if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?(?:\+[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/.test(version)) {
			ui.addNotification(null, E('p', [ text(_('Enter a canonical semantic version.')) ]), 'danger');
			return;
		}
		const appliedChannel = this.core?.release_channel || 'stable';
		const channel = this.coreChannelOption?.formvalue('main') || appliedChannel;
		if (channel !== appliedChannel) {
			ui.addNotification(null, E('p', [ text(_('Save and apply the Core update settings before installing.')) ]), 'warning');
			return;
		}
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
		const recovering = this.core?.recovery_pending;
		return ui.showModal(recovering ? _('Recover Spike Core') : _('Roll back Spike Core'), [
			E('p', recovering
				? _('Recover the interrupted Core transition using its retained recovery state?')
				: _('Replace the installed Core with the single rollback version %s?').format(this.core?.rollback || '—')),
			E('p', recovering
				? _('Recovery restores the previous binary and running state, or finalizes an already committed transition.')
				: _('Spike will restart if the rollback passes validation.')),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')),
				' ',
				E('button', {
					'class': 'btn cbi-button-negative important',
					'click': ui.createHandlerFn(this, function () {
						ui.hideModal();
						return this.runOperation(spike.coreRollback());
					})
				}, recovering ? _('Recover Core') : _('Roll back Core'))
			])
		]);
	}
});
