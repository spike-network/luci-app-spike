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
  return {
    tag, attrs, children: Array.isArray(children) ? children : children == null ? [] : [children],
    appendChild(child) { this.children.push(child); },
    replaceChildren(...nodes) { this.children = nodes; },
  };
}
const source = readFileSync(new URL('../luci-app-spike/htdocs/luci-static/resources/view/spike/connections.js', import.meta.url), 'utf8');
let response;
const view = new Function('view', 'ui', 'poll', 'spike', 'E', '_', source)(
  { extend: value => value },
  { createHandlerFn() { return () => {}; }, addNotification() { assert.fail('Unexpected refresh error'); } },
  {}, { formatBytes: value => `${value || 0} B`, formatCompactBytes: presentation.formatCompactBytes, statusError: (record, field = 'error') => record?.[field], errorText: () => '', connectionsChanges: async () => ({ ok: false, http_status: 404 }), connections: async () => response },
  E, value => value,
);
const row = id => ({ id, host: 'example.test', peer: '192.0.2.1', port: 443 });
view.tablesBox = E('div');
view.filters = { query: '', state: 'all', policy: '', client: '' };
view.connectionData = { live: [row(1), row(2)], recent: [] };
view.renderConnections();
assert.equal(view.detailDisclosures.get('1').open, false);
view.detailDisclosures.get('1').open = true;

// Polling replaces rows, preserves the expanded ID, and updates its contents.
response = { live: [row(2), { ...row(1), download_bytes: 42 }], recent: [] };
const oldDetails = view.detailDisclosures.get('1');
await view.refreshConnections();
assert.notEqual(view.detailDisclosures.get('1'), oldDetails);
assert.equal(view.detailDisclosures.get('1').open, true);
assert.equal(view.detailDisclosures.get('2').open, false);
assert.ok(JSON.stringify(view.detailDisclosures.get('1')).includes('42 B'));

// A completed connection moves to Recent without collapsing.
response = { live: [row(2)], recent: [row(1)] };
await view.refreshConnections();
assert.equal(view.detailDisclosures.get('1').open, true);

// Filtering a row out and back in does not discard its expansion state.
view.filters.state = 'live';
view.renderConnections();
assert.equal(view.detailDisclosures.has('1'), false);
view.filters.state = 'all';
view.renderConnections();
assert.equal(view.detailDisclosures.get('1').open, true);

// A user collapse takes effect immediately, even before a toggle event fires.
view.detailDisclosures.get('1').open = false;
await view.refreshConnections();
assert.equal(view.detailDisclosures.get('1').open, false);

// Expired records release their saved state; a reused ID starts collapsed.
view.detailDisclosures.get('1').open = true;
view.renderConnections();
response = { live: [row(2)], recent: [] };
await view.refreshConnections();
assert.equal(view.expandedConnectionIds.has('1'), false);
assert.equal(view.detailDisclosures.has('1'), false);
response = { live: [row(2)], recent: [row(1)] };
await view.refreshConnections();
assert.equal(view.detailDisclosures.get('1').open, false);
console.log('Connection details preserve expansion across polling, completion and filtering, respect collapse, and prune expired IDs');
