import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { resources, translate } from './i18n_fixture.mjs';

const read = path => readFileSync(new URL(path + '.js', resources), 'utf8');
const spike = new Function('baseclass', 'rpc', '_', read('tools/spike'))(
  { extend: value => value }, { declare: () => () => assert.fail('Unexpected RPC') }, translate,
);
class Node {
  constructor(tag, children) {
    this.tag = tag;
    this.children = Array.isArray(children) ? children : [children];
  }
  appendChild(child) { this.children.push(child); }
}
const E = (tag, attrs, children) => new Node(tag, children ?? attrs);
const text = node => node instanceof Node ? node.children.map(text).join(' ') : String(node ?? '');
function functions(name, exports) {
  const source = read('view/spike/' + name).split('return view.extend(')[0];
  return new Function('spike', 'E', '_', 'Node', 'document', 'L', source + '\nreturn { ' + exports + ' };')(
    spike, E, translate, Node, { createTextNode: String }, { url: String },
  );
}
const diagnostics = functions('diagnostics', 'renderDns, renderDoctor, renderRoute, renderReload');
const status = functions('status', 'attentionPanel, diffTable');

test('DNS decisions and identity lookups preserve user and policy names', () => {
  const { decisionTrace, connectionDetails, clientLabel } = functions('connections', 'decisionTrace, connectionDetails, clientLabel');
  for (const [mode, expected] of Object.entries({ not_required: '无需解析', resolved: '已解析', deferred: '延后解析', failed: '失败' }))
    assert.equal(decisionTrace({ decision_trace: { rule: 'FINAL', dns: { mode }, rule_policy: 'mock' } }), 'FINAL · DNS ' + expected + ' · mock');
  assert.equal(clientLabel({ client: { lookup: 'local' } }), '本机');
  assert.equal(clientLabel({ client: { lookup: 'not_found' } }), '未找到');
  assert.equal(clientLabel({ client: { device_name: 'local', lookup: 'matched' } }), 'local');
  const fields = connectionDetails({
    process: { lookup: 'matched' },
    decision_trace: { route: { group_steps: [{ group: 'mock', selected: 'policy', stage: 'underlying' }] } },
  });
  assert.equal(fields[0][1], '已匹配');
  assert.equal(fields[1][1], 'mock → policy (底层链路)');
});

test('DNS diagnostic modes, deferred lookup and negative answers retain their meaning', () => {
  const query = { ok: true, mode: 'client', source: 'fake-ip', name: 'example.test', qtype: 'A', addresses: ['192.0.2.1'] };
  for (const [status, label] of Object.entries({
    'hit-deferred': '已复用 Fake IP', 'allocated-deferred': '已分配 Fake IP', bypassed: '已绕过',
    'stale-refreshing': '缓存已过期', 'pool-full-real-fallback': '地址池已满',
  })) {
    const rendered = text(diagnostics.renderDns({ ...query, steps: [{ stage: 'fake-ip', status }] }));
    assert.match(rendered, /客户端/);
    assert.ok(rendered.includes(label));
    assert.doesNotMatch(rendered, /未知/);
  }
  const negative = diagnostics.renderDns({ ...query, ok: false, addresses: [], steps: [{ stage: 'plain', status: 'nxdomain' }] });
  assert.equal(spike.stateLabel('fallback'), '继续常规 DNS 解析');
  assert.match(text(negative), /域名不存在/);
  assert.match(text(negative.children.at(-1)), /nxdomain/);
});

test('DNS operation summaries show delay units and mapping counts without protocol metadata', () => {
  const { resultFacts, resultPanel } = functions('dns', 'resultFacts, resultPanel');
  assert.deepEqual(resultFacts({ delay: 42 }, '', []), [['延迟（毫秒）', '42']]);
  const report = { ok: true, schema_version: 1, revision: 2, http_status: 200, event_namespace: 'mock-runtime',
    cache_entries_removed: 0, fake_ip_entries_removed: 1, real_ip_mappings_removed: 2 };
  const result = resultPanel(report);
  assert.match(text(result.children[1]), /已清除真实 IP 映射 2/);
  assert.doesNotMatch(text(result.children[1]), /其他详情|mock-runtime/);
  assert.match(text(result.children[2]), /mock-runtime/);
});

