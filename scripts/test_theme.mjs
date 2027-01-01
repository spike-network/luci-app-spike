import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { presentation } from "./fixtures/presentation.mjs";

const assets = fileURLToPath(
  new URL("../luci-app-spike/htdocs/luci-static/resources/", import.meta.url),
);
function syntax(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) syntax(file);
    else if (file.endsWith(".js"))
      assert.doesNotThrow(() => new Function(readFileSync(file, "utf8")), file);
  }
}
syntax(assets);
const classes = new Set();
let mutations = 0;
const root = {
  dataset: {},
  classList: {
    contains: (value) => classes.has(value),
    toggle: (value, enabled) => {
      mutations++;
      if (enabled) classes.add(value);
      else classes.delete(value);
    },
  },
};
const body = {};
let bodyColor = "rgb(255, 255, 255)",
  rootColor = "rgba(0, 0, 0, 0)",
  systemDark = true;
let observerCount = 0,
  observerCallback,
  mediaCallback;
const styles = [];
const document = {
  documentElement: root, body,
  getElementById: id => styles.find(link => link.id === id),
  createElement: () => ({}),
  head: { appendChild: link => styles.push(link) },
};
const window = {
  getComputedStyle: (node) => ({
    backgroundColor: node === body ? bodyColor : rootColor,
  }),
  matchMedia: () => ({
    matches: systemDark,
    addEventListener: (_event, fn) => {
      mediaCallback = fn;
    },
  }),
};
class Observer {
  constructor(fn) {
    observerCount++;
    observerCallback = fn;
  }
  observe() {}
}
const load = new Function(
  "baseclass",
  "rpc",
  "document",
  "window",
  "MutationObserver",
  "L",
  readFileSync(path.join(assets, "tools/spike.js"), "utf8"),
);
const spike = load(
  { extend: (value) => value },
  { declare: () => () => {} },
  document,
  window,
  Observer,
  { env: { resource_version: "mock-luci", nodespec: { action: { spike_revision: "mock-bundle" } } }, resource: String },
);
spike.ensureDesign();
assert.deepEqual(styles.map(link => link.href), ["design-tokens.css?v=mock-bundle", "spike.css?v=mock-bundle"]);
assert.equal(
  classes.has("spike-theme-dark"),
  false,
  "light host must override dark OS",
);
bodyColor = "rgb(24, 24, 24)";
observerCallback();
assert.equal(classes.has("spike-theme-dark"), true);
root.dataset.darkmode = "false";
observerCallback();
assert.equal(
  classes.has("spike-theme-dark"),
  false,
  "explicit LuCI light wins",
);
root.dataset.darkmode = "true";
bodyColor = "rgb(255, 255, 255)";
observerCallback();
assert.equal(classes.has("spike-theme-dark"), true, "explicit LuCI dark wins");
delete root.dataset.darkmode;
bodyColor = "rgba(0, 0, 0, 0)";
rootColor = "rgb(255, 255, 255)";
observerCallback();
assert.equal(
  classes.has("spike-theme-dark"),
  false,
  "transparent body uses root surface",
);
rootColor = "rgba(0, 0, 0, 0)";
mediaCallback();
assert.equal(
  classes.has("spike-theme-dark"),
  true,
  "transparent host falls back to OS",
);
systemDark = false;
mediaCallback();
assert.equal(classes.has("spike-theme-dark"), false);
const before = mutations;
observerCallback();
spike.ensureDesign();
assert.equal(styles.length, 2);
assert.equal(
  mutations,
  before,
  "own class update must not cause mutation loop",
);
assert.equal(observerCount, 1, "one observer per loaded helper");
console.log("ok  JS syntax and live theme precedence");

function E(tag, attrs, children) {
  if (typeof attrs !== "object" || Array.isArray(attrs)) {
    children = attrs;
    attrs = {};
  }
  return {
    tag,
    attrs,
    children: [children].flat().filter((value) => value != null),
    appendChild(child) {
      this.children.push(child);
    },
    replaceChildren(...next) {
      this.children = next;
    },
  };
}
String.prototype.format = function (...values) {
  let index = 0;
  return this.replace(/%[sd]/g, () => String(values[index++]));
};
let killed, confirmation;
const connections = new Function(
  "view",
  "ui",
  "poll",
  "spike",
  "E",
  "_",
  "window",
  readFileSync(path.join(assets, "view/spike/connections.js"), "utf8"),
)(
  { extend: (value) => value },
  {
    showModal: (_title, children) => { confirmation = E('div', {}, children); },
    hideModal() {},
    createHandlerFn:
      (owner, method, ...args) =>
      () =>
        (typeof method === "string" ? owner[method] : method).apply(
          owner,
          args,
        ),
  },
  { add() {} },
  {
    decorate() {},
    formatBytes: String,
    formatCompactBytes: presentation.formatCompactBytes,
    statusError: (record, field = 'error') => record?.[field], errorText: () => "",
    connectionKill: async (id) => {
      killed = id;
      return {};
    },
    connectionsChanges: async () => ({ ok: false, http_status: 404 }),
    connections: async () => ({ live: [row], recent: [] }),
  },
  E,
  (value) => value,
  { location: { search: "" } },
);
const row = {
  id: 42,
  host: "2001:db8::1",
  port: 443,
  peer: "192.0.2.1",
  client: { device_name: "Mock client" },
  upload_bytes: 123,
  download_bytes: 456,
};
const rendered = connections.render({ event_namespace: "mock-runtime", live: [row], recent: [] });
function nodes(node) {
  return node && typeof node === "object"
    ? [node, ...node.children.flatMap(nodes)]
    : [];
}
const all = nodes(rendered);
const text = JSON.stringify(rendered);
for (const value of [
  "[2001:db8::1]:443",
  "Mock client",
  "Upload",
  "123",
  "Download",
  "456",
])
  assert.ok(text.includes(value), value);
assert.equal(all.filter((node) => node.tag === "details").length, 1);
assert.ok(all.some((node) => node.attrs.colspan === 6));
await all
  .find((node) => node.attrs["aria-label"] === "Kill connection 42")
  .attrs.click();
assert.equal(killed, undefined, 'opening confirmation preserves the connection');
await nodes(confirmation).find((node) => node.tag === 'button' && node.children.includes('Kill connection')).attrs.click();
assert.equal(killed, 42, "compact row retains the kill target");
console.log("ok  compact connection details and action binding");
