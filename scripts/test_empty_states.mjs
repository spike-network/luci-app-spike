import { presentation } from './fixtures/presentation.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

String.prototype.format ??= function (...values) {
  let index = 0;
  return this.replace(/%[sd]/g, () => String(values[index++]));
};
function E(tag, attrs, children) {
  if (children === undefined && (typeof attrs !== 'object' || Array.isArray(attrs))) {
    children = attrs; attrs = {};
  }
  return { tag, attrs: attrs || {}, children: Array.isArray(children) ? children : [children],
    appendChild(node) { this.children.push(node); },
    replaceChildren(...nodes) { this.children = nodes; } };
}
let available = false;
const read = (data) => async () => {
  if (!available) throw new Error('mock transport failure');
  return data;
};
const api = {
  ...presentation,
  dnsCache: read({ dnsCache: [{ domain: 'mock.example.test', address: '192.0.2.1' }] }),
  modules: read({ modules: [{ name: 'mock-module' }] }),
  providers: read({ providers: [{ id: 'mock-resource', source: 'mock-source' }] }),
  applyStatus: read({ result: 'idle' }), applyHistory: read({ operations: [] }),
  configurationDiff: async () => null, ready: async () => null, groupTestTasks: async () => ({ tasks: [] }),
  pageHeader: (...children) => E('header', {}, children),
  signal: (text) => E('span', {}, text), decorate() {},
};
const tasks = { providerRefreshTasks: () => [], persistProviderRefreshTasks: (refs) => refs };
const providers = { observeActivations: () => new Map(), refreshState: () => 'idle',
  displayStatus: () => 'idle', refreshError: () => '', taskSnapshot: (value) => value };
const moduleUpdates = { create: () => ({
  check: async () => ({}), state: () => ({ locked: false }),
}) };
const dnsActions = new Function('baseclass', 'spike', '_',
  readFileSync(new URL('../luci-app-spike/htdocs/luci-static/resources/tools/spike_dns.js', import.meta.url), 'utf8')
)({ extend: x => x }, api, text => text);
function load(name) {
  const source = readFileSync(new URL(`../luci-app-spike/htdocs/luci-static/resources/view/spike/${name}.js`, import.meta.url), 'utf8');
  return new Function('view', 'poll', 'ui', 'spike', 'taskState', 'providerView', 'E', '_', 'L', 'setTimeout', 'clearTimeout', 'moduleUpdates', 'dnsActions', source)(
    { extend: (value) => value }, { add() {} }, { createHandlerFn: () => () => {} },
    api, tasks, providers, E, (text) => text, { url: (path) => path, bind: (fn, self) => fn.bind(self) }, () => 1, () => {}, moduleUpdates, dnsActions,
  );
}
for (const [name, refresh, box, empty, row] of [
  ['dns', 'handleRefresh', 'cacheBox', 'DNS cache is empty.', 'mock.example.test'],
  ['modules', 'reloadModules', 'listBox', 'No installed modules.', 'mock-module'],
  ['providers', 'reloadInventory', 'providerBox', 'No external providers.', 'mock-resource'],
]) {
  available = false;
  const page = load(name);
  const root = page.render(await page.load());
  assert.match(JSON.stringify(root), /Request failed/, `${name}: initial failure is visible`);
  assert.ok(!JSON.stringify(root).includes(empty), `${name}: failure is not an empty state`);
  available = true;
  await page[refresh]();
  assert.ok(JSON.stringify(page[box]).includes(row), `${name}: retry loads rows`);
  available = false;
  await page[refresh]();
  assert.ok(JSON.stringify(page[box]).includes(row), `${name}: failed refresh retains rows`);
  assert.match(JSON.stringify(root), /Request failed/, `${name}: failed refresh is visible`);
}
available = false;
const activity = load('operations');
const root = JSON.stringify(activity.render(await activity.load()));
assert.match(root, /Unavailable/);
assert.match(root, /Request failed/);
assert.ok(!root.includes('No operation history.'));
assert.ok(!root.includes('No transition currently owns the operation lock.'));
console.log('Read failures remain distinct from empty data, preserve rows and recover through read-only retry');
