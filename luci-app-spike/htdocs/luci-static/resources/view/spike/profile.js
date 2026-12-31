'use strict';
'require view';
'require form';
'require ui';
'require uci';
'require tools.spike as spike';

function profileFileName(value) {
	const name = value.trim();
	if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(name)) return null;
	const file = name.endsWith('.conf') ? name : name + '.conf';
	return file.includes('..') || file.endsWith('.conf.conf') ? null : file;
}

// The coordinator normalizes every UTF-8 byte independently.
function subscriptionTarget(sectionId, stem) {
	const bytes = new TextEncoder().encode(stem || sectionId);
	return Array.from(bytes, byte => String.fromCharCode(byte).replace(/[^A-Za-z0-9._-]/, '_')).join('') + '.conf';
}

function checkFailure(code) {
	switch (code) {
	case 'checker_unavailable': return _('Cannot run the profile checker. Verify the Spike installation.');
	case 'draft_too_large': return _('The draft exceeds 2 MiB. Reduce its size before checking it.');
	case 'stage_failed': return _('Cannot prepare the draft. Check storage space and write permissions.');
	case 'parse_failed': return _('Cannot read the profile. Check the syntax and included files.');
	case 'undefined_policy': return _('Unknown policy. Check the referenced name and its capitalization.');
	case 'duplicate_policy': return _('Duplicate policy name. Rename or remove the duplicate entry.');
	case 'invalid_proxy': return _('Invalid proxy. Check the server, port and required parameters.');
	case 'invalid_rule': return _('Invalid rule. Check the rule type, arguments and target policy.');
	default: return _('Profile validation failed');
	}
}

function checkNotes(result) {
	const notes = [];
	const append = (line, message) => notes.push(Number.isSafeInteger(line) && line > 0 ? _('Line %s · %s').format(line, message) : message);
	if (result?.ok !== true || result.error)
		append(result?.error_line, checkFailure(result?.error_code));
	const warnings = Array.isArray(result?.validation_warnings) ? result.validation_warnings : [];
	for (const item of warnings.slice(0, 64))
		append(item?.line, item?.code === 'yaml_conversion'
			? _('YAML conversion may change routing or reject a policy.')
			: _('Profile validation warning'));
	const capabilities = Array.isArray(result?.capabilities) ? result.capabilities : [];
	const issues = capabilities.filter(item => ['partial', 'parse-only', 'unsupported'].includes(item?.status));
	for (const item of issues.slice(0, 64))
		append(item.line, item.status === 'partial' ? _('Only part of this feature is supported.')
			: item.status === 'parse-only' ? _('This setting is parsed but has no runtime effect.')
			: _('This feature is unsupported.'));
	const summary = result?.summary;
	const total = (summary?.partial || 0) + (summary?.parse_only || 0) + (summary?.unsupported || 0);
	const omitted = Math.max(0, (result?.validation_warning_count || 0) - Math.min(64, warnings.length)) +
		Math.max(0, total - Math.min(64, issues.length));
	if (omitted) notes.push(_('%s additional warnings').format(omitted));
	if (result?.ok && (result.legacy_check || !Array.isArray(result.validation_warnings)))
		notes.push(_('This Core version may omit validation warnings.'));
	return notes;
}

function notifyError(result, fallback) {
	const err = spike.errorText(result, fallback);
	if (err)
		ui.addNotification(null, E('p', err), 'danger');
	return err;
}

function waitProfileOperation(result, fallback, onAccepted) {
	if (result?.busy)
		return Promise.reject(new Error(_('Another operation is running. This request was not submitted.')));
	const id = result?.operation_id;
	if (result?.ok !== true || typeof id !== 'string' || !/^[0-9-]+$/.test(id))
		return Promise.reject(new Error(spike.errorText(result, fallback) || fallback));
	if (onAccepted)
		onAccepted(id);
	return spike.waitApply(id).catch(() => null).then(operation => spike.operationOutcome(operation, id));
}

