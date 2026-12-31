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

function releaseTargets() {
	return {
		core: {
			title: _('Spike Core'), installTitle: _('Install Core', 'spike'),
			rollbackLabel: _('Roll back Core'), recoverLabel: _('Recover Core'),
			detail: _('Spike will restart if validation succeeds and the service is running.'),
			prepare: spike.corePrepare, install: spike.coreInstall, rollback: spike.coreRollback
		},
		luci: {
			title: _('LuCI interface'), installTitle: _('Install LuCI', 'spike'),
			rollbackLabel: _('Roll back LuCI', 'spike'), recoverLabel: _('Recover LuCI'),
			rollbackQuestion: _('Restore the previous LuCI interface?'),
			recoverQuestion: _('Recover the interrupted LuCI update?'),
			detail: _('This replaces the LuCI interface only. Reload the page after rpcd restarts.'),
			prepare: spike.luciPrepare, install: spike.luciInstall, rollback: spike.luciRollback
		},
		apply: {
			title: _('spike-apply coordinator'), installTitle: _('Install spike-apply', 'spike'),
			rollbackLabel: _('Roll back spike-apply', 'spike'), recoverLabel: _('Recover spike-apply'),
			rollbackQuestion: _('Restore the previous spike-apply coordinator?'),
			recoverQuestion: _('Recover the interrupted spike-apply update?'),
			detail: _('This replaces only the spike-apply coordinator. Core and LuCI stay unchanged.'),
			prepare: spike.applyPrepare, install: spike.applyInstall, rollback: spike.applyRollback
		}
	};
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
		const operation = data[2];
		const updates = this.updates = data[3]?.ok && data[3].core && data[3].luci ? data[3] : null;
		const core = this.core = { ...data[1], recovery_pending: data[1]?.recovery_pending || updates?.core.recovery_pending };
		this.targets = releaseTargets();
		this.products = updates ? Object.keys(this.targets).filter(product => updates[product]) : ['core'];
		const running = operation?.result === 'running';
		this.busy = running || !operation || operation.ok === false;
		this.recovery = operation?.profile_recovery_pending || operation?.configuration_recovery_pending ||
			core.recovery_pending || updates?.luci.recovery_pending || updates?.apply?.recovery_pending;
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
		this.applyChannel = updates?.apply && choices('apply_release_channel', _('spike-apply release channel'), channels, 'stable');
		this.downloadSource = choices('core_download_source', _('Download path'), sources, 'auto',
			_('Automatic mode tries the running mixed proxy first, then connects directly if the transfer fails. Verification failures stop the update.'));
		this.autoCheck = settings.option(form.Flag, 'update_auto_check', _('Check on page open'),
			_('Check at most once a day when opening this page. Updates are never installed automatically.'));
		this.autoCheck.default = '0';
		this.githubToken = settings.option(form.Value, 'core_github_token', _('GitHub token'),
			_('Optional token for private releases. The public mirror does not support tokens.'));
		this.githubToken.password = true;
		this.githubToken.datatype = 'and(minlength(1),maxlength(255))';

		const blocked = this.busy || this.recovery || !updates ||
			this.products.every(product => updates[product].channel === 'manual');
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
					_('Check each component for updates. Download and validate a version before confirming installation.'),
					[
						spike.signal(core.installed || _('Not installed'), _('Spike Core')),
						spike.signal(updates?.luci.installed || _('Unknown', 'spike'), _('LuCI interface')),
						...(updates?.apply ? [spike.signal(updates.apply.installed || _('Unknown', 'spike'), _('spike-apply coordinator'))] : []),
						spike.signal(core.api_compatible ? _('Compatible') : _('Needs attention'),
							_('LuCI API'), core.api_compatible ? 'is-good' : 'is-warn')
					]
				),
				updates ? '' : E('p', { 'class': 'alert-message warning' },
					_('Update status is unavailable. Make sure the OpenWrt spike package includes an up-to-date spike-apply.')),
				updates && !updates.apply ? E('p', { 'class': 'alert-message warning' },
					_('This coordinator can update Core and LuCI. Upgrade the OpenWrt spike package once to enable independent spike-apply updates.')) : '',
				this.recovery ? E('p', { 'class': 'alert-message warning' },
					_('Recovery is required. Review the operation before continuing.', 'spike')) : '',
				operationBox,
				E('button', {
					'class': 'btn cbi-button-action important',
					'disabled': blocked ? '' : null,
					'click': ui.createHandlerFn(this, () => this.submit(() => spike.checkUpdates()))
				}, _('Check for updates', 'spike')),
				...this.products.map(product => this.releasePanel(product, channels)),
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

	rollbackState: function (product) {
		return product === 'core' ? this.core : this.updates?.[product];
	},

	releasePanel: function (product, channels) {
		const target = this.targets[product];
		const info = this.updates?.[product] || {
			installed: this.core.installed, channel: this.core.release_channel
		};
		const rollback = this.rollbackState(product);
		const disabled = this.busy || this.recovery || !this.updates || (product !== 'luci' && !this.core.supported);
		const canRestore = !this.busy && (rollback.recovery_pending || (!this.recovery && rollback.rollback_available));
		const candidate = info.failed || !info.available ? '' : info.latest;
		const id = 'spike-' + product + '-version';
		return E('div', { 'class': 'cbi-section' }, [
			E('h3', target.title),
			product === 'apply' ? E('p', _('spike-apply coordinates configuration changes, updates and rollbacks.')) : '',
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
				}, rollback.recovery_pending ? target.recoverLabel : target.rollbackLabel)
			])
		]);
	},

	checkIfDue: function () {
		const now = Date.now() / 1000;
		if (!this.products.some(product => {
			const info = this.updates[product];
			return info.channel !== 'manual' && now - Number(info.checked_at || 0) >= CHECK_INTERVAL_SECONDS;
		}))
			return;
		return this.submit(() => spike.checkUpdates(), { automatic: true });
	},

	submit: async function (request, { rollback, automatic } = {}) {
		if (this.busy || this.submitting)
			return;
		const recovering = rollback && this.rollbackState(rollback)?.recovery_pending === true;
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
			(this.applyChannel && this.applyChannel.formvalue('main') !== (this.updates.apply.channel || 'stable')) ||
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
		return this.submit(() => this.targets[product].prepare(version));
	},

	handleInstall: function (product) {
		if (this.recovery) return notice(_('Recovery is required. Review the operation before continuing.', 'spike'));
		const version = this.updates[product].prepared;
		const target = this.targets[product];
		return this.confirm(target.installTitle,
			_('Install the checked version %s?').format(version),
			target.detail,
			_('Install', 'spike'),
			() => this.submit(() => target.install(version)));
	},

	handleRollback: function (product) {
		const target = this.targets[product];
		const recovering = this.rollbackState(product).recovery_pending === true;
		const label = recovering ? target.recoverLabel : target.rollbackLabel;
		const restore = () => this.submit(() => target.rollback(), { rollback: product });
		if (product !== 'core')
			return this.confirm(label, recovering ? target.recoverQuestion : target.rollbackQuestion, target.detail, label, restore);
		return this.confirm(recovering ? _('Recover Spike Core') : _('Roll back Spike Core'),
			recovering ? _('Recover the interrupted Core transition using its retained recovery state?')
				: _('Replace the installed Core with the single rollback version %s?').format(this.core.rollback || '—'),
			recovering ? _('Recovery restores the previous binary and running state, or finalizes an already committed transition.')
				: _('Spike will restart if the rollback passes validation.'),
			label, restore);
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
