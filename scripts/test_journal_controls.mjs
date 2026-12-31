import { presentation } from './fixtures/presentation.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = '../luci-app-spike/htdocs/luci-static/resources/';
const read = name => readFileSync(new URL(root + name, import.meta.url), 'utf8');
const nodes = new Map();
const downloads = [];
const notices = [];
const revoked = [];
let failDownload = false;
const urls = new Map();
const E = (tag, attrs = {}, children) => {
  if (typeof attrs !== 'object' || Array.isArray(attrs) || attrs.tag) { children = attrs; attrs = {}; }
  const node = { tag, attrs, children, value: attrs.value || '', textContent: typeof children === 'string' ? children : '',
    replaceChildren(...values) { this.children = values; },
    remove() { this.removed = true; },
    click() { if (failDownload) throw new Error('mock-download-failure'); downloads.push(urls.get(this.href)); }
  };
  if (attrs.id) nodes.set(attrs.id, node);
  return node;
};
const document = { getElementById: id => nodes.get(id), createElement: tag => E(tag), body: { appendChild() {} } };
const blobURL = { createObjectURL(blob) { const id = `mock-${urls.size}`; urls.set(id, blob); return id; }, revokeObjectURL: id => revoked.push(id) };
const journal = new Function('baseclass', 'document', 'URL', 'setTimeout', read('tools/spike_journal.js'))(
  { extend: value => value }, document, blobURL, callback => callback());
Object.defineProperty(String.prototype, 'format', { configurable: true, value(...values) {
  let index = 0; return this.replace(/%[sd]/g, () => String(values[index++]));
} });
const entry = (sequence, message = 'mock-keep', namespace = 'mock-a') => ({
  sequence, message, summary: message, kind: 'mock-event', severity: 'info', level: 'info',
  occurred_at_unix_ms: sequence * 1000, event_namespace: namespace, fields: { mock: true }, data: { original: 7 }
});
let logData = { ok: true, event_namespace: 'mock-a', entries: [entry(1), entry(2, 'mock-keep drop')] };
let eventData = { ok: true, event_namespace: 'mock-a', events: [entry(1), entry(2)] };
const spike = { ...presentation, decorate() {}, pageHeader() {}, readLog: async () => ({ ok: true, content: 'mock-service\n' }),
  logs: async limit => { assert.equal(limit, 500); return logData; },
  events: async (...args) => { assert.deepEqual(args, [500, "", "", true]); return eventData; } };
const loadPage = name => new Function('view', 'poll', 'ui', 'spike', 'journal', 'E', '_', 'L', 'document', read(`view/spike/${name}.js`))(
  { extend: value => value }, { add() {} }, { createHandlerFn: (owner, method) => owner[method].bind(owner),
    addNotification: (_, message) => notices.push(message) }, spike, journal, E, value => value,
  { bind: (fn, owner) => fn.bind(owner) }, document);

const logs = loadPage('log');
logs.render(await logs.load());
nodes.get('spike-log-keyword').value = 'keep';
nodes.get('spike-log-exclude').value = 'drop';
logs.handleFilter();
assert.deepEqual(logs.visibleRecords.map(row => row.sequence), [1]);
logs.pauseButton.attrs.click();
logData.entries.push(entry(3));
await logs.handleRefresh();
assert.deepEqual(logs.visibleRecords.map(row => row.sequence), [1]);
logs.handleClearView();
assert.equal(logs.visibleRecords.length, 0);
logs.pauseButton.attrs.click();
assert.deepEqual(logs.visibleRecords.map(row => row.sequence), [3]);
logs.exportRecords(true);
assert.deepEqual((await downloads.at(-1).text()).trim().split('\n').map(JSON.parse), [entry(3)]);
logs.exportRecords(false);
assert.match(await downloads.at(-1).text(), /1970-01-01T00:00:03.000Z.*mock-keep.*"mock":true/);
logData = { ok: true, event_namespace: 'mock-b', entries: [entry(1, 'mock-new', 'mock-b')] };
nodes.get('spike-log-keyword').value = '';
logs.pauseButton.attrs.click();
await logs.handleRefresh();
assert.equal(logs.journal.frozen, null);
assert.equal(logs.visibleRecords[0].message, 'mock-new');

const savedLogs = logData;
logData = { ok: false, event_namespace: 'mock-b', entries: [] };
await logs.handleRefresh();
assert.match(logs.apiWarning.textContent, /Unable/);
assert.equal(logs.visibleRecords[0].message, 'mock-new');
spike.readLog = async () => { throw new Error('unavailable'); };
logData = { ok: true, event_namespace: 'mock-c', entries: [null] };
await logs.handleRefresh();
assert.equal(logs.visibleRecords.length, 0, 'different runtime cannot inherit earlier logs');
assert.match(logs.fileWarning.textContent, /Unable/);
assert.equal(logs.fileLogRaw, 'mock-service\n');
logData = savedLogs;
await logs.handleRefresh();
assert.equal(logs.apiWarning.textContent, '');
assert.equal(logs.visibleRecords[0].message, 'mock-new');

