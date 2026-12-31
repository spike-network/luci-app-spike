import { presentation } from './fixtures/presentation.mjs';
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const rpc = read("luci-app-spike/root/usr/share/rpcd/ucode/luci.spike");
const start = rpc.indexOf("\tcore_status: {");
const end = rpc.indexOf("\n\tcore_install:", start);
assert.ok(start >= 0 && end > start);
// Execute the actual JS-compatible RPC handler, not a second implementation.
// Ucode compilation and real rpcd remain separate target-platform gates.
const getStatus = new Function("run", "path_exists", "stat", "cursor", "call_api", "int", "trim", "match", "SPIKE_BIN", "quote", "control_transport",
  "return ({" + rpc.slice(start, end) + "}).core_status.call();");
for (const recoveryType of ["absent", "directory", "dangling-symlink"]) {
  const recovery = recoveryType !== "absent";
  for (const rollback of [false, true]) {
    const calls = [];
    const result = getStatus(
      (command) => {
        calls.push(command);
        return { code: 0, stdout: command === "uname -m" ? "x86_64\n" : "mock-core\n" };
      },
      (path) => {
        assert.equal(path, "/etc/spike/control/core/recovery");
        return recovery;
      },
      (path) => path.endsWith("/recovery") ? (recoveryType === "directory" ? { type: "directory" } : null)
        : (rollback ? { type: "file" } : null),
      () => ({ load() {}, unload() {}, get() {} }),
      () => ({ ok: true, api_version: 1, minimum_supported_api_version: 1 }),
      Number, (value) => value.trim(), (value, regex) => value.match(regex), "/usr/bin/spike", (value) => "'" + value + "'",
      () => "curl-fallback",
    );
    assert.equal(result.control_transport, "curl-fallback", "status reports which Control API transport is in use");
    assert.equal(result.recovery_pending, recovery);
    assert.equal(result.rollback_available, recovery || rollback);
    assert.equal(result.rollback, rollback ? "mock-core" : "");
    assert.ok(calls.every((command) => !command.includes("/recovery")), "status must not execute recovery artifacts");
  }
}

