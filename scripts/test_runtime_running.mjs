import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// is_running must not mistake the init script (a shell named "spike") for the
// runtime, so it matches /proc/<pid>/exe. ucode is not available here: the
// ucode source is evaluated as JavaScript with mocked fs primitives, which is
// valid for the small subset these functions use.
const source = readFileSync(new URL("../luci-app-spike/root/usr/share/rpcd/ucode/luci.spike", import.meta.url), "utf8");
const start = source.indexOf("function spike_process_running() {");
const end = source.indexOf("\n// True for any directory entry", start);
assert(start >= 0 && end > start);
const body = source.slice(start, end)
  .replace("for (let name in lsdir('/proc') || [])", "for (const name of lsdir('/proc') ?? [])");

const build = (procs, socket) => new Function("lsdir", "readlink", "match", "stat", "SOCKET", "SPIKE_BIN", "run",
  body + "\nreturn is_running;")(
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
assert.equal(build(shell, true)(), true, "control socket should still count");
console.log("runtime running tests passed");
