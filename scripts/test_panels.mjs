import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const root = '../luci-app-spike/';
const read = path => readFileSync(new URL(root + path, import.meta.url), 'utf8');
const rpcSource = read('root/usr/share/rpcd/ucode/luci.spike');
const helper = rpcSource.slice(rpcSource.indexOf('function panel_request('), rpcSource.indexOf('\nfunction sleep_sec('));
let namespace = 'mock-a', revision = 1, failList = false, failRefresh = false, changing = false;
let hold, release;
const panel = (name, script = null) => ({ name, title: 'Mock ' + name, content: '<script>mock-code</script>',
  script_name: script, icon: '__proto__', icon_color: '#abc', style: 'good', last_updated_at_unix: 1 });
let data = [panel('static'), panel('mock / name', 'mock-script'), panel('second', 'mock-second')];
const requests = [];
const callApi = (method, path, body, includeStatus, expected) => {
  requests.push({ method, path, body });
  if (expected && expected !== namespace) return { ok: false };
  if (path === '/spike/events?limit=1') return { event_namespace: namespace };
  if (method === 'GET') return failList ? { ok: false, error: 'mock-secret' } : { ok: true, revision, panels: data };
  const name = decodeURIComponent(path.slice('/spike/panels/'.length, -'/refresh'.length));
  if (changing) namespace = 'mock-changed';
  return { ok: !failRefresh, revision, panel: { ...panel(name, 'mock-script'), content: failRefresh ? 'mock-secret' : 'Mock updated', error: failRefresh ? 'mock-secret' : null } };
};
const guarded = new Function('call_api', helper + '\nreturn panel_request;')(callApi);
const handler = name => {
  const block = rpcSource.match(new RegExp('\\t' + name + ': \\{[\\s\\S]*?\\n\\t\\},'))[0];
  return new Function('req_args', 'panel_request', 'length', 'match', 'type', 'return ({' + block + '}).' + name + '.call;')(
    request => request.args, guarded, value => value.length, (value, pattern) => value.match(pattern), value => typeof value);
};
const handlers = { panels: handler('panels'), panel_refresh: handler('panel_refresh') };
const bridge = new Function('baseclass', 'rpc', read('htdocs/luci-static/resources/tools/spike.js'))(
  { extend: value => value }, { declare: spec => async (...values) => {
    const result = handlers[spec.method]({ args: Object.fromEntries(spec.params.map((key, index) => [key, values[index]])) });
    if (spec.method === 'panel_refresh' && hold) await hold;
    return structuredClone(result);
  } });
await bridge.panels();
assert.deepEqual(requests.splice(0).map(item => [item.method, item.path]), [
  ['GET', '/spike/events?limit=1'], ['GET', '/spike/panels'], ['GET', '/spike/events?limit=1']
]);
await bridge.panelRefresh('mock / name', namespace);
assert.deepEqual(requests[1], { method: 'POST', path: '/spike/panels/mock%20%2F%20name/refresh', body: { trigger: 'button' } });
requests.length = 0;
await bridge.panelRefresh('..', namespace);
assert.equal(requests[1].path, '/spike/panels/%2E%2E/refresh');
for (const name of ['', '..', '.', 'mock/name', 'mock?name', 'mock%GG', 3, 'x'.repeat(1537)]) {
  requests.length = 0; assert.equal(handlers.panel_refresh({ args: { name, namespace } }).ok, false); assert.equal(requests.length, 0);
}
requests.length = 0;
assert.equal((await bridge.panelRefresh('mock / name', 'mock-old')).code, 'runtime_changed');
assert.ok(requests.every(request => request.method === 'GET'));
changing = true;
assert.equal((await bridge.panelRefresh('mock / name', namespace)).code, 'runtime_changed'); changing = false;

const E = (tag, attrs = {}, children) => {
  if (typeof attrs !== 'object' || Array.isArray(attrs) || attrs.tag) { children = attrs; attrs = {}; }
  return { tag, attrs, children: [children].flat().filter(value => value != null),
    replaceChildren(...values) { this.children = values; } };
};
const page = new Function('view', 'spike', 'E', '_', read('htdocs/luci-static/resources/view/spike/panels.js'))(
  { extend: value => value }, { ...bridge, pageHeader() {}, decorate() {} }, E, value => value);