const source = read("luci-app-spike/htdocs/luci-static/resources/view/spike/core.js");
String.prototype.format = function (...args) { let i = 0; return this.replace(/%[sd]/g, () => args[i++]); };
function E(tag, attrs, children) {
  return typeof attrs === "object" && !Array.isArray(attrs)
    ? { tag, attrs, children } : { tag, attrs: {}, children: attrs };
}
function flatten(node) {
  if (Array.isArray(node)) return node.flatMap(flatten);
  if (!node || typeof node !== "object") return [];
  return [node, ...flatten(node.children)];
}
const defaults = {
  core_download_source: "auto", update_auto_check: "0",
  core_release_channel: "stable", luci_release_channel: "stable", apply_release_channel: "stable"
};
const uciStub = { load: async () => ({}), changes: async () => ({}), get: () => "" };
function mockForm(values = defaults) {
  return { Map: class {
    section() {
      return { option: (_, key) => ({ value() {}, formvalue: () => values[key] }) };
    }
    async render() { return E("settings", {}); }
  } };
}
const core = { api_compatible: true, supported: true, release_channel: "stable", download_source: "auto" };
const updates = { ok: true, core: { channel: "stable" }, luci: { channel: "stable" } };
for (const recovery of [false, true]) {
  for (const running of [false, true]) {
    let modal, submitted = 0, reloaded = 0;
    const notifications = [];
    const ui = {
      createHandlerFn: (owner, fn) => (...args) => typeof fn === "string" ? owner[fn](...args) : fn.apply(owner, args),
      showModal: (title, children) => { modal = { title, children }; },
      hideModal() {},
      addNotification: (...args) => notifications.push(args),
    };
    const page = new Function("view", "form", "uci", "poll", "ui", "spike", "document", "location", "E", "_", source)(
      { extend: (value) => value },
      mockForm(), uciStub, { add() {} }, ui,
      { ...presentation, pageHeader: () => "", signal: () => "", decorate() {},
        coreRollback: async () => { submitted++; return { ok: true, operation_id: "100-1" }; } },
      { createTextNode: (value) => ({ text: value }) },
      { reload: () => reloaded++ }, E, (text) => text,
    );
    const tree = await page.render([{}, { ...core, recovery_pending: recovery, rollback_available: recovery },
      { phase: "working", result: running ? "running" : "failed" }, updates]);
    const elements = flatten(tree);
    const install = elements.find((node) => node.tag === "button" && node.children === "Download and check");
    const restore = elements.find((node) => node.tag === "button" && node.children === (recovery ? "Recover Core" : "Roll back Core"));
    assert.equal(install.attrs.disabled, running || recovery ? "" : null);
    assert.equal(restore.attrs.disabled, running || !recovery ? "" : null);
    if (recovery && !running) {
      await page.handleInstall("core");
      assert.equal(notifications.length, 1, "pending recovery blocks install even outside a button click");
      restore.attrs.click();
      assert.equal(modal.title, "Recover Spike Core");
      assert.ok(JSON.stringify(modal).includes("previous binary and running state"));
      const confirm = flatten(modal).find((node) => node.tag === "button" && node.children === "Recover Core");
      await confirm.attrs.click();
      assert.equal(submitted, 1);
      assert.equal(reloaded, 1);
    }
  }
}
{
  const pollers = [];
  let applyOutcome = () => Promise.reject(new Error("mock-rpc-down"));
  const scenarios = [
    { result: { ok: false, busy: true, operation_id: "other" }, level: "warning", reloads: 0 },
    { result: { ok: true, busy: true, operation_id: "other" }, level: "warning", reloads: 0 },
    { result: { ok: true }, level: "danger", reloads: 0 },
    { result: { ok: true, operation_id: "" }, level: "danger", reloads: 0 },
    { result: { ok: false, error: "mock-core-error" }, level: "danger", reloads: 0 },
    { result: null, level: "danger", reloads: 0 },
    { reject: true, level: "danger", reloads: 0 },
    { result: { ok: true, operation_id: "100-2" }, level: null, reloads: 1 },
  ];
  for (const scenario of scenarios) {
    let reloads = 0;
    const notifications = [];
    const page = new Function("view", "form", "uci", "poll", "ui", "spike", "document", "location", "E", "_", source)(
      { extend: (value) => value },
      { Map: class { section() { return { option: () => ({ value() {} }) }; } async render() { return E("settings", {}); } } },
      {},
      { add: (fn, interval) => pollers.push({ fn, interval }) },
      { createHandlerFn: (owner, fn) => (...args) => fn.apply(owner, args), addNotification: (...args) => notifications.push(args) },
      { ...presentation, pageHeader: () => "", signal: () => "", decorate() {}, applyStatus: () => applyOutcome() },
      { createTextNode: (value) => ({ text: value }) },
      { reload: () => reloads++ }, E, (text) => text,
    );
    await page.runOperation(scenario.reject ? Promise.reject(new Error("mock-disconnect")) : Promise.resolve(scenario.result));
    assert.equal(reloads, scenario.reloads);
    if (scenario.level) {
      assert.equal(notifications.at(-1)[2], scenario.level);
      assert.ok(notifications.at(-1)[1].children[0].text, "notification text must be non-empty");
    }
    if (scenario.result?.busy)
      assert.match(notifications.at(-1)[1].children[0].text, /This request was not submitted/);
  }

  let pollReloads = 0;
  pollers.length = 0;
  const pollPage = new Function("view", "form", "uci", "poll", "ui", "spike", "document", "location", "E", "_", source)(
    { extend: (value) => value },
    { Map: class { section() { return { option: () => ({ value() {} }) }; } async render() { return E("settings", {}); } } },
    {},
    { add: (fn, interval) => pollers.push({ fn, interval }) },
    { createHandlerFn: (owner, fn) => (...args) => fn.apply(owner, args), addNotification() {} },
    { ...presentation, pageHeader: () => "", signal: () => "", decorate() {}, applyStatus: () => applyOutcome() },
    { createTextNode: (value) => ({ text: value }) },
    { reload: () => pollReloads++ }, E, (text) => text,
  );
  const active = await pollPage.render([{}, { api_compatible: true, supported: true }, { phase: "downloading", result: "running", operation_id: "99" }]);
  assert.equal(pollers.length, 1);
  await pollers[0].fn();
  assert.equal(pollReloads, 0, "caught applyStatus error must not reload");
  applyOutcome = () => Promise.resolve({ result: "succeeded", operation_id: "100" });
  await pollers[0].fn();
  assert.equal(pollReloads, 0, "ignore status from an unrelated operation");
  applyOutcome = () => Promise.resolve({ result: "running", operation_id: "99", phase: "validating_luci" });
  await pollers[0].fn();
  assert.ok(flatten(active).some(node => node.nodeValue === "Validating the LuCI update"));
  applyOutcome = () => Promise.resolve({ result: "succeeded", operation_id: "99" });
  await pollers[0].fn();
  assert.equal(pollReloads, 1);
}
console.log("Core recovery RPC status, page controls and confirmation passed; rpcd/browser gates are separate");

