import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = path => readFileSync(new URL('../luci-app-spike/' + path, import.meta.url), 'utf8');
const source = read('root/usr/share/rpcd/ucode/luci.spike');
let namespace = 'mock-runtime', hold, release, fail = false, failCatalog = false;
const requests = [], names = Array.from({ length: 17 }, (_, index) => 'Mock ' + index);
const url = 'https://example.test/mock?all=1&raw=1';
const callApi = (method, path, body, includeStatus, expected) => {
  requests.push({ method, path, body, expected });
  if (expected && expected !== namespace) return { ok: false, http_status: 412 };
  if (path === '/spike/events?limit=1') return { event_namespace: namespace };
  if (path === '/spike/policies') return failCatalog ? { ok: false } : { policies: names.map(name => ({ name, type: 'proxy' })) };
  assert.equal(path, '/spike/policies/test'); assert.equal(method, 'POST'); assert.equal(expected, namespace);
  return fail ? { ok: false, error: 'mock-secret', http_status: 400 } : { ok: false, results: [
    { policy: 'Mock 0', ok: true, latency_ms: 0 }, { policy: 'Mock 1', ok: false, error: 'mock-secret' }
  ], http_status: 200 };
};
const observed = new Function('call_api', source.slice(source.indexOf('function observed_api_request('), source.indexOf('\nfunction throughput_task_id(')) + '\nreturn observed_api_request;')(callApi);
const handlers = {};
for (const name of ['policy_probe_context', 'policy_probe']) {
  const block = source.match(new RegExp('\\t' + name + ': \\{[\\s\\S]*?\\n\\t\\},'))[0].replace('for (let name in args.policy_names)', 'for (const name of args.policy_names)');
  handlers[name] = new Function('req_args', 'observed_api_request', 'type', 'length', 'match', 'return ({' + block + '}).' + name + '.call;')(
    request => request.args, observed, value => Array.isArray(value) ? 'array' : typeof value, value => value.length,
    (value, pattern) => typeof value === 'string' && value.match(pattern));
}
const bridge = new Function('baseclass', 'rpc', read('htdocs/luci-static/resources/tools/spike.js'))({ extend: value => value }, {
  declare: spec => async (...values) => {
    const result = structuredClone(handlers[spec.method]({ args: Object.fromEntries(spec.params.map((key, index) => [key, values[index]])) }));
    if (spec.method === 'policy_probe' && hold) await hold;
    return result;
  }
});
for (const invalid of [[], names, [''], [1]]) {
  requests.length = 0; assert.equal(handlers.policy_probe({ args: { policy_names: invalid, url, namespace } }).ok, false); assert.equal(requests.length, 0);
}
for (const invalid of ['/mock', 'ftp://example.test/mock', 'https://example.test/mock\nmock']) {
  requests.length = 0; assert.equal(handlers.policy_probe({ args: { policy_names: ['Mock 0'], url: invalid, namespace } }).ok, false); assert.equal(requests.length, 0);
}
await bridge.policyProbe(names.slice(0, 16), url, namespace);
assert.deepEqual(requests.find(item => item.method === 'POST').body, { policy_names: names.slice(0, 16), url });
requests.length = 0; assert.equal((await bridge.policyProbe(['Mock 0'], url, 'mock-old')).http_status, 412);
assert.ok(requests.every(item => item.method === 'GET'));
const E = (tag, attrs = {}, children) => {
  if (typeof attrs !== 'object' || Array.isArray(attrs) || attrs.tag) { children = attrs; attrs = {}; }
  return { tag, attrs, value: attrs.value || '', textContent: '', selectedOptions: [], isConnected: true,
    children: [children].flat().filter(value => value != null), replaceChildren(...values) { this.children = values; } };
};
const page = new Function('view', 'spike', 'E', '_', read('htdocs/luci-static/resources/view/spike/policy_probe.js'))(
  { extend: value => value }, { ...bridge, pageHeader() {}, decorate() {} }, E, value => value);
const nodes = root => !root || typeof root !== 'object' ? [] : [root, ...root.children.flatMap(nodes)];
requests.length = 0; page.render(await page.load()); assert.ok(requests.every(item => item.method === 'GET'));
page.url.value = url; page.policies.selectedOptions = names.map(value => ({ value }));
await page.start.attrs.click(); assert.match(page.error.textContent, /1 and 16/); assert.ok(requests.every(item => item.method === 'GET'));
page.policies.selectedOptions = ['Mock 0', 'Mock 1', 'Mock 2'].map(value => ({ value }));
await page.start.attrs.click();
const text = () => nodes(page.results).flatMap(item => item.children.filter(child => typeof child === 'string')).join(' ');
assert.match(text(), /0 ms/); assert.match(text(), /Failed/); assert.match(text(), /No result/); assert.doesNotMatch(text(), /mock-secret/);
fail = true; await page.start.attrs.click(); assert.match(page.error.textContent, /Check the URL/); assert.doesNotMatch(page.error.textContent, /mock-secret/); fail = false;
hold = new Promise(resolve => { release = resolve; }); const pending = page.start.attrs.click();
const before = requests.filter(item => item.method === 'POST').length;
assert.equal(page.start.disabled, true); await page.start.attrs.click(); assert.equal(requests.filter(item => item.method === 'POST').length, before);
namespace = 'mock-next'; page.render(await page.load()); release(); hold = null; await pending;
assert.equal(page.results.children.length, 0, 'a new view generation rejects the old receipt');
page.url.value = '/mock'; page.policies.selectedOptions = [{ value: 'Mock 0' }]; await page.start.attrs.click(); assert.match(page.error.textContent, /HTTP or HTTPS/);
page.url.value = url; failCatalog = true; await page.reload.attrs.click(); assert.equal(page.start.disabled, true); failCatalog = false;
await page.reload.attrs.click(); assert.equal(page.start.disabled, false);
page.policies.selectedOptions = [{ value: 'Mock 0' }]; hold = new Promise(resolve => { release = resolve; }); const closing = page.start.attrs.click();
page.root.isConnected = false; release(); hold = null; await closing; assert.doesNotMatch(text(), /0 ms/);
const acl = JSON.parse(read('root/usr/share/rpcd/acl.d/luci-app-spike.json'))['luci-app-spike'];
assert.ok(acl.read.ubus['luci.spike'].includes('policy_probe_context')); assert.ok(!acl.read.ubus['luci.spike'].includes('policy_probe'));
assert.ok(acl.write.ubus['luci.spike'].includes('policy_probe'));
console.log('Actual custom-URL probe page → bridge → RPC preserves URL queries, caps 16 policies, scopes runtime actions, handles zero/partial/missing results safely and drops duplicate/stale/closed operations');