const nodes = root => !root || typeof root !== 'object' ? [] : [root, ...root.children.flatMap(nodes)];
const button = name => nodes(page.cards).find(node => node.attrs['aria-label'] === 'Refresh panel ' + name);
page.render(await page.load());
assert.equal(nodes(page.cards).filter(node => node.tag === 'button').length, 2);
assert.ok(nodes(page.cards).some(node => node.tag === 'pre' && node.children[0] === '<script>mock-code</script>'));
assert.ok(nodes(page.cards).some(node => node.tag === 'span' && node.children[0] === 'ⓘ' && node.attrs.style === 'color:#abc'));
requests.length = 0; hold = new Promise(resolve => { release = resolve; });
const pending = button('mock / name').attrs.click();
assert.equal(button('mock / name').attrs.disabled, true); assert.equal(button('second').attrs.disabled, false);
assert.equal(page.reloadButton.disabled, true);
await button('mock / name').attrs.click(); await page.loadPanels();
assert.equal(requests.filter(item => item.method === 'POST').length, 1);
release(); hold = null; await pending;
assert.equal(page.snapshot.panels[1].content, 'Mock updated');
failRefresh = true; await button('mock / name').attrs.click(); failRefresh = false;
assert.equal(page.snapshot.panels[1].content, 'Mock updated'); assert.equal(page.errors.has('mock / name'), true);
assert.doesNotMatch(JSON.stringify(page.cards), /mock-secret/);
failList = true; await page.loadPanels(); assert.equal(page.error, true); assert.equal(page.snapshot.panels.length, 3); failList = false;
revision++; data = [panel('new profile')]; await button('mock / name').attrs.click();
assert.equal(page.snapshot.panels[0].name, 'new profile');
data = [panel('mock / name', 'mock-script')]; await page.loadPanels();
namespace = 'mock-next'; data = [panel('new runtime')]; await button('mock / name').attrs.click();
assert.equal(page.snapshot.panels[0].name, 'new runtime');
data = [panel('mock / name', 'mock-script'), panel('second', 'mock-second')]; await page.loadPanels();
hold = new Promise(resolve => { release = resolve; }); const stale = page.refreshPanel('mock / name');
namespace = 'mock-latest'; data = [panel('current')];
// A concurrent panel's changed-runtime receipt retires every old in-flight result.
hold = null; await page.refreshPanel('second'); release(); await stale;
assert.equal(page.snapshot.panels[0].name, 'current'); assert.equal(page.pending.size, 0);
{
  const realSet = globalThis.setTimeout, realClear = globalThis.clearTimeout, timers = new Map(); let next = 0;
  globalThis.setTimeout = callback => { timers.set(++next, callback); return next; };
  globalThis.clearTimeout = id => timers.delete(id);
  const fire = async () => {
    const [id, callback] = timers.entries().next().value; timers.delete(id); callback();
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  };
  const running = { ...panel('mock / name', 'mock-script'), content: 'Mock running', refreshing: true };
  try {
    data = [running]; await page.loadPanels(); assert.equal(timers.size, 1, 'a background refresh schedules a re-read');
    data = [{ ...running, content: 'Mock settled', refreshing: false }]; await fire();
    assert.equal(page.snapshot.panels[0].content, 'Mock settled'); assert.equal(timers.size, 0, 'a settled list stops re-reading');
    data = [running]; await page.loadPanels(); page.polls = 30; page.poll();
    assert.equal(timers.size, 0, 're-reads are bounded');
    await page.loadPanels(); assert.equal(timers.size, 1, 'a manual reload restarts the budget');
    page.root.isConnected = false; requests.length = 0; await fire();
    assert.equal(requests.length, 0, 'a detached page stops re-reading'); page.root.isConnected = true;
  } finally { globalThis.setTimeout = realSet; globalThis.clearTimeout = realClear; }
}
data = []; await page.loadPanels(); assert.ok(nodes(page.cards).some(node => node.children[0] === 'No panels configured'));
const acl = JSON.parse(read('root/usr/share/rpcd/acl.d/luci-app-spike.json'))['luci-app-spike'];
assert.ok(acl.read.ubus['luci.spike'].includes('panels'));
assert.ok(!acl.read.ubus['luci.spike'].includes('panel_refresh'));
assert.ok(acl.write.ubus['luci.spike'].includes('panel_refresh'));
const menu = JSON.parse(read('root/usr/share/luci/menu.d/luci-app-spike.json'));
assert.equal(menu['admin/services/spike/troubleshooting/panels'].action.path, 'spike/panels');
console.log('Actual Panel page → RPC bridge covers safe content, static/script guards, encoded paths, namespace checks, retained failures, stale receipts and read/write ACL classification');
