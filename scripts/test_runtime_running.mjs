import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// is_running must not mistake the init script (a shell named "spike") for the
// runtime, so it matches /proc/<pid>/exe. ucode is not available here: the
// ucode source is evaluated as JavaScript with mocked fs primitives, which is
// valid for the small subset these functions use.
const source = readFileSync(new URL("../luci-app-spike/root/usr/share/rpcd/ucode/luci.spike", import.meta.url), "utf8");
const start = source.indexOf("function spike_process_running(generation) {");
const end = source.indexOf("\n// True for any directory entry", start);
assert(start >= 0 && end > start);
const body = source.slice(start, end)
  .replace("for (let name in lsdir('/proc') || [])", "for (const name of lsdir('/proc') ?? [])");

const build = (procs, socket, command = ["run"]) => new Function("readfile", "split", "chr", "index", "lsdir", "readlink", "match", "stat", "SOCKET", "SPIKE_BIN", "run",
  body + "\nreturn is_running;")(
  () => command.join("\0"), (value, delimiter) => value.split(delimiter), String.fromCharCode, (list, value) => list.indexOf(value),
  () => Object.keys(procs),
  path => procs[path.split("/")[2]],
  (value, pattern) => value.match(pattern),
  () => socket ? { type: "socket" } : null,
  "/run/spike/control.sock", "/usr/bin/spike",
  () => { throw new Error("pidof must not be used"); });

const shell = { 11: "/bin/busybox", 12: "/usr/sbin/rpcd" };
assert.equal(build(shell, false)(), false, "init script shell counted as the runtime");
assert.equal(build({ ...shell, 22: "/usr/bin/spike" }, false)(), true);
assert.equal(build({ ...shell, 22: "/usr/bin/spike (deleted)" }, false)(), true);
assert.equal(build({ ...shell, 33: undefined }, false)(), false);
assert.equal(build(shell, true)(), false, "an orphan socket cannot imply liveness");
assert.equal(build({ 12: "/usr/bin/spike" }, true, ["doctor"])(), false);
const identity = { generation: "first", namespace: "engine-a", gateway: true };
let running = true, stopping = false, marker = "first engine-a\n", current = identity.namespace;
const observe = new Function("control_connection", "spike_process_running", "is_running", "RUNTIME_DIR",
  "lstat", "path_exists", "readfile", "trim", "runtime_namespace",
  source.slice(source.indexOf("function gateway_observation()"), source.indexOf("function panel_request(")) + "return gateway_observation;")(
    () => identity, generation => running && generation === "first", () => running, "/mock",
    () => ({type:"file", size:marker.length}), () => stopping, () => marker, value => value.trim(), () => current);
assert.equal(observe().guard_ready, true);
for (marker of ["old engine-a", "first engine-b", "first", "first engine-a extra"])
  assert.equal(observe().guard_ready, false);
marker = "first engine-a";
stopping = true;
assert.equal(observe().guard_ready, false);
stopping = false;
current = "engine-b";
assert.equal(observe().guard_ready, false);
current = identity.namespace;
running = false;
assert.equal(observe().guard_ready, false);
assert.equal(observe().event_namespace, null);
console.log("runtime running tests passed");
