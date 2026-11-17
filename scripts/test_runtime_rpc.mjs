import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../luci-app-spike/root/usr/share/rpcd/ucode/luci.spike", import.meta.url), "utf8");
const start = source.indexOf("function ctl_connection() {");
const end = source.indexOf("\nfunction submit_apply(", start);
assert(start >= 0 && end > start);
const build = new Function("json", "readfile", "type", "match", "quote", "SOCKET", "SPIKE_CTL", "SPIKE_API", "run", "parse_json_output", "sprintf", "die", "split", "pop", "join", "int",
  source.slice(start, end) + "\nreturn { ctl_json, call_api };");
let context = { version: 1, generation: "startup-one" };
const commands = [];
const api = build(JSON.parse, path => {
  assert.equal(path, "/run/spike/service-context.json");
  return JSON.stringify(context);
}, value => typeof value, (value, pattern) => value.match(pattern), value => `'${value}'`,
"/run/spike/control.sock", "/usr/libexec/spike-ctl", "/usr/libexec/spike-api", command => {
  commands.push(command);
  return { code: 0, stdout: '{"ok":true}' };
}, text => JSON.parse(text), (format, value) => format === "%J" ? JSON.stringify(value) : String(value),
message => { throw new Error(message); });

assert.equal(api.ctl_json("group list").ok, true);
assert.equal(commands.pop(), "/usr/libexec/spike-ctl group list --json --client-config '/run/spike/control.sock.client.json' --client-generation 'startup-one'");
context.generation = "startup-two";
assert.equal(api.ctl_json("status").ok, true);
assert(commands.pop().endsWith("--client-generation 'startup-two'"));
assert.equal(api.call_api("PUT", "/spike/outbound", { mode: "rule" }).ok, true);
assert.equal(commands.pop(), `/usr/libexec/spike-api 'PUT' '/spike/outbound' '{"mode":"rule"}'`);
assert.equal(api.call_api("DELETE", "/spike/throughput-tests/1", null, false, "mock-runtime").ok, true);
assert.equal(commands.pop(), "SPIKE_RUNTIME_NAMESPACE='mock-runtime' /usr/libexec/spike-api 'DELETE' '/spike/throughput-tests/1'");
for (const invalid of ["", "mock'namespace", "mock\nnamespace", "mock/namespace", "x".repeat(129), {}]) {
  assert.equal(api.call_api("DELETE", "/spike/throughput-tests/1", null, false, invalid).ok, false);
  assert.equal(commands.length, 0);
}
for (const invalid of [{}, { version: 2, generation: "startup-one" }, { version: 1, generation: "bad'identifier" }]) {
  context = invalid;
  assert.equal(api.ctl_json("status").ok, false);
  assert.equal(commands.length, 0);
}
console.log("RPC runtime connection binding passed; native rpcd execution remains a separate gate");

let response = '{"schema_version":1,"tasks":[]}\n200';
const statusApi = build(JSON.parse, () => '', value => typeof value,
  (value, pattern) => value.match(pattern), value => `'${value}'`,
  '/run/spike/control.sock', '/usr/libexec/spike-ctl', '/usr/libexec/spike-api',
  command => { commands.push(command); return { code: 0, stdout: response }; },
  text => text ? JSON.parse(text) : { ok: false, error: 'empty response' },
  (format, value) => format === '%J' ? JSON.stringify(value) : String(value),
  message => { throw new Error(message); }, (value, delimiter) => value.split(delimiter),
  values => values.pop(), (delimiter, values) => values.join(delimiter), Number);
assert.equal(statusApi.call_api('GET', '/spike/module-updates', null, true).http_status, 200);
assert.equal(commands.pop(), "SPIKE_API_INCLUDE_STATUS=1 /usr/libexec/spike-api 'GET' '/spike/module-updates'");
response = '\n404';
assert.deepEqual(statusApi.call_api('GET', '/spike/module-updates', null, true), {
  ok: false, error: 'empty response', http_status: 404,
});
response = '{"error":"mock unavailable"}\n503';
assert.equal(statusApi.call_api('GET', '/spike/module-updates', null, true).http_status, 503);
console.log('Optional RPC status metadata distinguishes unsupported tasks from transport and runtime errors');
