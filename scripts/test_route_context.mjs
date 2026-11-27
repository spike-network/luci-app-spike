import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

String.prototype.format ??= function (...values) {
  let index=0;return this.replace(/%[sd]/g,()=>String(values[index++]));
};

const root = new URL('../luci-app-spike/', import.meta.url);
const rpcSource = readFileSync(new URL('root/usr/share/rpcd/ucode/luci.spike',root),'utf8');
const start = rpcSource.indexOf('\troute_explain: {');
const end = rpcSource.indexOf('\n\tlogs: {',start);
const block = rpcSource.slice(start,end).replace(/for \(let key in \[([\s\S]*?)\]\)/g,'for (const key of [$1])');
const requests = [];
// ucode hands regex literals to POSIX regcomp, which stops at NUL and has no hex escapes.
assert.doesNotMatch(block, /match\([^,]+, \/[^/]*\\x/, 'route_explain regex literals must not use \\x escapes');
const rpc = new Function('req_args','sprintf','int','length','match','index','chr','call_api',`return ({${block}}).route_explain;`)(
  request=>request.args,(_format,value)=>String(value),value=>Number.parseInt(value,10),value=>value.length,
  (value,pattern)=>value.match(pattern),(value,needle)=>value.indexOf(needle),code=>String.fromCharCode(code),(method,path,body)=>{requests.push({method,path,body});return {ok:true,rule_policy:'Mock Group',
    matched_rule:{id:'rule#1',kind:'DOMAIN-SUFFIX',value:'example.test',source:{kind:'module',module:'Mock Feature',line:3,
      sets:[{type:'RULE-SET',source:'https://example.test/mock.list',line:7,entry:'DOMAIN-SUFFIX,example.test'}]}},
    resolution:{policy_chain:['Mock Group','DIRECT']}};});
let bridge;
const apiSource=readFileSync(new URL('htdocs/luci-static/resources/tools/spike.js',root),'utf8');
const api = new Function('baseclass','rpc',apiSource)({extend:value=>value},{declare:spec=>(...values)=>{
  assert.equal(spec.method,'route_explain');
  bridge=Object.fromEntries(spec.params.map((key,index)=>[key,values[index]]));
  return Promise.resolve(rpc.call({args:bridge}));
}});
const values={'diag-host':'example.test','diag-port':'443','diag-proto':'TCP',
  'diag-src':'192.0.2.1','diag-src-port':'5300','diag-in-port':'19001','diag-dest-ip':'2001:db8::2',
  'diag-process':'mock-service','diag-process-path':'/mock-bin/mock-service','diag-process-cgroup':'/mock-group',
  'diag-url':'https://example.test/mock','diag-user-agent':'mock-agent'};
const out={replaceChildren(...children){this.children=children;}};
function E(tag,attrs,children){
  if(children===undefined&&(typeof attrs!=='object'||Array.isArray(attrs))){children=attrs;attrs={};}
  return {tag,attrs,children:Array.isArray(children)?children:children==null?[]:[children],appendChild(child){this.children.push(child);}};
}
const pageSource=readFileSync(new URL('htdocs/luci-static/resources/view/spike/diagnostics.js',root),'utf8');
const page = new Function('view','spike','document','E','_',pageSource)({extend:value=>value},api,
  {getElementById:id=>id==='diag-explain-out'?out:{value:values[id]||''}},E,value=>value);
await page.handleExplain();
assert.deepEqual(requests[0],{method:'POST',path:'/spike/rules/explain',body:{host:'example.test',port:443,protocol:'TCP',
  source_ip:'192.0.2.1',source_port:5300,in_port:19001,destination_ip:'2001:db8::2',process_name:'mock-service',
  process_path:'/mock-bin/mock-service',process_cgroup:'/mock-group',url:'https://example.test/mock',user_agent:'mock-agent'}});
const rendered=JSON.stringify(out);
assert.ok(rendered.includes('"Rule source"]},{"tag":"td","attrs":{"class":"td"},"children":["Module Mock Feature:3"]'),rendered);
assert.ok(rendered.includes('"RULE-SET"]},{"tag":"td","attrs":{"class":"td"},"children":["https://example.test/mock.list:7 → DOMAIN-SUFFIX,example.test"]'),rendered);
await api.routeExplain({host:'example.test',port:443,protocol:'UDP'});
assert.deepEqual(requests[1].body,{host:'example.test',port:443,protocol:'UDP'});
for(const [key,value] of [['source_port','0'],['source_port',0],['in_port','65536'],['port',0],['source_port','mock-secret'],['user_agent','mock-secret\nmock-value'],['process_name','mock-secret\u0000mock-value']]){
  const result=await api.routeExplain({host:'example.test',port:443,[key]:value});
  assert.equal(result.ok,false);assert.doesNotMatch(result.error,/mock-secret/);assert.equal(requests.length,2);
}
values['diag-src-port']='0';await page.handleExplain();
assert.match(JSON.stringify(out),/Invalid route context\. Check the input fields\./);
assert.equal(requests.length,2);
assert.ok(bridge,'the actual view, JS bridge and RPC method all ran');
console.log('Route view → RPC bridge → Core payload retains all context fields, omits blanks and rejects invalid metadata without replay');

const rmStart = rpcSource.indexOf('\trule_match: {');
const rmEnd = rpcSource.indexOf('\n\troute_explain: {', rmStart);
assert.ok(rmStart >= 0 && rmEnd > rmStart);
const rmRequests = [];
const ruleMatchRpc = new Function('req_args', 'sprintf', 'int', 'match', 'uc', 'call_api', `return ({${rpcSource.slice(rmStart, rmEnd)}}).rule_match;`)(
  request => request.args,
  (_format, value) => String(value),
  value => Number.parseInt(value, 10),
  (value, pattern) => value.match(pattern),
  value => String(value).toUpperCase(),
  (method, path, body) => { rmRequests.push({ method, path, body }); return { ok: true }; },
);
assert.equal(ruleMatchRpc.call({ args: { host: 'example.test', port: '443', protocol: 'tcp' } }).ok, true);
assert.deepEqual(rmRequests[0], { method: 'POST', path: '/spike/rules/explain', body: { host: 'example.test', port: 443, protocol: 'TCP' } });
assert.equal(ruleMatchRpc.call({ args: { host: 'example.test', port: '53', protocol: 'udp', in_port: '7893' } }).ok, true);
assert.deepEqual(rmRequests[1], { method: 'POST', path: '/spike/rules/explain', body: { host: 'example.test', port: 53, protocol: 'UDP', in_port: 7893 } });
for (const badPort of ['', '0', 0, '65536', 'abc', '-1']) {
  const result = ruleMatchRpc.call({ args: { host: 'example.test', port: badPort } });
  assert.deepEqual(result, { ok: false, error: 'invalid route port' });
}
for (const badInPort of ['0', 0, '65536', 'abc', '-1']) {
  const result = ruleMatchRpc.call({ args: { host: 'example.test', port: '443', in_port: badInPort } });
  assert.deepEqual(result, { ok: false, error: 'invalid route context port' });
}
assert.equal(rmRequests.length, 2, 'invalid rule_match ports must not reach the control API');
console.log('rule_match port validation passed');
