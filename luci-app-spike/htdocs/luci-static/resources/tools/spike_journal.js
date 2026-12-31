'use strict';
'require baseclass';

function ordered(records, ascending) {
	return records.slice().sort((a, b) => (ascending ? 1 : -1) *
		(Number(a.occurred_at_unix_ms || 0) - Number(b.occurred_at_unix_ms || 0) || Number(a.sequence || 0) - Number(b.sequence || 0)));
}

return baseclass.extend({
	create: function () {
		return {
			namespace: '', current: [], frozen: null, floor: 0,
			update: function (data, field) {
				const namespace = data?.event_namespace;
				const known = typeof namespace === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(namespace);
				if (known && namespace !== this.namespace)
					this.accept([], namespace);
				const records = data?.[field];
				if (!known || data.ok !== true || !Array.isArray(records) ||
					!records.every(row => Number.isSafeInteger(row?.sequence) && row.sequence > 0 &&
						(row.event_namespace == null || row.event_namespace === namespace) &&
						(field === 'events' ? typeof row.kind === 'string' : typeof row.level === 'string')))
					return false;
				this.accept(field === 'events' ? records.filter(event => event.kind !== 'log') : records, namespace);
				return true;
			},
			accept: function (records, namespace) {
				if (namespace && namespace !== this.namespace) {
					if (this.namespace || this.current.length || this.frozen?.length || this.floor) this.frozen = null;
					this.namespace = namespace;
					this.floor = 0;
				}
				this.current = records.filter((row) => Number(row.sequence || 0) > this.floor &&
					(!row.event_namespace || !this.namespace || row.event_namespace === this.namespace)).slice(-500);
			},
			rows: function () { return this.frozen === null ? this.current : this.frozen; },
			toggle: function () { this.frozen = this.frozen === null ? this.current.slice() : null; },
			clear: function () {
				this.floor = Math.max(this.floor, ...this.rows().map((row) => Number(row.sequence || 0)));
				this.current = this.current.filter((row) => Number(row.sequence || 0) > this.floor);
				if (this.frozen !== null) this.frozen = [];
			}
		};
	},

	ordered: ordered,

	serialize: function (records, json) {
		const lines = ordered(records, true).map((row) => {
			if (json) return JSON.stringify(row);
			const date = new Date(row.occurred_at_unix_ms);
			const fields = row.fields || row.data;
			return [isNaN(date.valueOf()) ? '—' : date.toISOString(), row.level || row.severity || '',
				row.target || row.kind || '', row.message || row.summary || '', fields ? JSON.stringify(fields) : ''].join(' ').trimEnd();
		});
		return lines.length ? lines.join('\n') + '\n' : '';
	},

	download: function (records, json, name) {
		const url = URL.createObjectURL(new Blob([this.serialize(records, json)], {
			type: json ? 'application/x-ndjson' : 'text/plain;charset=utf-8'
		}));
		const link = document.createElement('a');
		try {
			link.href = url;
			link.download = name + (json ? '.jsonl' : '.txt');
			document.body.appendChild(link);
			link.click();
		} finally {
			link.remove();
			setTimeout(() => URL.revokeObjectURL(url), 0);
		}
	}
});
