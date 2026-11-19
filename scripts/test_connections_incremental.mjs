import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../luci-app-spike/htdocs/luci-static/resources/view/spike/connections.js", import.meta.url), "utf8");
const requests = [];
let responses = [];
const connections = new Function("view", "ui", "poll", "spike", "E", "_", "window", source)(
  { extend: (value) => value },
  { addNotification: (_, message) => { throw new Error(`unexpected notification ${JSON.stringify(message)}`); } },
  { add() {} },
  {
    statusError: (record, field = 'error') => record?.[field], errorText: (result) => result?.ok === false ? result.error : "",
    connections: async (cursor) => {
      requests.push(cursor);
      return responses.shift();
    },
  },
  (tag, attrs, children) => ({ tag, attrs, children }),
  (value) => value,
  { location: { search: "" } },
);
connections.updateFilterOptions = () => {};
connections.renderConnections = () => {};
const row = (id) => ({ id, host: `host-${id}.test`, port: 443, peer: "192.0.2.1" });
const ids = () => connections.connectionData.recent.map((item) => item.id);

connections.connectionData = { live: [], recent: [row(1)], recent_cursor: "a-1" };
responses = [{ live: [row(3)], recent: [row(2)], recent_cursor: "a-2", recent_ids: [2, 1] }];
await connections.refreshConnections();
assert.deepEqual(requests.splice(0), ["a-1"]);
assert.deepEqual(ids(), [2, 1]);
assert.deepEqual(connections.connectionData.live.map((item) => item.id), [3]);
assert.equal(connections.connectionData.recent_ids, undefined);
assert.equal(connections.connectionData.recent_cursor, "a-2");

// Records trimmed by the Core disappear without a full fetch.
responses = [{ live: [], recent: [], recent_cursor: "a-2", recent_ids: [2] }];
await connections.refreshConnections();
assert.deepEqual(requests.splice(0), ["a-2"]);
assert.deepEqual(ids(), [2]);

// An unknown listed record (for example a widened filter) triggers one full fetch.
responses = [
  { live: [], recent: [], recent_cursor: "a-2", recent_ids: [9, 2] },
  { live: [], recent: [row(9), row(2)], recent_cursor: "b-5" },
];
await connections.refreshConnections();
assert.deepEqual(requests.splice(0), ["a-2", ""]);
assert.deepEqual(ids(), [9, 2]);
assert.equal(connections.connectionData.recent_cursor, "b-5");

// A Core without cursors keeps receiving full lists.
responses = [{ live: [], recent: [row(4)] }, { live: [], recent: [row(5), row(4)] }];
await connections.refreshConnections();
await connections.refreshConnections();
assert.deepEqual(requests.splice(0), ["b-5", ""]);
assert.deepEqual(ids(), [5, 4]);

const rpc = readFileSync(new URL("../luci-app-spike/root/usr/share/rpcd/ucode/luci.spike", import.meta.url), "utf8");
const start = rpc.indexOf("\tconnections: {");
const end = rpc.indexOf("\n\tdevices:", start);
assert.ok(start >= 0 && end > start);
const handler = new Function("call_api", "req_args", "sprintf", "match",
  "return ({" + rpc.slice(start, end) + "}).connections;")(
  (method, path) => ({ method, path }),
  (request) => request?.args || {},
  (_, value) => String(value),
  (value, pattern) => value.match(pattern),
);
assert.deepEqual(handler.call({ args: { recent_after: "1f-42" } }), { method: "GET", path: "/spike/connections?recent_after=1f-42" });
for (const cursor of [undefined, "", "1f", "x-1", "1f-4&limit=1", "1f-4/../x", "12345678901234567-1"])
  assert.deepEqual(handler.call({ args: { recent_after: cursor } }), { method: "GET", path: "/spike/connections" }, String(cursor));

console.log("incremental recent connections merge and RPC cursor validation passed");
