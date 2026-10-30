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
console.log('Operations routes lifecycle controls and recovery to Overview');
