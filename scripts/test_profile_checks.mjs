import { presentation } from "./fixtures/presentation.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL("../luci-app-spike/" + path, import.meta.url), "utf8");
const rpc = read("root/usr/share/rpcd/ucode/luci.spike");
const views = "htdocs/luci-static/resources/view/spike/";
String.prototype.format ??= function (...args) {
  let n = 0;
  return this.replace(/%[ds]/g, () => args[n++]);
};

function check(report, stderr = "", code = 0) {
  const scratch = "/tmp/spike-check-stderr.mock";
  const removed = [];
  const bindings = {
    type: value => Number.isInteger(value) ? "int" : Array.isArray(value) ? "array" : typeof value,
    MAX_PROFILE_BYTES: 2 ** 21, SPIKE_CTL: "/mock",
    run: command => command.startsWith("mktemp")
      ? { code: 0, stdout: scratch } : { code, stdout: report ? JSON.stringify(report) : "" },
    json: JSON.parse, int: Number, trim: x => x.trim(), nonempty: (x, fallback) => x || fallback,
    quote: x => x, length: x => x.length, min: Math.min, max: Math.max, push: (a, v) => a.push(v),
    match: (s, re) => s.match(re), readfile: (_, limit) => stderr.slice(0, limit),
    unlink: path => removed.push(path),
  };
  const runCheck = new Function(...Object.keys(bindings),
    rpc.slice(rpc.indexOf("function parse_json_output("), rpc.indexOf("function safe_profile_name("))
    + "\nreturn run_check_command;"
  )(...Object.values(bindings));
  const result = runCheck("/mock/draft");
  assert.deepEqual(removed, [scratch]);
  assert.doesNotMatch(JSON.stringify(result), /mock-secret/);
  return result;
}

function E(tag, attrs, children) {
  if (typeof attrs !== "object" || Array.isArray(attrs)) children = attrs;
  return { tag, children, appendChild(child) { this.children.push(child); } };
}
async function render(file, method, api) {
  let display;
  const node = { value: "", replaceChildren(...children) { display = children; } };
  const view = new Function("view", "spike", "document", "E", "_", read(views + file))(
    { extend: x => x }, { ...presentation, ...api }, { getElementById: () => node }, E, x => x,
  );
  await view[method]();
  return JSON.stringify(display);
}
const draft = result => render("profile.js", "handleCheck", { checkContent: async () => result });
const preview = result => render("diagnostics.js", "handlePreview", { reloadPreview: async () => result });

const report = { parsed: true, profile: "/mock-secret", validation_warnings: [], summary: {} };
assert.match(await draft(check(report)), /Draft is compatible/);
const yaml = await draft(check({
  ...report, validation_warning_count: 80,
  validation_warnings: Array.from({ length: 80 }, () => ({ line: 10, code: "yaml_conversion", message: "mock-secret" })),
  summary: { partial: 1, parse_only: 1, unsupported: 1 },
  capabilities: ["active", "partial", "parse-only", "unsupported"].map(status => ({
    status, subject: "mock-secret", line: 21, reason: "mock-secret",
  })),
}));
assert.doesNotMatch(yaml, /Draft is compatible|mock-secret/);
assert.match(yaml, /Line 10 · YAML conversion/);
assert.match(yaml, /16 additional warnings/);
assert.match(yaml, /Line 21 · Only part/);
assert.match(yaml, /no runtime effect/);
assert.match(yaml, /feature is unsupported/);
const partial = await draft(check({ ...report, summary: { partial: 1 } }));
assert.match(partial, /Draft needs attention/);
const legacy = await draft(check({ parsed: true }, "/mock-secret:7: warning: mock-secret"));
assert.match(legacy, /Line 7 · Profile validation warning/);
assert.doesNotMatch(legacy, /Draft is compatible|mock-secret/);
assert.match(await draft(check(report, "/mock-secret:6: error: mock-secret", 1)), /Line 6 · Profile validation failed/);

for (const [message, category, advice] of [
  ["rule references undefined policy `mock-secret`", "undefined_policy", "Unknown policy"],
  ["proxy group `mock-secret` references undefined policy `mock-secret`", "undefined_policy", "Unknown policy"],
  ["duplicate Proxy Group name `mock-secret`", "duplicate_policy", "Duplicate policy name"],
  ["proxy `mock-secret`: invalid port", "invalid_proxy", "Invalid proxy"],
  ["rule `DOMAIN` missing policy", "invalid_rule", "Invalid rule"],
]) {
  const result = check(report, "/mock-secret:2: warning: mock-secret\n/mock-secret:7: error: " + message +
    "\n/mock-secret:8: error: mock-secret", 1);
  assert.equal(result.error_code, category);
  assert.ok((await draft(result)).includes("Line 7 · " + advice));
}
assert.match(await draft(check(null, "/mock-secret: parse error: load /mock-secret", 1)), /Check the syntax/);
assert.match(await draft(check(null, "/mock-secret", 127)), /Verify the Spike installation/);
const unknown = await draft({ ok: false, error: "mock-secret", error_code: "mock-secret" });
assert.match(unknown, /Profile validation failed/);
assert.doesNotMatch(unknown, /mock-secret/);
const rejected = await render("profile.js", "handleCheck", { checkContent: async () => { throw new Error("mock-secret"); } });
assert.match(rejected, /Retry the check/);
assert.doesNotMatch(rejected, /mock-secret/);

const stage = new Function("req_args", "length", "MAX_PROFILE_BYTES", "run",
  "return ({" + rpc.slice(rpc.indexOf("\tcheck_content: {"), rpc.indexOf("\tlist_profiles: {")) +
  "}).check_content.call;")(req => req, x => x.length, 16, () => { throw new Error("mock-secret"); });
assert.match(await draft(stage({ content: "x".repeat(17) })), /exceeds 2 MiB/);
const unavailable = stage({ content: "mock-secret" });
assert.doesNotMatch(JSON.stringify(unavailable), /mock-secret/);
assert.match(await draft(unavailable), /write permissions/);

for (const result of [
  { ok: false, classification: "invalid", errors: [{ code: "invalid_candidate" }] },
  { ok: true, classification: "invalid" }, { ok: false, classification: "no_change" },
  { ok: true, classification: "hot_apply" }, { ok: true, classification: "no_change", errors: [{ code: "invalid_candidate" }] },
]) assert.doesNotMatch(await preview(result), /No effective runtime changes/);
assert.match(await preview({ ok: true, classification: "no_change" }), /No effective runtime changes/);
console.log("Profile check warnings, safe projections and invalid reload previews passed");
