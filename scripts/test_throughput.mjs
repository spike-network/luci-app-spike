import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = path => readFileSync(new URL('../luci-app-spike/' + path, import.meta.url), 'utf8');
const source = read('root/usr/share/rpcd/ucode/luci.spike');
const requestCode = source.slice(source.indexOf('function observed_api_request('), source.indexOf('\nfunction submit_apply('));
const task = values => ({ id: 1, revision: 1, direction: 'download', policy: 'Mock Policy', status: 'running', cancel_requested: false,
  created_at_unix_ms: 1000, byte_limit: 10000, bytes: 100, bytes_per_second: 50, ...values });
let namespace = 'mock-runtime', tasks = [], hold, release, failing = false, lost = false;
const requests = [], effects = [];
const callApi = (method, path, body, includeStatus, expected) => {
  requests.push({ method, path, body, expected });
  if (expected && expected !== namespace) return { ok: false, http_status: 412, error: 'mock-secret' };
  if (method === 'GET' && path === '/spike/throughput-tests?limit=20') return { ok: true, tasks: structuredClone(tasks), http_status: 200 };
  assert.equal(expected, namespace, 'every task action is bound to the observed runtime');
  if (method === 'POST') { effects.push('start'); tasks = [task(body)]; return lost ? { ok: false, http_status: 500, error: 'mock-secret' } : { ...tasks[0], http_status: 202 }; }
  if (method === 'DELETE') { effects.push('cancel'); tasks[0] = { ...tasks[0], status: 'cancelled' }; return { ...tasks[0], http_status: 200 }; }
  return failing ? { ok: false, http_status: 503, error: 'mock-secret' } : { ...tasks[0], http_status: 200 };
};
const runtime = new Function('call_api', 'runtime_namespace', 'type', 'match', 'int', requestCode + '\nreturn {observed_api_request,throughput_task_id};')(
  callApi, () => namespace, value => typeof value, (value, pattern) => typeof value === 'string' && value.match(pattern), Number);
{
  let after = null, calls = 0;
  const observed = new Function('call_api', 'runtime_namespace', 'type', 'match', 'int', requestCode + '\nreturn observed_api_request;')(
    () => { calls++; return { ok: true, id: 7, http_status: 202 }; }, () => after(),
    value => typeof value, (value, pattern) => typeof value === 'string' && value.match(pattern), Number);
  let reads = 0; after = () => (++reads === 1 ? 'mock-runtime' : null);
  const accepted = observed('POST', '/spike/throughput-tests', {}, 'mock-runtime');
  assert.equal(accepted.http_status, 202, 'a failed follow-up read does not turn an accepted start into a rejection');
  assert.equal(accepted.event_namespace, 'mock-runtime');
  assert.equal(calls, 1, 'observing the runtime sends no request of its own');
  reads = 0; after = () => (++reads === 1 ? 'mock-runtime' : 'mock-next');
  assert.equal(observed('POST', '/spike/throughput-tests', {}, 'mock-runtime').http_status, 412);
}
const handlers = {};
for (const name of ['throughput_tasks', 'throughput_start', 'throughput_task', 'throughput_cancel']) {
  const block = source.match(new RegExp('\\t' + name + ': \\{[\\s\\S]*?\\n\\t\\},'))[0];
  handlers[name] = new Function('req_args', 'observed_api_request', 'throughput_task_id', 'type', 'match', 'length', 'index', 'chr',
    'return ({' + block + '}).' + name + '.call;')(
    request => request.args, runtime.observed_api_request, runtime.throughput_task_id,
    value => typeof value, (value, pattern) => typeof value === 'string' && value.match(pattern), value => value.length,
    (str, needle) => String(str).indexOf(needle), code => String.fromCharCode(code));
}
const bridge = new Function('baseclass', 'rpc', read('htdocs/luci-static/resources/tools/spike.js'))(
  { extend: value => value }, { declare: spec => async (...values) => {
    if (spec.method === 'policies') return { policies: [{ name: 'Mock Policy', type: 'proxy' }, { name: 'REJECT', type: 'reject' }] };
    const result = handlers[spec.method]({ args: Object.fromEntries(spec.params.map((key, index) => [key, values[index]])) });
    const snapshot = structuredClone(result);
    if (spec.method === 'throughput_start' && hold) await hold;
    return snapshot;
  } });
await bridge.throughputTasks(); assert.ok(requests.every(item => item.method === 'GET')); requests.length = 0;
for (const id of ['', '0', '-1', '1/2', 'mock-secret', '9007199254740992', 1]) {
  assert.equal(handlers.throughput_cancel({ args: { id, namespace } }).ok, false);
  assert.equal(requests.length, 0);
}
for (const direction of ['invalid', 'upload\nmock', '']) {
  assert.equal(handlers.throughput_start({ args: { direction, policy: 'Mock Policy', namespace } }).ok, false);
  assert.equal(requests.length, 0);
}
assert.equal(handlers.throughput_start({ args: { direction: 'upload', policy: 'Mock Policy', namespace: "mock'namespace" } }).ok, false);
assert.equal(requests.length, 0);
assert.equal((await bridge.throughputCancel(1, 'mock-old')).http_status, 412); assert.equal(effects.length, 0);