function subscriptionOutcome(operation) {
	if (operation.result !== 'succeeded')
		return ui.addNotification(null, E('p', spike.operationFailure(operation, _('Subscription update failed'))), 'danger');
	const result = operation.subscription_result;
	if (result === 'disabled')
		return ui.addNotification(null, E('p', _('Subscription disabled. No download was attempted.')), 'info');
	if (result === 'replayed')
		return ui.addNotification(null, E('p', _('Previous subscription changes finalized. No new update was performed.')), 'info');
	const message = result === 'updated' ? _('Subscription downloaded and saved.')
		: result === 'unchanged' ? _('Subscription content is unchanged.')
		: result === 'rolled_back' ? _('Previous subscription version restored.') : null;
	if (!message)
		return ui.addNotification(null, E('p', _('Subscription operation completed. The content change is unconfirmed.')), 'warning');
	const runtime = operation.action_taken === 'none' ? _('The runtime did not change.')
		: operation.action_taken === 'stop' ? _('Spike stopped.')
		: ['start', 'restart', 'reload'].includes(operation.action_taken) ? _('The active configuration was applied.')
		: _('The runtime change is unconfirmed.');
	ui.addNotification(null, E('p', _('%s %s').format(message, runtime)), 'info');
}

return view.extend({
	handleSaveApply: function (ev, mode) {
		return spike.handleSaveApply(this, ev, mode);
	},

	load: function () {
		return Promise.all([
			uci.load('spike'),
			spike.listProfiles(),
			spike.subscriptions()
		]);
	},

	render: function (data) {
		this.editorLoaded = false;
		const profiles = data[1]?.profiles || [];
		const active = uci.get('spike', 'main', 'profile') || 'example.conf';
		const subscriptionStatus = new Map((data[2]?.subscriptions || []).map((item) => [item.id, item]));
		this.usedNames = new Set(profiles.map(item => item.name));
		for (const item of subscriptionStatus.values())
			this.usedNames.add(subscriptionTarget(item.id, item.name));
		const m = new form.Map('spike');

		const s = m.section(form.NamedSection, 'main', 'spike', _('Activation'));
		s.addremove = false;
		const o = s.option(form.ListValue, 'profile', _('Active Profile'));
		profiles.forEach((item) => o.value(item.name, item.name));
		if (!profiles.length)
			o.value('example.conf', 'example.conf');

		const sub = m.section(form.GridSection, 'subscription', _('Subscriptions'),
			_('Download a remote compatible profile into /etc/spike/profiles. Use HTTPS URLs. Credentials in URLs are stored in UCI.'));
		sub.anonymous = true;
		sub.addremove = true;
		sub.sortable = true;
		sub.nodescriptions = true;

		sub.option(form.Flag, 'enabled', _('Enable'));
		const stem = sub.option(form.Value, 'name', _('File stem'));
		stem.rmempty = false;
		const target = sub.option(form.DummyValue, '_target', _('Target file'));
		target.textvalue = target.cfgvalue = (id) => subscriptionTarget(id, uci.get('spike', id, 'name'));
		stem.onchange = function (ev, id, value) {
			const field = document.getElementById(this.cbid(id));
			if (!field) return;
			const preview = document.getElementById(field.id + '-target') || E('output', { id: field.id + '-target', 'for': field.id });
			preview.textContent = _('Target file %s').format(subscriptionTarget(id, value));
			field.after(preview);
		};
		stem.validate = function (id, value) {
			const file = subscriptionTarget(id, value);
			if (!profileFileName(file))
				return _('Invalid target file %s.').format(file);
			for (const other of sub.cfgsections()) {
				if (other === id) continue;
				const otherName = this.formvalue(other) ?? uci.get('spike', other, 'name');
				if (file === subscriptionTarget(other, otherName))
					return _('Another subscription already uses %s.').format(file);
			}
			return true;
		};
		const url = sub.option(form.Value, 'url', _('URL'));
		url.rmempty = false;
		sub.option(form.Flag, 'auto_update', _('Daily update'));
		const hour = sub.option(form.Value, 'auto_update_hour', _('Hour (0-23)'));
		hour.datatype = 'range(0,23)';
		hour.default = '4';
		const update = sub.option(form.Button, '_update', _('Update now'));
		update.inputstyle = 'action';
		update.onclick = function (ev, sectionId) {
			return spike.updateSubscription(sectionId)
				.then((result) => waitProfileOperation(
					result,
					_('Unable to queue subscription update'),
					() => ui.addNotification(null, E('p', _('Subscription update is running…')), 'info')
				))
				.then(subscriptionOutcome)
				.catch((error) => {
					ui.addNotification(null, E('p', spike.messageText(error?.message)), 'danger');
				});
		};
		const status = sub.option(form.DummyValue, '_status', _('Status'));
		status.textvalue = function (sectionId) {
			const item = subscriptionStatus.get(sectionId);
			if (!item)
				return _('Never updated');
			const result = item.last_result == 'updated' ? _('Updated') :
				item.last_result == 'unchanged' ? _('Unchanged') :
				item.last_result == 'rolled_back' ? _('Rolled back') :
				item.last_result == 'failed' ? _('Failed') : _('Never updated');
			const quota = item.total > 0 ? '%s / %s'.format(
				spike.formatBytes((item.upload || 0) + (item.download || 0)),
				spike.formatBytes(item.total)) : '';
			return quota ? '%s · %s'.format(result, quota) : result;
		};
		const inspect = sub.option(form.Button, '_inspect', _('Changes', 'spike'));
		inspect.inputstyle = 'neutral';
		inspect.onclick = function (ev, sectionId) {
			return spike.subscriptionDiff(sectionId).then((result) => {
				if (notifyError(result, _('Unable to compare subscription versions')))
					return;
				ui.showModal(_('Subscription changes'), [
					E('pre', { 'class': 'spike-output', 'style': 'max-height:60vh;overflow:auto' },
						result.diff || _('No content changes.')),
					E('div', { 'class': 'right' }, E('button', {
						'class': 'btn', 'click': ui.hideModal
					}, _('Close')))
				]);
			});
		};
		const rollback = sub.option(form.Button, '_rollback', _('Roll back'));
		rollback.inputstyle = 'negative';
		rollback.onclick = function (ev, sectionId) {
			const item = subscriptionStatus.get(sectionId);
			if (!item?.rollback_available)
				return ui.addNotification(null, E('p', _('No previous subscription version is available.')), 'warning');
			return ui.showModal(_('Roll back subscription'), [
				E('p', _('Replace %s with its previous downloaded version and apply it?').format(item.profile || item.name)),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')),
					' ',
					E('button', {
						'class': 'btn cbi-button-negative',
						'click': ui.createHandlerFn(this, function () {
							ui.hideModal();
							return spike.subscriptionRollback(sectionId)
								.then((result) => waitProfileOperation(result, _('Unable to queue subscription rollback')))
								.then((operation) => {
									subscriptionOutcome(operation);
									if (operation.result === 'succeeded' && operation.subscription_result === 'rolled_back')
										window.location.reload();
								})
								.catch((error) => {
									ui.addNotification(null, E('p', spike.messageText(error?.message)), 'danger');
								});
						})
					}, _('Roll back'))
				])
			]);
		};

		const profileOptions = profiles.length ? profiles : [{ name: 'example.conf' }];
		const editor = E('div', { 'class': 'cbi-section spike-profile-editor' }, [
			E('div', { 'class': 'spike-section-heading' }, [
				E('div', [
					E('h3', _('Profile editor')),
					E('p', _('Check the draft before saving. Only changes to the active profile can affect the running service.'))
				]),
				E('span', { 'id': 'spike-profile-state', 'class': 'spike-editor-state' }, _('Loading profile…'))
			]),
			E('div', { 'class': 'spike-editor-toolbar' }, [
				E('label', { 'class': 'spike-field spike-field-grow' }, [
					E('span', _('Profile file')),
					E('select', { 'id': 'spike-profile-select' },
						profileOptions.map((item) => E('option', {
							'value': item.name,
							'selected': item.name === active ? '' : null
						}, item.name)))
				]),
				E('button', {
					'id': 'spike-profile-check-button',
					'class': 'btn cbi-button-action',
					'click': ui.createHandlerFn(this, 'handleCheck')
				}, _('Check draft')),
				E('button', {
					'id': 'spike-profile-save-button',
					'class': 'btn cbi-button-save important',
					'click': ui.createHandlerFn(this, 'handleSaveEditor')
				}, _('Save profile'))
			]),
			E('textarea', {
				'id': 'spike-profile-text',
				'class': 'spike-profile-text',
				'spellcheck': 'false'
			}),
			E('div', { 'id': 'spike-profile-check', 'class': 'spike-check-result', 'hidden': '' }),
			E('details', { 'class': 'spike-more-actions spike-profile-secondary' }, [
				E('summary', _('File actions')),
				E('div', { 'class': 'spike-action-row' }, [
					E('input', {
						'id': 'spike-profile-new',
						'placeholder': _('new-name.conf'),
						'aria-label': _('New Profile file name'),
						'input': (ev) => {
							const file = profileFileName(ev.target.value);
							document.getElementById('spike-profile-target').textContent = !file
								? _('Enter a valid file name.')
								: this.usedNames.has(file) ? _('%s is already in use.').format(file)
								: _('New file %s').format(file);
						}
					}),
					E('output', { 'id': 'spike-profile-target', 'for': 'spike-profile-new' }),
					E('button', {
						'class': 'btn cbi-button-add',
						'click': ui.createHandlerFn(this, 'handleCreate')
					}, _('Save as new file')),
					E('button', {
						'class': 'btn cbi-button-negative',
						'click': ui.createHandlerFn(this, 'handleDelete')
					}, _('Delete file'))
				])
			])
		]);

		return m.render().then((settingsNode) => {
			const body = E('div', { 'class': 'cbi-map' }, [
				spike.pageHeader(
					_('Policy source'),
					_('Profiles'),
					_('Edit and validate compatible profiles, choose the active file, and manage remote subscriptions.'),
					[
						spike.signal(active, _('Active Profile')),
						spike.signal(profiles.length, _('Local files'))
					]
				),
				editor,
				settingsNode
			]);
			spike.decorate(body);

			const textarea = body.querySelector('#spike-profile-text');
			const select = body.querySelector('#spike-profile-select');
			textarea.addEventListener('input', () => this.updateEditorState());
			select.addEventListener('change', (ev) => {
				const name = ev.target.value;
				if (this.editorDirty) {
					ev.target.value = this.editorName;
					ui.showModal(_('Discard draft'), [
						E('p', _('Discard the unsaved draft and load another file?')),
						E('div', { 'class': 'right' }, [
							E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')),
							E('button', { 'class': 'btn cbi-button-negative', 'click': () => {
								ui.hideModal();
								select.value = name;
								return this.loadEditor(name);
							} }, _('Discard draft'))
						])
					]);
					return;
				}
				this.loadEditor(name);
			});
			if (this.beforeUnloadHandler)
				window.removeEventListener('beforeunload', this.beforeUnloadHandler);
			this.beforeUnloadHandler = (ev) => {
				if (!this.editorDirty)
					return;
				ev.preventDefault();
				ev.returnValue = '';
			};
			window.addEventListener('beforeunload', this.beforeUnloadHandler);
			if (select.value)
				this.loadEditor(select.value);
			return body;
		});
	},

	setEditorBusy: function (busy) {
		for (const id of ['spike-profile-text', 'spike-profile-select']) {
			const node = document.getElementById(id);
			if (node)
				node.disabled = busy;
		}
		for (const id of ['spike-profile-check-button', 'spike-profile-save-button']) {
			const node = document.getElementById(id);
			if (node)
				node.disabled = busy || !this.editorLoaded;
		}
	},

	setEditorState: function (message, tone) {
		const state = document.getElementById('spike-profile-state');
		if (!state)
			return;
		state.textContent = message;
		state.className = 'spike-editor-state ' + (tone || '');
	},

	updateEditorState: function () {
		const textarea = document.getElementById('spike-profile-text');
		this.editorDirty = textarea?.value !== this.editorOriginal;
		this.setEditorState(
			this.editorDirty ? _('Unsaved changes') : _('Saved file loaded'),
			this.editorDirty ? 'is-warn' : 'is-good'
		);
		const result = document.getElementById('spike-profile-check');
		if (result && this.editorDirty)
			result.hidden = true;
	},

	loadEditor: function (name) {
		this.editorLoaded = false;
		this.setEditorBusy(true);
		this.setEditorState(_('Loading profile…'));
		return spike.readProfile(name).then((result) => {
			if (notifyError(result, _('Unable to read profile'))) {
				const textarea = document.getElementById('spike-profile-text');
				if (textarea)
					textarea.value = '';
				this.editorName = null;
				this.editorOriginal = '';
				this.editorDirty = false;
				this.setEditorState(_('Profile unavailable'), 'is-bad');
				return;
			}
			const textarea = document.getElementById('spike-profile-text');
			if (textarea)
				textarea.value = result.content || '';
			this.editorName = result.name || name;
			this.editorOriginal = result.content || '';
			this.editorDirty = false;
			this.editorLoaded = true;
			this.setEditorState(_('Saved file loaded'), 'is-good');
			const check = document.getElementById('spike-profile-check');
			if (check)
				check.hidden = true;
		}).catch((error) => {
			const textarea = document.getElementById('spike-profile-text');
			if (textarea)
				textarea.value = '';
			this.editorName = null;
			this.editorOriginal = '';
			this.editorDirty = false;
			this.setEditorState(_('Profile unavailable'), 'is-bad');
			ui.addNotification(null, E('p', spike.messageText(error.message)), 'danger');
		}).finally(() => this.setEditorBusy(false));
	},

	handleSaveEditor: function () {
		const select = document.getElementById('spike-profile-select');
		const textarea = document.getElementById('spike-profile-text');
		if (!this.editorLoaded || !select || select.value !== this.editorName)
			return ui.addNotification(null, E('p', _('Load the selected Profile before saving.')), 'warning');
		this.setEditorBusy(true);
		this.setEditorState(_('Saving profile…'));
		const name = select.value;
		const content = textarea.value;
		return spike.writeProfile(name, content)
			.then((result) => waitProfileOperation(result, _('Unable to queue Profile save')))
			.then((operation) => {
				if (operation.result !== 'succeeded') {
					const state = operation.result === 'unconfirmed' ? _('Save result unconfirmed')
						: operation.phase === 'rolled_back' ? _('Rolled back') : _('Save failed');
					this.setEditorState(state, operation.result === 'unconfirmed' ? 'is-warn' : 'is-bad');
					ui.addNotification(null, E('p', spike.operationFailure(operation, _('Profile save failed'))), 'danger');
					return;
				}
				const applied = ['start', 'restart', 'reload'].includes(operation.action_taken);
				const state = applied ? _('Saved and applied') : _('Profile saved');
				if (this.editorName === name && select.value === name) {
					this.editorOriginal = content;
					this.editorDirty = textarea.value !== content;
					this.setEditorState(this.editorDirty ? _('Unsaved changes') : state, this.editorDirty ? 'is-warn' : 'is-good');
				}
				const message = applied ? _('Profile saved and applied.')
					: operation.action_taken === 'stop' ? _('Profile saved. Spike stopped.')
					: operation.action_taken === 'none' ? _('Profile saved. The runtime did not change.')
					: _('Profile saved. The runtime change is unconfirmed.');
				ui.addNotification(null, E('p', message), 'info');
			}).catch((error) => {
				this.setEditorState(_('Save failed'), 'is-bad');
				ui.addNotification(null, E('p', spike.messageText(error.message)), 'danger');
			}).finally(() => this.setEditorBusy(false));
	},

	handleCreate: function () {
		const name = profileFileName(document.getElementById('spike-profile-new').value);
		const textarea = document.getElementById('spike-profile-text');
		if (!name)
			return ui.addNotification(null, E('p', _('Enter a valid file name.')), 'danger');
		if (name === this.editorName || this.usedNames?.has(name))
			return ui.addNotification(null, E('p', _('%s is already in use.').format(name)), 'danger');
		const content = textarea.value || '';
		const editorName = this.editorName;
		return spike.createProfile(name, content)
			.then((result) => waitProfileOperation(result, _('Unable to queue Profile creation')))
			.then((operation) => {
				if (operation?.result === 'succeeded') {
					if (this.editorName === editorName && textarea.value === content) {
						this.editorDirty = false;
						window.location.reload();
					}
				}
				else
					ui.addNotification(null, E('p', spike.operationFailure(operation, _('Profile creation failed'))), 'danger');
			}).catch((error) => ui.addNotification(null, E('p', spike.messageText(error.message)), 'danger'));
	},

	handleDelete: function () {
		const select = document.getElementById('spike-profile-select');
		const name = select.value;
		const content = document.getElementById('spike-profile-text').value;
		return ui.showModal(_('Delete profile'), [
			E('p', _('Delete %s?').format(name)),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')),
				' ',
				E('button', {
					'class': 'btn cbi-button-negative',
					'click': ui.createHandlerFn(this, function () {
						return spike.deleteProfile(name)
							.then((result) => waitProfileOperation(result, _('Unable to queue Profile deletion')))
							.then((operation) => {
								ui.hideModal();
								if (operation?.result === 'succeeded') {
									if (this.editorName === name && select.value === name && document.getElementById('spike-profile-text').value === content) {
										this.editorDirty = false;
										window.location.reload();
									}
								}
								else
									ui.addNotification(null, E('p', spike.operationFailure(operation, _('Profile deletion failed'))), 'danger');
							}).catch((error) => {
								ui.hideModal();
								ui.addNotification(null, E('p', spike.messageText(error.message)), 'danger');
							});
					})
				}, _('Delete'))
			])
		]);
	},

	handleCheck: function () {
		const textarea = document.getElementById('spike-profile-text');
		const out = document.getElementById('spike-profile-check');
		this.setEditorBusy(true);
		this.setEditorState(_('Checking draft…'));
		out.hidden = false;
		out.replaceChildren(E('p', _('Checking draft…')));
		return spike.checkContent(textarea.value).then((result) => {
			const notes = checkNotes(result);
			const ok = notes.length === 0;
			out.replaceChildren(
				E('div', { 'class': 'alert-message ' + (ok ? 'success' : 'warning') }, [
					E('strong', ok ? _('Draft is compatible') : _('Draft needs attention')),
					notes.length ? E('ul', notes.map(note => E('li', note))) : ''
				])
			);
			this.setEditorState(
				this.editorDirty ? _('Unsaved changes · draft checked') : _('Saved file checked'),
				ok ? 'is-good' : 'is-warn'
			);
		}).catch(() => {
			out.replaceChildren(E('div', { 'class': 'alert-message warning' }, _('Cannot reach the profile checker. Retry the check.')));
			this.setEditorState(_('Draft check failed'), 'is-bad');
		}).finally(() => this.setEditorBusy(false));
	}
});
