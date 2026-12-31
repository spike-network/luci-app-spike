// Contract between the LuCI side and spike-core's control schema
// (crates/spike-control-types/control-types.schema.json).
//
// Requests: the real rpcd handlers from luci.spike run here with the
// transport stubbed, and every captured body is validated against the
// schema type the core decodes it as. Keys the schema does not declare fail
// too, since the core would ignore a renamed field.
// Responses: the fields the views and tools read must still exist with a
// compatible JSON type, and status values the UI branches on must match the
// schema enums.
//
// The schema comes from SPIKE_CORE_DIR or a sibling spike-core checkout.
// Without one the test is skipped unless SPIKE_REQUIRE_CONTROL_SCHEMA=1.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const coreDir = process.env.SPIKE_CORE_DIR || join(root, "..", "spike-core");
const schemaPath = join(coreDir, "crates", "spike-control-types", "control-types.schema.json");
if (!existsSync(schemaPath)) {
  if (process.env.SPIKE_REQUIRE_CONTROL_SCHEMA === "1") throw new Error(`control schema not found: ${schemaPath}`);
  console.log(`skip control schema contract (no schema at ${schemaPath}; set SPIKE_CORE_DIR)`);
  process.exit(0);
}
const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
const defs = schema.$defs;
assert.equal(typeof defs, "object", "control schema has no $defs");

const failures = [];
const fail = (message) => failures.push(message);

function definition(name) {
  if (!defs[name]) throw new Error(`schema type ${name} no longer exists`);
  return defs[name];
}

function deref(node) {
  let current = node;
  for (let depth = 0; current && typeof current === "object" && current.$ref; depth++) {
    assert(depth < 32, "schema $ref cycle");
    const match = /^#\/\$defs\/(.+)$/.exec(current.$ref);
    assert(match, `unsupported $ref ${current.$ref}`);
    current = definition(match[1]);
  }
  return current;
}

// Every concrete alternative a schema node may take, with $ref and
// anyOf/oneOf expanded. allOf members are kept together as one alternative.
function alternatives(node) {
  const resolved = deref(node);
  if (resolved === true || resolved === false) return [resolved];
  const nested = resolved.anyOf || resolved.oneOf;
  if (nested) {
    const { anyOf, oneOf, ...rest } = resolved;
    return nested.flatMap((option) => alternatives(option).map((alt) => (alt === true ? rest : alt === false ? false : merge(rest, alt))));
  }
  if (resolved.allOf) {
    const { allOf, ...rest } = resolved;
    return allOf.reduce((acc, part) => acc.flatMap((left) => alternatives(part).map((right) => merge(left, right))), [rest]);
  }
  return [resolved];
}

function merge(left, right) {
  if (left === false || right === false) return false;
  if (right === true) return left;
  const out = { ...left, ...right };
  if (left.properties || right.properties) out.properties = { ...left.properties, ...right.properties };
  if (left.required || right.required) out.required = [...(left.required || []), ...(right.required || [])];
  if (left.type && right.type) {
    const a = [left.type].flat();
    const b = [right.type].flat();
    out.type = a.filter((type) => b.includes(type) || (type === "number" && b.includes("integer")));
  }
  return out;
}

