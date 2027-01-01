import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { presentation } from "./fixtures/presentation.mjs";

const source = readFileSync(new URL("../luci-app-spike/htdocs/luci-static/resources/view/spike/status.js", import.meta.url), "utf8");
const start = source.indexOf("  planLive:");
const end = source.indexOf("\n  runTransition:", start);
assert.ok(start >= 0 && end > start);

const calls = [];
let summary;
const goodMetrics = { event_namespace: "mock-runtime", uptime_seconds: 100, traffic: { download_bytes_per_second: 1, upload_bytes_per_second: 1 }, connections: { live: 1 } };
const goodOutbound = { event_namespace: "mock-runtime", mode: "rule" };
let metricsResult = goodMetrics;
let outboundResult = goodOutbound;
const spike = {
  gatewayStatus: async () => ({ ok: true, running: true, event_namespace: summary?.event_namespace || "mock-runtime" }),
  ready: async () => ({ ok: true, status: "ready", checks: [], event_namespace: "mock-runtime" }),
  applyStatus: async () => ({ phase: "idle", result: "idle" }),
  refreshSummary: async () => { calls.push("summary"); return summary; },
  metrics: async () => { calls.push("metrics"); return { ...metricsResult, event_namespace: summary?.event_namespace || "mock-runtime" }; },
  outbound: async () => { calls.push("outbound"); return { ...outboundResult, event_namespace: summary?.event_namespace || "mock-runtime" }; },
  formatRate: presentation.formatRate, stateLabel: (value) => value,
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
  assert.deepEqual(retryPage.liveOutbound, { event_namespace: "mock-runtime", mode: "global" });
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
      gatewayStatus: async () => ({ ok: true, running: await statusOutcome(), event_namespace: "mock-runtime" }),
      stateLabel: (value) => value == null ? "—" : value,
    },
    { getElementById: (id) => elements[id] || null },
    { reload() { throw new Error("unexpected reload"); } },
    (text) => text,
    (value) => (value == null ? "—" : String(value)),
  );
  await tick(structuredClone(fixture), stoppedPage);
  assert.deepEqual(stoppedPage.liveMetrics, goodMetrics);
  assert.equal(
    elements["spike-summary-rates"].textContent,
    "0.2\u00a0KB/s\u00a0↓\u00a0· 0.1\u00a0KB/s\u00a0↑",
  );
  assert.deepEqual(stoppedPage.summaryRates({
    download_bytes_per_second: 524288, upload_bytes_per_second: 4194304,
  }).split(" "), ["512\u00a0KB/s\u00a0↓\u00a0·", "4\u00a0MB/s\u00a0↑"]);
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

// Exercise the complete view so a process change must update the action controls too.
class MockNode {
  constructor(tag, attrs, children) {
    this.tag = tag;
    this.attrs = attrs;
    this.children = [children].flat();
    this.classList = { toggle() {} };
  }
  appendChild(node) { this.children.push(node); }
  replaceChildren(...nodes) { this.children = nodes; }
}
const E = (tag, attrs = {}, children) => {
  if (typeof attrs !== "object" || Array.isArray(attrs) || attrs instanceof MockNode) {
    children = attrs;
    attrs = {};
  }
  if (attrs.class === "spike-action-row") serviceActions = children;
  return new MockNode(tag, attrs, children);
};
let rendered;
let configurationLabel;
let serviceActions;
const documentMock = {
  createTextNode: String, getElementById: () => null,
  querySelector: () => ({ parentNode: { replaceChild: node => { rendered = node; } } }),
};
let gateway = { ok: true, running: true, event_namespace: "mock-runtime",
  enabled: true, guard_expected: true, guard_ready: false };
let readiness = { ok: true, status: "ready", checks: [], event_namespace: "mock-runtime" };
const eventCalls = [];
let eventRows = [], failedSeverity;
const liveApi = {
  ...presentation,
  ...spike, gatewayStatus: async () => gateway, ready: async () => readiness,
  version: async () => ({ version: "mock", running: true }), settingsSummary: async () => ({ enabled: true }),
  runtimeStatus: async () => null, configurationDiff: async () => null, policies: async () => null,
  events: async (limit, category, severity, excludeLogs) => {
    assert.equal(excludeLogs, true);
    assert.equal(category, "");
    assert.equal(limit, 30);
    eventCalls.push(severity);
    if (failedSeverity === severity) return { ok: false };
    return { ok: true, event_namespace: gateway.event_namespace, events: eventRows };
  },
  eventSummary: event => event.summary, formatBytes: String, pageHeader: () => E("div"),
  signal(value, label) {
    if (label === "Configuration") configurationLabel = value;
    return E("span");
  },
};
const actual = new Function("view", "spike", "E", "_", "ui", "L", "poll", "Node", "document", source)(
  { extend: value => value }, liveApi, E, value => value, { createHandlerFn: () => () => {} },
  { url: String, bind: (fn, owner) => fn.bind(owner) }, { add() {} }, MockNode, documentMock);
