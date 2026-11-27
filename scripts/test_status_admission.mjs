import { presentation } from "./fixtures/presentation.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(process.env.SPIKE_STATUS_TEST_SOURCE ??
  new URL("../luci-app-spike/htdocs/luci-static/resources/view/spike/status.js", import.meta.url), "utf8");
const start = source.indexOf("  runTransition:");
const end = source.indexOf("\n  handleStart:", start);
assert.ok(start >= 0 && end > start);
const E = (tag, attrs, children) => ({ tag, attrs, children });
const actions = ["start", "stop", "restart", "reload", "profile-recover", "config-recover"];
const responses = [
  { result: { ok: false, busy: true, operation_id: "other" }, level: "warning" },
  { result: { ok: false, error: "fixture rejection" }, level: "danger" },
  { result: null, level: "danger" },
  { result: { ok: true }, level: "danger" },
  { result: { ok: true, operation_id: "" }, level: "danger" },
  { result: { ok: true, operation_id: "1000" } },
  { reject: true, level: "danger" },
];
for (const action of actions) for (const scenario of responses) {
  const notifications = [];
  let calls = 0, reloads = 0;
  const page = new Function("ui", "E", "_", "spike", "location",
    "return ({" + source.slice(start, end) + "});")(
    { addNotification: (...args) => notifications.push(args) }, E, (text) => text,
    { ...presentation, applySubmit: async (submitted) => {
      calls++;
      assert.equal(submitted, action);
      if (scenario.reject) throw new Error("fixture disconnection");
      return scenario.result;
    } }, { reload: () => reloads++ },
  );
  await page.runTransition(action);
  assert.equal(calls, 1, "unaccepted operations must not be retried automatically");
  assert.equal(reloads, scenario.level ? 0 : 1, action + ": only an accepted operation may navigate away");
  if (scenario.level) {
    assert.equal(notifications.at(-1)[2], scenario.level);
    assert.ok(notifications.at(-1)[1].attrs, action + ": error/warning notification must have non-empty message");
  }
  if (scenario.result?.busy) {
    assert.match(JSON.stringify(notifications), /This request was not submitted/);
  }
}
console.log("Lifecycle admission: six actions reject busy, missing IDs, errors and disconnections without navigation");
