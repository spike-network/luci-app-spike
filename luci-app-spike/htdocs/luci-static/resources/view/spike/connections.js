'use strict';
'require view';
'require ui';
'require poll';
'require tools.spike as spike';

function duration(ms) {
	if (ms == null)
		return _('live');
	if (ms < 1000)
		return '%d ms'.format(ms);
	if (ms < 60000)
		return '%.1f s'.format(ms / 1000);
	return '%dm %ds'.format(Math.floor(ms / 60000), Math.round((ms % 60000) / 1000));
}

function decisionTrace(row) {
	const trace = row.decision_trace;
	if (!trace)
		return '—';
	const chain = Array.isArray(trace.route?.policy_chain) ? trace.route.policy_chain.join(' → ') : (trace.rule_policy || '—');
	const addresses = Array.isArray(trace.dns?.addresses) && trace.dns.addresses.length ? ' (%s)'.format(trace.dns.addresses.join(', ')) : '';
	const underlying = Array.isArray(trace.route?.underlying_chain) && trace.route.underlying_chain.length ? ' · %s %s'.format(_('underlying'), trace.route.underlying_chain.join(' → ')) : '';
	return '%s · DNS %s%s · %s%s'.format(trace.rule || _('unknown rule'), trace.dns?.mode ? spike.stateLabel(trace.dns.mode) : _('unknown'), addresses, chain, underlying);
}

// Requests show their method; tunnels and raw flows show the application Core
// recognized, then the detected protocol, then the transport kind.
function connectionMethod(row) {
	const method = row.http?.method;
	if (method && method !== 'CONNECT')
		return method;
	return row.application || row.protocol || method || row.kind || '—';
}

function clientLabel(row) {
	const client = row.client;
	if (!client)
		return '—';
	return client.device_name || client.mac_address || spike.stateLabel(client.lookup);
}

function clientKey(row) {
	return String(row.client?.mac_address || row.client?.device_name || row.client?.lookup || '');
}

function connectionDetails(row, live) {
	const fields = [];
	const add = (label, value) => { if (value != null && value !== '') fields.push([label, String(value)]); };
	const process = row.process || {};
	add(_('Process'), process.name);
	add(_('PID'), process.pid);
	add(_('Path'), process.path);
	add(_('Container'), process.container);
	if (process.lookup) add(_('Process lookup'), spike.stateLabel(process.lookup));
	const subRules = row.decision_trace?.matched_sub_rules;
	if (Array.isArray(subRules) && subRules.length)
		add(_('Matched sub-rules'), subRules.join('\n'));
	const steps = row.decision_trace?.route?.group_steps;
	if (Array.isArray(steps) && steps.length)
		add(_('Group decisions'), steps.map((step) => '%s → %s%s%s'.format(step.group, step.selected,
			step.stage ? ' (%s)'.format(spike.stateLabel(step.stage)) : '', step.manual ? ' · %s'.format(_('Pinned')) : '')).join('\n'));
	const timeline = Array.isArray(row.timeline) ? row.timeline : [];
	const phases = timeline.filter((event) => event.phase && Number.isFinite(event.duration_us) && event.duration_us >= 0);
	const names = { rule_dns: _('Rule evaluation (including DNS)'), establish: _('Establishing outbound connection'), active: _('Active', 'spike') };
	const established = timeline.slice().reverse().find((event) => event.phase === 'establish');
	if (live && established && Number.isFinite(row.duration_ms) && !phases.some((event) => event.phase === 'active'))
		phases.push({ phase: 'active', duration_us: Math.max(0, row.duration_ms * 1000 - established.elapsed_us) });
	add(_('Phase timings'), phases.length ? phases.map((event) => '%s: %s ms'.format(names[event.phase] || event.phase,
		(event.duration_us / 1000).toFixed(1))).join('\n') : _('Phase timings unavailable'));
	const timestamp = (elapsed) => {
		const date = new Date(Number(row.started_unix_ms) + Number(elapsed) / 1000);
		return Number.isFinite(date.getTime()) ? date.toLocaleString() : '—';
	};
	if (row.started_unix_ms != null)
		add(_('Started'), timestamp(0));
	add(_('Event timeline'), timeline.length ? timeline.map((event) => '%s (+%s µs) [%s] %s'.format(
		timestamp(event.elapsed_us), event.elapsed_us, event.category, event.message)).join('\n') : _('Event timeline unavailable'));
	add(_('End reason'), row.end_reason);
	return fields;
}

