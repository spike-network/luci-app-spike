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