test('events use kind, leaving the exported record and custom body untouched', () => {
  for (const [kind, expected] of Object.entries({
    'capture.tun-stopped': '虚拟网络接口已停止接收数据包', 'core.panicked': '核心因内部错误已停止运行',
    'tailscale.auth-warning': '请检查 Tailscale 认证密钥', 'tailscale.authorized': 'Tailscale 节点已授权',
    'mock-custom': 'mock text',
  })) assert.equal(spike.eventSummary(Object.freeze({ kind, summary: 'mock text' })), expected);
  assert.equal(spike.stateLabel('capture'), '接管');
});

test('readiness names and failure reasons follow the actual status', () => {
  const checks = [
    { name: 'providers', status: 'degraded', reason: 'provider_resources_missing' },
    { name: 'listeners', status: 'not_ready', reason: 'expected_listeners_inactive' },
    { name: 'runtime', status: 'not_ready', reason: 'runtime_starting' },
  ];
  const panel = text(status.attentionPanel(true, true, { status: 'not_ready', checks }, {}, {}));
  assert.match(panel, /资源 · 降级 · 部分外部资源缺失/);
  assert.match(panel, /监听 · 未就绪 · 部分监听端口未启用/);
  assert.doesNotMatch(panel, /providers|runtime_starting|listeners/);
});

test('route explanations use the same decision labels as policy groups', () => {
  const groups = [
    { name: 'mock', selected: 'first_member', stage: 'policy', basis: 'manual_selection' },
    { name: 'mock-other', selected: 'mock-member', stage: 'underlying', basis: 'first_member' },
  ];
  const route = text(diagnostics.renderRoute({ ok: true, resolution: { groups } }));
  assert.match(route, /first_member 策略 手动选择/);
  assert.match(route, /mock-member 底层链路 首个成员/);
  assert.equal(spike.selectionBasisLabel('manual_selection'), spike.selectionBasisLabel('manual_override'));
  assert.equal(spike.selectionBasisLabel('__proto__'), '');
});

test('configuration diffs and reload previews translate only known fields and values', () => {
  const table = text(status.diffTable([
    { field: 'mixed_port', before: '1000', after: '1001' },
    { field: 'core_release_channel', before: 'stable', after: 'dev' },
    { field: 'api_token', before: 'unset', after: 'configured' },
    { field: 'client_policy', before: '3 entries', after: '3 entries (modified)' },
    { field: 'gateway_interface', before: 'configured', after: 'mock' },
  ]));
  assert.match(table, /混合端口 1000 1001/);
  assert.match(table, /稳定版 开发版/);
  assert.match(table, /未配置 已配置/);
  assert.match(table, /3 条记录（已修改）/);
  assert.match(table, /configured mock/);
  const reload = text(diagnostics.renderReload({ ok: true, classification: 'mixed',
    hot_applied: [{ field: 'snapshot.rules', before: '3 entries', after: '4 entries' }],
    restart_required: [{ field: 'listeners.control_tcp', before: 'disabled', after: '192.0.2.1:1001' }] }));
  assert.match(reload, /规则 3 条记录 4 条记录/);
  assert.match(reload, /控制 API 地址 已停用 192\.0\.2\.1:1001/);
});

test('doctor preserves the warning and numeric evidence without leaking arbitrary diagnostics into the summary', () => {
  const report = diagnostics.renderDoctor({ checks: [
    { id: 'filesystem.profile', status: 'warning', category: 'filesystem', summary: 'Profile files may expose proxy or API credentials' },
    { id: 'profile.validation', status: 'fail', category: 'profile', summary: 'profile validation found 2 error(s) and 3 warning(s)' },
    { id: 'mock', status: 'warning', category: 'filesystem', summary: 'mock-private' },
  ] });
  const summary = text(report.children.at(-2));
  assert.match(summary, /配置文件权限过宽，可能泄露代理或 API 凭据/);
  assert.match(summary, /2 个错误，3 条警告/);
  assert.doesNotMatch(summary, /mock-private/);
  assert.match(text(report.children.at(-1)), /mock-private/);
});

test('gateway preflight reports platform and plan issues, retaining the original report in details', () => {
  const { renderPreflight } = functions('gateway', 'renderPreflight');
  const result = renderPreflight({ ok: false, failed_step: 'doctor',
    capture: { ok: true, schema_version: 1, issues: [], plan: {} },
    doctor: { ok: false, schema_version: 1, platform: 'linux', gateway: true } });
  assert.match(text(result.children[1]), /问题数 0/);
  assert.match(text(result.children[1]), /平台 linux/);
  assert.doesNotMatch(text(result.children[1]), /其他详情/);
  assert.match(text(result.children[2]), /schema_version/);
});