// Upload and download as the desktop connection lists show them, e.g. `↑34.3MB ↓345MB`.
function formatTraffic(row) {
	return '↑%s ↓%s'.format(spike.formatCompactBytes(row.upload_bytes), spike.formatCompactBytes(row.download_bytes));
}

// Upload and download speed, `—` when unknown. An idle live connection shows nothing.
function formatSpeed(rate, live) {
	if (!rate)
		return '—';
	if (live && rate.upload === 0 && rate.download === 0)
		return '';
	return '↑%s ↓%s'.format(spike.formatCompactBytes(rate.upload, '', '/s'), spike.formatCompactBytes(rate.download, '', '/s'));
}

function averageRate(upload, download, milliseconds) {
	if (!(milliseconds > 0))
		return null;
	const seconds = milliseconds / 1000;
	return { upload: Math.round((Number(upload) || 0) / seconds), download: Math.round((Number(download) || 0) / seconds) };
}

// Prefer elapsed time from the router. The browser monotonic clock is only
// used between samples from old runtimes without per-connection durations.
function trackRates(tracker, live, now) {
	const rates = new Map();
	const totals = new Map();
	for (const row of live) {
		const upload = Number(row.upload_bytes) || 0;
		const download = Number(row.download_bytes) || 0;
		const duration = Number.isFinite(row.duration_ms) && row.duration_ms >= 0 ? row.duration_ms : null;
		const previous = tracker.totals?.get(row.id);
		let rate;
		if (!previous || upload < previous.upload || download < previous.download ||
			(duration != null && previous.duration != null && duration < previous.duration)) {
			rate = averageRate(upload, download, duration);
		} else {
			const elapsed = duration != null && previous.duration != null
				? duration - previous.duration : now - tracker.sampledAt;
			rate = elapsed > 0 ? averageRate(upload - previous.upload, download - previous.download, elapsed)
				: tracker.rates?.get(row.id);
		}
		if (rate)
			rates.set(row.id, rate);
		totals.set(row.id, { upload, download, duration });
	}
	Object.assign(tracker, { totals, rates, sampledAt: now });
	return rates;
}

// Merges an incremental response (recent_ids set) into the previous recent list.
// Returns null when a listed record is unknown, so the caller refetches in full.
function mergeRecentConnections(previous, result) {
	if (!Array.isArray(result?.recent_ids))
		return result;
	if (previous?.event_namespace !== result.event_namespace)
		return null;
	const known = new Map();
	for (const row of [...(result.recent || []), ...(previous?.recent || [])])
		if (!known.has(row.id))
			known.set(row.id, row);
	const recent = [];
	for (const id of result.recent_ids) {
		const row = known.get(id);
		if (!row)
			return null;
		recent.push(row);
	}
	const merged = Object.assign({}, result, { recent });
	delete merged.recent_ids;
	return merged;
}

// Applies a connections change feed response to the lists held so far. Returns
// null when the response cannot be applied to them (a counter or listed id for a
// record never received), so the caller restarts from an empty cursor.
function applyConnectionChanges(previous, changes) {
	if (!Array.isArray(changes?.live) || !Array.isArray(changes?.recent_ids) || typeof changes?.cursor !== 'string')
		return null;
	if (previous && previous.event_namespace !== changes.event_namespace && changes.reset !== true)
		return null;
	const reset = changes.reset === true || !previous;
	const live = new Map((reset ? [] : previous.live || []).map((row) => [row.id, row]));
	for (const id of changes.removed_live_ids || [])
		live.delete(id);
	for (const row of changes.live)
		live.set(row.id, row);
	for (const stat of changes.live_stats || []) {
		const row = live.get(stat.id);
		if (!row)
			return null;
		live.set(stat.id, Object.assign({}, row, stat));
	}
	const known = new Map();
	for (const row of [...(changes.recent || []), ...(reset ? [] : previous.recent || [])])
		if (!known.has(row.id))
			known.set(row.id, row);
	const recent = [];
	for (const id of changes.recent_ids) {
		const row = known.get(id);
		if (!row)
			return null;
		recent.push(row);
	}
	return {
		live: [...live.values()].sort((left, right) => left.id - right.id),
		recent,
		event_namespace: changes.event_namespace,
		reset,
		changes_cursor: changes.cursor
	};
}

