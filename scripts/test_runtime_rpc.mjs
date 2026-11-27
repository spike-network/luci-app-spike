import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../luci-app-spike/root/usr/share/rpcd/ucode/luci.spike", import.meta.url), "utf8");
const start = source.indexOf("function ctl_connection() {");
const end = source.indexOf("\nfunction submit_apply(", start);
assert(start >= 0 && end > start);
// Legacy transport: the socket module is absent, so call_api forks spike-api.
let fallbackNotices = 0;
const build = new Function("json", "readfile", "type", "match", "quote", "SOCKET", "SPIKE_CTL", "SPIKE_API", "run", "parse_json_output", "sprintf", "die", "split", "pop", "join", "int",
  "RUNTIME_DIR", "control_json_file", "index", "chr",
  "control_socket", "control_request", "control_fallback_notice",
  source.slice(start, end) + "\nreturn { ctl_json, call_api };");
const makeJsonFile = (readfileFn, jsonFn) => (path) => {
  const text = readfileFn(path);
  if (text == null || text === "") return { info: null, value: null };
  try {
    const value = jsonFn(text);
    return { info: { type: "file" }, value: value && typeof value === "object" && !Array.isArray(value) ? value : null };
  } catch {
    return { info: { type: "file" }, value: null };
  }
};
const legacy = (...values) => {
  while (values.length < 16) values.push(undefined);
  const [jsonFn, readfileFn] = values;
  return build(...values, "/run/spike", makeJsonFile(readfileFn, jsonFn),
    (haystack, needle) => haystack.indexOf(needle), (code) => String.fromCharCode(code),
    () => null, () => { throw new Error("socket transport used without module"); },
    () => { fallbackNotices++; });
};
let context = { version: 1, generation: "startup-one" };
const commands = [];
const api = legacy(JSON.parse, path => {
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
for (const invalid of ["", "mock'namespace", "mock\nnamespace", "mock/namespace", "mock\0namespace", "x".repeat(129), {}]) {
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
const statusApi = legacy(JSON.parse, () => '', value => typeof value,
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
assert(fallbackNotices > 0, 'the curl fallback reports itself');

// In-process transport: call_api hands the request to control_request and
// shapes its curl-compatible result exactly as it shapes spike-api output.
const requests = [];
let reply = { code: 0, stdout: '{"ok":true}', status: 200 };
const native = build(JSON.parse, () => '', value => typeof value, (value, pattern) => value.match(pattern),
  value => `'${value}'`, '/run/spike/control.sock', '/usr/libexec/spike-ctl', '/usr/libexec/spike-api',
  () => { throw new Error('native transport must not fork'); },
  text => text ? JSON.parse(text) : { ok: false, error: 'empty response' },
  (format, value) => format === '%J' ? JSON.stringify(value) : String(value),
  message => { throw new Error(message); }, (value, delimiter) => value.split(delimiter),
  values => values.pop(), (delimiter, values) => values.join(delimiter), Number,
  '/run/spike', () => ({ info: null, value: null }),
  (haystack, needle) => haystack.indexOf(needle), (code) => String.fromCharCode(code),
  () => ({}), (...args) => { requests.push(args); return reply; },
  () => { throw new Error('native transport must not report a fallback'); }).call_api;
assert.equal(native('PUT', '/spike/outbound', { mode: 'rule' }).ok, true);
assert.deepEqual(requests.pop(), ['PUT', '/spike/outbound', '{"mode":"rule"}', undefined]);
assert.equal(native('GET', '/spike/module-updates', null, true, 'mock-runtime').http_status, 200);
assert.deepEqual(requests.pop(), ['GET', '/spike/module-updates', null, 'mock-runtime']);
reply = { code: 0, stdout: '', status: 404 };
assert.deepEqual(native('GET', '/spike/module-updates', null, true), { ok: false, error: 'empty response', http_status: 404 });
reply = { code: 7, stdout: '', status: 0 };
assert.deepEqual(native('GET', '/spike/status', null, true), { ok: false, error: 'empty response', http_status: 0, exit_code: 7 });
assert.deepEqual(native('GET', '/spike/status'), { ok: false, error: 'empty response', exit_code: 7 });
reply = { code: 18, stdout: '{"ok":true}', status: 200 };
assert.deepEqual(native('GET', '/spike/status', null, true), { ok: false, error: 'command exited 18', exit_code: 18, http_status: 200 });
assert.deepEqual(native('GET', '/spike/status'), { ok: false, error: 'command exited 18', exit_code: 18 });
requests.length = 0;
assert.equal(native('GET', '/etc/passwd').ok, false);
assert.equal(native('PATCH', '/spike/status').ok, false);
assert.equal(requests.length, 0);

const parseStart = source.indexOf('function parse_json_output(');
const parseEnd = source.indexOf('\nfunction run_check_command(', parseStart);
assert(parseStart >= 0 && parseEnd > parseStart);
const parseJsonOutput = new Function('trim', 'nonempty', 'json', 'type', 'substr',
  source.slice(parseStart, parseEnd) + '\nreturn parse_json_output;')(
  value => value.trim(),
  (value, fallback) => (value == null || value === '' ? fallback : value),
  JSON.parse,
  value => (value === null ? null : Array.isArray(value) ? 'array' : typeof value),
  (text, startIdx, len) => text.substr(startIdx, len),
);
for (const nonObject of ['null', '123', 'true', '"mock"', '[1,2]']) {
  assert.deepEqual(parseJsonOutput(nonObject, 0), {
    ok: false, error: 'invalid JSON from spike', raw: nonObject,
  });
}

const clearStart = source.indexOf('\tclear_log: {');
const clearEnd = source.indexOf('\n};', clearStart);
assert(clearStart >= 0 && clearEnd > clearStart);
const makeClearLog = (lstatFn, writefileFn) => new Function('LOG_FILE', 'lstat', 'writefile',
  'return ({' + source.slice(clearStart, clearEnd) + '}).clear_log.call;')(
  '/var/log/spike/spike.log', lstatFn, writefileFn);
assert.deepEqual(makeClearLog(() => ({ type: 'symlink' }), () => 0)(), { ok: false, error: 'failed to clear log' });
assert.deepEqual(makeClearLog(() => ({ type: 'file' }), () => null)(), { ok: false, error: 'failed to clear log' });
assert.deepEqual(makeClearLog(() => ({ type: 'file' }), () => 0)(), { ok: true });
assert.deepEqual(makeClearLog(() => null, () => 0)(), { ok: true });

console.log('In-process Control API transport keeps the spike-api result mapping');
