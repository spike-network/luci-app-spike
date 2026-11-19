'use strict';
'require view';
'require tools.spike as spike';

function probeRequest(names, url, known) {
	const selected = [...new Set(names)];
	if (!selected.length || selected.length > 16 || selected.some(name => !known.includes(name)))
		throw new Error(_('Select between 1 and 16 known policies.'));
	const value = String(url || '').trim();
	try {
		const parsed = new URL(value);
		if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) throw new Error();
	} catch { throw new Error(_('Enter an absolute HTTP or HTTPS probe URL.')); }
	return { policy_names: selected, url: value };
}

return view.extend({
	load: function () { return spike.policyProbeContext().catch(() => ({ ok: false })); },

	render: function (data) {
		this.generation = (this.generation || 0) + 1; this.busy = false; this.loading = false;
		this.namespace = data?.event_namespace || '';
		this.known = [...new Set(['DIRECT', ...(data?.policies || []).filter(item => !spike.isRejectPolicy(item.name)).map(item => item.name)])];
		this.url = E('input', { 'type': 'url', 'placeholder': 'https://example.test/mock',
			'aria-label': _('Probe URL'), 'keydown': event => { if (event.key === 'Enter') { event.preventDefault(); void this.runProbe(); } } });
		this.policies = E('select', { 'multiple': true, 'size': 6, 'aria-label': _('Policies') }, this.known.map(name => E('option', { value: name }, name)));
		this.error = E('p', { 'role': 'alert' }); this.results = E('div', { 'aria-live': 'polite' });
		this.start = E('button', { 'class': 'btn cbi-button-action', 'click': () => this.runProbe() }, _('Probe selected policies'));
		this.reload = E('button', { 'class': 'btn', 'click': () => this.reloadCatalog() }, _('Reload policy list'));
		this.root = E('div', { 'class': 'cbi-map' }, [
			spike.pageHeader(_('Diagnostics', 'spike'), _('Custom URL policy probe'), _('Probe 1–16 known policies without changing the profile test URL.')),
			E('div', { 'class': 'spike-filter-bar' }, [ E('label', [_('Probe URL'), this.url]), E('label', [_('Policies'), this.policies]), this.start, this.reload ]),
			this.error, this.results
		]);
		if (!this.namespace || data?.ok === false) this.error.textContent = _('Unable to load probe policies. Reload the policy list to retry.');
		this.start.disabled = !this.namespace || data?.ok === false;
		spike.decorate(this.root, _('Diagnostics', 'spike')); return this.root;
	},

	reloadCatalog: async function () {
		if (this.busy || this.loading) return;
		const generation = ++this.generation;
		this.loading = true; this.reload.disabled = true; this.start.disabled = true;
		try {
			const result = await this.load();
			if (generation !== this.generation || !this.root.isConnected) return;
			if (!result.event_namespace || result.ok === false || !Array.isArray(result.policies)) throw new Error();
			this.namespace = result.event_namespace;
			this.known = [...new Set(['DIRECT', ...result.policies.filter(item => !spike.isRejectPolicy(item.name)).map(item => item.name)])];
			const selected = new Set(Array.from(this.policies.selectedOptions, option => option.value));
			this.policies.replaceChildren(...this.known.map(name => E('option', { value: name, selected: selected.has(name) }, name)));
			this.results.replaceChildren(); this.error.textContent = '';
		} catch {
			if (generation !== this.generation || !this.root.isConnected) return;
			this.namespace = ''; this.error.textContent = _('Unable to load probe policies. Reload the policy list to retry.');
		} finally {
			if (generation === this.generation) { this.loading = false; this.reload.disabled = false; this.start.disabled = !this.namespace; }
		}
	},

	runProbe: async function () {
		if (this.busy || this.loading || !this.namespace) return;
		let body;
		try { body = probeRequest(Array.from(this.policies.selectedOptions, option => option.value), this.url.value, this.known); }
		catch (error) { this.error.textContent = error.message; return; }
		const generation = this.generation, namespace = this.namespace;
		this.busy = true; this.start.disabled = this.reload.disabled = this.url.disabled = this.policies.disabled = true;
		this.error.textContent = ''; this.results.replaceChildren(E('p', { 'role': 'status' }, _('Probing policies…')));
		try {
			const result = await spike.policyProbe(body.policy_names, body.url, namespace);
			if (generation !== this.generation || !this.root.isConnected) return;
			if (result.event_namespace !== namespace || !Array.isArray(result.results) || result.error || result.http_status >= 400)
				throw new Error(result.event_namespace === namespace && result.code ? spike.errorText(result) || '' : '');
			this.results.replaceChildren(E('table', { 'class': 'table' }, [
				E('thead', E('tr', [_('Policy'), _('Status'), _('Latency')].map(label => E('th', label)))),
				E('tbody', body.policy_names.map(name => {
					const value = result.results.find(row => row.policy === name);
					return E('tr', [ E('td', name), E('td', !value ? _('No result') : value.ok ? _('OK', 'spike') :
							[_('Failed'), value.error_code && spike.statusError(value)].filter(Boolean).join(' · ')),
						E('td', value?.ok && Number.isFinite(value.latency_ms) ? value.latency_ms + ' ms' : '—') ]);
				}))
			]));
		} catch (error) {
			if (generation !== this.generation || !this.root.isConnected) return;
			this.results.replaceChildren(); this.error.textContent = error.message || _('Policy probe failed. Check the URL, policy selection and runtime, then retry.');
		} finally {
			if (generation === this.generation) {
				this.busy = false; this.start.disabled = !this.namespace; this.reload.disabled = this.url.disabled = this.policies.disabled = false;
			}
		}
	},

	handleSaveApply: null, handleSave: null, handleReset: null
});
