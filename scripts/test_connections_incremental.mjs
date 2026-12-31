import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../luci-app-spike/htdocs/luci-static/resources/view/spike/connections.js", import.meta.url), "utf8");
const requests = [];
let responses = [];
let feeds = [];
const connections = new Function("view", "ui", "poll", "spike", "E", "_", "window", source)(
  { extend: (value) => value },
  { addNotification: (_, message) => { throw new Error(`unexpected notification ${JSON.stringify(message)}`); } },
  { add() {} },
  {
    statusError: (record, field = 'error') => record?.[field], errorText: (result) => result?.ok === false ? result.error : "",
    connectionsChanges: async (cursor) => {
      requests.push(`feed:${cursor}`);
      return feeds.shift();
    },
    connections: async (cursor) => {
      requests.push(cursor);
      return responses.shift();
    },
  },
  (tag, attrs, children) => ({ tag, attrs, children }),
  (value) => value,
  { location: { search: "" } },
);
connections.changesSupported = false; // legacy cursor path first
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

// Change feed: a core with refresh_model serves lists from a revisioned cursor.
connections.changesSupported = undefined;
const full = (id) => ({ id, host: `host-${id}.test`, port: 443, upload_bytes: 1, download_bytes: 2, duration_ms: 10 });
const feed = (extra) => ({ ok: true, schema_version: 1, cursor: "a-1-0-0", revision: 1, reset: false, live: [],
  removed_live_ids: [], live_stats: [], recent: [], recent_ids: [], ...extra });
connections.connectionData = { live: [], recent: [] };
feeds = [feed({ reset: true, live: [full(1), full(2)], recent: [full(7)], recent_ids: [7], cursor: "a-1-1-0" })];
await connections.refreshConnections();
assert.deepEqual(requests.splice(0), ["feed:"]);
assert.deepEqual(connections.connectionData.live.map((item) => item.id), [1, 2]);
assert.equal(connections.connectionData.changes_cursor, "a-1-1-0");

// Counters overwrite in place, removed ids drop, finished records join recent.
feeds = [feed({ cursor: "a-2-2-0", live: [full(3)], removed_live_ids: [1], recent: [full(1)], recent_ids: [1, 7],
  live_stats: [{ id: 2, upload_bytes: 50, download_bytes: 60, duration_ms: 99, modified: false },
    { id: 3, upload_bytes: 5, download_bytes: 6, duration_ms: 9, modified: true }] })];
await connections.refreshConnections();
assert.deepEqual(requests.splice(0), ["feed:a-1-1-0"]);
assert.deepEqual(connections.connectionData.live.map((item) => [item.id, item.upload_bytes, item.download_bytes]), [[2, 50, 60], [3, 5, 6]]);
assert.deepEqual(ids(), [1, 7]);
assert.equal(connections.connectionData.changes_cursor, "a-2-2-0");
assert.deepEqual(connections.connectionData.live.map((item) => item.modified), [false, true]);

// A changed engine must not apply counters to an old, same-numbered row.
connections.connectionData.event_namespace = "old";
connections.detailDisclosures = new Map([["2", { open: true }]]);
connections.expandedConnectionIds = new Set(["2"]);
feeds = [feed({ event_namespace: "new", live_stats: [{ id: 2 }] }),
  feed({ event_namespace: "new", reset: true, live: [full(2)] })];
await connections.refreshConnections();
assert.deepEqual(requests.splice(0), ["feed:a-2-2-0", "feed:"]);
assert.equal(connections.connectionData.event_namespace, "new");
assert.equal(connections.detailDisclosures.size, 0);
assert.equal(connections.expandedConnectionIds.size, 0);
assert.equal(connections.rates.get(2).upload, 100);
feeds = [feed({ event_namespace: "new", reset: true, live: [{ ...full(2), upload_bytes: 2 }] })];
await connections.refreshConnections();
assert.equal(connections.rates.get(2).upload, 200, "a reset starts a fresh speed sample");
assert.deepEqual(ids(), []);

