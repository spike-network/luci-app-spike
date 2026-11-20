import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../luci-app-spike/htdocs/luci-static/resources/view/spike/status.js", import.meta.url), "utf8");
const start = source.indexOf("  planLive:");
const end = source.indexOf("\n  runTransition:", start);
assert.ok(start >= 0 && end > start);

const calls = [];
let summary;
const spike = {
  status: async () => true,
  applyStatus: async () => ({ phase: "idle", result: "idle" }),
  refreshSummary: async () => { calls.push("summary"); return summary; },
  metrics: async () => { calls.push("metrics"); return { uptime_seconds: 100, traffic: { download_bytes_per_second: 1, upload_bytes_per_second: 1 }, connections: { live: 1 } }; },
  outbound: async () => { calls.push("outbound"); return { mode: "rule" }; },
  formatRate: (value) => `rate:${value}`, stateLabel: (value) => value,
};
const page = new Function("spike", "document", "location", "_", "humanDuration",
  "return ({" + source.slice(start, end) + "});")(
  spike, { getElementById: () => null }, { reload() { throw new Error("unexpected reload"); } }, (text) => text, (value) => String(value));

const fixture = JSON.parse(readFileSync(new URL("./fixtures/refresh-summary.json", import.meta.url), "utf8"));
const tick = async (value) => { summary = value; calls.length = 0; await page.refreshLiveStats(); return [...calls]; };

// First tick reads everything once; later ticks are one summary call.
assert.deepEqual(await tick(structuredClone(fixture)), ["summary", "metrics", "outbound"]);
assert.deepEqual(await tick(structuredClone(fixture)), ["summary"]);
assert.deepEqual(await tick(structuredClone(fixture)), ["summary"]);

// Counter movement alone costs nothing extra; an event refreshes the outbound mode only.
const moved = structuredClone(fixture);
moved.connections.revision++; moved.event_sequence++;
assert.deepEqual(await tick(moved), ["summary", "outbound"]);

// A runtime revision or namespace change refreshes everything.
const reloaded = structuredClone(moved);
reloaded.runtime_revision++;
assert.deepEqual(await tick(reloaded), ["summary", "metrics", "outbound"]);
const restarted = structuredClone(reloaded);
restarted.event_namespace = "mock-runtime-2";
assert.deepEqual(await tick(restarted), ["summary", "metrics", "outbound"]);

// Uptime metrics are renewed slowly.
page.liveMetricsAt -= 31000;
assert.deepEqual(await tick(structuredClone(restarted)), ["summary", "metrics"]);

// A transient summary failure reads the old way for that tick only.
assert.deepEqual(await tick({ ok: false, http_status: 503, error: "mock-secret" }), ["summary", "metrics", "outbound"]);
assert.notEqual(page.refreshModel, false);
assert.deepEqual(await tick(structuredClone(restarted)), ["summary", "metrics", "outbound"]);

// An older core (404) is remembered: no more summary calls, full reads each tick.
assert.deepEqual(await tick({ ok: false, http_status: 404, error: "not found" }), ["summary", "metrics", "outbound"]);
assert.equal(page.refreshModel, false);
assert.deepEqual(await tick(undefined), ["metrics", "outbound"]);
assert.deepEqual(await tick(undefined), ["metrics", "outbound"]);

console.log("status live refresh: summary gating and older-core fallback passed");
