import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('../luci-app-spike/htdocs/luci-static/resources/view/spike/log.js', import.meta.url), 'utf8');
const journalSource = fs.readFileSync(new URL('../luci-app-spike/htdocs/luci-static/resources/tools/spike_journal.js', import.meta.url), 'utf8');
const journal = new Function('baseclass', journalSource)({ extend: (definition) => definition });
const notifications = [];
let modalContent = null;
let modalHidden = false;
const ui = {
  showModal: (_title, content) => {
    modalContent = content;
  },
  hideModal: () => {
    modalHidden = true;
  },
  addNotification: (_title, content, type) => {
    notifications.push({ content, type });
  },
  createHandlerFn: (self, fn) => () => fn.call(self),
};
let clearResult = { ok: true };
const spike = {
  clearLog: async () => clearResult,
  errorText: (value, fallback) => value?.error || fallback,
};
const E = (tag, attrs, children) => {
  if (children === undefined && (typeof attrs !== 'object' || Array.isArray(attrs))) {
    children = attrs;
    attrs = {};
  }
  return { tag, attrs: attrs || {}, children };
};
const view = new Function('view', 'ui', 'spike', 'journal', 'E', '_', source)(
  { extend: (definition) => definition },
  ui,
  spike,
  journal,
  E,
  (text) => text,
);
view.handleFilter = () => {};
view.journal = journal.create();
view.journal.accept([{ sequence: 1000, level: 'info' }], 'boot-a');
view.apiLogNamespace = 'boot-a';
view.apiLogSequence = 1000;
view.fileLog = '';
view.fileWarning = {};
view.apiWarning = {};
view.fileLogRaw = '';
view.handleClearView();
let response = { ok: true, event_namespace: 'boot-a', sequence: 1000, entries: [{ sequence: 1000, level: 'info' }] };
view.load = async () => [{ ok: true, content: '' }, response];
await view.handleRefresh();
assert.equal(view.apiLog.length, 0);
response = { ok: true, event_namespace: 'boot-b', sequence: 1, entries: [{ sequence: 1, level: 'info' }] };
await view.handleRefresh();
assert.deepEqual(view.apiLog, [{ sequence: 1, level: 'info' }]);
assert.equal(view.apiLogSequence, 1);
view.handleClearView();
await view.handleRefresh();
assert.equal(view.apiLog.length, 0);
response = { ok: true, event_namespace: 'boot-c', sequence: 1, entries: [{ sequence: 1, level: 'info' }] };
await view.handleRefresh();
assert.equal(view.apiLog.length, 1);

let refreshed = 0;
view.handleRefresh = async () => {
  refreshed++;
};
clearResult = { ok: false, error: 'failed to clear log' };
view.handleClearServiceLog();
const confirmButton = modalContent[2].children[2];
await confirmButton.attrs.click();
assert.equal(modalHidden, true);
assert.equal(refreshed, 0, 'failed clearLog must not refresh as if it succeeded');
assert.equal(notifications.length, 1);
assert.equal(notifications[0].type, 'danger');
assert.equal(notifications[0].content.children, 'failed to clear log');
console.log('LAS cleared logs resume across lower and equal sequence process restarts');
