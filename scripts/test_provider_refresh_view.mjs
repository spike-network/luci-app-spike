import { presentation } from './fixtures/presentation.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL(
  '../luci-app-spike/htdocs/luci-static/resources/tools/spike_provider_refresh.js',
  import.meta.url
), 'utf8');
class BaseClass {
  static extend(methods) {
    class Module extends this {}
    Object.assign(Module.prototype, methods);
    return Module;
  }
}
assert.match(source, /'require baseclass';/);
const ProviderView = new Function('baseclass', source)(BaseClass);
assert.equal(typeof ProviderView, 'function', 'LuCI modules must export a constructor');
assert.ok(ProviderView.prototype instanceof BaseClass, 'LuCI modules must extend baseclass');
const providerView = new ProviderView();

for (const path of [
  '../luci-app-spike/htdocs/luci-static/resources/view/spike/providers.js',
  '../luci-app-spike/htdocs/luci-static/resources/view/spike/operations.js'
]) {
  const viewSource = await readFile(new URL(path, import.meta.url), 'utf8');
  assert.doesNotThrow(() => new Function(viewSource), `${path} should be valid JavaScript`);
}

const task = {
  id: 9,
  status: 'running',
  provider_results: [
    { provider_id: 'pending', status: 'pending' },
    { provider_id: 'ready', status: 'succeeded' },
    { provider_id: 'failed', status: 'failed', error: 'source: HTTP 500 Internal Server Error' }
  ]
};

assert.deepEqual(providerView.taskProgress(task), { completed: 2, failed: 1, total: 3 });
assert.equal(providerView.displayStatus({ id: 'a', refresh_state: 'queued' }), 'queued');
assert.equal(providerView.displayStatus({ id: 'a', refresh_state: 'activating' }), 'refreshing');
assert.equal(providerView.displayStatus({ id: 'a', refresh_state: 'idle', last_refresh_error: 'mock failure' }), 'update_failed');
assert.equal(providerView.refreshError({ last_refresh_error: 'source: HTTP 500 Internal Server Error' }), 'source: HTTP 500 Internal Server Error');
assert.equal(providerView.summarizeError('policy-path download timed out after 30s: deadline has elapsed'), 'Download timed out (30s)');
let observed = providerView.observeActivations(new Map(), [{ id: 'a', refresh_state: 'downloading', last_successful_activation_unix_ms: 5 }], 100);
observed = providerView.observeActivations(observed, [{ id: 'a', refresh_state: 'activating', last_successful_activation_unix_ms: 5 }], 200);
assert.equal(providerView.displayStatus({ id: 'a', refresh_state: 'activating' }, observed.get('a'), 200), 'refreshing');
observed = providerView.observeActivations(observed, [{ id: 'a', refresh_state: 'idle', last_successful_activation_unix_ms: 6 }], 300);
assert.equal(providerView.displayStatus({ id: 'a', refresh_state: 'idle' }, observed.get('a'), 300), 'refresh_succeeded');
assert.equal(providerView.displayStatus({ id: 'a', refresh_state: 'idle' }, observed.get('a'), 3300), 'idle');
assert.equal(providerView.observeActivations(observed, [], 400).size, 0);
assert.deepEqual(providerView.taskProgress({ provider_results: [{ status: 'running', joined: true }, { status: 'succeeded' }] }), { completed: 1, failed: 0, total: 2 });

assert.equal(providerView.taskSnapshot(task), task);
assert.equal(providerView.taskSnapshot({ ok: false, error: 'provider refresh task not found' }), null);
assert.equal(providerView.taskSnapshot({ id: 0, status: 'running' }), null);
assert.equal(providerView.taskSnapshot(null), null);
const namespaced = { id: 3, task_namespace: 'after-restart', status: 'running' };
assert.equal(providerView.taskSnapshot(namespaced, 'before-restart'), null);
assert.equal(providerView.taskSnapshot(namespaced, 'after-restart'), namespaced);
assert.equal(providerView.taskSnapshot(namespaced, ''), namespaced);
assert.equal(providerView.taskSnapshot({ id: 3, status: 'running' }, 'before-restart')?.id, 3);
const ref = { id: 3, task_namespace: 'mock-core' };
assert.deepEqual(providerView.taskObservation(undefined, ref), { issue: 'query' });
assert.deepEqual(providerView.taskObservation({ ok: false, code: 'provider_refresh_task_not_found' }, ref), { issue: 'missing' });
assert.deepEqual(providerView.taskObservation({ http_status: 404 }, ref), { issue: 'missing' });
assert.deepEqual(providerView.taskObservation({ id: 3, task_namespace: 'mock-new-core', status: 'succeeded' }, ref), { issue: 'changed' });
assert.deepEqual(providerView.taskObservation({ id: 3, status: 'succeeded' }, ref), { issue: 'query' });
assert.deepEqual(providerView.taskObservation({ id: 4, task_namespace: 'mock-core', status: 'succeeded' }, ref), { issue: 'query' });

