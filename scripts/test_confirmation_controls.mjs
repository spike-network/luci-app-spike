import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (file) => readFileSync(new URL(`../luci-app-spike/htdocs/luci-static/resources/view/spike/${file}`, import.meta.url), "utf8");
String.prototype.format ??= function (value) { return this.replace("%s", value); };
function E(tag, attrs, children) {
  if (children === undefined) return { tag, attrs: {}, children: attrs };
  return { tag, attrs, children };
}
let modal, hidden = 0;
const ui = { showModal: (title, children) => { modal = { title, children }; }, hideModal: () => { hidden++; } };
const calls = [];
const page = new Function("view", "ui", "poll", "spike", "E", "_", read("connections.js"))(
  { extend: (value) => value }, ui, {},
  { connectionKill: async (id) => { calls.push(id); return {}; }, errorText: () => "" }, E, (value) => value,
);
page.refreshConnections = async () => {};
page.handleKill(42);
assert.equal(modal.title, "Kill connection");
assert.deepEqual(calls, [], "opening a confirmation never kills a connection");
modal.children[1].children[0].attrs.click();
assert.deepEqual(calls, [], "Cancel preserves the connection");
page.handleKill(42);
const kill = modal.children[1].children[1];
assert.equal(kill.children, "Kill connection");
assert.match(kill.attrs.class, /cbi-button-negative/);
await kill.attrs.click();
assert.deepEqual(calls, [42]);

const source = read("profile.js");
const start = source.indexOf("select.addEventListener('change',");
const end = source.indexOf("\n\t\t\tif (this.beforeUnloadHandler)", start);
assert.ok(start >= 0 && end > start);
let change;
const select = { value: "mock-original.conf", addEventListener: (_event, handler) => { change = handler; } };
const loaded = [];
const editor = { editorName: "mock-original.conf", editorDirty: true, loadEditor: (name) => loaded.push(name) };
new Function("select", "ui", "E", "_", source.slice(start, end)).call(editor, select, ui, E, (value) => value);
select.value = "mock-next.conf";
change({ target: select });
assert.equal(select.value, editor.editorName);
assert.equal(modal.title, "Discard draft");
assert.deepEqual(loaded, []);
modal.children[1].children[0].attrs.click();
assert.deepEqual(loaded, []);
select.value = "mock-next.conf";
change({ target: select });
const discard = modal.children[1].children[1];
assert.equal(discard.children, "Discard draft");
assert.match(discard.attrs.class, /cbi-button-negative/);
discard.attrs.click();
assert.deepEqual(loaded, ["mock-next.conf"]);
assert.equal(select.value, "mock-next.conf");
editor.editorDirty = false;
select.value = "mock-clean.conf";
change({ target: select });
assert.deepEqual(loaded, ["mock-next.conf", "mock-clean.conf"]);
assert.ok(hidden >= 4);
console.log("Confirmation controls preserve connections and drafts until explicit acceptance");
