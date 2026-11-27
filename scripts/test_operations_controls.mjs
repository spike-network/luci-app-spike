import { presentation } from './fixtures/presentation.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../luci-app-spike/htdocs/luci-static/resources/view/spike/operations.js', import.meta.url), 'utf8');
String.prototype.format ??= function (...values) {
  let index = 0;
  return this.replace(/%[sd]/g, () => String(values[index++]));
};
const E = (tag, attrs, children) => ({ tag, attrs, children, appendChild() {} });
const page = new Function('view', 'poll', 'spike', 'E', '_', 'L', source)(
  { extend: (methods) => methods }, { add() {} },
  { ...presentation, pageHeader() {}, signal() {}, decorate() {} }, E, (s) => s,
  { url: (path) => path, bind: (fn, self) => fn.bind(self) },
);
for (const state of [
  { result: 'idle' }, { result: 'running' },
  { result: 'idle', profile_recovery_pending: true },
  { result: 'idle', configuration_recovery_pending: true },
]) {
  const root = page.render([state, { operations: [] }, null, null, { tasks: [] }, []]);
  const nodes = [];
  function walk(node) {
    if (!node || typeof node !== 'object') return;
    nodes.push(node);
    (Array.isArray(node.children) ? node.children : []).forEach(walk);
  }
  walk(root);
  assert.equal(nodes.filter((node) => node.tag === 'button').length, 0);
  assert.ok(nodes.some((node) => node.tag === 'a' && node.attrs.href === 'admin/services/spike/status'));
}
assert.equal(page.runTransition, undefined, 'Operations must defer to the shared lifecycle owner');
{
  const pollers = [];
  let reloads = 0;
  let applyOutcome = () => Promise.reject(new Error('mock-rpc-down'));
  let groupCalls = 0;
  let releaseGroup;
  const pageWithPolls = new Function('view', 'poll', 'spike', 'taskState', 'providerView', 'document', 'location', 'E', '_', 'L', source)(
    { extend: (methods) => methods },
    { add: (fn, interval) => pollers.push({ fn, interval }) },
    {
      ...presentation,
      pageHeader() {}, signal() {}, decorate() {},
      applyStatus: () => applyOutcome(),
      groupTestTasks: () => {
        groupCalls++;
        return new Promise((resolve) => { releaseGroup = () => resolve({ tasks: [] }); });
      },
    },
    { providerRefreshTasks: () => [] },
    { taskProgress: () => ({ completed: 0, total: 0, failed: 0 }), taskSnapshot: (t) => t },
    { getElementById: () => null },
    { reload: () => reloads++ },
    E, (s) => s,
    { url: (path) => path, bind: (fn, self) => fn.bind(self) },
  );
  pageWithPolls.render([{ result: 'running', operation_id: '42' }, { operations: [] }, null, null, { tasks: [] }, []]);
  const applyPoll = pollers.find((entry) => entry.interval === 1);
  assert.ok(applyPoll, 'transitioning page registers 1-second applyStatus poll');
  await applyPoll.fn();
  assert.equal(reloads, 0, 'caught applyStatus rejection must not reload');
  applyOutcome = () => Promise.resolve({ result: 'running' });
  await applyPoll.fn();
  assert.equal(reloads, 0, 'still-running applyStatus must not reload');
  applyOutcome = () => Promise.resolve({ result: 'succeeded' });
  await applyPoll.fn();
  assert.equal(reloads, 1, 'completed applyStatus triggers reload');

  const first = pageWithPolls.refreshBackgroundTasks();
  const second = pageWithPolls.refreshBackgroundTasks();
  assert.equal(first, second, 'concurrent refreshBackgroundTasks calls share one in-flight promise');
  assert.equal(groupCalls, 1);
  releaseGroup();
  await first;
  assert.equal(pageWithPolls.refreshInFlight, null, 'refreshInFlight clears after completion');
  const third = pageWithPolls.refreshBackgroundTasks();
  assert.equal(groupCalls, 2);
  releaseGroup();
  await third;
}
console.log('Operations routes lifecycle controls and recovery to Overview');
