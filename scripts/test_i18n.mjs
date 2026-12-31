import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resources, root, translate, translations } from './i18n_fixture.mjs';

let language = 'zh';
globalThis._ = (text, context) => language === 'en' ? text
  : !context && ['Source', 'Unmanaged', 'OK', 'No'].includes(text) ? 'mock-conflicting-translation'
    : translate(text, context);
const helperSource = readFileSync(new URL('tools/spike.js', resources), 'utf8');
let rpcReply = {};
const helper = new Function('baseclass', 'rpc', helperSource)(
  { extend: value => value }, { declare: () => async () => JSON.parse(JSON.stringify(rpcReply)) },
);
const templates = [...helperSource.matchAll(/^\s*"([a-z_.]+)": \[(".*?"), \(\) => _\(/gm)];
const codes = templates.map(row => row[1]).sort();
assert.equal(new Set(codes).size, codes.length, 'duplicate error code');
// Core tests check this reference against the Rust catalog. LuCI may add
// context from optional arguments, so only compare stable codes here.
const coreRoot = process.env.SPIKE_CORE_DIR || fileURLToPath(new URL('../spike-core/', root));
const reference = resolve(coreRoot, 'docs/reference/error-codes.md');
if (existsSync(reference) || process.env.SPIKE_CORE_DIR) {
  const catalog = readFileSync(reference, 'utf8');
  const expected = [...catalog.matchAll(/^\| `([a-z0-9_.]+)` \|[^|]*\| `/gm)].map(row => row[1]);
  assert.deepEqual(codes, expected.sort(), 'LuCI translations drifted from the Core error catalog');
} else {
  assert.equal(codes.length, 45);
}
assert.equal(helper.coreError('core.panicked'), '引擎遇到内部错误，已停止运行。');
assert.equal(helper.coreError('core.poisoned'), '引擎因内部错误已停止，请重启应用。');
const placeholders = text => [...text.matchAll(/\{[a-z0-9_]+\}/g)].map(match => match[0]).sort();
for (const [, code, english] of templates) {
  const source = JSON.parse(english);
  const chinese = translations['spike\x01' + source];
  assert.ok(chinese && chinese !== source, code);
  assert.deepEqual(placeholders(chinese), placeholders(source), code);
}
rpcReply = { ok: false, code: 'profile.group_member_unavailable',
  args: { group: 'Mock Group', member: 'mock-node', extra: 'ignored' }, error: 'Mock English chain' };
assert.equal(helper.errorText(await helper.groups()), '策略组 Mock Group 引用了不可用的策略 mock-node');
assert.equal(helper.errorText({ ...rpcReply, args: { group: 'Mock Group' } }), rpcReply.error);
assert.equal(helper.errorText({ ...rpcReply, code: 'mock.unknown' }), rpcReply.error);
assert.equal(helper.errorText({ ok: false, error: '  Mock legacy error  ' }), '  Mock legacy error  ');
assert.equal(helper.errorText({ ok: false, error: 'another Spike transition is active' }),
  translations['spike\x01Another operation is in progress. Wait for it to finish.']);
assert.equal(helper.errorText({ ok: false, error: 'mock read: permission denied' }),
  '权限不足，请检查文件和服务权限。');
assert.equal(helper.errorText({ ...rpcReply, args: {}, error: 'mock timed out' }),
  '操作超时，请检查网络后重试。');
assert.equal(helper.errorText({ ...rpcReply, code: 'mock.unknown', error: 'Profile source changed' }),
  translations['spike\x01The Profile changed. Reload it before retrying.']);
assert.equal(helper.errorText({ ok: false, error: 'invalid profile name' }),
  translations['spike\x01Invalid Profile name']);
assert.equal(helper.messageText('invalid profile name'),
  translations['spike\x01Invalid Profile name']);
language = 'en';
assert.equal(helper.errorText(rpcReply), rpcReply.error);
assert.equal(helper.errorText({ ...rpcReply, error: 'mock timed out' }),
  'The operation timed out. Check the network and retry.');
language = 'zh';
for (const [code, args] of [
  ['profile.proxy_invalid', { proxy: 'mock-node' }],
  ['profile.group_invalid', { group: 'Mock Group' }],
  ['profile.ruleset_load_failed', { count: '2' }],
]) {
  const source = JSON.parse(templates.find(row => row[1] === code)[2]);
  assert.equal(helper.coreError(code, args, 'Mock cause'),
    translations['spike\x01' + source].replace(/\{(\w+)\}/g, (_, key) => args[key]) + ' (Mock cause)');
}
assert.equal(helper.statusError({ udp_error: 'Mock UDP', udp_error_code: 'net.timeout' }, 'udp_error'), '操作超时');
assert.equal(helper.statusError({ error: 'Mock legacy result' }), 'Mock legacy result');
assert.ok(helper.isRejectPolicy('REJECT-DROP'));
assert.ok(helper.isRejectPolicy('REJECT-NOVIDEO'));
for (const name of ['reject', 'Reject-x', 'REJECT-X']) assert.equal(helper.isRejectPolicy(name), false);

function E(tag, attrs, children) {
  if (children === undefined) { children = attrs; attrs = {}; }
  return { tag, attrs, children: Array.isArray(children) ? children : [children],
    appendChild(child) { this.children.push(child); } };
}
const text = node => node == null ? '' : typeof node !== 'object' ? String(node)
  : (node.children || []).map(text).join(' ');
function functions(page, names) {
  const source = readFileSync(new URL(`view/spike/${page}.js`, resources), 'utf8');
  return new Function('spike', 'E', source.slice(0, source.indexOf('return view.extend(')) +
    `\nreturn { ${names} };`)(helper, E);
}

assert.equal(helper.stateLabel('running'), '运行中');
assert.equal(helper.stateLabel('waiting_ready'), '正在等待就绪');
assert.equal(helper.stateLabel('core-prepare'), '下载并预检核心');
assert.equal(helper.stateLabel('checking_updates'), '正在检查更新');
assert.equal(helper.stateLabel('luci-install'), '安装 LuCI');
assert.equal(helper.stateLabel('apply-prepare'), '下载并预检 spike-apply');
assert.equal(helper.stateLabel('apply-install'), '安装 spike-apply');
assert.equal(helper.stateLabel('apply-rollback'), '回退 spike-apply');
assert.equal(helper.stateLabel('downloading_coordinator'), '正在下载 spike-apply');
assert.equal(helper.stateLabel('validating_coordinator'), '正在预检 spike-apply');
assert.equal(helper.stateLabel('installing_coordinator'), '正在安装 spike-apply');
assert.equal(helper.messageText('Coordinator activation failed'), 'spike-apply 激活失败。');
assert.equal(helper.messageText('Coordinator installed successfully'), 'spike-apply 安装成功');
assert.equal(helper.messageText('Coordinator rolled back successfully'), 'spike-apply 已成功回退');
assert.equal(helper.messageText('The prepared update is missing or invalid'), '请重新下载并预检此版本后再安装。');
assert.equal(helper.messageText('LuCI installation failed; previous files restored'), 'LuCI 安装失败，已还原原有文件。');
assert.equal(helper.stateLabel('plain'), '普通 DNS');
assert.equal(helper.stateLabel('info'), translations['spike\x01Info']);
assert.equal(helper.stateLabel('ok'), '成功');
assert.equal(helper.stateLabel('disabled'), '已停用');
assert.equal(helper.fieldLabel('source'), '来源');
assert.equal(_('Unmanaged', 'spike'), '未托管');
assert.equal(helper.stateLabel('__proto__'), translations['spike\x01Unknown']);
assert.equal(helper.fieldLabel('__proto__'), '其他详情');
assert.equal(helper.messageText('timeout mock-secret https://example.test/'), '操作超时，请检查网络后重试。');
assert.equal(helper.messageText('permission denied /mock-path'), '权限不足，请检查文件和服务权限。');
assert.equal(helper.messageText('mock-secret unknown failure'), translations['spike\x01Request failed']);
assert.equal(helper.messageText('unknown', 'mock-localized-fallback'), 'mock-localized-fallback');

const { operationTable } = functions('operations', 'operationTable');
const operations = text(operationTable([{ action: 'reload', phase: 'waiting_ready', result: 'running' }]));
assert.match(operations, /重载/);
assert.match(operations, /正在等待就绪/);
assert(!operations.includes('waiting_ready'));

const { resultPanel } = functions('dns', 'resultPanel');
const result = { ok: true, mode: 'fake-ip', source: 'plain', delay_ms: 5 };
const before = JSON.stringify(result);
const dns = resultPanel(result);
assert.match(text(E('div', dns.children.slice(0, -1))), /普通 DNS/);
assert.match(text(dns), /"source": "plain"/, 'technical records retain the original protocol data');
assert.equal(JSON.stringify(result), before);
const { renderPreflight } = functions('gateway', 'renderPreflight');
assert.match(text(renderPreflight({ ok: false, error: 'permission denied', check: { ok: true } })), /权限不足/);
const { renderDoctor } = functions('diagnostics', 'renderDoctor');
const doctor = renderDoctor({ checks: [{ id: 'mock-check', category: 'filesystem', status: 'fail',
  summary: 'mock-original', remediation: ['mock-original-advice'] }] });
assert.match(text(doctor), /文件系统/);
assert.match(text(doctor), /请查看技术详情/);
assert.match(text(doctor.children.at(-1)), /mock-original-advice/, 'original remediation remains available');

const event = { kind: 'provider.refresh-succeeded', summary: 'Provider refresh completed', data: { text: 'mock-user-script-body' } };
const original = JSON.stringify(event);
assert.equal(helper.eventSummary(event), '外部资源更新已完成');
assert.equal(helper.eventSummary({ kind: 'mock-custom', summary: 'mock-user-script-body' }), 'mock-user-script-body');
assert.equal(JSON.stringify(event), original, 'presentation does not rewrite exported event records');
language = 'en';
assert.equal(helper.stateLabel('waiting_ready'), 'Waiting for readiness');
assert.equal(helper.fieldLabel('source'), 'Source');
assert.equal(helper.eventSummary(event), 'Provider refresh completed');
console.log('i18n: contextual captions, protocol states, safe errors, page summaries and original records verified');