async function updateView(options = {}) {
  const calls = [], notifications = [], inputs = {};
  const values = { ...defaults, ...options.values };
  const info = { ...core, auto_check: values.update_auto_check === "1", release_channel: values.core_release_channel, ...options.core };
  const data = options.updates === null ? null : {
    ok: true,
    core: { channel: info.release_channel, ...options.updates?.core },
    luci: { channel: values.luci_release_channel, ...options.updates?.luci },
    ...(options.updates?.apply ? { apply: { channel: values.apply_release_channel, ...options.updates.apply } } : {}),
  };
  const stub = method => async (...args) => {
    calls.push([method, ...args]);
    return { ok: true, operation_id: "101-1" };
  };
  const spike = {
    ...presentation, pageHeader: () => "", signal: () => "", decorate() {},
    coreStatus: async () => info, updateStatus: async () => data,
    applyStatus: async () => options.operation || { phase: "idle", result: "idle" },
  };
  spike.checkUpdates = stub("checkUpdates");
  for (const product of ["core", "luci", "apply"])
    for (const action of ["Prepare", "Install", "Rollback"])
      spike[product + action] = stub(product + action);
  let modal = null;
  const ui = {
    createHandlerFn: (owner, fn) => (...args) => fn.apply(owner, args),
    showModal: (title, children) => { modal = { title, children }; },
    hideModal() { modal = null; },
    addNotification: (_title, message) => notifications.push(message),
  };
  const page = new Function("view", "form", "uci", "poll", "ui", "spike", "document", "location", "E", "_", "window", source)(
    { extend: value => value }, mockForm(values),
    { ...uciStub, changes: options.changes || (async () => options.pending || {}) }, { add() {} }, ui, spike,
    { createTextNode: value => ({ text: value }), getElementById: id => inputs[id] },
    { reload() {} }, E, text => text, { sessionStorage: options.storage },
  );
  const nodes = flatten(await page.render(await page.load()));
  for (const { tag, attrs } of nodes)
    if (tag === "input") inputs[attrs.id] = attrs;
  function findButton(label, index = 0, source = nodes) {
    return source.filter(n => n.tag === "button" &&
      (n.children === label || n.children[0]?.text === label))[index]?.attrs;
  }
  return { calls, nodes, notifications, values, inputs, page, button: findButton, get modal() { return modal; },
    modalButton: label => findButton(label, 0, flatten(modal)) };
}

