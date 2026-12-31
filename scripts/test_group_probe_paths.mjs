import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../luci-app-spike/htdocs/luci-static/resources/view/spike/groups.js", import.meta.url), "utf8");
const marker = "return view.extend({";
assert.equal(source.split(marker).length, 2);
const api = {};
const notices = [];
const page = new Function("view", "spike", "_", "ui", "E", source.replace(marker,
  marker + "__test: { latestTaskResults, memberTestPending, isDirectGroupProbeResult, paintLatency, groupMemberAction },"))(
  { extend: (page) => page }, api, (text) => text,
  { addNotification: (...args) => notices.push(args) }, (...args) => args);
const { latestTaskResults, memberTestPending, isDirectGroupProbeResult, paintLatency } = page.__test;
for (const kind of ["url-test", "fallback", "load-balance", "smart", "subnet"]) {
  const action = page.__test.groupMemberAction;
  assert.equal(action({ kind, selected: "Mock A" }, "Mock A"), "select", kind);
  assert.equal(action({ kind, selected: "Mock A", override_member: "Mock A" }, "Mock A"), "auto", kind);
  assert.equal(action({ kind, selected: "Mock A", override_member: "Mock A" }, "Mock B"), "select", kind);
}
assert.equal(page.__test.groupMemberAction({ kind: "other", selected: "Mock A" }, "Mock B"), "select");
assert.equal(page.__test.groupMemberAction({ kind: "mock-future", selected: "Mock A" }, "Mock B"), "none");
const direct = { member: "Leaf", paths: [["Outer", "Leaf"]], ok: true, latency_ms: 12, tested_at_unix_ms: 1 };
const nested = { member: "Leaf", paths: [["Outer", "Inner", "Leaf"]], ok: true, latency_ms: 90, tested_at_unix_ms: 2 };
const task = { id: 1, group: "Outer", status: "running", results: [direct, nested] };
assert.equal(latestTaskResults([task]).get("Outer\0Leaf").latency_ms, 12);
assert.equal(latestTaskResults([{ ...task, results: [nested] }]).size, 0);
assert.equal(memberTestPending([{ ...task, results: [nested] }], new Map(), "Outer", "Leaf"), true);
assert.equal(memberTestPending([task], new Map(), "Outer", "Leaf"), false);
assert.equal(latestTaskResults([{ ...task, results: [{ member: "Leaf", ok: true }] }]).size, 1);
assert.equal(isDirectGroupProbeResult("Outer", { ...direct, paths: null }), false);
assert.equal(isDirectGroupProbeResult("Outer", { ...direct, paths: [null] }), false);
assert.equal(isDirectGroupProbeResult("Outer", { ...direct, paths: [...nested.paths, ...direct.paths] }), true);
console.log("group probe path projection passed");

const format = Object.getOwnPropertyDescriptor(String.prototype, "format");
Object.defineProperty(String.prototype, "format", {
  configurable: true,
  value(...args) { let index = 0; return this.replace(/%[ds]/g, () => String(args[index++])); },
});
try {
  const button = { replaceChildren() { this.textContent = ""; } };
  const info = { name: "Leaf", type: "socks5", udp: true };
  const history = { ...direct, latency_ms: 99, tested_at_unix_ms: 100, udp_ok: true, udp_latency_ms: 88 };
  paintLatency(button, history, info, false);
  assert.equal(button.textContent, "");
  assert.equal(button.title, "Test");
  paintLatency(button, history, { ...info, last_test_ok: null, last_test_ms: null }, false);
  assert.equal(button.textContent, "");
  paintLatency(button, history, {
    ...info, last_test_ok: true, last_test_ms: 31, last_test_at_unix_ms: 20,
    last_udp_test_ok: false,
  }, false);
  assert.equal(button.textContent, "31ms");
  assert.equal(button.title, "31 ms · UDP fail");
  paintLatency(button, history, { ...info, last_udp_test_ok: true, last_udp_test_ms: 7 }, false);
  assert.equal(button.textContent, "");
  assert.equal(button.title, "Test · UDP 7 ms");
  paintLatency(button, history, undefined, false);
  assert.equal(button.textContent, "99ms", "legacy metadata-free responses retain task fallback");
  paintLatency(button, history, info, true);
  assert.equal(button.className, "spike-member-latency is-testing");
} finally {
  if (format) Object.defineProperty(String.prototype, "format", format);
  else delete String.prototype.format;
}