const originalSet = globalThis.setTimeout, originalClear = globalThis.clearTimeout;
const timers = new Map(); let nextTimer = 0;
globalThis.setTimeout = callback => { timers.set(++nextTimer, callback); return nextTimer; };
globalThis.clearTimeout = id => timers.delete(id);
const flush = () => new Promise(resolve => setImmediate(resolve));
const tick = async () => { const [id, callback] = timers.entries().next().value; timers.delete(id); callback(); await flush(); };
const helper = new Function('baseclass', read('htdocs/luci-static/resources/tools/spike_throughput.js'))({ extend: value => value });
const pagehide = [], dialogs = [];
const E = (tag, attrs = {}, children) => {
  if (typeof attrs !== 'object' || Array.isArray(attrs) || attrs.tag) { children = attrs; attrs = {}; }
  return { tag, attrs, isConnected: true, value: attrs.value || '', children: [children].flat().filter(item => item != null), replaceChildren(...items) { this.children = items; } };
};
const page = new Function('view', 'ui', 'spike', 'throughput', 'E', '_', 'window', read('htdocs/luci-static/resources/view/spike/throughput.js'))(
  { extend: value => value }, { showModal: (title, body) => dialogs.push({ title, body }), hideModal() {} },
  { ...bridge, pageHeader() {}, decorate() {} }, helper, E, value => value,
  { addEventListener(type, callback) { if (type === 'pagehide') pagehide.push(callback); } });
const descendants = root => !root || typeof root !== 'object' ? [] : [root, ...root.children.flatMap(descendants)];
try {
  const root = page.render(await page.load()); await flush();
  assert.equal(effects.length, 0); assert.equal(page.startButton.disabled, false);
  assert.deepEqual(page.policy.children.map(item => item.attrs.value), ['DIRECT', 'Mock Policy']);
  page.direction.value = 'upload'; page.policy.value = 'Mock Policy';
  hold = new Promise(resolve => { release = resolve; }); const starting = page.startButton.attrs.click();
  assert.equal(page.startButton.disabled, true); await page.cancelButton.attrs.click();
  assert.ok(JSON.stringify(page.result).includes('Cancellation will be sent when the task starts.'));
  release(); hold = null; await starting;
  assert.equal(page.transfer.task.status, 'cancelled'); assert.equal(page.transfer.tasks[0].status, 'cancelled');
  assert.deepEqual(effects, ['start', 'cancel']);
  const startCall = requests.find(item => item.method === 'POST');
  assert.deepEqual(startCall.body, { direction: 'upload', policy: 'Mock Policy' }); assert.equal(startCall.expected, namespace);
  assert.ok(descendants(page.result).some(item => item.tag === 'progress' && item.attrs['aria-label'] === 'Transferred bytes'));
  const stop = descendants(page.result).find(item => item.tag === 'button' && item.children[0] === 'Stop observing');
  stop.attrs.click(); const dialog = dialogs.pop();
  assert.match(JSON.stringify(dialog), /It may continue in Core/);
  descendants({ children: dialog.body }).find(item => item.tag === 'button' && item.children[0] === 'Cancel').attrs.click();
  assert.ok(page.transfer.task, 'cancelling the confirmation preserves the observation');
  stop.attrs.click(); const confirm = dialogs.pop();
  assert.equal(confirm.title, 'Stop observing');
  const accept = descendants({ children: confirm.body }).find(item => item.tag === 'button' && item.children[0] === 'Stop observing');
  assert.match(accept.attrs.class, /cbi-button-negative/);
  accept.attrs.click();
  assert.equal(page.transfer.task, null); assert.deepEqual(effects, ['start', 'cancel']);

  page.direction.value = 'download'; await page.startButton.attrs.click(); failing = true;
  await tick(); await tick(); await tick(); assert.equal(timers.size, 0);
  assert.match(page.transfer.error, /Check status to resume/); assert.equal(page.transfer.task.status, 'running');
  failing = false; tasks[0] = { ...tasks[0], status: 'completed', bytes: 10000 }; await page.transfer.check();
  assert.equal(page.transfer.tasks[0].bytes, 10000); assert.equal(page.transfer.error, '');
  lost = true; await page.startButton.attrs.click(); lost = false;
  assert.equal(page.transfer.uncertain, true); const starts = effects.filter(item => item === 'start').length;
  await page.startButton.attrs.click(); await page.reloadButton.attrs.click(); assert.equal(effects.filter(item => item === 'start').length, starts);
  assert.doesNotMatch(JSON.stringify(page.result), /mock-secret/);
  page.transfer.observe(page.transfer.tasks[0]); await flush();
  const cancels = effects.filter(item => item === 'cancel').length;
  namespace = 'mock-next'; tasks = [task({ created_at_unix_ms: 9000 })];
  await page.cancelButton.attrs.click(); assert.equal(effects.filter(item => item === 'cancel').length, cancels);
  await page.reloadButton.attrs.click(); assert.equal(page.transfer.task, null); assert.equal(page.transfer.namespace, namespace);
  page.transfer.observe(page.transfer.tasks[0]); await flush(); assert.ok(timers.size > 0);
  root.isConnected = false; await tick(); assert.equal(page.transfer.live, false); assert.equal(timers.size, 0, 'detached views stop polling');
  const acl = JSON.parse(read('root/usr/share/rpcd/acl.d/luci-app-spike.json'))['luci-app-spike'];
  for (const name of ['throughput_task', 'throughput_tasks']) assert.ok(acl.read.ubus['luci.spike'].includes(name));
  for (const name of ['throughput_start', 'throughput_cancel']) {
    assert.ok(acl.write.ubus['luci.spike'].includes(name)); assert.ok(!acl.read.ubus['luci.spike'].includes(name));
  }
  const menu = JSON.parse(read('root/usr/share/luci/menu.d/luci-app-spike.json'));
  assert.equal(menu['admin/services/spike/troubleshooting/throughput'].action.path, 'spike/throughput');
} finally { pagehide.forEach(callback => callback()); globalThis.setTimeout = originalSet; globalThis.clearTimeout = originalClear; }
console.log('Actual throughput page → RPC bridge covers directions, pending cancel, policy/byte progress, bounded status-only retries, confirmations, unknown starts, namespace rejection, detachment and ACLs');