function jsonType(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function typeAllows(declared, actual) {
  if (declared === undefined) return true;
  const types = [declared].flat();
  return types.includes(actual) || (actual === "integer" && types.includes("number"));
}

// Validation errors for value against node; [] when valid. Object nodes are
// treated as closed so an undeclared request key is reported.
function validate(value, node, path, closed) {
  const errors = [];
  for (const alt of alternatives(node)) {
    const found = validateOne(value, alt, path, closed);
    if (found.length === 0) return [];
    errors.push(found);
  }
  return errors.sort((a, b) => a.length - b.length)[0] || [`${path}: no schema alternative`];
}

function validateOne(value, node, path, closed) {
  if (node === true) return [];
  if (node === false) return [`${path}: not allowed by schema`];
  const actual = jsonType(value);
  if (!typeAllows(node.type, actual)) return [`${path}: ${actual} is not ${[node.type].flat().join("|")}`];
  if (node.enum && !node.enum.includes(value)) return [`${path}: ${JSON.stringify(value)} is not one of ${JSON.stringify(node.enum)}`];
  if ("const" in node && node.const !== value) return [`${path}: ${JSON.stringify(value)} is not ${JSON.stringify(node.const)}`];
  if (typeof value === "number") {
    if (node.minimum !== undefined && value < node.minimum) return [`${path}: ${value} < ${node.minimum}`];
    if (node.maximum !== undefined && value > node.maximum) return [`${path}: ${value} > ${node.maximum}`];
  }
  const errors = [];
  if (actual === "object") {
    for (const key of node.required || [])
      if (!(key in value)) errors.push(`${path}.${key}: required by schema but not sent`);
    for (const [key, child] of Object.entries(value)) {
      if (node.properties && key in node.properties)
        errors.push(...validate(child, node.properties[key], `${path}.${key}`, closed));
      else if (node.additionalProperties && node.additionalProperties !== true && typeof node.additionalProperties === "object")
        errors.push(...validate(child, node.additionalProperties, `${path}.${key}`, closed));
      else if (closed || node.additionalProperties === false)
        errors.push(`${path}.${key}: not a field of the schema type`);
    }
  }
  if (actual === "array" && node.items !== undefined)
    value.forEach((item, index) => errors.push(...validate(item, node.items, `${path}[${index}]`, closed)));
  return errors;
}

// JSON types a dotted response path may have. "[]" steps into array items
// and "{}" into map values, e.g. "groups[].member_info[].last_test_ms".
function fieldTypes(typeName, fieldPath) {
  let nodes = [definition(typeName)];
  const steps = fieldPath.match(/[^.[\]{}]+|\[\]|\{\}/g);
  for (const step of steps) {
    const next = [];
    for (const alt of nodes.flatMap(alternatives)) {
      if (!alt || alt === true) continue;
      if (step === "[]") {
        if (alt.items !== undefined) next.push(alt.items);
      } else if (step === "{}") {
        if (alt.additionalProperties && typeof alt.additionalProperties === "object") next.push(alt.additionalProperties);
      } else if (alt.properties && step in alt.properties) {
        next.push(alt.properties[step]);
      }
    }
    if (next.length === 0) return null;
    nodes = next;
  }
  const types = new Set();
  for (const alt of nodes.flatMap(alternatives)) {
    if (alt === true || !alt.type) ["string", "integer", "number", "boolean", "object", "array", "null"].forEach((type) => types.add(type));
    else [alt.type].flat().forEach((type) => types.add(type));
    if (alt && alt.type === undefined && alt.enum) alt.enum.forEach((value) => types.add(jsonType(value)));
  }
  return types;
}

function isRequired(typeName, fieldPath) {
  const parts = fieldPath.split(".");
  const leaf = parts.pop();
  const owners = parts.length ? [] : alternatives(definition(typeName));
  if (parts.length) {
    let nodes = [definition(typeName)];
    for (const step of parts.join(".").match(/[^.[\]{}]+|\[\]|\{\}/g)) {
      const next = [];
      for (const alt of nodes.flatMap(alternatives)) {
        if (step === "[]" && alt.items !== undefined) next.push(alt.items);
        else if (alt.properties && step in alt.properties) next.push(alt.properties[step]);
      }
      nodes = next;
    }
    owners.push(...nodes.flatMap(alternatives));
  }
  const name = leaf.replace(/\[\]$/, "");
  return owners.length > 0 && owners.every((alt) => (alt.required || []).includes(name));
}

// ---------------------------------------------------------------------------
// Requests: run the real handlers.

const pluginPath = join(root, "luci-app-spike", "root", "usr", "share", "rpcd", "ucode", "luci.spike");
const plugin = readFileSync(pluginPath, "utf8");
const start = plugin.indexOf("const methods = {");
const end = plugin.indexOf("\nreturn { 'luci.spike': methods };", start);
assert(start >= 0 && end > start, "methods table not found in luci.spike");
// ucode iterates array values with `for (x in array)`; every such loop in
// the methods table walks an array, which is `for...of` in JS.
const methodSource = plugin.slice(start, end).replace(/for \(let (\w+) in /g, "for (let $1 of ");

const sent = [];
const transport = (method, path, body) => {
  sent.push({ method, path, body: body === undefined ? null : body });
  return { ok: true };
};
const ucode = {
  req_args: (request) => (request && request.args) || {},
  call_api: transport,
  observed_api_request: transport,
  panel_request: transport,
  ctl_json: (args) => ({ ok: true, ctl: args }),
  sprintf: (format, value) => {
    assert.equal(format, "%s", `unexpected sprintf format ${format}`);
    return value === null || value === undefined ? "" : String(value);
  },
  match: (value, pattern) => (typeof value === "string" ? value.match(pattern) : null),
  type: (value) => (value === null || value === undefined ? null : Array.isArray(value) ? "array" : typeof value === "number" ? (Number.isInteger(value) ? "int" : "double") : typeof value === "boolean" ? "bool" : typeof value),
  int: (value) => {
    const parsed = parseInt(value, 10);
    return Number.isNaN(parsed) ? 0 : parsed;
  },
  uc: (value) => String(value).toUpperCase(),
  index: (value, needle) => String(value).indexOf(needle),
  chr: (code) => String.fromCharCode(code),
  length: (value) => (value === null || value === undefined ? null : typeof value === "object" && !Array.isArray(value) ? Object.keys(value).length : value.length),
  push: (list, ...items) => list.push(...items),
  min: Math.min,
  max: Math.max,
  quote: (value) => `'${value}'`,
  throughput_task_id: (id) => typeof id === "string" && /^[1-9][0-9]{0,15}$/.test(id),
  redact_provider_source: (value) => value,
};
const scope = new Proxy(ucode, {
  has: (_, name) => typeof name === "string" && name !== "methods",
  get: (target, name) => {
    if (name === Symbol.unscopables) return undefined;
    if (name in target) return target[name];
    throw new Error(`contract test has no shim for ucode identifier ${String(name)}`);
  },
});
const methods = new Function("scope", `with (scope) { ${methodSource}\nreturn methods; }`)(scope);

function call(name, args) {
  assert(methods[name], `rpc method ${name} no longer exists`);
  sent.length = 0;
  const result = methods[name].call({ args });
  return { result, requests: sent.splice(0) };
}

// rpc method, arguments the UI sends, expected path, schema request type.
const requestCases = [
  ["outbound_set", { mode: "rule" }, "/spike/outbound", "ControlOutboundRequest"],
  ["outbound_set", { mode: "direct" }, "/spike/outbound", "ControlOutboundRequest"],
  ["outbound_set", { mode: "global", policy: "PROXY" }, "/spike/outbound", "ControlOutboundRequest"],
  ["policy_avoid", { action: "add", policy: "PROXY" }, "/spike/policies/avoided", "ControlPolicyAvoidanceRequest"],
  ["policy_avoid", { action: "remove", policy: "PROXY" }, "/spike/policies/avoided", "ControlPolicyAvoidanceRequest"],
  ["provider_refresh", {}, "/spike/providers/refresh", "ControlProviderRefreshRequest"],
  ["provider_refresh", { id: "provider-one" }, "/spike/providers/refresh", "ControlProviderRefreshRequest"],
  ["provider_refresh_start", {}, "/spike/provider-refreshes", "ControlProviderRefreshRequest"],
  ["provider_refresh_start", { id: "provider-one" }, "/spike/provider-refreshes", "ControlProviderRefreshRequest"],
  ["provider_refresh_start", { ids: ["provider-one", "provider-two"] }, "/spike/provider-refreshes", "ControlProviderRefreshRequest"],
  ["module_update_start", { id: "mock-task-1", task_namespace: "mock-runtime", changes: { "example-module": true } }, "/spike/module-updates", "ControlModuleUpdateRequest"],
  ["throughput_start", { direction: "download", policy: "DIRECT", namespace: "mock-runtime" }, "/spike/throughput-tests", "ControlThroughputTestRequest"],
  ["throughput_start", { direction: "upload", policy: "PROXY", namespace: "mock-runtime" }, "/spike/throughput-tests", "ControlThroughputTestRequest"],
  ["rule_match", { host: "example.test", port: "443", protocol: "tcp" }, "/spike/rules/explain", "ControlRouteExplainRequest"],
  ["rule_match", { host: "example.test", port: "53", protocol: "UDP", source_ip: "192.0.2.10", in_port: "7893", destination_ip: "198.51.100.20" }, "/spike/rules/explain", "ControlRouteExplainRequest"],
  ["route_explain", { host: "example.test", port: "443", protocol: "TCP" }, "/spike/rules/explain", "ControlRouteExplainRequest"],
  ["route_explain", {
    host: "example.test", port: "8443", protocol: "UDP", source_ip: "2001:db8::10", source_port: "50000",
    in_port: "7893", destination_ip: "203.0.113.5", process_name: "mock-process", process_path: "/usr/bin/mock-process",
    process_cgroup: "/mock.slice", url: "https://example.test/path", user_agent: "mock-agent/1",
  }, "/spike/rules/explain", "ControlRouteExplainRequest"],
];

for (const [name, args, path, typeName] of requestCases) {
  let outcome;
  try {
    outcome = call(name, args);
  } catch (error) {
    fail(`${name}: handler failed under the contract shims: ${error.message}`);
    continue;
  }
  if (outcome.requests.length !== 1) {
    fail(`${name} ${JSON.stringify(args)}: expected one control request, got ${outcome.requests.length} (${JSON.stringify(outcome.result)})`);
    continue;
  }
  const [request] = outcome.requests;
  if (request.path !== path) fail(`${name}: sent ${request.path}, expected ${path}`);
  for (const error of validate(request.body, definition(typeName), typeName, true))
    fail(`${name} request no longer matches ${typeName}: ${error} (body ${JSON.stringify(request.body)})`);
}

// Values the handlers accept must be the values the schema enumerates, and
// nothing else may reach the core.
function enumValues(typeName) {
  const values = alternatives(definition(typeName)).flatMap((alt) => alt.enum || ("const" in alt ? [alt.const] : []));
  assert(values.length > 0, `${typeName} is no longer an enum`);
  return values;
}
const accepted = (name, field, extra, values) => values.filter((value) => {
  const outcome = call(name, { ...extra, [field]: value });
  return outcome.requests.length === 1 || (outcome.result && outcome.result.ctl);
});
const probe = ["", "bogus", "RULE", "Download"];

const directions = enumValues("ControlThroughputDirection");
const directionArgs = { policy: "DIRECT", namespace: "mock-runtime" };
assert.deepEqual(accepted("throughput_start", "direction", directionArgs, [...directions, ...probe]).sort(), [...directions].sort(),
  "throughput_start accepts a different direction set than ControlThroughputDirection");

const modes = enumValues("OutboundMode");
assert.deepEqual(accepted("outbound_set", "mode", {}, [...modes, ...probe]).sort(), [...modes].sort(),
  "outbound_set accepts a different mode set than OutboundMode");

// policy_avoid deliberately exposes only add and remove; both must exist.
const avoidance = enumValues("ControlPolicyAvoidanceAction");
for (const action of accepted("policy_avoid", "action", { policy: "PROXY" }, [...avoidance, ...probe]))
  assert(avoidance.includes(action), `policy_avoid accepts ${action}, which ControlPolicyAvoidanceAction lacks`);
assert(avoidance.includes("add") && avoidance.includes("remove"), "ControlPolicyAvoidanceAction lost add or remove");

// Direct-API request contracts for endpoints whose request payloads are
// untyped JSON values in spike-core (no request $def) or path-only verbs.
const directRequestCases = [
  ["outbound_set", { mode: "global", policy: "PROXY" }, { method: "PUT", path: "/spike/outbound", body: { mode: "global", policy: "PROXY" } }],
  ["group_select", { group: "PROXY", member: "DIRECT" }, { method: "POST", path: "/spike/select", body: { group: "PROXY", member: "DIRECT", retest_active: false } }],
  ["group_auto", { group: "PROXY" }, { method: "DELETE", path: "/spike/select", body: { group: "PROXY", retest_active: false } }],
  ["connection_kill", { id: "42", namespace: "mock-runtime" }, { method: "DELETE", path: "/spike/connections/42", body: null }],
  ["group_test", { group: "PROXY" }, { method: "POST", path: "/spike/group-tests", body: { group: "PROXY" } }],
  ["group_test", { group: "PROXY", member: "DIRECT", namespace: "mock-runtime" }, { method: "POST", path: "/spike/group-tests", body: { group: "PROXY", member: "DIRECT" } }],
  ["policy_probe", { policy_names: ["DIRECT", "PROXY"], url: "https://example.test/mock", namespace: "mock-runtime" }, { method: "POST", path: "/spike/policies/test", body: { policy_names: ["DIRECT", "PROXY"], url: "https://example.test/mock" } }],
  ["dns_query", { name: "example.test", qtype: "A", client: false }, { method: "POST", path: "/spike/dns/query", body: { name: "example.test", qtype: "A", client: false } }],
  ["dns_query", { name: "example.test", qtype: "AAAA", client: true }, { method: "POST", path: "/spike/dns/query", body: { name: "example.test", qtype: "AAAA", client: true } }],
  ["dns_flush", {}, { method: "POST", path: "/spike/dns/flush", body: null }],
  ["outbound", {}, { method: "GET", path: "/spike/outbound", body: null }],
  ["module_toggle", { name: "url", enabled: false }, { method: "POST", path: "/spike/modules", body: { name: "url", enabled: false } }],
  ["module_toggle", { name: "uninstall", enabled: true }, { method: "POST", path: "/spike/modules", body: { name: "uninstall", enabled: true } }],
];
for (const [name, args, expected] of directRequestCases) {
  const outcome = call(name, args);
  assert.deepEqual(outcome.requests, [expected], `${name} sent unexpected control request`);
}
const emptyIds = call("provider_refresh_start", { ids: [] });
assert.equal(emptyIds.requests.length, 0);
assert.equal(emptyIds.result.ok, false);
assert.equal(emptyIds.result.http_status, 400);
for (const method of ["throughput_task", "throughput_cancel", "connection_kill", "group_test_cancel"]) {
  for (const ns of ["", "mock/ns", "mock\0ns"]) {
    const rejected = call(method, { id: "1", namespace: ns });
    assert.equal(rejected.requests.length, 0, `${method} must reject invalid namespace`);
    assert.equal(rejected.result.http_status, 400);
  }
}

assert.deepEqual(failures, [], `request contract:\n  ${failures.join("\n  ")}`);
console.log(`control schema request contract passed (${requestCases.length} bodies, ${directRequestCases.length} direct routes, 3 enums)`);

// ---------------------------------------------------------------------------
// Responses: fields the LuCI code reads.

const resources = join(root, "luci-app-spike", "htdocs", "luci-static", "resources");
const sources = new Map();
const readSource = (file) => {
  if (!sources.has(file)) sources.set(file, readFileSync(join(resources, file), "utf8"));
  return sources.get(file);
};

// [file, schema type, { field path: JSON type the code relies on }]. A
// trailing "!" marks fields the code reads without a fallback, which the
// schema must keep required.
const responseCases = [
  ["view/spike/core.js", "ControlApiInfo", {
    "api_version!": "integer", "minimum_supported_api_version!": "integer", "features!": "object", "features{}": "integer",
  }],
  ["view/spike/status.js", "ControlStatusPayload", {
    revision: "integer", uptime_seconds: "integer", geoip_loaded: "boolean", rules: "integer", groups: "integer", leaves: "integer",
    "listeners[].kind": "string", "listeners[].address": "string",
    "outbound.mode": "string", "outbound.global_policy": "string",
  }],
  ["view/spike/status.js", "ControlReadiness", {
    "ok!": "boolean", "status!": "string", "checks!": "array",
    "checks[].name": "string", "checks[].status": "string", "checks[].reason": "string",
  }],
  ["view/spike/status.js", "ControlOutbound", {
    "ok!": "boolean", "mode!": "string", global_policy: "string",
  }],
  ["view/spike/status.js", "ControlPolicies", {
    "policies!": "array", "policies[].name": "string",
  }],
  ["view/spike/policy_probe.js", "ControlPolicies", {
    "policies!": "array", "policies[].name": "string",
  }],
  ["view/spike/status.js", "ControlMetrics", {
    "connections.live": "integer", "connections.started_total": "integer", "connections.finished_total": "integer",
    "traffic.download_bytes_per_second": "integer", "traffic.upload_bytes_per_second": "integer",
    "traffic.download_bytes_total": "integer", "traffic.upload_bytes_total": "integer",
    "dns.cache_entries": "integer", "dns.fake_ip_entries": "integer",
    "session_pools[].name": "string", "session_pools[].sessions": "integer", "session_pools[].reuses_total": "integer",
  }],
  ["view/spike/connections.js", "ControlConnections", {
    "live[].id": "integer", "live[].host": "string", "live[].download_bytes": "integer", "live[].upload_bytes": "integer",
    "live[].duration_ms": "integer", "live[].client.mac_address": "string", "live[].client.device_name": "string",
    "live[].decision_trace.rule": "string", "live[].decision_trace.route.policy_chain": "array",
    "recent": "array", "recent_cursor": "string", "recent_ids": "array",
  }],
  ["view/spike/connections.js", "ControlConnectionsChanges", {
    "cursor!": "string", "reset!": "boolean", "live!": "array", "removed_live_ids": "array", "recent!": "array",
    "recent_ids!": "array", "live_stats[].id": "integer", "live_stats[].upload_bytes": "integer",
    "live_stats[].download_bytes": "integer", "live_stats[].duration_ms": "integer",
  }],
  ["view/spike/connections.js", "ControlConnectionKill", {
    "ok!": "boolean", "id!": "integer",
  }],
  ["view/spike/status.js", "ControlRefreshSummary", {
    "runtime_revision!": "integer", "event_namespace": "string", "event_sequence!": "integer",
    "connections!": "object", "connections.live": "integer",
    "connections.upload_bytes_per_second": "integer", "connections.download_bytes_per_second": "integer",
  }],
  ["view/spike/clients.js", "ControlDevices", {
    "devices!": "array", "devices[].mac_address": "string", "devices[].name": "string", "devices[].source": "string",
  }],
  ["view/spike/groups.js", "ControlGroups", {
    "groups!": "array", "groups[].name": "string", "groups[].kind": "string", "groups[].selected": "string",
    "groups[].members": "array", "groups[].hidden": "boolean", "groups[].override_member": "string",
    "groups[].member_info[].name": "string", "groups[].member_info[].avoided": "boolean",
    "groups[].member_info[].last_test_ms": "integer", "groups[].member_info[].last_test_ok": "boolean",
  }],
  ["view/spike/groups.js", "ControlGroupTestTask", {
    "id!": "integer", "status!": "string", "group!": "string", "completed": "integer", "total": "integer",
    "results[].member": "string", "results[].ok": "boolean", "results[].latency_ms": "integer",
  }],
  ["view/spike/groups.js", "ControlGroupTestTasks", {
    "tasks!": "array", "active_tasks!": "array", task_namespace: "string",
  }],
  ["view/spike/groups.js", "ControlGroupSelection", {
    "ok!": "boolean", "group!": "string", "member!": "string", "revision!": "integer",
  }],
  ["tools/spike_group_batch.js", "ControlGroupTestTask", {
    "id!": "integer", "status!": "string", "task_namespace": "string", "update_sequence": "integer",
  }],
  ["view/spike/log.js", "ControlLogs", {
    "entries!": "array", "entries[].sequence": "integer", "entries[].level": "string", "entries[].message": "string",
    "entries[].target": "string", "entries[].occurred_at_unix_ms": "integer", "entries[].fields": "object",
  }],
  ["view/spike/events.js", "ControlEvents", {
    "events!": "array", "events[].kind": "string", "events[].severity": "string", "events[].summary": "string",
    "events[].category": "string", "events[].occurred_at_unix_ms": "integer",
  }],
  ["view/spike/diagnostics.js", "ControlRouteExplanation", {
    "matched_rule.kind": "string", "matched_rule.value": "string", "rule_policy": "string",
    "resolution.policy_chain": "array", "resolution.groups[].name": "string", "resolution.groups[].selected": "string",
  }],
  ["view/spike/diagnostics.js", "ControlDnsQuery", {
    "ok!": "boolean", "name!": "string", "qtype!": "string", "mode!": "string", "source!": "string",
    "cached!": "boolean", "addresses!": "array",
    "steps[].stage": "string", "steps[].status": "string", "steps[].latency_ms": "integer",
  }],
  ["tools/spike_dns.js", "ControlDnsFlush", {
    "ok!": "boolean",
  }],
  ["tools/spike.js", "ControlDnsFlush", {
    "cache_entries_removed!": "integer", "fake_ip_entries_removed!": "integer", "revision!": "integer",
  }],
  ["view/spike/diagnostics.js", "ControlReloadPreview", {
    "classification!": "string",
    "hot_applied[].field": "string", "hot_applied[].before": "string", "hot_applied[].after": "string",
    "restart_required[].field": "string", "restart_required[].before": "string", "restart_required[].after": "string",
    "errors[].code": "string", "errors[].message": "string", "errors[].args": "object",
  }],
  ["tools/spike_throughput.js", "ControlThroughputTestTasks", {
    "tasks!": "array",
  }],
  ["tools/spike_throughput.js", "ControlThroughputTestTask", {
    "id!": "integer", "status!": "string", "direction": "string", "policy": "string", "bytes": "integer", "cancel_requested": "boolean",
  }],
  ["view/spike/throughput.js", "ControlThroughputTestTask", {
    "bytes_per_second": "number", "byte_limit": "integer", "created_at_unix_ms": "integer", "error": "string",
  }],
  ["tools/spike_provider_refresh.js", "ControlProviderRefreshTask", {
    "id!": "integer", "status!": "string", "task_namespace": "string",
    "provider_results[].provider_id": "string", "provider_results[].status": "string", "provider_results[].error": "string",
  }],
  ["tools/spike_provider_refresh.js", "ControlProviders", {
    "providers[].id": "string", "providers[].refresh_state": "string", "providers[].last_refresh_error": "string",
  }],
  ["view/spike/providers.js", "ControlProviders", {
    "providers!": "array", "providers[].id": "string", "providers[].type": "string", "providers[].status": "string",
    "providers[].last_updated_unix": "integer", "providers[].source": "string",
  }],
  ["tools/spike_module_updates.js", "ControlModuleUpdateTasks", {
    "tasks!": "array", "tasks[].id": "string", "tasks[].status": "string", "tasks[].task_namespace": "string", "tasks[].error": "string",
  }],
];

let fieldCount = 0;
for (const [file, typeName, fields] of responseCases) {
  const text = readSource(file);
  for (const [spec, expected] of Object.entries(fields)) {
    fieldCount++;
    const required = spec.endsWith("!");
    const path = required ? spec.slice(0, -1) : spec;
    const leaf = path.match(/[^.[\]{}]+/g).pop();
    // Keep the table honest: the code must still read this field.
    if (!new RegExp(`[.?]${leaf}\\b|['"]${leaf}['"]|\\b${leaf}:`).test(text))
      fail(`${file} no longer reads ${leaf}; update the ${typeName} contract table`);
    let types;
    try {
      types = fieldTypes(typeName, path);
    } catch (error) {
      fail(`${typeName}.${path} (read by ${file}): ${error.message}`);
      continue;
    }
    if (!types) {
      fail(`${typeName}.${path} was removed or renamed in the control schema; ${file} still reads it`);
      continue;
    }
    if (![...types].some((type) => type === expected || (expected === "number" && type === "integer")))
      fail(`${typeName}.${path} is now ${[...types].join("|")}, ${file} expects ${expected}`);
    if (required && !isRequired(typeName, path))
      fail(`${typeName}.${path} is no longer required, ${file} reads it without a fallback`);
  }
}

// Status sets the UI enumerates must match the schema enums exactly.
function literalList(file, anchor) {
  const text = readSource(file);
  const at = text.indexOf(anchor);
  if (at < 0) throw new Error(`${file}: status list anchor ${JSON.stringify(anchor)} not found`);
  const list = /\[([^\]]*)\]/.exec(text.slice(at))[1];
  return [...list.matchAll(/['"]([^'"]+)['"]/g)].map((match) => match[1]);
}
const statusCases = [
  ["tools/spike_throughput.js", "const valid = ", "ControlThroughputTestStatus", "all"],
  ["tools/spike_throughput.js", "const finished = ", "ControlThroughputTestStatus", "subset"],
  ["tools/spike_group_batch.js", "const terminal = ", "ControlGroupTestTaskStatus", "subset"],
  ["view/spike/groups.js", "function terminal(status)", "ControlGroupTestTaskStatus", "subset"],
  ["tools/spike_provider_refresh.js", "!['running', 'succeeded', 'failed'].includes(task.status)", "ControlProviderRefreshTaskStatus", "all"],
  ["tools/spike_provider_refresh.js", "!['pending', 'running'].includes(item.status)", "ControlProviderRefreshItemStatus", "subset"],
  ["tools/spike_provider_refresh.js", "['idle', 'queued', 'downloading', 'activating'].includes(provider?.refresh_state)", "ControlProviderRefreshState", "all"],
  ["tools/spike_module_updates.js", '!["running", "succeeded", "failed"].includes(task.status)', "ControlModuleUpdateStatus", "all"],
];
for (const [file, anchor, typeName, mode] of statusCases) {
  let values;
  try {
    values = literalList(file, anchor);
  } catch (error) {
    fail(error.message);
    continue;
  }
  const schemaValues = enumValues(typeName);
  const unknown = values.filter((value) => !schemaValues.includes(value));
  if (unknown.length) fail(`${file} checks ${typeName} values the schema no longer has: ${unknown.join(", ")}`);
  if (mode === "all") {
    const missing = schemaValues.filter((value) => !values.includes(value));
    if (missing.length) fail(`${typeName} gained ${missing.join(", ")}, which ${file} does not handle`);
  }
}

// The API info fixture used by the other tests must stay a valid payload.
const fixture = JSON.parse(readFileSync(join(root, "scripts", "fixtures", "control-api-v1.json"), "utf8"));
for (const error of validate(fixture, definition("ControlApiInfo"), "ControlApiInfo", false))
  fail(`scripts/fixtures/control-api-v1.json: ${error}`);

for (const [file, typeName] of [["refresh-summary.json", "ControlRefreshSummary"], ["connections-changes.json", "ControlConnectionsChanges"]]) {
  const doc = JSON.parse(readFileSync(join(root, "scripts", "fixtures", file), "utf8"));
  for (const error of validate(doc, definition(typeName), typeName, false)) fail(`scripts/fixtures/${file}: ${error}`);
}

assert.deepEqual(failures, [], `response contract:\n  ${failures.join("\n  ")}`);
console.log(`control schema response contract passed (${fieldCount} fields, ${statusCases.length} status sets, fixture)`);