const storage = new Map();
globalThis.window = {
  localStorage: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value)
  }
};
const taskSource = await readFile(new URL(
  '../luci-app-spike/htdocs/luci-static/resources/tools/spike_tasks.js',
  import.meta.url
), 'utf8');
const TaskState = new Function('baseclass', taskSource)(BaseClass);
const taskState = new TaskState();
storage.set('spike.luci.provider-refresh-task-ids', JSON.stringify([ 1, 0, 'x', { id: 2, task_namespace: 'a' }, 1 ]));
assert.deepEqual(taskState.providerRefreshTasks(), [
  { id: 2, task_namespace: 'a' },
  { id: 1, task_namespace: '' }
]);
assert.deepEqual(taskState.rememberProviderRefresh({ id: 3, task_namespace: 'b', status: 'running' }).at(-1), {
  id: 3,
  task_namespace: 'b'
});
assert.equal(taskState.persistProviderRefreshTasks(Array.from({ length: 25 }, (_, index) => index + 1)).length, 20);
assert.deepEqual(taskState.forgetProviderRefresh(20).map(ref => ref.id), Array.from({ length: 20 }, (_, index) => index + 6).filter(id => id !== 20));
assert.equal(taskState.providerRefreshTasks().some(ref => ref.id === 20), false);

console.log('provider refresh incremental view checks passed');

