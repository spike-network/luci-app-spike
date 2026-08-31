'use strict';
'require view';
'require form';
'require ui';
'require uci';
'require tools.spike as spike';

function notifyError(result, fallback) {
	const err = spike.errorText(result, fallback);
	if (err)
		ui.addNotification(null, E('p', err), 'danger');
	return err;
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
		const profiles = data[1]?.profiles || [];
		const active = uci.get('spike', 'main', 'profile') || 'example.conf';
		const subscriptionStatus = new Map((data[2]?.subscriptions || []).map((item) => [item.id, item]));
		const m = new form.Map('spike', _('Profile'),
			_('Spike reads a Surge .conf. This page does not invent a second policy format.'));

		const s = m.section(form.NamedSection, 'main', 'spike', _('Active profile'));
		s.addremove = false;
		const o = s.option(form.ListValue, 'profile', _('Selected file'));
		profiles.forEach((item) => o.value(item.name, item.name));
		if (!profiles.length)
			o.value('example.conf', 'example.conf');

		const sub = m.section(form.GridSection, 'subscription', _('Subscriptions'),
			_('Download a remote Surge profile into /etc/spike/profiles. Use HTTPS URLs. Credentials in URLs are stored in UCI.'));
		sub.anonymous = true;
		sub.addremove = true;
		sub.sortable = true;
		sub.nodescriptions = true;

		sub.option(form.Flag, 'enabled', _('Enable'));
		sub.option(form.Value, 'name', _('File stem'), _('Saved as /etc/spike/profiles/<name>.conf')).rmempty = false;
		const url = sub.option(form.Value, 'url', _('URL'));
		url.rmempty = false;
		sub.option(form.Flag, 'auto_update', _('Daily update'));
		const hour = sub.option(form.Value, 'auto_update_hour', _('Hour (0-23)'));
		hour.datatype = 'range(0,23)';
		hour.default = '4';
		const update = sub.option(form.Button, '_update', _('Update now'));
		update.inputstyle = 'action';
		update.onclick = function () {
			return spike.updateSubscription(this.section.section).then((result) => {
				if ((!result || result.ok === false) && !result?.busy) {
					notifyError(result, _('Unable to queue subscription update'));
					return;
				}
				ui.addNotification(null, E('p', _('Subscription update is running…')), 'info');
				return spike.waitApply(result.operation_id).then((operation) => {
					if (operation?.result === 'succeeded')
						ui.addNotification(null, E('p', _('Subscription downloaded and applied.')), 'info');
					else
						ui.addNotification(null, E('p', operation?.message || _('Subscription update failed')), 'danger');
				});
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
		const inspect = sub.option(form.Button, '_inspect', _('Changes'));
		inspect.inputstyle = 'neutral';
		inspect.onclick = function () {
			return spike.subscriptionDiff(this.section.section).then((result) => {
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
		rollback.onclick = function () {
			const section = this.section.section;
			const item = subscriptionStatus.get(section);
			if (!item?.rollback_available)
				return ui.addNotification(null, E('p', _('No previous subscription version is available.')), 'warning');
			return spike.subscriptionRollback(section).then((result) => {
				if ((!result || result.ok === false) && !result?.busy) {
					notifyError(result, _('Unable to queue subscription rollback'));
					return;
				}
				return spike.waitApply(result.operation_id).then((operation) => {
					if (operation?.result === 'succeeded')
						window.location.reload();
					else
						ui.addNotification(null, E('p', operation?.message || _('Subscription rollback failed')), 'danger');
				});
			});
		};

		const editor = E('div', { 'class': 'cbi-section spike-profile-editor' }, [
			E('h3', _('Editor')),
			E('div', { 'class': 'spike-editor-toolbar' }, [
				E('select', { 'id': 'spike-profile-select' },
					profiles.map((item) => E('option', {
						'value': item.name,
						'selected': item.name === active ? '' : null
					}, item.name))),
				' ',
				E('button', {
					'class': 'btn cbi-button-action',
					'click': ui.createHandlerFn(this, 'handleLoadEditor')
				}, _('Load')),
				' ',
				E('button', {
					'class': 'btn cbi-button-save',
					'click': ui.createHandlerFn(this, 'handleSaveEditor')
				}, _('Save file')),
				' ',
				E('button', {
					'class': 'btn cbi-button-apply',
					'click': ui.createHandlerFn(this, 'handleCheck')
				}, _('Check compatibility')),
				' ',
				E('button', {
					'class': 'btn cbi-button-negative',
					'click': ui.createHandlerFn(this, 'handleDelete')
				}, _('Delete')),
				' ',
				E('input', {
					'id': 'spike-profile-new',
					'placeholder': _('new-name.conf'),
					'style': 'width:12em'
				}),
				' ',
				E('button', {
					'class': 'btn cbi-button-add',
					'click': ui.createHandlerFn(this, 'handleCreate')
				}, _('Save as'))
			]),
			E('textarea', {
				'id': 'spike-profile-text',
				'class': 'spike-profile-text'
			}),
			E('pre', { 'id': 'spike-profile-check', 'class': 'spike-output' })
		]);

		return m.render().then((node) => {
			spike.decorate(node, _('Policy source'));
			node.appendChild(editor);
			const select = node.querySelector('#spike-profile-select');
			if (select && select.value)
				this.loadEditor(select.value);
			return node;
		});
	},

	loadEditor: function (name) {
		return spike.readProfile(name).then((result) => {
			if (notifyError(result, _('Unable to read profile')))
				return;
			const textarea = document.getElementById('spike-profile-text');
			if (textarea)
				textarea.value = result.content || '';
		});
	},

	handleLoadEditor: function () {
		const select = document.getElementById('spike-profile-select');
		return this.loadEditor(select.value);
	},

	handleSaveEditor: function () {
		const select = document.getElementById('spike-profile-select');
		const textarea = document.getElementById('spike-profile-text');
		return spike.writeProfile(select.value, textarea.value).then((result) => {
			if ((!result || result.ok === false) && !result?.busy) {
				notifyError(result, _('Unable to queue Profile save'));
				return;
			}
			ui.addNotification(null, E('p', _('Profile save is running…')), 'info');
			return spike.waitApply(result.operation_id).then((operation) => {
				if (operation?.result === 'succeeded')
					ui.addNotification(null, E('p', _('Profile saved and applied.')), 'info');
				else
					ui.addNotification(null, E('p', operation?.message || _('Profile save failed')), 'danger');
			});
		});
	},

	handleCreate: function () {
		const name = document.getElementById('spike-profile-new').value.trim();
		const textarea = document.getElementById('spike-profile-text');
		if (!name)
			return ui.addNotification(null, E('p', _('Enter a file name.')), 'danger');
		return spike.writeProfile(name, textarea.value || '').then((result) => {
			if ((!result || result.ok === false) && !result?.busy) {
				notifyError(result, _('Unable to queue Profile creation'));
				return;
			}
			return spike.waitApply(result.operation_id).then((operation) => {
				if (operation?.result === 'succeeded')
					window.location.reload();
				else
					ui.addNotification(null, E('p', operation?.message || _('Profile creation failed')), 'danger');
			});
		});
	},

	handleDelete: function () {
		const select = document.getElementById('spike-profile-select');
		return ui.showModal(_('Delete profile'), [
			E('p', _('Delete %s?').format(select.value)),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')),
				' ',
				E('button', {
					'class': 'btn cbi-button-negative',
					'click': ui.createHandlerFn(this, function () {
						return spike.deleteProfile(select.value).then((result) => {
							if ((!result || result.ok === false) && !result?.busy) {
								ui.hideModal();
								notifyError(result, _('Unable to queue Profile deletion'));
								return;
							}
							return spike.waitApply(result.operation_id).then((operation) => {
								ui.hideModal();
								if (operation?.result === 'succeeded')
									window.location.reload();
								else
									ui.addNotification(null, E('p', operation?.message || _('Profile deletion failed')), 'danger');
							});
						});
					})
				}, _('Delete'))
			])
		]);
	},

	handleCheck: function () {
		const select = document.getElementById('spike-profile-select');
		const out = document.getElementById('spike-profile-check');
		out.textContent = _('Checking…');
		return spike.check(select.value).then((result) => {
			out.textContent = JSON.stringify(result, null, 2);
			if (result.ok)
				ui.addNotification(null, E('p', _('Profile check passed.')), 'info');
			else
				ui.addNotification(null, E('p', result.error || _('Profile check reported problems.')), 'warning');
		});
	}
});
