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
        assert.equal(path, "/var/lib/spike/control/core/recovery");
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
      { Map: class {
        section() { return { option: () => ({ value() {} }) }; }
        async render() { return E("settings", {}); }
      } }, {}, { add() {} }, ui,
      { ...presentation, pageHeader: () => "", signal: () => "", decorate() {},
        coreRollback: async () => { submitted++; return { ok: true, operation_id: "100-1" }; } },
      { createTextNode: (value) => ({ text: value }) },
      { reload: () => reloaded++ }, E, (text) => text,
    );
    const tree = await page.render([{}, { recovery_pending: recovery, rollback_available: recovery,
      api_compatible: true, supported: true }, { phase: "working", result: running ? "running" : "failed" }]);
    const elements = flatten(tree);
    const install = elements.find((node) => node.tag === "button" && node.children === "Download and install");
    const restore = elements.find((node) => node.tag === "button" && node.children === (recovery ? "Recover Core" : "Roll back Core"));
    assert.equal(install.attrs.disabled, running || recovery ? "" : null);
    assert.equal(restore.attrs.disabled, running || !recovery ? "" : null);
    if (recovery && !running) {
      await page.handleInstall();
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
console.log("Core recovery RPC status, page controls and confirmation passed; rpcd/browser gates are separate");