// Mount the page with synthetic LuCI services and exercise independent controls.
const pageSource = await readFile(new URL('../luci-app-spike/htdocs/luci-static/resources/view/spike/providers.js', import.meta.url), 'utf8');
if (!String.prototype.format) String.prototype.format = function (...args) {
  let index = 0;
  return this.replace(/%[ds]/g, () => String(args[index++]));
};
const element = (tag, attrs, children) => {
  if (children === undefined && (typeof attrs === 'string' || Array.isArray(attrs))) { children = attrs; attrs = {}; }
  return { tag, attrs: attrs || {}, children: Array.isArray(children) ? children : [children],
    replaceChildren(...items) { this.children = items; }, appendChild(child) { this.children.push(child); } };
};
const inventory = { providers: [
  { id: 'a', refresh_state: 'queued', last_successful_activation_unix_ms: 1 },
  { id: 'b', refresh_state: 'idle', last_refresh_error: 'mock sticky failure' }
] };
const starts = [], forgotten = [];
const core = {
  ...presentation,
  pageHeader: () => element('header', {}), decorate() {}, statusError: (record, field = 'error') => record?.[field], errorText: () => '',
  providers: async () => inventory,
  providerRefreshStart: async id => {
    starts.push(id);
    return { id: starts.length + 10, task_namespace: 'mock-core', status: 'running', provider_results: [] };
  }
};
const Page = new Function('view', 'ui', 'spike', 'taskState', 'providerView', 'E', '_', 'L', pageSource)(
  BaseClass, { createHandlerFn: (self, method, ...args) => () => self[method](...args) }, core,
  { persistProviderRefreshTasks: x => x, rememberProviderRefresh: x => [x], forgetProviderRefresh: id => forgotten.push(id) }, providerView, element, x => x, { bind: (fn, self) => fn.bind(self) }
);
const page = new Page();
page.taskRefs = [];
const timers = [];
const originalTimeout = globalThis.setTimeout;
const originalClear = globalThis.clearTimeout;
globalThis.setTimeout = (fn, delay) => { timers.push({ fn, delay }); return timers.length; };
globalThis.clearTimeout = () => {};
try {
  page.render([inventory, []]);
  assert.equal(page.refreshAllButton.disabled, false, 'Update All stays available beside a queued resource');
  assert.equal(page.refreshAllButton.textContent, 'Update all');
  const descendants = node => !node || typeof node !== 'object' ? [] : [node, ...(node.children || []).flatMap(descendants)];
  const buttons = descendants(page.providerBox).filter(node => node.tag === 'button');
  assert.equal(buttons[0].attrs.disabled, '');
  assert.equal(buttons[1].attrs.disabled, null);
  assert.equal(timers.at(-1).delay, 350);
  await page.handleRefresh('b');
  await page.handleRefresh('');
  assert.deepEqual(starts, ['b', ''], 'A queued row does not block another row or Update All');
  page.inventory = { providers: [{ id: 'a', refresh_state: 'activating' }] };
  page.updateRefreshControls();
  assert.equal(page.refreshAllButton.disabled, true);
  page.inventory = { providers: [{ id: 'a', refresh_state: 'idle' }] };
  page.activeTaskIds.clear();
  page.refreshTimer = null;
  const before = timers.length;
  page.scheduleRefreshPoll();
  assert.equal(timers.length, before, 'Idle inventory and settled own requests stop polling');
  const pendingReads = [];
  core.providers = () => new Promise(resolve => pendingReads.push(resolve));
  const oldRead = page.reloadInventory();
  const newRead = page.reloadInventory();
  pendingReads[1]({ providers: [{ id: 'new', refresh_state: 'idle' }] });
  await newRead;
  pendingReads[0]({ providers: [{ id: 'old', refresh_state: 'queued' }] });
  await oldRead;
  assert.equal(page.inventory.providers[0].id, 'new', 'Late inventory reads cannot roll back current rows');
  core.providers = async () => ({ providers: [{ id: 'new', refresh_state: 'idle' }] });
  let finishTask;
  let queries = 0;
  core.providerRefreshTask = () => { queries++; return new Promise(resolve => { finishTask = resolve; }); };
  page.activeTaskIds.add(99);
  page.tasks = [{ id: 99, task_namespace: 'mock-core', status: 'running' }];
  const firstPoll = page.pollTasks();
  const secondPoll = page.pollTasks();
  assert.equal(firstPoll, secondPoll);
  assert.equal(queries, 1, 'Active polling remains single flight');
  finishTask({ id: 99, task_namespace: 'mock-core', status: 'failed', revision: 7, provider_results: [{ provider_id: 'new', status: 'failed', joined: true, error: 'mock failure' }] });
  await firstPoll;
  assert.equal(page.tasks.find(task => task.id === 99).revision, 7);

  // An initial read failure is visible and observed even with no running inventory.
  const recovering = new Page();
  const saved = [{ id: 42, task_namespace: 'mock-core' }];
  recovering.taskRefs = saved;
  const idle = { providers: [{ id: 'mock-resource', refresh_state: 'idle' }] };
  core.providers = async () => idle;
  recovering.render([idle, [undefined]]);
  assert.equal(recovering.taskBox.hidden, false);
  assert.match(JSON.stringify(recovering.taskBox), /Result unconfirmed/);
  assert.match(JSON.stringify(recovering.taskBox), /Unable to query/);
  assert.deepEqual(recovering.observationIds(), [42]);
  assert.equal(recovering.taskRefs[0].id, 42);
  core.providerRefreshTask = async () => { throw new Error('mock-secret should not be displayed'); };
  await recovering.pollTasks();
  await recovering.pollTasks();
  assert.deepEqual(recovering.observationIds(), [], 'three failures stop automatic task queries');
  assert.equal(recovering.taskRefs[0].id, 42, 'failure never discards the task reference');
  assert.doesNotMatch(JSON.stringify(recovering.taskBox), /mock-secret/);
  const startsBeforeRetry = starts.length;
  const statusQueries = [];
  core.providerRefreshTask = async id => {
    statusQueries.push(id);
    return { id, task_namespace: 'mock-core', status: statusQueries.length === 1 ? 'running' : 'succeeded', provider_results: [] };
  };
  await recovering.retryTask(42);
  assert.equal(recovering.tasks[0].status, 'running');
  assert.deepEqual(recovering.observationIds(), [42], 'recovered running tasks must resume polling');
  await recovering.pollTasks();
  assert.equal(recovering.tasks[0].status, 'succeeded');
  assert.deepEqual(recovering.observationIds(), []);
  assert.deepEqual(statusQueries, [42, 42]);
  assert.equal(recovering.taskIssues.size, 0);
  assert.equal(starts.length, startsBeforeRetry, 'status retry never starts another update');

  for (const [response, message] of [
    [{ ok: false, code: 'provider_refresh_task_not_found' }, /no longer retained/],
    [{ id: 42, task_namespace: 'mock-restarted', status: 'succeeded' }, /runtime changed/],
  ]) {
    core.providerRefreshTask = async () => response;
    await recovering.retryTask(42);
    assert.match(JSON.stringify(recovering.taskBox), message);
    assert.match(JSON.stringify(recovering.taskBox), /Result unconfirmed/);
    assert.deepEqual(recovering.observationIds(), []);
    assert.equal(recovering.taskRefs[0].task_namespace, 'mock-core');
  }
  const forgetting = new Page();
  forgetting.taskRefs = [{ id: 43, task_namespace: 'mock-core' }];
  forgetting.render([idle, [{ ok: false, code: 'provider_refresh_task_not_found' }]]);
  const forget = (function find(node) {
    return !node || typeof node !== 'object' ? null
      : node.tag === 'button' && node.children[0] === 'Forget task' ? node : (node.children || []).map(find).find(Boolean);
  })(forgetting.taskBox);
  forget.attrs.click();
  assert.deepEqual(forgotten, [43], 'an unconfirmed task reference can be forgotten');
  assert.equal(forgetting.taskBox.hidden, true);
  assert.deepEqual(forgetting.taskRefs, []);

  let finishOldLookup;
  core.providerRefreshTask = () => new Promise(resolve => { finishOldLookup = resolve; });
  const oldLookup = recovering.retryTask(42);
  core.providerRefreshStart = async () => ({ id: 42, task_namespace: 'mock-new-core', status: 'running', provider_results: [] });
  await recovering.handleRefresh('mock-resource');
  finishOldLookup({ id: 42, task_namespace: 'mock-core', status: 'succeeded', provider_results: [] });
  await oldLookup;
  assert.equal(recovering.tasks[0].task_namespace, 'mock-new-core');
  assert.equal(recovering.tasks[0].status, 'running', 'a late old-namespace receipt cannot settle a new task with the same ID');
  assert.equal(recovering.taskIssues.size, 0);
} finally {
  globalThis.setTimeout = originalTimeout;
  globalThis.clearTimeout = originalClear;
}
console.log('mounted provider page independence and polling checks passed');

