import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../luci-app-spike/htdocs/luci-static/resources/view/spike/status.js", import.meta.url), "utf8");
const start = source.indexOf("  planLive:");
const end = source.indexOf("\n  runTransition:", start);
assert.ok(start >= 0 && end > start);

const calls = [];
let summary;
const goodMetrics = { uptime_seconds: 100, traffic: { download_bytes_per_second: 1, upload_bytes_per_second: 1 }, connections: { live: 1 } };
const goodOutbound = { mode: "rule" };
let metricsResult = goodMetrics;
let outboundResult = goodOutbound;
const spike = {
  status: async () => true,
  applyStatus: async () => ({ phase: "idle", result: "idle" }),
  refreshSummary: async () => { calls.push("summary"); return summary; },
  metrics: async () => { calls.push("metrics"); return metricsResult; },
  outbound: async () => { calls.push("outbound"); return outboundResult; },
  formatRate: (value) => `rate:${value}`, stateLabel: (value) => value,
};
const makePage = () => new Function("spike", "document", "location", "_", "humanDuration",
  "return ({" + source.slice(start, end) + "});")(
  spike, { getElementById: () => null }, { reload() { throw new Error("unexpected reload"); } }, (text) => text, (value) => String(value));
const page = makePage();

const fixture = JSON.parse(readFileSync(new URL("./fixtures/refresh-summary.json", import.meta.url), "utf8"));
const tick = async (value, target = page) => { summary = value; calls.length = 0; await target.refreshLiveStats(); return [...calls]; };

// Failed metrics/outbound RPCs must not be cached or advance liveMetricsAt when summary succeeds.
{
  const retryPage = makePage();
  metricsResult = { ok: false, error: "mock-metrics-error" };
  outboundResult = { ok: false, error: "mock-outbound-error" };
  assert.deepEqual(await tick(structuredClone(fixture), retryPage), ["summary", "metrics", "outbound"]);
  assert.equal(retryPage.liveMetrics, undefined);
  assert.equal(retryPage.liveMetricsAt, undefined);
  assert.equal(retryPage.liveOutbound, undefined);
  // Error-only objects (without ok: false) must also be retried.
  metricsResult = { error: "mock-metrics-error" };
  outboundResult = { error: "mock-outbound-error" };
  assert.deepEqual(await tick(structuredClone(fixture), retryPage), ["summary", "metrics", "outbound"]);
  assert.equal(retryPage.liveMetrics, undefined);
  assert.equal(retryPage.liveMetricsAt, undefined);
  assert.equal(retryPage.liveOutbound, undefined);
  // Once metrics succeeds while outbound still fails, only outbound retries.
  metricsResult = goodMetrics;
  outboundResult = { ok: false, error: "mock-outbound-error" };
  assert.deepEqual(await tick(structuredClone(fixture), retryPage), ["summary", "metrics", "outbound"]);
  assert.deepEqual(retryPage.liveMetrics, goodMetrics);
  assert.equal(typeof retryPage.liveMetricsAt, "number");
  assert.equal(retryPage.liveOutbound, undefined);
  outboundResult = goodOutbound;
  assert.deepEqual(await tick(structuredClone(fixture), retryPage), ["summary", "outbound"]);
  assert.deepEqual(retryPage.liveOutbound, goodOutbound);
  assert.deepEqual(await tick(structuredClone(fixture), retryPage), ["summary"]);
  // After steady state, a failed outbound refresh on event_sequence change retries next tick.
  const nextEvent = structuredClone(fixture);
  nextEvent.event_sequence++;
  outboundResult = { ok: false, error: "mock-transient" };
  assert.deepEqual(await tick(nextEvent, retryPage), ["summary", "outbound"]);
  assert.deepEqual(retryPage.liveOutbound, goodOutbound);
  outboundResult = { mode: "global" };
  assert.deepEqual(await tick(structuredClone(nextEvent), retryPage), ["summary", "outbound"]);
  assert.deepEqual(retryPage.liveOutbound, { mode: "global" });
  // After steady state, a failed 30s metrics renewal must not advance liveMetricsAt.
  retryPage.liveMetricsAt -= 31000;
  const staleAt = retryPage.liveMetricsAt;
  metricsResult = { ok: false, error: "mock-transient" };
  assert.deepEqual(await tick(structuredClone(nextEvent), retryPage), ["summary", "metrics"]);
  assert.equal(retryPage.liveMetricsAt, staleAt);
  assert.deepEqual(retryPage.liveMetrics, goodMetrics);
  metricsResult = goodMetrics;
  assert.deepEqual(await tick(structuredClone(nextEvent), retryPage), ["summary", "metrics"]);
  assert.ok(retryPage.liveMetricsAt > staleAt);
  outboundResult = goodOutbound;
}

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