await actual.handleRefresh();
assert.match(JSON.stringify(rendered), /btn-stop/);
assert.match(actual.healthNode.textContent, /Readiness ready · Gateway guard Not ready · Enabled at boot/);
assert.deepEqual(eventCalls.splice(0), ["warning", "error"]);
eventRows = [
  { sequence: 4, kind: "log", severity: "error", summary: "ordinary log" },
  { sequence: 1, kind: "provider", severity: "warning", summary: "first failure" },
  { sequence: 2, kind: "capture", severity: "error", summary: "second failure" },
];
gateway.guard_ready = true;
readiness = { ...readiness, status: "degraded", checks: [{ name: "provider", status: "degraded", reason: "mock_failure" }] };
await tick(fixture, actual);
assert.deepEqual(eventCalls.splice(0), ["warning", "error"]);
assert.doesNotMatch(JSON.stringify(actual.problemNode), /ordinary log/);
assert.match(JSON.stringify(actual.problemNode), /second failure.*first failure/);
await tick(fixture, actual);
assert.deepEqual(eventCalls, [], "steady summaries skip the severity reads");
const next = { ...fixture, event_sequence: fixture.event_sequence + 1 };
eventRows = [];
failedSeverity = "error";
await tick(next, actual);
assert.deepEqual(eventCalls.splice(0), ["warning", "error"]);
assert.match(JSON.stringify(actual.problemNode), /Unable to update.*second failure/);
failedSeverity = null;
await tick(next, actual);
assert.deepEqual(eventCalls.splice(0), ["warning", "error"], "failed observations retry on the next tick");
assert.deepEqual(actual.problemNode.children, []);
assert.match(actual.healthNode.textContent, /degraded · Gateway guard Ready/);
assert.match(JSON.stringify(actual.alertsNode), /mock_failure/);
readiness = { ...readiness, ok: false, status: "not_ready" };
await tick(fixture, actual);
assert.match(actual.healthNode.textContent, /not_ready/);
gateway.enabled = false;
readiness.event_namespace = "obsolete";
await tick(fixture, actual);
assert.match(actual.healthNode.textContent, /Readiness Unavailable.*Disabled at boot/);
assert.doesNotMatch(JSON.stringify(actual.alertsNode), /mock_failure/);
gateway.running = false;
await tick(fixture, actual);
assert.doesNotMatch(JSON.stringify(rendered), /btn-stop/);
assert.match(JSON.stringify(rendered), /btn-start/);
assert.match(actual.healthNode.textContent, /Gateway guard Inactive/);
console.log("process, readiness, runtime checks, guard, saved setting and lifecycle controls refresh independently");

const data = await actual.load();
for (const profile of [false, true]) {
  for (const configuration of [false, true]) {
    data[7] = { result: "idle", profile_recovery_pending: profile, configuration_recovery_pending: configuration };
    serviceActions = undefined;
    actual.render(data);
    // LuCI stringifies non-node array entries, including absent recovery buttons.
    assert.ok(serviceActions.every(child => child instanceof MockNode));
    const ids = serviceActions.map(child => child.attrs.id);
    assert.equal(ids.includes("btn-profile-recover"), profile);
    assert.equal(ids.includes("btn-configuration-recover"), configuration);
  }
}
data[7] = { result: "idle" };
for (const [diff, label] of [
  [null, "Unavailable"],
  [{ ok: false, error: "mock-error" }, "Unavailable"],
  [{ ok: true, in_sync: false, source_error: "mock-error" }, "Unavailable"],
  [{ ok: true, in_sync: true, changes: [] }, "In sync"],
  [{ ok: true, in_sync: false, changes: [{ field: "profile_source", before: "applied", after: "modified" }] }, "Apply required"],
]) {
  data[8] = diff;
  configurationLabel = undefined;
  actual.render(data);
  assert.equal(configurationLabel, label);
}
assert.match(JSON.stringify(actual.alertsNode), /Review Profile/);
