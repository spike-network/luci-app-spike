'use strict';
'require view';
'require form';
'require uci';
'require poll';
'require ui';
'require tools.spike as spike';

const CHECK_INTERVAL_SECONDS = 86400;

function text(value) {
	return document.createTextNode(value == null || value === '' ? '—' : String(value));
}

function row(label, value, node) {
	return E('tr', { 'class': 'tr' }, [
		E('td', { 'class': 'td left spike-kv-label' }, [ text(label) ]),
		E('td', { 'class': 'td left' }, [ node || text(value) ])
	]);
}

function notice(message, level) {
	ui.addNotification(null, E('p', [ text(message) ]), level || 'warning');
}

function dateTime(value) {
	const date = new Date(value);
	return value && Number.isFinite(date.valueOf()) ? date.toLocaleString() : '';
}

function checkSummary(info) {
	if (info.failed) return _('Update check failed. Check the network and GitHub access.', 'spike');
	if (!info.checked_at) return _('Not checked', 'spike');
	if (!info.latest) return _('No release on this channel.');
	if (!info.installed) return _('Installed version unknown.');
	return info.available ? _('Update available', 'spike') : _('No newer version found.');
}

function versionError(version, channel) {
	const parts = version.length <= 96 &&
		version.match(/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/);
	// Only numeric prerelease identifiers forbid leading zeros. Build metadata may contain them.
	if (!parts || /(^-|\.)0[0-9]+(\.|$)/.test(parts[4] || ''))
		return _('Enter a canonical semantic version.');
	const dev = /^[0-9]+\.[0-9]+\.[0-9]+-[0-9]{12}([0-9]{2})?-[0-9a-f]{8}$/.test(version);
	if (channel === 'stable' && /[-+]/.test(version))
		return _('The stable channel only accepts stable versions.');
	if (channel === 'beta' && /\+/.test(version))
		return _('The beta channel does not accept build metadata.');
	if (channel === 'beta' && dev)
		return _('The beta channel does not accept development builds.');
	if (channel === 'dev' && !dev)
		return _('Enter a timestamped development version.');
}