const dev = "0.1.0-20261231195930-3dc506c7";
const release = {
  installed: "0.1.0", latest: "0.1.1", checked_at: 1798718370, published_at: "2026-12-31T11:59:30Z",
  notes: "<b>mock-text</b>", available: true,
};
{
  const view = await updateView({
    values: { luci_release_channel: "dev" },
    updates: { core: release, luci: { ...release, latest: dev } },
  });
  assert.deepEqual(view.calls, [], "page open does not check or download by default");
  assert.equal(view.inputs["spike-apply-version"], undefined, "legacy coordinators have no self-update actions");
  assert.equal(view.page.applyChannel, undefined);
  assert.match(JSON.stringify(view.nodes), /Upgrade the OpenWrt spike package once/);
  assert.equal(view.inputs["spike-core-version"].value, release.latest);
  assert.equal(view.inputs["spike-luci-version"].value, dev);
  assert.ok(view.nodes.find(node => node.tag === "pre" && node.children[0].text === release.notes));
  assert.ok(view.nodes.find(node => node.text === new Date(release.published_at).toLocaleString()));
  await view.button("Check for updates").click();
  await view.button("Download and check").click();
  await view.button("Download and check", 1).click();
  assert.deepEqual(view.calls, [["checkUpdates"], ["corePrepare", release.latest], ["luciPrepare", dev]]);
  assert.equal(view.button("Install " + dev), undefined);
  view.inputs["spike-core-version"].value = dev;
  await view.button("Download and check").click();
  assert.equal(view.calls.length, 3, "stable channel rejects dev builds");
  view.values.luci_release_channel = "manual";
  await view.button("Check for updates").click();
  await view.button("Download and check", 1).click();
  assert.equal(view.calls.length, 3, "edited settings block updates until applied");
  assert.equal(view.notifications.length, 3);
}
{
  const prepared = { core: { prepared: "0.1.1" }, luci: { prepared: "0.1.2", rollback_available: true } };
  const view = await updateView({ updates: prepared });
  await view.button("Install 0.1.1").click();
  view.modalButton("Cancel").click();
  await view.button("Install 0.1.2").click();
  assert.deepEqual(view.calls, [], "installation requires explicit confirmation");
  await view.modalButton("Install").click();
  view.inputs["spike-core-version"].value = "0.1.3";
  await view.button("Install 0.1.1").click();
  await view.modalButton("Install").click();
  await view.button("Roll back LuCI").click();
  assert.equal(view.calls.length, 2);
  await view.modalButton("Roll back LuCI").click();
  assert.deepEqual(view.calls, [["luciInstall", "0.1.2"], ["coreInstall", "0.1.1"], ["luciRollback"]]);
  const dirty = await updateView({ updates: prepared, pending: { spike: [["set"]] } });
  await dirty.button("Install 0.1.1").click();
  await dirty.modalButton("Install").click();
  assert.equal(dirty.calls.length, 0, "pending UCI changes block installation");
}
for (const [product, name] of [["core", "Core"], ["luci", "LuCI"], ["apply", "spike-apply"]]) {
  const pending = { spike: [["set", "main", "update_auto_check", "1"]] };
  for (const recovery_pending of [false, true]) {
    const state = { recovery_pending, rollback_available: true };
    const options = product === "core" ? { core: state } : { updates: { [product]: state } };
    const label = (recovery_pending ? "Recover " : "Roll back ") + name;
    for (const dirty of ["pending", "edited", "unreadable"]) {
      const view = await updateView({ ...options,
        pending: dirty === "pending" ? pending : {},
        changes: dirty === "unreadable" ? async () => { throw new Error("uci unavailable"); } : undefined,
      });
      if (dirty === "edited") view.values.core_download_source = "direct";
      await view.button(label).click();
      await view.modalButton(label).click();
      assert.deepEqual(view.calls, recovery_pending ? [[product + "Rollback"]] : [],
        label + " with " + dirty + " settings");
      assert.equal(view.notifications.length, recovery_pending ? 0 : 1);
    }
  }
}
{
  const old = await updateView({ updates: null });
  assert.equal(old.button("Check for updates").disabled, "");
  assert.equal(old.button("Download and check").disabled, "");
  const fallback = await updateView({ updates: null, core: { rollback_available: true } });
  await fallback.button("Roll back Core").click();
  await fallback.modalButton("Roll back Core").click();
  assert.deepEqual(fallback.calls, [["coreRollback"]], "keep Core rollback on pre-update coordinators");
  const recovering = await updateView({ updates: { luci: { recovery_pending: true } } });
  assert.equal(recovering.button("Check for updates").disabled, "");
  assert.equal(recovering.button("Download and check").disabled, "");
  assert.equal(recovering.button("Recover LuCI").disabled, null);
  await recovering.button("Recover LuCI").click();
  await recovering.modalButton("Recover LuCI").click();
  assert.deepEqual(recovering.calls, [["luciRollback"]]);
}
{
  const values = { core_release_channel: "manual", luci_release_channel: "manual", apply_release_channel: "dev" };
  const apply = { ...release, latest: dev, prepared: dev, rollback_available: true };
  const view = await updateView({ values, updates: { apply } });
  assert.ok(view.page.applyChannel);
  assert.equal(view.button("Check for updates").disabled, null, "only the coordinator checks for releases");
  assert.doesNotMatch(JSON.stringify(view.nodes), /Upgrade the OpenWrt spike package once/);
  assert.ok(view.nodes.some(node => node.tag === "h3" && node.children === "spike-apply coordinator"));
  assert.equal(view.inputs["spike-apply-version"].value, dev);
  await view.button("Check for updates").click();
  await view.button("Download and check", 2).click();
  assert.deepEqual(view.calls, [["checkUpdates"], ["applyPrepare", dev]]);
  view.inputs["spike-apply-version"].value = "1.2.3";
  await view.button("Download and check", 2).click();
  assert.equal(view.notifications.length, 1, "independent dev channel rejects a stable release");
  await view.button("Install " + dev).click();
  assert.equal(view.modal.title, "Install spike-apply");
  assert.match(JSON.stringify(view.modal), /Core and LuCI stay unchanged/);
  view.modalButton("Cancel").click();
  assert.equal(view.calls.length, 2);
  await view.button("Install " + dev).click();
  await view.modalButton("Install").click();
  assert.deepEqual(view.calls.at(-1), ["applyInstall", dev], "install the checked version, ignoring subsequent edits");
  await view.button("Roll back spike-apply").click();
  assert.match(JSON.stringify(view.modal), /Core and LuCI stay unchanged/);
  assert.equal(view.calls.length, 3);
  await view.modalButton("Roll back spike-apply").click();
  assert.deepEqual(view.calls.at(-1), ["applyRollback"]);
  view.values.apply_release_channel = "stable";
  await view.button("Check for updates").click();
  await view.button("Install " + dev).click();
  await view.modalButton("Install").click();
  assert.equal(view.calls.length, 4, "editing the coordinator channel blocks checks and installs");
  const recovery = await updateView({ updates: { apply: { recovery_pending: true }, luci: { rollback_available: true } } });
  assert.equal(recovery.button("Check for updates").disabled, "");
  assert.equal(recovery.button("Download and check").disabled, "");
  assert.equal(recovery.button("Roll back LuCI").disabled, "");
  assert.equal(recovery.button("Recover spike-apply").disabled, null);
  await recovery.button("Roll back LuCI").click();
  await recovery.modalButton("Roll back LuCI").click();
  assert.deepEqual(recovery.calls, [], "ordinary rollback cannot bypass another component's recovery gate");

  const manual = { ...values, apply_release_channel: "manual", update_auto_check: "1" };
  const storage = { getItem: () => null, setItem() {} };
  for (const updates of [{}, { apply: {} }]) {
    const noCheck = await updateView({ values: manual, updates, storage });
    assert.equal(noCheck.button("Check for updates").disabled, "");
    assert.deepEqual(noCheck.calls, []);
  }
  const auto = { values: { ...values, update_auto_check: "1" }, storage };
  assert.deepEqual((await updateView({ ...auto, updates: { apply: {} } })).calls, [["checkUpdates"]]);
  assert.deepEqual((await updateView({ ...auto, updates: { apply: { checked_at: Date.now() / 1000 } } })).calls, []);
}
{
  let checked;
  const auto = { values: { update_auto_check: "1", luci_release_channel: "manual" },
    storage: { getItem: () => checked, setItem: (_key, value) => { checked = value; } } };
  assert.deepEqual((await updateView({ ...auto, operation: { result: "running" } })).calls, []);
  assert.deepEqual((await updateView({ ...auto, updates: { core: { checked_at: Date.now() / 1000 } } })).calls, []);
  assert.deepEqual((await updateView({ ...auto, pending: { spike: [["set"]] } })).calls, []);
  assert.equal(checked, undefined, "pending changes must not consume the daily check");
  assert.deepEqual((await updateView({ ...auto, changes: async () => { throw new Error("uci unavailable"); } })).calls, []);
  assert.equal(checked, undefined, "failed UCI reads must not consume the daily check");
  assert.deepEqual((await updateView({ ...auto, updates: { luci: { channel: "stable" } } })).calls, []);
  assert.equal(checked, undefined, "unsaved settings must not consume the daily check");
  assert.deepEqual((await updateView(auto)).calls, [["checkUpdates"]]);
  assert.deepEqual((await updateView(auto)).calls, [], "missing timestamp after reload does not loop");
}
console.log("Two- and three-component release checks, preflight, confirmation, recovery, timing and settings guards passed");
