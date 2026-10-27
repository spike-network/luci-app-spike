'use strict';
'require view';
'require tools.spike as spike';

return view.extend({
	load: function () {
		return spike.panels().catch(() => ({ ok: false }));
	},

	render: function (data) {
		this.snapshot = data?.ok && Array.isArray(data.panels) ? data : null;
		this.error = !this.snapshot;
		this.pending = new Set(); this.errors = new Set(); this.generation = 0; this.polls = 0; this.timer = null;
		this.cards = E('div');
		this.reloadButton = E('button', { 'class': 'btn', 'click': () => this.loadPanels() }, _('Reload panel list'));
		const box = E('div', { 'class': 'cbi-map' }, [
			spike.pageHeader(_('Observability'), _('Panels'),
				_('Read-only information from the active profile. Refresh runs only the selected panel script.')),
			this.reloadButton, this.cards
		]);
		this.root = box;
		spike.decorate(box, _('Panels')); this.renderCards(); this.poll(); return box;
	},

	// Core runs a panel script in the background; re-read the list until it settles.
	poll: function () {
		clearTimeout(this.timer); this.timer = null;
		if (this.root.isConnected === false || this.polls >= 30 || !this.snapshot?.panels.some(panel => panel.refreshing)) return;
		this.timer = setTimeout(() => {
			this.timer = null;
			if (this.root.isConnected === false) return;
			this.polls++; void this.loadPanels(false, true);
		}, 2000);
	},

	renderCards: function () {
		this.reloadButton.disabled = this.loading || this.pending.size > 0;
		const rows = [];
		if (this.loading) rows.push(E('p', { 'role': 'status' }, _('Loading panels…')));
		if (this.error) rows.push(E('p', { 'role': 'alert' }, _('Unable to load panels. Retry the status query.')));
		if (!this.loading && this.snapshot?.panels.length === 0) rows.push(E('p', _('No panels configured')));
		const icons = { wifi: '◉', network: '⇄', globe: '◎', server: '▤', cloud: '☁', clock: '◷', power: '⏻', shield: '◇' };
		for (const panel of this.snapshot?.panels || []) {
			const style = ['good', 'alert', 'error'].includes(panel.style) ? panel.style : 'info';
			const color = /^#?(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i.test(panel.icon_color || '') ?
				'color:#' + panel.icon_color.replace(/^#/, '') : '';
			const refreshing = this.pending.has(panel.name) || panel.refreshing;
			rows.push(E('article', { 'class': 'spike-section-card spike-information-panel is-' + style }, [
				E('div', { 'class': 'spike-action-row' }, [
					E('span', { 'aria-hidden': 'true', 'style': color }, Object.hasOwn(icons, panel.icon) ? icons[panel.icon] : 'ⓘ'),
					E('h3', panel.title),
					panel.script_name != null ? E('button', {
						'class': 'btn', 'aria-label': _('Refresh panel') + ' ' + panel.name,
						'disabled': !!(this.loading || refreshing), 'click': () => this.refreshPanel(panel.name)
					}, _('Refresh')) : ''
				]),
				E('pre', { 'class': 'spike-information-panel-content' }, panel.content),
				this.errors.has(panel.name) || panel.error ? E('p', { 'role': 'alert' }, _('Panel refresh failed. Previous content is retained.')) : '',
				refreshing ? E('p', { 'role': 'status' }, _('Refreshing…')) : panel.last_updated_at_unix != null ?
					E('small', _('Last updated') + ' ' + new Date(panel.last_updated_at_unix * 1000).toLocaleString()) : ''
			]));
		}
		this.cards.replaceChildren(...rows);
	},

	loadPanels: async function (force, quiet) {
		if (!force && (this.loading || this.pending.size)) return;
		const generation = ++this.generation;
		this.error = false;
		if (!quiet) { this.polls = 0; this.loading = true; this.pending.clear(); this.renderCards(); }
		try {
			const result = await spike.panels();
			if (generation !== this.generation) return;
			if (!result.ok || !Array.isArray(result.panels)) throw new Error('Panel list unavailable');
			this.snapshot = result; this.errors.clear();
		} catch {
			if (generation === this.generation) this.error = true;
		} finally {
			if (generation === this.generation) { this.loading = false; this.renderCards(); this.poll(); }
		}
	},

	refreshPanel: async function (name) {
		const panel = this.snapshot?.panels.find(item => item.name === name);
		if (this.loading || this.pending.has(name) || !panel || panel.script_name == null || panel.refreshing) return;
		const generation = this.generation;
		this.pending.add(name); this.errors.delete(name); this.renderCards();
		try {
			const result = await spike.panelRefresh(name, this.snapshot.event_namespace);
			if (generation !== this.generation) return;
			if (result.code === 'runtime_changed' || (result.event_namespace && result.event_namespace !== this.snapshot.event_namespace) ||
				(result.revision != null && result.revision !== this.snapshot.revision)) {
				this.snapshot = null; await this.loadPanels(true); return;
			}
			if (!result.ok || result.panel?.error || result.panel?.name !== name) throw new Error('Panel refresh failed');
			this.snapshot.panels = this.snapshot.panels.map(item => item.name === name ? result.panel : item);
		} catch {
			if (generation === this.generation) this.errors.add(name);
		} finally {
			if (generation === this.generation) { this.pending.delete(name); this.renderCards(); this.poll(); }
		}
	},

	handleSaveApply: null, handleSave: null, handleReset: null
});