assert.equal(providerView.observeActivations(new Map([['a', { source: 'old', state: 'downloading', activation: 1 }]]), [{ id: 'a', source: 'new', refresh_state: 'idle', last_successful_activation_unix_ms: 2 }], 400).get('a').updatedUntil, 0);

const clientSource = await readFile(new URL('../luci-app-spike/htdocs/luci-static/resources/tools/spike.js', import.meta.url), 'utf8');
const rpcCalls = [];
const Client = new Function('baseclass', 'rpc', 'uci', 'ui', '_', clientSource)(BaseClass, {
  declare: config => (...args) => { rpcCalls.push({ method: config.method, params: config.params, args }); }
}, {}, {}, message => 'localized:' + message);
const client = new Client();
client.providerRefreshStart('a');
client.providerRefreshStart(['a', 'b']);
client.providerRefreshStart();
const callsBeforeEmptySelection = rpcCalls.length;
await assert.rejects(client.providerRefreshStart([]), /localized:Select at least one resource\./);
assert.equal(rpcCalls.length, callsBeforeEmptySelection, 'An explicit empty selection must not issue an all-resources RPC');
assert.deepEqual(rpcCalls, [
  { method: 'provider_refresh_start', params: ['id', 'ids'], args: ['a'] },
  { method: 'provider_refresh_start', params: ['id', 'ids'], args: ['', ['a', 'b']] },
  { method: 'provider_refresh_start', params: ['id', 'ids'], args: [''] }
]);
const rpcSource = await readFile(new URL('../luci-app-spike/root/usr/share/rpcd/ucode/luci.spike', import.meta.url), 'utf8');
const handler = rpcSource.slice(rpcSource.indexOf('provider_refresh_start: {'), rpcSource.indexOf('provider_refresh_task: {'));
const refreshRpc = new Function('req_args', 'length', 'type', 'call_api', 'return ({' + handler + '});')(
  request => request.args,
  value => value.length,
  value => Array.isArray(value) ? 'array' : (value === null || value === undefined ? null : typeof value),
  (method, path, body) => ({ method, path, body })
).provider_refresh_start;
assert.deepEqual(refreshRpc.call({ args: { id: '', ids: ['a', 'b'] } }), {
  method: 'POST', path: '/spike/provider-refreshes', body: { ids: ['a', 'b'] }
});
assert.deepEqual(refreshRpc.call({ args: { id: '' } }).body, {});
assert.deepEqual(refreshRpc.call({ args: { id: '', ids: [] } }), {
  ok: false, http_status: 400, error: 'ids must not be empty'
});