return view.extend({
	handleSaveApply: async function (ev, mode) {
		const result = await spike.handleSaveApply(this, ev, mode);
		if (result?.result === 'succeeded')
			location.reload();
		return result;
	},

	load: function () {
		return Promise.all([
			uci.load('spike'),
			spike.coreStatus(),
			spike.applyStatus('').catch(() => null),
			spike.updateStatus().catch(() => null)
		]);
	},

	render: function (data) {
		const core = this.core = data[1] || {};
		const operation = data[2];
		const updates = this.updates = data[3]?.ok && data[3].core && data[3].luci ? data[3] : null;
		const running = operation?.result === 'running';
		this.busy = running || !operation || operation.ok === false;
		this.recovery = operation?.profile_recovery_pending || operation?.configuration_recovery_pending ||
			core.recovery_pending || updates?.core.recovery_pending || updates?.luci.recovery_pending;
		const channels = {
			stable: _('Stable releases'), beta: _('Stable and beta releases'),
			dev: _('Development builds'), manual: _('Manual (exact version)')
		};
		const sources = {
			auto: _('Through Spike, then direct'), direct: _('Direct GitHub'),
			spike: _('Through running Spike'), ghfast: _('ghfast public mirror')
		};
		const m = new form.Map('spike');
		m.readonly = this.busy || m.readonly;
		const settings = m.section(form.NamedSection, 'main', 'spike', _('Update settings'),
			_('Save and apply any changes before checking for or installing updates.'));
		settings.addremove = false;
		const choices = (key, label, values, fallback, hint) => {
			const option = settings.option(form.ListValue, key, label, hint);
			for (const [value, title] of Object.entries(values))
				option.value(value, title);
			option.default = fallback;
			return option;
		};
		this.coreChannel = choices('core_release_channel', _('Core release channel'), channels, 'stable');
		this.luciChannel = choices('luci_release_channel', _('LuCI release channel'), channels, 'stable');
		this.downloadSource = choices('core_download_source', _('Download path'), sources, 'auto',
			_('Automatic mode tries the running mixed proxy first, then connects directly if the transfer fails. Verification failures stop the update.'));
		this.autoCheck = settings.option(form.Flag, 'update_auto_check', _('Check on page open'),
			_('Check at most once a day when opening this page. Updates are never installed automatically.'));
		this.autoCheck.default = '0';
		this.githubToken = settings.option(form.Value, 'core_github_token', _('GitHub token'),
			_('Optional token for private releases. The public mirror does not support tokens.'));
		this.githubToken.password = true;
		this.githubToken.datatype = 'and(minlength(1),maxlength(255))';

		const bothManual = updates?.core.channel === 'manual' && updates?.luci.channel === 'manual';
		const blocked = this.busy || this.recovery || !updates || bothManual;
		const statusTable = E('table', { 'class': 'table spike-kv-table' }, [
			row(_('Architecture'), core.architecture),
			row(_('Supported architecture'), core.supported ? _('Yes') : _('No', 'spike')),
			row(_('Download path'), sources[core.download_source] || _('Unknown', 'spike')),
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
		const phase = text(spike.stateLabel(operation?.phase));
		const message = text(spike.messageText(operation?.message, spike.stateLabel(operation?.phase)));
		const operationBox = !operation || operation.ok === false
			? E('p', { 'class': 'alert-message warning' }, _('Operation status is unavailable. Reload this page before continuing.'))
			: operation.phase === 'idle' ? '' : E('div', { 'class': 'cbi-section spike-operation-card' }, [
				E('h3', _('Latest operation')),
				E('table', { 'class': 'table spike-kv-table' }, [
					row(_('Operation ID'), operation.operation_id),
					row(_('Action'), spike.stateLabel(operation.action)),
					row(_('Phase'), null, phase),
					row(_('Result'), spike.stateLabel(operation.result)),
					row(_('Message'), null, message)
				])
			]);

		return m.render().then((settingsNode) => {
			const body = E('div', { 'class': 'cbi-map' }, [
				spike.pageHeader(
					_('Settings'), _('Updates'),
					_('Check for Core and LuCI releases. Download and validate each update before confirming installation.'),
					[
						spike.signal(core.installed || _('Not installed'), _('Spike Core')),
						spike.signal(updates?.luci.installed || _('Unknown', 'spike'), _('LuCI interface')),
						spike.signal(core.api_compatible ? _('Compatible') : _('Needs attention'),
							_('LuCI API'), core.api_compatible ? 'is-good' : 'is-warn')
					]
				),
				updates ? '' : E('p', { 'class': 'alert-message warning' },
					_('Update status is unavailable. Make sure the OpenWrt spike package includes an up-to-date spike-apply.')),
				this.recovery ? E('p', { 'class': 'alert-message warning' },
					_('Recovery is required. Review the operation before continuing.', 'spike')) : '',
				operationBox,
				E('button', {
					'class': 'btn cbi-button-action important',
					'disabled': blocked ? '' : null,
					'click': ui.createHandlerFn(this, () => this.submit(() => spike.checkUpdates()))
				}, _('Check for updates', 'spike')),
				this.releasePanel('core', channels),
				updates ? this.releasePanel('luci', channels) : '',
				settingsNode,
				E('div', { 'class': 'cbi-section' }, [
					E('h3', _('Current Core')),
					core.api_compatible ? '' : E('p', { 'class': 'alert-message warning' },
						_('The running Core API is unavailable or outside the LuCI-supported version range. Upgrade or roll back Core to restore management features.')),
					statusTable
				])
			]);
			spike.decorate(body);
			if (running) {
				poll.add(() => spike.applyStatus(operation.operation_id || '').catch(() => null).then((next) => {
					if (!next || next.operation_id !== operation.operation_id)
						return;
					if (next.result === 'running') {
						phase.nodeValue = spike.stateLabel(next.phase);
						message.nodeValue = spike.messageText(next.message, phase.nodeValue);
					} else if (['failed', 'succeeded'].includes(next.result))
						location.reload();
				}), 1);
			} else if (!blocked && core.auto_check) {
				this.checkIfDue();
			}
			return body;
		});
	},

	releasePanel: function (product, channels) {
		const isCore = product === 'core';
		const info = this.updates?.[product] || {
			installed: this.core.installed, channel: this.core.release_channel
		};
		const rollback = isCore ? this.core : info;
		const disabled = this.busy || this.recovery || !this.updates || (isCore && !this.core.supported);
		const canRestore = !this.busy && (rollback.recovery_pending || (!this.recovery && rollback.rollback_available));
		const candidate = info.failed || !info.available ? '' : info.latest;
		const id = 'spike-' + product + '-version';
		return E('div', { 'class': 'cbi-section' }, [
			E('h3', isCore ? _('Spike Core') : _('LuCI interface')),
			E('table', { 'class': 'table spike-kv-table' }, [
				row(_('Installed'), info.installed),
				row(_('Release channel'), channels[info.channel] || _('Unknown', 'spike')),
				...(!this.updates || info.channel === 'manual' ? [] : [
					row(_('Last checked'), dateTime(info.checked_at * 1000)),
					row(_('Update status'), checkSummary(info)),
					row(_('Latest release'), info.latest),
					row(_('Published'), dateTime(info.published_at))
				]),
				info.prepared ? row(_('Ready to install'), info.prepared) : ''
			]),
			info.notes ? E('details', {}, [
				E('summary', _('Release notes')),
				E('pre', { 'class': 'spike-information-panel-content' }, [text(info.notes)])
			]) : '',
			E('div', { 'class': 'spike-action-row' }, [
				E('label', { 'for': id }, _('Exact version')),
				E('input', {
					'id': id, 'type': 'text', 'maxlength': 96, 'value': candidate,
					'placeholder': info.channel === 'dev' ? '0.1.0-20261231195930-3dc506c7' : '0.1.0',
					'disabled': disabled ? '' : null
				}),
				E('button', {
					'class': 'btn cbi-button-action', 'disabled': disabled ? '' : null,
					'click': ui.createHandlerFn(this, () => this.handlePrepare(product))
				}, _('Download and check')),
				info.prepared ? E('button', {
					'class': 'btn cbi-button-action important', 'disabled': disabled ? '' : null,
					'click': ui.createHandlerFn(this, () => this.handleInstall(product))
				}, [text(_('Install %s').format(info.prepared))]) : '',
				E('button', {
					'class': 'btn cbi-button-negative important',
					'disabled': canRestore ? null : '',
					'click': ui.createHandlerFn(this, () => this.handleRollback(product))
				}, isCore ? (rollback.recovery_pending ? _('Recover Core') : _('Roll back Core'))
					: (rollback.recovery_pending ? _('Recover LuCI') : _('Roll back LuCI', 'spike')))
			])
		]);
	},

	checkIfDue: function () {
		const now = Date.now() / 1000;
		if (![this.updates.core, this.updates.luci].some(info =>
			info.channel !== 'manual' && now - Number(info.checked_at || 0) >= CHECK_INTERVAL_SECONDS))
			return;
		return this.submit(() => spike.checkUpdates(), { automatic: true });
	},

	submit: async function (request, { rollback, automatic } = {}) {
		if (this.busy || this.submitting)
			return;
		const recovering = rollback === 'core' ? this.core.recovery_pending : rollback && this.updates?.[rollback]?.recovery_pending;
		if (!recovering && (this.recovery || (!this.updates && rollback !== 'core'))) {
			notice(_('Recovery is required. Review the operation before continuing.', 'spike'));
			return;
		}
		this.submitting = true;
		try {
			if (!recovering && await this.hasChanges()) {
				if (!automatic) notice(_('Save and apply any changes before checking for or installing updates.'));
				return;
			}
			if (automatic) {
				// Throttle attempted checks even when a rejection leaves no coordinator timestamp.
				const now = Date.now() / 1000;
				const key = 'spike-update-check';
				if (now - Number(window.sessionStorage.getItem(key) || 0) < CHECK_INTERVAL_SECONDS)
					return;
				window.sessionStorage.setItem(key, String(now));
			}
			await this.runOperation(request());
		} catch {
			if (!automatic) notice(_('Operation submission failed'), 'danger');
		} finally {
			this.submitting = false;
		}
	},

	hasChanges: async function () {
		const pending = await uci.changes();
		return pending.spike?.length || this.coreChannel.formvalue('main') !== this.core.release_channel ||
			this.luciChannel.formvalue('main') !== (this.updates?.luci.channel || uci.get('spike', 'main', 'luci_release_channel') || 'stable') ||
			this.downloadSource.formvalue('main') !== this.core.download_source ||
			(this.githubToken.formvalue('main') || '') !== (uci.get('spike', 'main', 'core_github_token') || '') ||
			(this.autoCheck.formvalue('main') === '1') !== !!this.core.auto_check;
	},

	runOperation: function (promise) {
		return promise.then((result) => {
			if (result?.busy) {
				notice(_('Another operation is running. This request was not submitted.'));
				return;
			}
			if (result?.ok !== true || !result.operation_id) {
				notice(spike.messageText(result?.error, _('Operation submission failed')), 'danger');
				return;
			}
			location.reload();
		}).catch((error) => {
			notice(spike.messageText(error?.message), 'danger');
		});
	},

	handlePrepare: function (product) {
		const version = (document.getElementById('spike-' + product + '-version')?.value || '').trim();
		const error = versionError(version, this.updates[product].channel);
		if (error) return notice(error, 'danger');
		return this.submit(() => product === 'core' ? spike.corePrepare(version) : spike.luciPrepare(version));
	},

	handleInstall: function (product) {
		if (this.recovery) return notice(_('Recovery is required. Review the operation before continuing.', 'spike'));
		const version = this.updates[product].prepared;
		const isCore = product === 'core';
		return this.confirm(isCore ? _('Install Core', 'spike') : _('Install LuCI', 'spike'),
			_('Install the checked version %s?').format(version),
			isCore ? _('Spike will restart if validation succeeds and the service is running.')
				: _('This replaces the LuCI interface only. Reload the page after rpcd restarts.'),
			_('Install', 'spike'),
			() => this.submit(() => isCore ? spike.coreInstall(version) : spike.luciInstall(version)));
	},

	handleRollback: function (product) {
		if (product === 'luci') {
			const recovery = this.updates.luci.recovery_pending;
			return this.confirm(recovery ? _('Recover LuCI') : _('Roll back LuCI', 'spike'),
				recovery ? _('Recover the interrupted LuCI update?') : _('Restore the previous LuCI interface?'),
				_('This replaces the LuCI interface only. Reload the page after rpcd restarts.'),
				recovery ? _('Recover LuCI') : _('Roll back LuCI', 'spike'), () => this.submit(() => spike.luciRollback(), { rollback: product }));
		}
		const recovering = this.core.recovery_pending;
		return this.confirm(recovering ? _('Recover Spike Core') : _('Roll back Spike Core'),
			recovering ? _('Recover the interrupted Core transition using its retained recovery state?')
				: _('Replace the installed Core with the single rollback version %s?').format(this.core.rollback || '—'),
			recovering ? _('Recovery restores the previous binary and running state, or finalizes an already committed transition.')
				: _('Spike will restart if the rollback passes validation.'),
			recovering ? _('Recover Core') : _('Roll back Core'), () => this.submit(() => spike.coreRollback(), { rollback: product }));
	},

	confirm: function (title, question, detail, label, confirm) {
		return ui.showModal(title, [
			E('p', [ text(question) ]),
			E('p', [ text(detail) ]),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')),
				' ',
				E('button', {
					'class': 'btn cbi-button-negative important',
					'click': ui.createHandlerFn(this, function () {
						ui.hideModal();
						return confirm();
					})
				}, label)
			])
		]);
	}
});
