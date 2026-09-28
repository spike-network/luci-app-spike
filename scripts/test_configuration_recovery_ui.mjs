import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const rpc = read("luci-app-spike/root/usr/share/rpcd/ucode/luci.spike");
const start = rpc.indexOf("\tapply_status: {");
const end = rpc.indexOf("\n\tapply_history:", start);
assert.ok(start >= 0 && end > start);
const getStatus = new Function("run", "path_exists", "quote", "req_args", "parse_json_output", "SPIKE_APPLY",
  "return ({" + rpc.slice(start, end) + "}).apply_status.call({});");
for (const pending of [false, true]) {
  const commands = [];
  const checked = [];
  const status = getStatus((command) => {
    commands.push(command);
    assert.equal(command, "/usr/libexec/spike-apply status");
    return { code: 0, stdout: '{"phase":"idle","result":"idle"}' };
  }, (path) => {
    checked.push(path);
    // Other recovery journals, when supported, are independently absent.
    return path === "/var/lib/spike/control/configuration-recovery" ? pending : false;
  }, (value) => "'" + value + "'", () => ({}), JSON.parse, "/usr/libexec/spike-apply");
  assert.equal(status.configuration_recovery_pending, pending);
  assert.equal(checked.filter((path) => path === "/var/lib/spike/control/configuration-recovery").length, 1);
  assert.equal(commands.length, 1);
}

const source = read("luci-app-spike/htdocs/luci-static/resources/view/spike/status.js");
const handlerStart = source.indexOf("  handleRecoverConfiguration:");
const handlerEnd = source.indexOf("\n  handleApplyConfiguration:", handlerStart);
assert.ok(handlerStart >= 0 && handlerEnd > handlerStart);
const handlers = new Function("ui", "E", "_", "return ({" + source.slice(handlerStart, handlerEnd) + "});");
const E = (tag, attrs, children) => ({ tag, attrs, children });
let modal, submitted = 0, hidden = 0;
const ui = {
  showModal: (title, children) => { modal = { title, children }; },
  hideModal: () => hidden++,
  createHandlerFn: (owner, fn) => fn.bind(owner),
};
const page = handlers(ui, E, (text) => text);
page.runTransition = async (action) => { assert.equal(action, "config-recover"); submitted++; };
page.configurationRecoveryPending = false;
page.handleRecoverConfiguration();
assert.equal(modal, undefined);
page.configurationRecoveryPending = true;
page.handleRecoverConfiguration();
assert.equal(modal.title, "Recover configuration");
assert.equal(submitted, 0, "opening confirmation cannot submit recovery");
assert.match(JSON.stringify(modal), /Active connections may be interrupted/);
assert.match(JSON.stringify(modal), /Already committed changes will not be undone/);
await modal.children[1].children[1].attrs.click();
assert.equal(submitted, 1);
assert.equal(hidden, 1);
console.log("Configuration recovery status and confirmation passed; native rpcd/browser gates are separate");
