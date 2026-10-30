import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const resources = new URL('luci-app-spike/htdocs/luci-static/resources/', root);
const translations = JSON.parse(execFileSync('python3', ['-B', '-c', `
import runpy,json
m=runpy.run_path('scripts/i18n.py')
entries=m['catalog'](m['PO'].read_text())
print(json.dumps({(k[0]+'\\1'+k[1] if isinstance(k,tuple) else k):v for k,v in entries.items()}))
`], { cwd: root, encoding: 'utf8' }));
let language = 'zh';
globalThis._ = (text, context) => language === 'en' ? text
  : !context && ['Source', 'Unmanaged', 'OK', 'No'].includes(text) ? 'mock-conflicting-translation'
    : translations[(context ? context + '\x01' : '') + text] || text;
String.prototype.format ??= function (...args) {
  let index = 0;
  return this.replace(/%[sd]/g, () => String(args[index++]));
};
const helper = new Function('baseclass', 'rpc', readFileSync(new URL('tools/spike.js', resources), 'utf8'))(
  { extend: value => value }, { declare: () => () => Promise.resolve({}) },
);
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
