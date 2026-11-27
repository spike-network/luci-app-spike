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
  return { tag, attrs, children: Array.isArray(children) ? children : children == null ? [] : [children],
    appendChild(child) { this.children.push(child); } };
}
const source = readFileSync(new URL('../luci-app-spike/htdocs/luci-static/resources/view/spike/connections.js', import.meta.url), 'utf8');
const load = translate => new Function('view', 'ui', 'poll', 'spike', 'E', '_',
  source.replace('return view.extend({', 'return view.extend({ __test: { connectionDetails, renderTable },'))(
  {extend: value => value}, {}, {}, {statusError: record => record?.error, formatBytes: value => `${value || 0} B`, formatCompactBytes: presentation.formatCompactBytes, stateLabel: presentation.stateLabel}, E, translate).__test;
const row = {id:1,host:'example.test',peer:'192.0.2.1:4000',port:443,policy:'Mock Policy',kind:'tcp',ok:true,
  started_unix_ms:1700000000000,duration_ms:600,process:{pid:0,name:'mock-service',path:'/mock-bin/mock-service',lookup:'matched'},
  decision_trace:{rule:'AND#1',matched_sub_rules:['DOMAIN-SUFFIX,example.test','PROCESS-NAME,mock-service'],dns:{mode:'resolved',addresses:['192.0.2.2']},route:{policy_chain:['Mock Outer','Mock Inner','Mock Leaf'],
    underlying_chain:['Mock Underlying'],group_steps:[{group:'Mock Outer',selected:'Mock Inner',stage:'selected',manual:true},{group:'Mock Inner',selected:'Mock Leaf',stage:'fallback'}]}},
  timeline:[{elapsed_us:0,phase:'rule_dns',duration_us:0,category:'route',message:'mock routed'},
    {elapsed_us:1234,phase:'establish',duration_us:1234,category:'connect',message:'mock connected'}]};
const view = load(value => value);
const fields = view.connectionDetails(row);
const field = label => fields.find(([key]) => key === label)?.[1];
assert.equal(field('PID'),'0');
assert.equal(field('Path'),'/mock-bin/mock-service');
assert.equal(field('Matched sub-rules'),'DOMAIN-SUFFIX,example.test\nPROCESS-NAME,mock-service');
assert.match(field('Group decisions'),/Mock Outer → Mock Inner.*Pinned\nMock Inner → Mock Leaf/);
assert.match(field('Phase timings'),/DNS\): 0.0 ms\nEstablishing outbound connection: 1.2 ms/);
assert.match(field('Event timeline'),/\(\+1234 µs\) \[connect\] mock connected/);
assert.match(view.connectionDetails(row,true).find(([key]) => key === 'Phase timings')[1],/Active: 598.8 ms/);
const rendered = JSON.stringify(view.renderTable('Recent',[row],false));
for (const expected of ['mock-service','/mock-bin/mock-service','1.2 ms','mock connected','Mock Underlying']) assert.ok(rendered.includes(expected),expected);
const methods = rows => rows.map(value => JSON.stringify(view.renderTable('Recent',[{...row,...value}],false)));
const tunnel = {kind:'connect',http:{method:'CONNECT',url:'example.test:443'}};
const [https, tcp, pending, post, ssh] = methods([{...tunnel,protocol:'HTTPS'},{...tunnel,protocol:'TCP'},tunnel,
  {kind:'http',protocol:'HTTP',http:{method:'POST',url:'http://example.test/'}},{...tunnel,protocol:'TCP',application:'SSH'}]);
assert.ok(https.includes('192.0.2.1:4000 · HTTPS'), 'a tunnel shows its detected protocol');
assert.ok(tcp.includes('192.0.2.1:4000 · TCP'));
assert.ok(pending.includes('192.0.2.1:4000 · CONNECT'), 'an undetected tunnel stays CONNECT');
assert.ok(post.includes('192.0.2.1:4000 · POST'), 'requests keep their method');
assert.ok(ssh.includes('192.0.2.1:4000 · SSH'), 'a recognized application wins over the protocol');
const legacy = view.connectionDetails({});
assert.deepEqual(legacy,[['Phase timings','Phase timings unavailable'],['Event timeline','Event timeline unavailable']]);
const localized = load(value => ({'Rule evaluation (including DNS)':'规则评估（含 DNS）',Pinned:'已固定'})[value] || value);
const translated = localized.connectionDetails(row);
assert.match(translated.find(([key]) => key === 'Phase timings')[1],/规则评估（含 DNS）/);
assert.equal(translated.find(([key]) => key === 'Process')[1],'mock-service');
const fakeIpRendered = JSON.stringify(view.renderTable('Recent', [{ ...row, decision_trace: { ...row.decision_trace, dns: { mode: 'fake-ip', addresses: ['198.51.100.1'] } } }], false));
assert.ok(fakeIpRendered.includes('DNS Fake IP'), 'DNS mode is localized via stateLabel');
console.log('Actual connection detail rendering preserves ordered choices, identity, phase/event precision, legacy absence and user content');