nodes.clear();
const events = loadPage('events');
events.render(eventData);
events.pauseButton.attrs.click();
eventData.events.push(entry(3));
await events.refresh();
assert.deepEqual(events.visibleRecords.map(row => row.sequence), [2, 1]);
events.journal.clear(); events.renderRows();
events.pauseButton.attrs.click();
assert.deepEqual(events.visibleRecords.map(row => row.sequence), [3]);
events.exportRecords(true);
assert.deepEqual(JSON.parse((await downloads.at(-1).text()).trim()).data, { original: 7 });
assert.equal(logs.journal.floor, 0, 'event clear does not clear the log journal');
nodes.get('spike-event-order').value = 'oldest';
eventData.events.push(entry(4));
await events.refresh();
assert.deepEqual(events.visibleRecords.map(row => row.sequence), [3, 4]);
assert.deepEqual(journal.ordered([entry(4), entry(3)], true).map(row => row.sequence), [3, 4]);
assert.deepEqual(journal.serialize([entry(4), entry(3)], true).trim().split('\n').map(JSON.parse), [entry(3), entry(4)]);
failDownload = true;
events.exportRecords(false);
assert.equal(notices.at(-1).textContent, 'Unable to export the selected records.');
assert.equal(revoked.length, downloads.length + 1, 'object URLs are released after success or failure');

const empty = journal.create();
empty.toggle(); empty.accept([entry(1)], 'mock-a');
assert.deepEqual(empty.rows(), [], 'first record does not undo empty pause');
empty.clear(); empty.toggle(); assert.equal(empty.rows().length, 1);
const legacy = journal.create();
legacy.accept([{ ...entry(1, 'mock-legacy'), event_namespace: undefined }], ''); legacy.toggle();
legacy.accept([], '');
legacy.accept([entry(2)], 'mock-a');
assert.equal(legacy.frozen, null, 'unknown legacy snapshot cannot cross runtime boundary');
const bounded = journal.create();
bounded.accept(Array.from({ length: 900 }, (_, i) => entry(i + 1)), 'mock-a');
assert.equal(bounded.rows().length, 500);
let release;
spike.events = () => new Promise(resolve => { release = resolve; });
const old = events.refresh();
spike.events = async () => ({ ok: true, event_namespace: 'mock-c', events: [entry(1, 'mock-current', 'mock-c')] });
await events.refresh();
release({ ok: true, event_namespace: 'mock-a', events: [entry(9)] }); await old;
assert.equal(events.visibleRecords[0].message, 'mock-current');
for (const invalid of [{ok: false}, {ok: true, event_namespace: 'mock-c', events: [null]},
  {ok: true, event_namespace: 'mock-c', events: [entry(1)]}, {ok: true, events: []}]) {
  spike.events = async () => invalid;
  await events.refresh();
  assert.match(events.readWarning.textContent, /Unable/);
  assert.equal(events.visibleRecords[0].message, 'mock-current');
}
spike.events = async () => ({ok: false, event_namespace: 'mock-d'});
await events.refresh();
assert.deepEqual(events.visibleRecords, []);
spike.events = async () => ({ok: true, event_namespace: 'mock-d', events: []});
await events.refresh();
assert.equal(events.readWarning.textContent, '');
delete String.prototype.format;
console.log('Actual LuCI log/event controls cover frozen clear/resume, combo filters, raw exports, bounded snapshots, namespace adoption, stale reads and safe download errors');

// Run the actual event bridge and handler. An older engine may ignore the new flag.
const rpc = readFileSync(new URL("../luci-app-spike/root/usr/share/rpcd/ucode/luci.spike", import.meta.url), "utf8");
const start = rpc.indexOf("\tevents: {");
const handler = new Function("req_args", "min", "max", "int", "sprintf", "match", "observed_api_request",
  "return ({" + rpc.slice(start, rpc.indexOf("\n\t},", start) + 4) + "}).events.call;")(
  request => request.args, Math.min, Math.max, Number, (_, value) => String(value),
  (value, pattern) => value.match(pattern), (method, path) => ({ method, path }));
const bridge = new Function("baseclass", "rpc", read("tools/spike.js"))(
  { extend: value => value }, { declare: spec => (...values) =>
    handler({ args: Object.fromEntries(spec.params.map((key, i) => [key, values[i]])) }) });
for (const severity of ["warning", "error", ""]) {
  const limit = severity ? 30 : 500;
  assert.deepEqual(bridge.events(limit, "", severity, true), {
    method: "GET", path: "/spike/events?limit=" + limit + "&exclude_logs=true" + (severity ? "&severity=" + severity : ""),
  });
}
assert.equal(bridge.events(30).path, "/spike/events?limit=30");