// A core without the change feed answers 404/405 for the unknown path.
function feedUnsupported(result) {
	return result?.http_status === 404 || result?.http_status === 405;
}

function renderTable(title, rows, killable) {
	const table = E('table', { 'class': 'table spike-data-table spike-connections-table' });
	table.appendChild(E('tr', { 'class': 'tr table-titles' }, [
		E('th', { 'class': 'th', 'scope': 'col' }, _('Connection')),
		E('th', { 'class': 'th', 'scope': 'col' }, _('Policy')),
		E('th', { 'class': 'th', 'scope': 'col' }, _('Traffic')),
		E('th', { 'class': 'th', 'scope': 'col' }, _('Speed')),
		E('th', { 'class': 'th', 'scope': 'col' }, _('Status')),
		E('th', { 'class': 'th', 'scope': 'col' }, killable ? _('Action') : '')
	]));

	if (!rows.length)
		table.appendChild(E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td', 'colspan': 6 }, _('None'))
		]));

	rows.forEach((row) => {
		const host = row.host || '';
		const target = '%s:%s'.format(host.includes(':') ? '[' + host + ']' : host, row.port || '');
		// Live connections show their current speed, finished ones their average.
		const rate = killable ? this?.rates?.get(row.id) : averageRate(row.upload_bytes, row.download_bytes, row.duration_ms);
		const details = E('dl', {}, []);
		[
			[_('ID'), String(row.id)],
			[_('Peer'), row.peer || '—'],
			[_('Client'), clientLabel(row)],
			[_('Method'), connectionMethod(row)],
			[_('Kind'), row.kind || '—'],
			[_('Duration'), duration(row.duration_ms)],
			[_('Decision'), decisionTrace(row)],
			[_('Upload'), spike.formatBytes(row.upload_bytes)],
			[_('Download'), spike.formatBytes(row.download_bytes)],
			...connectionDetails(row, killable)
		].forEach(([label, value]) => {
			details.appendChild(E('dt', label));
			details.appendChild(E('dd', { 'style': 'white-space: pre-wrap; overflow-wrap: anywhere' }, value));
		});
		const disclosure = E('details', {
			'class': 'spike-connection-details',
			'data-connection-id': String(row.id)
		}, [E('summary', _('Details')), details]);
		disclosure.open = this?.expandedConnectionIds?.has(String(row.id)) || false;
		this?.detailDisclosures?.set(String(row.id), disclosure);
		table.appendChild(E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td' }, [
				E('div', { 'class': 'spike-connection-target' }, target),
				E('div', { 'class': 'spike-connection-meta' }, '%s · %s'.format(row.peer || '—', connectionMethod(row))),
				disclosure
			]),
			E('td', { 'class': 'td' }, row.policy || '—'),
			E('td', { 'class': 'td spike-connection-number' }, formatTraffic(row)),
			E('td', { 'class': 'td spike-connection-number' }, formatSpeed(rate, killable)),
			E('td', { 'class': 'td' }, [
				E('span', { 'class': 'spike-status-pill ' + (row.ok === false ? 'is-bad' : 'is-ok') },
					row.ok === false ? _('Failed') : killable ? _('Live', 'spike') : _('Finished')),
				E('div', { 'class': 'spike-connection-meta' }, duration(row.duration_ms)),
				E('div', {}, spike.statusError(row) || '')
			]),
			E('td', { 'class': 'td' }, killable ? [
				E('button', {
					'class': 'btn cbi-button-negative',
					'aria-label': _('Kill connection %s').format(row.id),
					'click': ui.createHandlerFn(this, 'handleKill', row.id, this?.connectionData?.event_namespace)
				}, _('Kill', 'spike'))
			] : [])
		]));
	});

	return E('div', { 'class': 'cbi-section spike-data-section' }, [
		E('h3', title), table
	]);
}

