import { presentation } from './fixtures/presentation.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../luci-app-spike/htdocs/luci-static/resources/view/spike/events.js', import.meta.url), 'utf8');
const E = (tag, attrs = {}, children) => {
  if (typeof attrs !== 'object' || Array.isArray(attrs) || attrs.tag) { children = attrs; attrs = {}; }
  return { tag, attrs, children };
};
const row = new Function('spike', 'E', '_', 'L', source.slice(0, source.indexOf('return view.extend')) + '\nreturn eventRow;')(
  presentation, E, value => `translated:${value}`, { url: (...parts) => '/cgi-bin/luci/' + parts.join('/') });
const descendants = node => !node || typeof node !== 'object' ? [] : [node, ...[node.children].flat().flatMap(descendants)];
const destinations = {
  overview: 'status', groups: 'groups', providers: 'resources/providers', config: 'resources/profile',
  connections: 'traffic/connections', diagnostics: 'troubleshooting/diagnostics',
  events: 'troubleshooting/events', logs: 'troubleshooting/log'
};
for (const [target, path] of Object.entries(destinations)) {
  const cells = descendants(row({ action: { target, label: 'mock-action' } }));
  const link = cells.find(node => node.tag === 'a');
  assert.equal(link.attrs.href, '/cgi-bin/luci/admin/services/spike/' + path);
  assert.match(link.children, /^translated:Open /);
}
for (const target of ['unknown', 'https://example.test/', 'javascript:mock', '__proto__', undefined]) {
  const cells = descendants(row({ action: { target, label: 'mock-readable-action', description: 'mock-note' } }));
  assert.equal(cells.some(node => node.tag === 'a'), false);
  assert.ok(cells.some(node => node.children === 'mock-readable-action'));
  assert.ok(cells.some(node => node.children === 'mock-note'));
}
assert.ok(descendants(row({})).some(node => node.children === 'translated:No action required'));
console.log('Actual event actions use eight fixed local destinations, localized labels and readable non-link fallbacks');
