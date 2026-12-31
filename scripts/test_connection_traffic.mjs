import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { presentation } from './fixtures/presentation.mjs';

String.prototype.format ??= function (...values) {
  let index = 0;
  return this.replace(/%(\.\d+)?[dsf]/g, (_match, precision) => {
    const value = values[index++];
    return precision ? Number(value).toFixed(Number(precision.slice(1))) : String(value);
  });
};
function E(tag, attrs, children) {
  if (children === undefined && (attrs == null || typeof attrs !== 'object' || Array.isArray(attrs))) {
    children = attrs; attrs = {};
  }
  return { tag, attrs, children: Array.isArray(children) ? children : children == null ? [] : [children],
    appendChild(child) { this.children.push(child); } };
}
const source = readFileSync(new URL('../luci-app-spike/htdocs/luci-static/resources/view/spike/connections.js', import.meta.url), 'utf8');
const view = new Function('view', 'ui', 'poll', 'spike', 'E', '_',
  source.replace('return view.extend({', 'return view.extend({ __test: { formatTraffic, formatSpeed, averageRate, trackRates, renderTable },'))(
  { extend: value => value }, { createHandlerFn: () => null }, {}, { statusError: record => record?.error, formatBytes: value => `${value || 0} B`,
    formatCompactBytes: presentation.formatCompactBytes }, E, value => value).__test;

assert.equal(view.formatTraffic({ upload_bytes: 34.3 * 1024 ** 2, download_bytes: 345 * 1024 ** 2 }), '↑34.3MB ↓345MB');
assert.equal(view.formatTraffic({}), '↑0KB ↓0KB');
assert.equal(view.formatSpeed(null, false), '—');
assert.equal(view.formatSpeed({ upload: 0, download: 0 }, true), '', 'an idle live connection shows no speed');
assert.equal(view.formatSpeed({ upload: 0, download: 0 }, false), '↑0KB/s ↓0KB/s');
assert.equal(view.formatSpeed({ upload: 2048, download: 1.5 * 1024 ** 2 }, true), '↑2KB/s ↓1.5MB/s');
assert.equal(view.averageRate(1000, 4000, 0), null);
assert.deepEqual(view.averageRate(1000, 4000, 2000), { upload: 500, download: 2000 });

const tracker = {};
const opened = [{ id: 1, started_unix_ms: 0, duration_ms: 4000, upload_bytes: 2000, download_bytes: 8000 }];
assert.deepEqual(view.trackRates(tracker, opened, 4000).get(1), { upload: 500, download: 2000 },
  'a newly seen connection is credited with its average since it opened');
const next = [{ id: 1, started_unix_ms: 0, duration_ms: 6000, upload_bytes: 3000, download_bytes: 8000 },
  { id: 2, started_unix_ms: 4000, duration_ms: 2000, upload_bytes: 100, download_bytes: 100 }];
const rates = view.trackRates(tracker, next, 6000);
assert.deepEqual(rates.get(1), { upload: 500, download: 0 }, 'live speed is the delta between snapshots');
assert.deepEqual(rates.get(2), { upload: 50, download: 50 });
assert.deepEqual(view.trackRates(tracker, next, 6000), rates, 'a repeated snapshot keeps the shown speeds');
assert.equal(view.trackRates(tracker, [], 7000).size, 0);

const skewed = { id: 1, started_unix_ms: 0, upload_bytes: 8192, duration_ms: 1000 };
assert.equal(view.trackRates(tracker, [skewed], 60000).get(1).upload, 8192);
assert.equal(view.trackRates(tracker, [{ ...skewed, duration_ms: 1500, upload_bytes: 9216 }], 61000).get(1).upload, 2048);
assert.equal(view.trackRates(tracker, [{ ...skewed, duration_ms: 250, upload_bytes: 512 }], 62000).get(1).upload, 2048);
const legacy = { id: 2, started_unix_ms: 0, upload_bytes: 1000 };
assert.equal(view.trackRates(tracker, [legacy], 63000).get(2), undefined);
assert.equal(view.trackRates(tracker, [{ ...legacy, upload_bytes: 2000 }], 64000).get(2).upload, 1000);

const row = { id: 7, host: 'example.test', port: 443, peer: '192.0.2.1:4000', policy: 'Mock Policy', kind: 'tcp', ok: true,
  started_unix_ms: 0, duration_ms: 2000, upload_bytes: 4096, download_bytes: 8192 };
const text = table => JSON.stringify(table);
const recent = text(view.renderTable.call({}, 'Recent', [row], false));
for (const expected of ['Traffic', 'Speed', '↑4KB ↓8KB', '↑2KB/s ↓4KB/s'])
  assert.ok(recent.includes(expected), expected);
const live = text(view.renderTable.call({ rates: new Map([[7, { upload: 1024, download: 3072 }]]) }, 'Live', [row], true));
assert.ok(live.includes('↑1KB/s ↓3KB/s'), 'live rows use the measured speed');
assert.ok(text(view.renderTable.call({}, 'Live', [], true)).includes('"colspan":6'));
console.log('ok  connection traffic and speed');