return view.extend({
	load: function () {
		const full = () => spike.connections().catch(() => ({ live: [], recent: [] }));
		return Promise.resolve(spike.connectionsChanges('')).then((result) => {
			if (feedUnsupported(result)) {
				this.changesSupported = false;
				return full();
			}
			if (result?.ok === false)
				return result;
			return applyConnectionChanges(null, result) || full();
		}).catch(full);
	},

	render: function (data) {
		const requestedClient = new URLSearchParams(window.location.search).get('client') || '';
		this.connectionData = data || { live: [], recent: [] };
		this.rateTracker = {};
		this.rates = trackRates(this.rateTracker, this.connectionData.live || [], performance.now());
		this.filters = { query: '', state: 'all', policy: '', client: requestedClient };

		const box = E('div', { 'class': 'cbi-map' }, [
			E('h2', _('Connections')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Live and recently finished connections from the Spike Control API.'))
		]);
		spike.decorate(box, _('Traffic sessions'));
		if (data?.error) {
			box.appendChild(E('p', spike.errorText(data)));
			return box;
		}

		this.policyFilter = E('select', {
			'change': (ev) => { this.filters.policy = ev.target.value; this.renderConnections(); }
		});
		this.clientFilter = E('select', {
			'change': (ev) => { this.filters.client = ev.target.value; this.renderConnections(); }
		});
		this.updateFilterOptions();
		box.appendChild(E('div', { 'class': 'cbi-section spike-filter-bar spike-connection-filters' }, [
			E('label', { 'class': 'spike-field-grow' }, [
				_('Search'), E('br'),
				E('input', {
					'type': 'search',
					'placeholder': _('Host, policy, client, or ID'),
					'input': (ev) => { this.filters.query = ev.target.value; this.renderConnections(); }
				})
			]),
			E('label', [
				_('State'), E('br'),
				E('select', { 'change': (ev) => { this.filters.state = ev.target.value; this.renderConnections(); } }, [
					E('option', { 'value': 'all' }, _('Live and recent')),
					E('option', { 'value': 'live' }, _('Live only')),
					E('option', { 'value': 'recent' }, _('Recent only'))
				])
			]),
			E('label', [ _('Policy'), E('br'), this.policyFilter ]),
			E('label', [ _('Client'), E('br'), this.clientFilter ]),
			E('button', {
				'class': 'btn cbi-button-action',
				'click': ui.createHandlerFn(this, 'refreshConnections')
			}, _('Refresh'))
		]));
		this.tablesBox = E('div');
		box.appendChild(this.tablesBox);
		this.renderConnections();
		poll.add(() => this.refreshConnections(), 3);
		return box;
	},

	updateFilterOptions: function () {
		const rows = [...(this.connectionData.live || []), ...(this.connectionData.recent || [])];
		const policies = Array.from(new Set(rows.map((row) => row.policy).filter(Boolean))).sort();
		if (this.filters.policy && !policies.includes(this.filters.policy))
			policies.unshift(this.filters.policy);
		const clients = Array.from(new Map(rows.map((row) => [clientKey(row), clientLabel(row)]).filter(([key]) => key)).entries())
			.sort((left, right) => left[1].localeCompare(right[1]));
		if (this.filters.client && !clients.some(([key]) => key.toLowerCase() === this.filters.client.toLowerCase()))
			clients.unshift([this.filters.client, this.filters.client]);
		this.policyFilter?.replaceChildren(
			E('option', { 'value': '' }, _('All policies')),
			...policies.map((name) => E('option', { 'value': name }, name))
		);
		this.clientFilter?.replaceChildren(
			E('option', { 'value': '' }, _('All clients')),
			...clients.map(([key, label]) => E('option', { 'value': key }, label))
		);
		if (this.policyFilter)
			this.policyFilter.value = this.filters.policy;
		if (this.clientFilter)
			this.clientFilter.value = this.filters.client;
	},

	matchesFilters: function (row) {
		const query = this.filters.query.trim().toLowerCase();
		if (this.filters.policy && row.policy !== this.filters.policy)
			return false;
		if (this.filters.client && clientKey(row).toLowerCase() !== this.filters.client.toLowerCase())
			return false;
		if (!query)
			return true;
		return [row.id, row.host, row.peer, connectionMethod(row), row.kind, row.policy, clientLabel(row)]
			.some((value) => String(value || '').toLowerCase().includes(query));
	},

	renderConnections: function () {
		if (!this.tablesBox)
			return;
		this.expandedConnectionIds ||= new Set();
		for (const [id, details] of this.detailDisclosures || []) {
			if (details.open)
				this.expandedConnectionIds.add(id);
			else
				this.expandedConnectionIds.delete(id);
		}
		const currentIds = new Set([...(this.connectionData.live || []), ...(this.connectionData.recent || [])]
			.map((row) => String(row.id)));
		for (const id of this.expandedConnectionIds)
			if (!currentIds.has(id))
				this.expandedConnectionIds.delete(id);
		this.detailDisclosures = new Map();
		const live = (this.connectionData.live || []).filter((row) => this.matchesFilters(row));
		const recent = (this.connectionData.recent || []).filter((row) => this.matchesFilters(row));
		const sections = [];
		if (this.filters.state !== 'recent')
			sections.push(renderTable.call(this, _('Live (%d)').format(live.length), live, true));
		if (this.filters.state !== 'live')
			sections.push(renderTable.call(this, _('Recent (%d)').format(recent.length), recent, false));
		this.tablesBox.replaceChildren(...sections);
	},

	refreshConnections: function () {
		if (this.refreshPromise)
			return this.refreshPromise;
		const legacy = (cursor) => spike.connections(cursor).then((result) => {
			const err = spike.errorText(result);
			if (err)
				throw new Error(err);
			const merged = mergeRecentConnections(this.connectionData, result || { live: [], recent: [] });
			return merged || (cursor ? legacy('') : { live: [], recent: [] });
		});
		// The change feed returns only what moved since the cursor plus live
		// counters; a stale or unknown cursor comes back as a complete reset.
		const feed = (cursor) => spike.connectionsChanges(cursor).then((result) => {
			if (feedUnsupported(result)) {
				this.changesSupported = false;
				return legacy(this.connectionData?.recent_cursor || '');
			}
			const err = spike.errorText(result);
			if (err)
				throw new Error(err);
			const applied = applyConnectionChanges(cursor ? this.connectionData : null, result);
			if (applied)
				return applied;
			if (cursor)
				return feed('');
			throw new Error(_('Unable to read connection updates.'));
		});
		const fetch = this.changesSupported === false ? () => legacy(this.connectionData?.recent_cursor || '')
			: () => feed(this.connectionData?.changes_cursor || '');
		this.refreshPromise = fetch().then((result) => {
			if (result.reset || this.connectionData?.event_namespace !== result.event_namespace) {
				this.detailDisclosures = new Map();
				this.expandedConnectionIds = new Set();
				this.rateTracker = {};
			}
			this.connectionData = result;
			this.rateTracker ||= {};
			this.rates = trackRates(this.rateTracker, result.live || [], performance.now());
			this.updateFilterOptions();
			this.renderConnections();
			this.refreshFailed = false;
		}).catch((error) => {
			if (!this.refreshFailed) {
				this.refreshFailed = true;
				ui.addNotification(null, E('p', error.message || String(error)), 'warning');
			}
		}).finally(() => { this.refreshPromise = null; });
		return this.refreshPromise;
	},

	handleKill: function (id, namespace) {
		const current = () => namespace && namespace === this.connectionData?.event_namespace;
		const changed = () => {
			ui.addNotification(null, E('p', _('The runtime changed. Refresh its status before retrying.', 'spike')), 'warning');
			return this.refreshConnections();
		};
		if (!current())
			return changed();
		ui.showModal(_('Kill connection'), [
			E('p', _('Kill connection %s?').format(id)),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')),
				E('button', { 'class': 'btn cbi-button-negative', 'click': () => {
					ui.hideModal();
					if (!current())
						return changed();
					return spike.connectionKill(id, namespace).then((result) => {
						const err = spike.errorText(result);
						if (err)
							ui.addNotification(null, E('p', err), 'danger');
					}).catch((error) => {
						ui.addNotification(null, E('p', error.message || String(error)), 'danger');
					}).then(() => this.refreshConnections());
				} }, _('Kill connection'))
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