// P1-6: transitioning pages must not reload every 5s when an operation is already running;
// non-transitioning pages must reload when an operation starts running.
{
  let reloads = 0;
  const makeTransitionPage = (transitioning) => {
    const target = new Function("spike", "document", "location", "_", "humanDuration",
      "return ({" + source.slice(start, end) + "});")(
      {
        ...spike,
        applyStatus: async () => ({ phase: "applying", result: "running" }),
      },
      { getElementById: () => null },
      { reload() { reloads++; } },
      (text) => text,
      (value) => (value == null ? "—" : String(value)),
    );
    target.transitioning = transitioning;
    return target;
  };
  const alreadyTransitioning = makeTransitionPage(true);
  await tick(structuredClone(fixture), alreadyTransitioning);
  assert.equal(reloads, 0, "transitioning page must not reload during live stats poll");

  const idlePage = makeTransitionPage(false);
  await tick(structuredClone(fixture), idlePage);
  assert.equal(reloads, 1, "idle page must reload when an operation starts running");
}

// P2-16: stopped service (or status RPC rejection) clears cached metrics, uptime, outbound and DOM.
{
  String.prototype.format ??= function (...values) {
    let index = 0;
    return this.replace(/%[sd]/g, () => String(values[index++]));
  };
  const elements = {
    "spike-live-state": { textContent: "", classList: { toggle() {} } },
    "spike-summary-service": { textContent: "" },
    "spike-summary-rates": { textContent: "" },
    "spike-summary-connections": { textContent: "" },
    "spike-runtime-uptime": { textContent: "" },
    "spike-summary-outbound": { textContent: "" },
  };
  let statusOutcome = () => Promise.resolve(true);
  const stoppedPage = new Function("spike", "document", "location", "_", "humanDuration",
    "return ({" + source.slice(start, end) + "});")(
    {
      ...spike,
      status: () => statusOutcome(),
      stateLabel: (value) => value == null ? "—" : value,
    },
    { getElementById: (id) => elements[id] || null },
    { reload() { throw new Error("unexpected reload"); } },
    (text) => text,
    (value) => (value == null ? "—" : String(value)),
  );
  await tick(structuredClone(fixture), stoppedPage);
  assert.deepEqual(stoppedPage.liveMetrics, goodMetrics);
  assert.deepEqual(stoppedPage.liveOutbound, goodOutbound);
  assert.ok(stoppedPage.liveMetricsAt > 0);
  assert.notEqual(stoppedPage.liveSeen, null);

  statusOutcome = () => Promise.resolve(false);
  await tick(structuredClone(fixture), stoppedPage);
  assert.equal(stoppedPage.liveMetrics, null);
  assert.equal(stoppedPage.liveMetricsAt, 0);
  assert.equal(stoppedPage.liveOutbound, null);
  assert.equal(stoppedPage.liveSeen, null);
  assert.equal(elements["spike-live-state"].textContent, "Stopped");
  assert.equal(elements["spike-summary-service"].textContent, "Stopped");
  assert.equal(elements["spike-summary-rates"].textContent, "—");
  assert.equal(elements["spike-summary-connections"].textContent, "— live connection(s)");
  assert.equal(elements["spike-runtime-uptime"].textContent, "—");
  assert.equal(elements["spike-summary-outbound"].textContent, "—");

  statusOutcome = () => Promise.resolve(true);
  await tick(structuredClone(fixture), stoppedPage);
  assert.deepEqual(stoppedPage.liveMetrics, goodMetrics);
  statusOutcome = () => Promise.reject(new Error("mock-rpc-down"));
  await tick(structuredClone(fixture), stoppedPage);
  assert.equal(stoppedPage.liveMetrics, null);
  assert.equal(stoppedPage.liveMetricsAt, 0);
  assert.equal(stoppedPage.liveOutbound, null);
  assert.equal(stoppedPage.liveSeen, null);
}

console.log("status live refresh: summary gating and older-core fallback passed");