// reset discards everything held.
feeds = [feed({ reset: true, cursor: "b-1-0-0", live: [full(9)], recent: [], recent_ids: [] })];
await connections.refreshConnections();
assert.deepEqual(connections.connectionData.live.map((item) => item.id), [9]);
assert.deepEqual(ids(), []);
requests.splice(0);

// A counter for an unknown record restarts from an empty cursor once.
feeds = [feed({ cursor: "b-2-0-0", live_stats: [{ id: 42, upload_bytes: 1, download_bytes: 1, duration_ms: 1, modified: false }] }),
  feed({ reset: true, cursor: "c-1-0-0", live: [full(10)] })];
await connections.refreshConnections();
assert.deepEqual(requests.splice(0), ["feed:b-1-0-0", "feed:"]);
assert.deepEqual(connections.connectionData.live.map((item) => item.id), [10]);

// An older core (404) falls back to the legacy calls and stops asking.
feeds = [{ ok: false, http_status: 404, error: "not found" }];
responses = [{ live: [], recent: [row(5)] }];
await connections.refreshConnections();
assert.deepEqual(requests.splice(0), ["feed:c-1-0-0", ""]);
assert.equal(connections.changesSupported, false);
responses = [{ live: [], recent: [row(6)] }];
await connections.refreshConnections();
assert.deepEqual(requests.splice(0), [""]);

const rpc = readFileSync(new URL("../luci-app-spike/root/usr/share/rpcd/ucode/luci.spike", import.meta.url), "utf8");
const start = rpc.indexOf("\tconnections: {");
const end = rpc.indexOf("\n\tdevices:", start);
assert.ok(start >= 0 && end > start);
let namespace = "engine-a";
const transport = (method, path, body, status, expected) => ({ method, path, status, expected });
const observed = new Function("call_api", "runtime_namespace",
  rpc.slice(rpc.indexOf("function observed_api_request("), rpc.indexOf("function throughput_task_id(")) +
  "return observed_api_request;")(transport, () => namespace);
const rpcHandler = (name) => new Function("call_api", "observed_api_request", "req_args", "sprintf", "match",
  "length", "type", "index", "chr", "throughput_task_id",
  "return ({" + rpc.slice(rpc.indexOf(`\t${name}: {`), rpc.indexOf("\n\t},\n", rpc.indexOf(`\t${name}: {`)) + 4) + "})." + name + ";")(
  transport, observed, (request) => request?.args || {}, (_, value) => String(value),
  (value, pattern) => value.match(pattern), (value) => value.length, (value) => typeof value,
  (value, item) => value.indexOf(item), String.fromCharCode, (id) => Number.isSafeInteger(Number(id)) && Number(id) > 0);
const read = (path) => ({ method: "GET", path, status: true, expected: namespace, event_namespace: namespace });
const changes = rpcHandler("connections_changes");
assert.deepEqual(changes.call({ args: { since: "1f-42-3-a" } }), read("/spike/connections/changes?since=1f-42-3-a"));
for (const cursor of [undefined, "", "zz-1", "1f", "1f-4&x=1", "1f-4/../x", "1f-4 2", "a".repeat(200)])
  assert.deepEqual(changes.call({ args: { since: cursor } }), read("/spike/connections/changes"), String(cursor));
assert.deepEqual(rpcHandler("refresh_summary").call(), { method: "GET", path: "/spike/refresh/summary", status: true, expected: undefined });
const handler = rpcHandler("connections");
assert.deepEqual(handler.call({ args: { recent_after: "1f-42" } }), read("/spike/connections?recent_after=1f-42"));
for (const cursor of [undefined, "", "1f", "x-1", "1f-4&limit=1", "1f-4/../x", "12345678901234567-1"])
  assert.deepEqual(handler.call({ args: { recent_after: cursor } }), read("/spike/connections"), String(cursor));
const kill = rpcHandler("connection_kill");
const request = { args: { id: "42", namespace } };
assert.deepEqual(kill.call(request), { ...read("/spike/connections/42"), method: "DELETE" });
namespace = "engine-b";
assert.equal(kill.call(request).http_status, 412);
namespace = null;
assert.equal(kill.call(request).http_status, 412);
console.log("incremental connections, runtime binding and RPC cursor validation passed");
