import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const resources = "luci-app-spike/htdocs/luci-static/resources/";
const acl = JSON.parse(read("luci-app-spike/root/usr/share/rpcd/acl.d/luci-app-spike.json"))["luci-app-spike"];
const readonly = new Set(acl.read.ubus["luci.spike"]);
const write = new Set(acl.write.ubus["luci.spike"]);
const source = read("luci-app-spike/root/usr/share/rpcd/ucode/luci.spike");
// Inventory check only; real authorization is covered by test-rpcd-acl.sh.
const methods = new Set([...source.matchAll(/^\t([a-z_]+): \{$/gm)].map((match) => match[1]));
assert.equal(readonly.has("*"), false);
assert.equal(write.has("*"), false);
assert.deepEqual(new Set([...readonly, ...write]), methods, "every new RPC needs explicit classification");
assert.equal([...readonly].some((method) => write.has(method)), false);
for (const method of ["status", "groups", "settings_summary", "group_test_task", "apply_status", "events"])
  assert.ok(readonly.has(method), method);
for (const method of ["stop_now", "write_profile", "create_profile", "core_install", "script_evaluate",
  "dns_flush", "read_profile", "subscription_diff", "check_updates", "update_status", "core_prepare",
  "core_rollback", "luci_prepare", "luci_install", "luci_rollback", "apply_prepare", "apply_install", "apply_rollback"])
  assert.ok(write.has(method) && !readonly.has(method), method);
assert.ok(!readonly.has("api") && !write.has("api") && !methods.has("api"), "generic api RPC must not exist");
assert.equal(acl.read.uci, undefined, "raw UCI may contain reusable credentials");
assert.equal(acl.read.ubus.service, undefined, "service command lines may contain credentials");
assert.deepEqual(acl.write.uci, { spike: ["read", "write"] });

const calls = [];
const spike = new Function("baseclass", "rpc", read(resources + "tools/spike.js"))(
  { extend: (value) => value },
  { declare: ({ object, method }) => async () => {
    calls.push({ object, method });
    assert.ok(acl.read.ubus[object]?.includes(method), `overview must not call write-only RPC ${object}.${method}`);
    return method === "settings_summary" ? { enabled: true, profile: "mock.conf", capture: "none" } : {};
  } },
);
const overview = new Function("view", "spike", read(resources + "view/spike/status.js"))(
  { extend: (value) => value }, spike,
);
const loaded = await overview.load();
assert.deepEqual(loaded[0], { enabled: true, profile: "mock.conf", capture: "none" });
assert.ok(calls.some(({ method }) => method === "settings_summary"));
assert.ok(calls.every(({ object }) => object === "luci.spike" || object === "rc"));
console.log("ACL method inventory and read-only overview loading passed; rpcd integration is separate");

// These handlers use the JS-compatible ucode subset; this is not rpcd authorization.
function handler(name, bindings) {
  const section = source.match(new RegExp("\\t" + name + ": \\{[\\s\\S]*?\\n\\t\\},"));
  assert.ok(section, `missing RPC handler ${name}`);
  return new Function(...Object.keys(bindings), `return ({${section[0]}}).${name}.call;`)(
    ...Object.values(bindings),
  );
}
const uciCalls = [];
const settings = {
  enabled: "1", profile: "mock.conf", capture: "none",
  proxy_auth: "mock-user:mock-pass", core_github_token: "mock-secret",
};
const summary = handler("settings_summary", {
  cursor: () => ({
    load: (name) => { uciCalls.push(["load", name]); return true; },
    get: (name, section, key) => {
      assert.equal(name, "spike");
      assert.equal(section, "main");
      uciCalls.push(["get", key]);
      return settings[key];
    },
    unload: (name) => uciCalls.push(["unload", name]),
  }),
});
assert.deepEqual(summary(), { enabled: true, profile: "mock.conf", capture: "none" });
assert.deepEqual(uciCalls, [
  ["load", "spike"], ["get", "enabled"], ["get", "profile"],
  ["get", "capture"], ["unload", "spike"],
]);
settings.enabled = "0";
delete settings.profile;
delete settings.capture;
assert.deepEqual(summary(), { enabled: false, profile: "example.conf", capture: "none" });

const forwarded = [];
const task = handler("group_test_task", {
  req_args: (request) => request,
  sprintf: (format, value) => { assert.equal(format, "%s"); return String(value); },
  match: (value, pattern) => value.match(pattern),
  observed_api_request: (method, path) => { forwarded.push({ method, path }); return { ok: true }; },
});
for (const id of ["", "../modules", "1/../../modules", "1?limit=99", "1#other", "one"]) {
  assert.equal(task({ id }).ok, false);
}
assert.deepEqual(forwarded, [], "invalid task IDs must not reach the API");
assert.deepEqual(task({ id: "42" }), { ok: true });
assert.deepEqual(forwarded, [{ method: "GET", path: "/spike/group-tests/42" }]);
console.log("Settings projection and task-path handler regressions passed");

const moduleCalls = [];
const startModule = handler('module_update_start', {
  req_args: request => request,
  type: value => Array.isArray(value) ? 'array' : typeof value,
  match: (value, pattern) => value.match(pattern),
  call_api: (...args) => { moduleCalls.push(args); return { ok: true }; },
});
for (const id of ['', '../modules', 'mock?query', 'x'.repeat(65)])
  assert.equal(startModule({ id, task_namespace: 'mock-runtime', changes: {} }).http_status, 400);
assert.equal(startModule({ id: 'mock-id', task_namespace: '', changes: {} }).http_status, 400);
assert.equal(startModule({ id: 'mock-id', task_namespace: 'mock-runtime', changes: [] }).http_status, 400);
assert.deepEqual(moduleCalls, []);
assert.deepEqual(startModule({ id: 'mock-id', task_namespace: 'mock-runtime', changes: { 'mock-module': true } }), { ok: true });
assert.deepEqual(moduleCalls, [['POST', '/spike/module-updates', {
  id: 'mock-id', task_namespace: 'mock-runtime', changes: { 'mock-module': true },
}, true]]);
assert.ok(readonly.has('module_update_tasks') && write.has('module_update_start'));
console.log('Module task IDs, namespace admission and read/write ACL classification passed');

const redactStart = source.indexOf("function redact_provider_source(");
const redactEnd = source.indexOf("\nconst methods", redactStart);
assert.ok(redactStart >= 0 && redactEnd > redactStart);
const ucodeType = (value) => Array.isArray(value) ? "array" : value === null ? null : typeof value;
const ucodeMatch = (value, pattern) => value.match(pattern);
{
  const calls = [];
  const submit_apply = (...args) => { calls.push(args); return { ok: true }; };
  const channels = {};
  const start = source.indexOf("function submit_release(");
  const end = source.indexOf("function submit_profile(", start);
  assert.ok(start >= 0 && end > start);
  const submit_release = new Function("type", "length", "req_args", "match", "cursor", "submit_apply",
    source.slice(start, end) + "\nreturn submit_release;")(
    ucodeType, v => v.length, v => v, ucodeMatch,
    () => ({ load() {}, unload() {}, get: (_, section, key) => channels[key] }),
    submit_apply,
  );
  const dev = "0.1.0-20261231195930-3dc506c7";
  const updatesView = read(resources + "view/spike/core.js");
  const versionError = new Function("_", updatesView.slice(0, updatesView.indexOf("return view.extend(")) +
    "\nreturn versionError;")(text => text);
  for (const [product, label] of [["core", "Core"], ["luci", "LuCI"], ["apply", "coordinator"]]) {
    for (const action of ["prepare", "install"]) {
      const submit = handler(product + "_" + action, { submit_release });
      delete channels[product + "_release_channel"];
      assert.equal(submit({ version: dev }).error, "stable channel requires a stable " + label + " version");
      assert.equal(submit({ version: "v1.2.3" }).error, "invalid " + label + " version");
      for (const [channel, allowed, disallowed] of [
        ["stable", ["0.1.0"], ["0.1.0-beta.2", "0.1.0+build", dev]],
        ["beta", ["0.1.0-beta.2", "0.1.0", "1.2.3--rc--.0.-", "1.2.3-01-rc"], ["0.1.0+build", dev]],
        ["dev", [dev, "0.1.0-202612311959-3dc506c7"], ["0.1.0-beta.2", "0.1.0", dev + "+build"]],
        ["manual", ["0.1.0+build", "1.2.3--rc-.0+--.001.build--", "1.2.3+01.-", dev], []],
        ["unknown", [], ["0.1.0", dev]],
      ]) {
        channels[product + "_release_channel"] = channel;
        for (const version of [...disallowed, "", "0.1", "prepared:0.1.0", "1.2.3;mock", "v1.2.3",
          "1.02.3", "01.0.0", "0.0.00", "1.2.3-01", "1.2.3-a.00+foo", "1.2.3-a..b", "1.2.3+.", "1.2.3+foo..bar",
          "1.2.3-" + "a".repeat(91), 42, {}]) {
          assert.equal(submit({ version }).ok, false, String(version));
          if (typeof version === "string" && channel !== "unknown")
            assert.ok(versionError(version, channel), version);
        }
        assert.deepEqual(calls, [], "invalid versions must not reach the apply worker");
        for (const version of allowed) {
          assert.equal(versionError(version, channel), undefined, version);
          assert.equal(submit({ version }).ok, true);
          assert.deepEqual(calls.shift(), [product + "-" + action, action === "install" ? "prepared:" + version : version]);
        }
      }
    }
  }
  for (const name of ["check_updates", "core_rollback", "luci_rollback", "apply_rollback"]) {
    assert.ok(handler(name, { submit_apply })({}).ok);
    assert.deepEqual(calls.shift(), [name.replace("_", "-")]);
  }
  const updateStatus = (code, extra) => handler("update_status", {
    SPIKE_APPLY: "mock-apply", run: cmd => { assert.equal(cmd, "mock-apply update-status"); return { code }; },
    parse_json_output: () => ({ ok: true, core: {}, luci: {}, raw: "mock-secret", ...extra }), type: ucodeType,
  })();
  assert.deepEqual(updateStatus(0), { ok: true, core: {}, luci: {} });
  const apply = { installed: "0.1.0", channel: "dev", prepared: dev, rollback_available: true };
  assert.deepEqual(updateStatus(0, { apply }), { ok: true, core: {}, luci: {}, apply });
  assert.deepEqual(updateStatus(0, { apply: [] }), { ok: false, error: "update status unavailable" });
  assert.deepEqual(updateStatus(1), { ok: false, error: "update status unavailable" });
  const api = new Function("baseclass", "rpc", read(resources + "tools/spike.js"))(
    { extend: value => value }, { declare: ({ object, method, params }) => (...args) => ({ object, method, params, args }) });
  for (const [method, name, args] of [
    ["applyPrepare", "apply_prepare", [dev]], ["applyInstall", "apply_install", [dev]], ["applyRollback", "apply_rollback", []],
  ])
    assert.deepEqual(api[method](...args), { object: "luci.spike", method: name, params: args.length ? ["version"] : [], args });
}
console.log("Update RPCs enforce independent channels and installation from prepared versions");
const redact = new Function("type", "match", source.slice(redactStart, redactEnd) + "\nreturn redact_provider_source;")(
  ucodeType, ucodeMatch,
);
const providers = handler("providers", {
  type: ucodeType,
  length: (value) => value.length,
  redact_provider_source: redact,
  call_api: (method, path) => {
    assert.deepEqual([method, path], ["GET", "/spike/providers"]);
    return {
      refreshing: false,
      providers: [
        { id: "remote", source: "https://mock-user:mock-pass@example.test/sub/mock-secret?token=mock-secret#frag" },
        { id: "query", source: "http://example.test:8080?token=mock-secret" },
        { id: "root", source: "https://example.test/" },
        { id: "local", source: "rules/local.list" },
        { id: "unset" },
      ],
    };
  },
});
const inventory = providers();
assert.deepEqual(inventory.providers.map(({ source }) => source), [
  "https://example.test/REDACTED?REDACTED",
  "http://example.test:8080?REDACTED",
  "https://example.test/",
  "rules/local.list",
  undefined,
]);
assert.ok(!JSON.stringify(inventory).includes("mock-"), "read-only provider inventory must not expose credentials");
console.log("Read-only provider inventory redaction passed");

let moduleResponse = {
  ok: true,
  event_namespace: "engine-a",
  declarations_inspected: true,
  profile_path: "/etc/spike/profiles/.spike-effective",
  modules: [
    {
      name: "mock-overlay",
      source: "installed",
      file: "mock-overlay.sgmodule",
      enabled: true,
      effective_enabled: false,
      shadowed: true,
      profile_declared: false,
      url: "https://mock-user:mock-pass@example.test/modules/mock-secret.sgmodule?token=mock-secret#frag",
      sections: ["[General]", "[Rule]"],
      arguments: { token: "mock-secret" },
      argument_defaults: { token: "mock-default" },
      headers: { Authorization: "Bearer mock-secret" },
      source_path: "/etc/spike/modules/mock-secret.sgmodule",
      profile_path: "/etc/spike/profiles/mock-secret.conf",
    },
    {
      name: "mock-overlay",
      file: "nested/mock-overlay.sgmodule",
      source: "local",
      enabled: false,
      effective_enabled: true,
      profile_declared: true,
      url: null,
      sections: ["[Rule]"],
      source_path: "/etc/spike/modules/local.sgmodule",
    },
  ],
};
const moduleBindings = {
  type: value => typeof value === "boolean" ? "bool" : ucodeType(value),
  length: (value) => value.length,
  push: (list, item) => list.push(item),
  match: ucodeMatch,
  index: (s, needle) => s.indexOf(needle), chr: String.fromCharCode,
  redact_provider_source: redact,
  observed_api_request: (method, path) => {
    assert.deepEqual([method, path], ["GET", "/spike/modules"]);
    return moduleResponse;
  },
};
const moduleHelpers = new Function(...Object.keys(moduleBindings),
  source.slice(source.indexOf("function module_file("), redactEnd) + "\nreturn { module_file, module_inventory };"
)(...Object.values(moduleBindings));
const modulesHandler = handler("modules", moduleHelpers);
const moduleInventory = modulesHandler();
assert.equal(moduleInventory.ok, true);
assert.deepEqual(moduleInventory.modules, [
  {
    name: "mock-overlay",
    source: "installed",
    file: "mock-overlay.sgmodule",
    enabled: true,
    effective_enabled: false,
    shadowed: true,
    profile_declared: false,
    editable: true,
    url: "https://example.test/REDACTED?REDACTED",
  },
  {
    name: "mock-overlay",
    file: "nested/mock-overlay.sgmodule",
    source: "local",
    enabled: false,
    effective_enabled: true,
    profile_declared: true,
    shadowed: false,
    editable: false,
    url: null,
  },
]);
for (const entry of moduleInventory.modules) {
  for (const forbidden of ["sections", "arguments", "argument_defaults", "headers", "source_path", "profile_path"]) {
    assert.equal(Object.hasOwn(entry, forbidden), false, `modules entry must omit ${forbidden}`);
  }
}
assert.ok(!JSON.stringify(moduleInventory.modules[0].url).includes("mock-"), "read-only modules URL must not expose credentials");
assert.ok(!JSON.stringify(moduleInventory).includes("mock-secret"), "read-only modules inventory must not expose secrets or metadata");
assert.equal(moduleInventory.profile_ref, "effective");
assert.equal(Object.hasOwn(moduleInventory, "profile_path"), false);
const localCalls = [];
const startLocal = handler("module_update_start", {
  ...moduleBindings, ...moduleHelpers,
  req_args: request => request,
  observed_api_request: (...args) => { localCalls.push(args); return { ok: true }; },
});
const target = {
  source: "local", file: "nested/mock-overlay.sgmodule", enabled: true,
  profile_ref: "effective", event_namespace: "engine-a",
};
function submitLocal(extra = {}) {
  return startLocal({ id: "mock-task", task_namespace: "task-a", changes: { ...target, ...extra } });
}
assert.equal(submitLocal().http_status, 409, "profile declarations are read-only");
moduleResponse.modules[1].profile_declared = false;
for (const file of ["/tmp/private.sgmodule", "../file.sgmodule", ".spike-client-policies-v1/tmp.sgmodule", "dir/.hidden.sgmodule"]) {
  moduleResponse.modules[1].file = file;
  assert.equal(modulesHandler().modules[1].editable, false);
  assert.equal(submitLocal({ file }).http_status, 400);
}
moduleResponse.modules[1].file = target.file;
moduleResponse.modules[1].source_path = "/etc/spike/.spike-client-policies/managed.sgmodule";
assert.equal(submitLocal().http_status, 409, "an alias must not allow editing a hidden managed file");
moduleResponse.modules[1].source_path = "/etc/spike/" + target.file;
assert.equal(submitLocal({ event_namespace: "engine-b" }).http_status, 409);
assert.equal(submitLocal({ file: "mock-overlay.sgmodule" }).http_status, 409, "installed file is not a local target");
moduleResponse.profile_path = "/tmp/mock-secret.conf";
assert.equal(submitLocal().http_status, 409);
assert.doesNotMatch(JSON.stringify(modulesHandler()), /mock-secret/);
moduleResponse.profile_path = "/etc/spike/profiles/.spike-effective";
assert.deepEqual(localCalls, []);
assert.equal(submitLocal({ uninstall: "mock-overlay", content: "mock-secret" }).ok, true);
assert.deepEqual(localCalls, [["POST", "/spike/module-updates", {
  id: "mock-task", task_namespace: "task-a",
  changes: { source: "local", file: target.file, enabled: true, profile_path: "/etc/spike/profiles/.spike-effective" },
}, "engine-a"]]);
moduleResponse = { ok: false, error: "runtime unavailable" };
assert.deepEqual(modulesHandler(), { ok: false, error: "module inventory unavailable" });
console.log("Read-only module inventory projection and redaction passed");


const staged = [], actions = [];
let busy = false;
const stage = new Function(
  "req_args", "safe_profile_name", "length", "MAX_PROFILE_BYTES", "submit_apply", "match", "sprintf",
  "APPLY_OPERATIONS_DIR", "writefile",
  source.slice(source.indexOf("function submit_profile("), source.indexOf("function config_value(")) + "\nreturn submit_profile;",
)(
  x => x, name => name, x => x.length, 1024,
  (action, name) => { actions.push([action, name]); return { ok: true, busy, operation_id: "123-456" }; },
  ucodeMatch, (_, x) => x, "/mock", (file, content) => staged.push([file, content]),
);
const createProfile = handler("create_profile", { submit_profile: stage });
const draft = { name: "new.conf", content: "mock draft" };
assert.equal(createProfile(draft).ok, true);
assert.deepEqual(actions, [["profile-create", draft.name]]);
assert.deepEqual(staged, [["/mock/123-456/input.conf", draft.content], ["/mock/123-456/input.ready", "ready\n"]]);
busy = true;
createProfile(draft);
assert.equal(staged.length, 2, "busy operations must not receive another request's draft");