let groups = [{ name: "Outer", members: [] }, { name: "Dependent", members: [] }];
let reads = 0;
let failGroups = false;
api.groups = async () => {
  reads++;
  if (failGroups) throw new Error("mock unavailable");
  return { ok: true, event_namespace: "runtime", groups };
};
api.errorText = (error) => error.message;
const synced = [];
let paints = 0;
const mounted = {
  ...page, groups: [], tasks: [], testTargets: new Map(),
  syncGroupSelection: (name) => synced.push(name),
  syncTestState: () => paints++,
};
await mounted.refreshGroups("Outer");
assert.deepEqual(synced, ["Outer", "Dependent"], "selection invalidates dependent groups too");
assert.equal(paints, 1);
failGroups = true;
await assert.rejects(mounted.refreshGroups(""), /mock unavailable/);
assert.equal(mounted.groups, groups, "failed snapshots retain last-good health");
failGroups = false;

let releaseOlder;
api.groups = () => new Promise((resolve) => { releaseOlder = resolve; });
const older = mounted.refreshGroups("");
api.groups = async () => ({ ok: true, event_namespace: "runtime", groups });
await mounted.refreshGroups("");
releaseOlder({ groups: [{ name: "Obsolete" }] });
assert.equal(await older, false);
assert.equal(mounted.groups, groups, "late reads cannot resurrect old health");

let taskSnapshot = { id: 8, task_namespace: "mock-process", group: "Outer", status: "running", completed: 0, results: [] };
api.groupTestTasks = async () => ({ ok: true, event_namespace: "runtime", task_namespace: "mock-process", tasks: [taskSnapshot] });
api.groups = async () => {
  reads++;
  if (failGroups) throw new Error("mock unavailable");
  return { ok: true, event_namespace: "runtime", groups };
};
await mounted.refreshTasks();
const beforeProgress = reads;
taskSnapshot = { ...taskSnapshot, completed: 1, results: [direct], update_sequence: 2 };
failGroups = true;
await mounted.refreshTasks();
assert.equal(reads, beforeProgress + 1);
assert.equal(mounted.groupHealthRefreshNeeded, true);
assert.equal(notices.length, 1);
failGroups = false;
await mounted.refreshTasks();
assert.equal(reads, beforeProgress + 2, "unchanged task retries the failed current-state read");
assert.equal(mounted.groupHealthRefreshNeeded, false);
await mounted.refreshTasks();
assert.equal(reads, beforeProgress + 2, "unchanged progress does not amplify group reads");
taskSnapshot = { ...taskSnapshot, status: "completed", update_sequence: 3 };
await mounted.refreshTasks();
assert.equal(reads, beforeProgress + 3);
const previous = mounted.tasks;
api.groupTestTasks = async () => ({ ok: false, event_namespace: "runtime", tasks: [] });
await mounted.refreshTasks();
assert.equal(mounted.taskReadFailed, true);
assert.equal(mounted.tasks, previous);
api.groupTestTasks = async () => ({ ok: true, event_namespace: "runtime", task_namespace: "other", tasks: [taskSnapshot] });
await mounted.refreshTasks();
assert.equal(mounted.tasks, previous, "inconsistent task namespace must not replace the last successful list");
api.groups = async () => ({ ok: false, event_namespace: "runtime", groups: [] });
await assert.rejects(mounted.refreshGroups(""), /Unable/);
assert.equal(mounted.groups, groups);
api.groupTestTasks = async () => ({ ok: true, event_namespace: "new", task_namespace: "next", tasks: [] });
api.groups = async () => ({ ok: false, event_namespace: "new" });
await mounted.refreshTasks();
assert.deepEqual(mounted.groups, []);
assert.deepEqual(mounted.tasks, []);
api.groups = async () => ({ ok: true, event_namespace: "new", groups });
await mounted.refreshTasks();
assert.equal(mounted.groups, groups);
assert.equal(mounted.groupReadFailed, false);
assert.equal(mounted.taskReadFailed, false);
console.log("current group health authority, refresh ordering and retry passed");
