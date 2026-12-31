import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../luci-app-spike/root/usr/share/rpcd/ucode/luci.spike", import.meta.url), "utf8");
const start = source.indexOf("function configuration_diff() {");
const end = source.indexOf("\nfunction configuration_diff_snapshot(", start);
assert.ok(start >= 0 && end > start);
// Execute the RPC wrapper's JavaScript-compatible subset, not a model of it.
// Ucode compilation and rpcd authorization remain separate target-platform gates.
const create = new Function("run", "trim", "match", "quote", "configuration_diff_snapshot", "SPIKE_APPLY",
  source.slice(start, end) + "\nreturn configuration_diff;");
for (const scenario of ["success", "copy_failure", "inspection_failure", "allocation_failure", "unexpected_path"]) {
  const calls = [];
  let inspected = false;
  const directory = "/tmp/spike-applied.ABC123";
  const run = (command) => {
    calls.push(command);
    if (command.startsWith("mktemp")) return {
      code: scenario === "allocation_failure" ? 1 : 0,
      stdout: scenario === "unexpected_path" ? "/tmp/unowned" : directory + "\n",
    };
    if (command.includes("snapshot-read")) return { code: scenario === "copy_failure" ? 1 : 0, stdout: "" };
    assert.equal(command, "rm -rf '" + directory + "'");
    return { code: 0, stdout: "" };
  };
  const inspect = (path) => {
    inspected = true;
    assert.equal(path, directory);
    if (scenario === "inspection_failure") throw new Error("mock-secret");
    return { ok: true, in_sync: false };
  };
  const result = create(run, (value) => value.trim(), (value, regex) => value.match(regex),
    (value) => "'" + value + "'", inspect, "/usr/libexec/spike-apply")();
  assert.equal(result.ok, scenario === "success");
  assert.equal(JSON.stringify(result).includes("mock-secret"), false);
  assert.equal(inspected, scenario === "success" || scenario === "inspection_failure");
  const ownsDirectory = scenario !== "allocation_failure" && scenario !== "unexpected_path";
  assert.equal(calls.some((command) => command.startsWith("rm -rf")), ownsDirectory);
}
console.log("applied snapshot RPC staging/error cleanup passed; Ucode/rpcd gate is separate");

const helperStart = source.indexOf("function config_value(");
const helperEnd = source.indexOf("\nfunction runtime_preview(", helperStart);
const snapStart = source.indexOf("function configuration_diff_snapshot(");
const snapEnd = source.indexOf("\n// Provider URLs", snapStart);
assert.ok(helperStart >= 0 && helperEnd > helperStart && snapStart >= 0 && snapEnd > snapStart);
const snapSource = (source.slice(helperStart, helperEnd) + "\n" + source.slice(snapStart, snapEnd))
  .replace(/for \(let (\w+) in /g, "for (let $1 of ");
const buildSnapshot = new Function(
  "cursor", "stat", "readfile", "run", "trim", "nonempty", "type", "length", "push", "sprintf",
  "keys", "sort", "substr", "runtime_preview", "ACTIVE_SOURCE_FINGERPRINT", "SPIKE_APPLY",
  snapSource + "\nreturn configuration_diff_snapshot;",
);
function makeCursor(data) {
  return {
    load: () => true,
    unload: () => true,
    get: (_cfg, _sec, key) => data.main[key],
    foreach: (_cfg, stype, cb) => {
      for (const item of data[stype] || []) cb(item);
    },
  };
}
const baseMain = {
  enabled: "1", profile: "example.conf", capture: "tproxy", dns_mode: "fake-ip",
  core_release_channel: "stable", apply_release_channel: "stable", apply_ready_timeout: "120",
};
const appliedData = {
  main: { ...baseMain },
  client_policy: [{ ".type": "client_policy", ".name": "cfg01", enabled: "1", source: "192.0.2.10/32", policy: "DIRECT" }],
  subscription: [{ ".type": "subscription", ".name": "cfg02", enabled: "1", name: "mock-sub", url: "https://mock-user:mock-secret@example.test/sub" }],
};
const desiredData = {
  main: { ...baseMain, dns_mode: "redir-host", core_release_channel: "beta", apply_release_channel: "dev", apply_ready_timeout: "180" },
  client_policy: [{ ".type": "client_policy", ".name": "cfg99", enabled: "1", source: "192.0.2.20/32", policy: "PROXY" }],
  subscription: [{ ".type": "subscription", ".name": "cfg98", enabled: "1", name: "mock-sub", url: "https://mock-user:mock-secret-2@example.test/sub2" }],
};
const runSnapshot = (desired, applied) => buildSnapshot(
  (dir) => makeCursor(dir ? applied : desired),
  () => ({ type: "file" }),
  () => "mock-fingerprint\n",
  () => ({ code: 0, stdout: "mock-fingerprint\n" }),
  (v) => v.trim(),
  (v, fb) => (v == null || v === "" ? fb : v),
  (v) => (v == null ? null : Array.isArray(v) ? "array" : typeof v),
  (v) => v.length,
  (list, item) => list.push(item),
  (fmt, ...args) => {
    if (fmt === "%J") return JSON.stringify(args[0]);
    let i = 0;
    return fmt.replace(/%[sd]/g, () => String(args[i++]));
  },
  (obj) => Object.keys(obj),
  (arr) => arr.slice().sort(),
  (str, startIdx, len) => str.substr(startIdx, len),
  () => null,
  "active.source.fingerprint",
  "/usr/libexec/spike-apply",
)("/tmp/spike-applied.MOCK01");

const diff = runSnapshot(desiredData, appliedData);
assert.equal(diff.ok, true);
assert.equal(diff.in_sync, false);
const byField = new Map(diff.changes.map((c) => [c.field, c]));
assert.deepEqual(byField.get("dns_mode"), { field: "dns_mode", before: "fake-ip", after: "redir-host", sensitive: false });
assert.deepEqual(byField.get("core_release_channel"), { field: "core_release_channel", before: "stable", after: "beta", sensitive: false });
assert.deepEqual(byField.get("apply_release_channel"), { field: "apply_release_channel", before: "stable", after: "dev", sensitive: false });
assert.deepEqual(byField.get("apply_ready_timeout"), { field: "apply_ready_timeout", before: "120", after: "180", sensitive: false });
assert.equal(byField.get("client_policy")?.sensitive, false);
assert.deepEqual(byField.get("subscription"), { field: "subscription", before: "1 entries", after: "1 entries", sensitive: true });
assert.equal(JSON.stringify(diff).includes("mock-secret"), false, "subscription diff must never expose URLs or credentials");

const synced = runSnapshot(appliedData, appliedData);
assert.equal(synced.ok, true);
assert.equal(synced.in_sync, true);
assert.deepEqual(synced.changes, []);
console.log("applied snapshot field and section diff coverage passed");

const controlChange = runSnapshot({ ...appliedData, main: {
  ...baseMain, api_tcp: "1", api_listen: "::1", api_token: "mock-secret",
} }, appliedData);
assert.equal(JSON.stringify(controlChange).includes("mock-secret"), false);
assert.deepEqual(controlChange.changes.find((c) => c.field === "api_token"),
  { field: "api_token", before: "unset", after: "configured", sensitive: true });
