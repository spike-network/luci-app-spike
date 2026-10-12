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
assert.equal(providerView.displayStatus(task, { id: 'pending', status: 'refreshing' }), 'refreshing');
assert.equal(providerView.displayStatus(task, { id: 'ready', status: 'refreshing' }), 'refresh_succeeded');
assert.equal(providerView.displayStatus(task, { id: 'failed', status: 'refreshing' }), 'update_failed');
assert.equal(providerView.refreshError(task, 'failed'), 'source: HTTP 500 Internal Server Error');
assert.equal(providerView.summarizeError(providerView.refreshError(task, 'failed')), 'HTTP 500 Internal Server Error');
assert.equal(
  providerView.summarizeError('policy-path download timed out after 30s: deadline has elapsed'),
  'Download timed out (30s)'
);

const selected = { ...task, provider_id: 'ready' };
assert.equal(providerView.displayStatus(selected, { id: 'pending', status: 'ready' }), 'idle');
assert.equal(providerView.refreshError(selected, 'pending'), '');

const olderFailure = { id: 8, status: 'failed', provider_results: [task.provider_results[2]] };
const newerSkipped = {
  id: 10,
  status: 'failed',
  provider_results: [{ provider_id: 'failed', status: 'skipped' }]
};
assert.equal(providerView.taskForProvider([olderFailure, newerSkipped], 'failed'), olderFailure);

assert.equal(providerView.taskSnapshot(task), task);
assert.equal(providerView.taskSnapshot({ ok: false, error: 'provider refresh task not found' }), null);
assert.equal(providerView.taskSnapshot({ id: 0, status: 'running' }), null);
assert.equal(providerView.taskSnapshot(null), null);
const namespaced = { id: 3, task_namespace: 'after-restart', status: 'running' };
assert.equal(providerView.taskSnapshot(namespaced, 'before-restart'), null);
assert.equal(providerView.taskSnapshot(namespaced, 'after-restart'), namespaced);
assert.equal(providerView.taskSnapshot(namespaced, ''), namespaced);
assert.equal(providerView.taskSnapshot({ id: 3, status: 'running' }, 'before-restart')?.id, 3);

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

console.log('provider refresh incremental view checks passed');
