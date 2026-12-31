import { presentation } from './fixtures/presentation.mjs';
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const relative = "luci-app-spike/htdocs/luci-static/resources/view/spike/profile.js";
const source = process.env.PROFILE_BASELINE_REF
  ? execFileSync("git", ["show", `${process.env.PROFILE_BASELINE_REF}:${relative}`], { encoding: "utf8" })
  : readFileSync(new URL("../" + relative, import.meta.url), "utf8");
String.prototype.format = function (...args) { let i = 0; return this.replace(/%s/g, () => args[i++]); };
const E = (tag, attrs, children) => typeof attrs === "object" && !Array.isArray(attrs)
  ? { tag, attrs, children } : { tag, attrs: {}, children: attrs };
function fixture() {
  const controls = {
    "spike-profile-select": { value: "mock.conf" },
    "spike-profile-text": { value: "draft content" },
    "spike-profile-new": { value: "new.conf" },
    "spike-profile-state": {},
  };
  const notifications = [], waits = [], calls = [];
  let modal, reloads = 0;
  let admission = { ok: true, operation_id: "123-456" };
  let completion = { operation_id: "123-456", result: "succeeded" };
  const ui = {
    addNotification: (_title, body, level) => notifications.push({ body, level }),
    showModal: (_title, children) => { modal = children; },
    hideModal() {},
    createHandlerFn: (owner, fn) => () => fn.call(owner),
  };
  const submit = async (...args) => { calls.push(args); return await admission; };
  const page = new Function("view", "ui", "spike", "document", "window", "E", "_", source)(
    { extend: (value) => value }, ui,
    { ...presentation, writeProfile: submit, createProfile: (...args) => submit("create", ...args), deleteProfile: submit,
      waitApply: async (id) => { waits.push(id); return await completion; },
      errorText: (result, fallback) => result?.error || fallback },
    { getElementById: (id) => controls[id] },
    { location: { reload: () => reloads++ } }, E, (text) => text,
  );
  Object.assign(page, { editorLoaded: true, editorDirty: true, editorName: "mock.conf", editorOriginal: "saved content" });
  return { page, controls, waits, calls, notifications,
    setAdmission(value) { admission = value; },
    setCompletion(value) { completion = value; },
    reloads: () => reloads,
    run(action) {
      if (action === "save") return page.handleSaveEditor();
      if (action === "create") return page.handleCreate();
      page.handleDelete();
      return modal[1].children[2].attrs.click();
    },
  };
}
for (const action of ["save", "create", "delete"]) {
  for (const admission of [
    { ok: false, busy: true, operation_id: "999-999", error: "another transition is active" },
    { ok: true, busy: true, operation_id: "999-999" },
    { ok: false, error: "not accepted" },
    { ok: true }, null,
  ]) {
    const f = fixture();
    f.setAdmission(admission);
    await f.run(action);
    assert.deepEqual(f.waits, [], `${action}: rejected/busy request must never wait for another operation`);
    assert.equal(f.page.editorDirty, true);
    assert.equal(f.page.editorOriginal, "saved content");
    assert.equal(f.controls["spike-profile-text"].value, "draft content");
    assert.equal(f.reloads(), 0);
    assert.ok(f.notifications.some(({ level }) => level === "danger"));
    assert.ok(!f.notifications.some(({ level }) => level === "info"));
  }
  for (const completion of [
    { operation_id: "999-999", result: "succeeded" },
    { operation_id: "123-456", result: "failed", message: "apply failed" },
  ]) {
    const f = fixture();
    f.setCompletion(completion);
    await f.run(action);
    assert.deepEqual(f.waits, ["123-456"]);
    assert.equal(f.page.editorDirty, true);
    assert.equal(f.reloads(), 0);
  }
  const f = fixture();
  let finish;
  f.setCompletion(new Promise((resolve) => { finish = resolve; }));
  const running = f.run(action);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(f.waits, ["123-456"]);
  assert.equal(f.page.editorDirty, true, "acceptance alone is not saved");
  finish({ operation_id: "123-456", result: "succeeded" });
  await running;
  assert.equal(f.page.editorDirty, false, `${action}: own success clears dirty`);
  assert.equal(f.reloads(), action === "save" ? 0 : 1);

  const changed = fixture();
  let completeChanged;
  changed.setCompletion(new Promise((resolve) => { completeChanged = resolve; }));
  const pending = changed.run(action);
  await new Promise((resolve) => setImmediate(resolve));
  changed.controls["spike-profile-text"].value = "newer unsaved draft";
  completeChanged({ operation_id: "123-456", result: "succeeded" });
  await pending;
  assert.equal(changed.page.editorDirty, true, `${action}: success cannot discard a newer draft`);
  assert.equal(changed.reloads(), 0);
}

for (const name of ["mock", "mock.conf", "reserved", ".hidden", "bad.conf.conf", "bad path"]) {
  const f = fixture();
  f.page.usedNames = new Set(["reserved.conf"]);
  f.controls["spike-profile-new"].value = name;
  await f.run("create");
  assert.deepEqual(f.calls, [], "invalid or occupied names must not be written");
}
{
  const f = fixture();
  f.controls["spike-profile-new"].value = " copy ";
  await f.run("create");
  assert.deepEqual(f.calls, [["create", "copy.conf", "draft content"]]);
}

async function subscriptionFixture() {
  const notifications = [], waits = [], calls = [], subOptions = {};
  let modal, reloads = 0;
  let admission = { ok: true, operation_id: "123-456" };
  let completion = { operation_id: "123-456", result: "succeeded" };
  const makeNode = (tag, attrs, children) => ({
    ...(typeof attrs === "object" && !Array.isArray(attrs)
      ? { tag, attrs, children } : { tag, attrs: {}, children: attrs }),
    querySelector: () => ({ addEventListener() {}, value: "" }),
  });
  const ui = {
    addNotification: (_title, body, level) => notifications.push({ body, level }),
    showModal: (_title, children) => { modal = children; },
    hideModal() {},
    createHandlerFn: (owner, fn) => () => fn.call(owner),
  };
  const submit = async (...args) => {
    calls.push(args);
    if (admission instanceof Error) throw admission;
    return await admission;
  };
  const stems = { cfg01: "mock A", cfg02: "另一个" };
  const form = {
    Map: class {
      section(_type, name) {
        return {
          cfgsections: () => Object.keys(stems),
          option: (_optType, optName) => {
            const opt = { section: {}, value() {}, formvalue: id => stems[id] };
            if (name === "subscription") subOptions[optName] = opt;
            return opt;
          },
        };
      }
      render() { return Promise.resolve(makeNode("div", {}, [])); }
    },
    NamedSection: "NamedSection",
    GridSection: "GridSection",
    ListValue: "ListValue",
    Flag: "Flag",
    Value: "Value",
    Button: "Button",
    DummyValue: "DummyValue",
  };
  const page = new Function("view", "form", "ui", "uci", "spike", "document", "window", "E", "_", source)(
    { extend: (value) => value },
    form,
    ui,
    { get: (_cfg, id) => stems[id] || "mock.conf" },
    {
      ...presentation,
      pageHeader: () => makeNode("div", {}, []),
      signal: () => makeNode("div", {}, []),
      decorate() {},
      subscriptionDiff: submit,
      updateSubscription: submit,
      subscriptionRollback: submit,
      waitApply: async (id) => { waits.push(id); return await completion; },
      errorText: (result, fallback) => result?.error || fallback,
    },
    { getElementById: () => null },
    {
      location: { reload: () => reloads++ },
      addEventListener() {},
      removeEventListener() {},
    },
    makeNode,
    (text) => text,
  );
  const rows = ["cfg01", "cfg02"];
  await page.render([
    null,
    { profiles: [{ name: "mock.conf" }] },
    { subscriptions: rows.map(id => ({ id, name: id, profile: id + ".conf", rollback_available: true })) },
  ]);
  return {
    waits, calls, notifications,
    setAdmission(value) { admission = value; },
    setCompletion(value) { completion = value; },
    reloads: () => reloads,
    subOptions,
    sort() { rows.reverse(); },
    run(action, index = 0) {
      const event = { type: "click" };
      if (action === "subscription-update")
        return subOptions._update.onclick(event, rows[index]);
      if (action === "subscription-diff")
        return subOptions._inspect.onclick(event, rows[index]);
      subOptions._rollback.onclick(event, rows[index]);
      assert.ok(modal[0].children.includes(rows[index] + ".conf"));
      rows.reverse(); // Sorting while the dialog is open must not change the target.
      return modal[1].children[2].attrs.click();
    },
  };
}

{
  const { subOptions } = await subscriptionFixture();
  assert.equal(subOptions._target.textvalue("cfg01"), "mock_A.conf");
  assert.equal(subOptions._target.textvalue("cfg02"), "_________.conf");
  assert.match(subOptions.name.validate("cfg02", "mock_A"), /mock_A.conf/);
  assert.equal(subOptions.name.validate("cfg02", "unique"), true);
}

for (const action of ["subscription-update", "subscription-diff", "subscription-rollback"]) {
  const f = await subscriptionFixture();
  f.sort();
  await f.run(action);
  await f.run(action, action === "subscription-rollback" ? 0 : 1);
  assert.deepEqual(f.calls, [["cfg02"], ["cfg01"]], action + " must use the clicked section ID");
}

for (const action of ["subscription-update", "subscription-rollback"]) {
  for (const admission of [
    { ok: false, busy: true, operation_id: "999-999", error: "another transition is active" },
    { ok: true, busy: true, operation_id: "999-999" },
    { ok: false, error: "not accepted" },
    { ok: true },
    null,
    new Error("mock-rpc-failure"),
  ]) {
    const f = await subscriptionFixture();
    f.setAdmission(admission);
    await f.run(action);
    assert.deepEqual(f.waits, [], `${action}: rejected/busy request must never wait for another operation`);
    assert.equal(f.reloads(), 0);
    assert.ok(f.notifications.some(({ level }) => level === "danger"));
    assert.ok(!f.notifications.some(({ level }) => level === "info"));
  }
  for (const completion of [
    { operation_id: "999-999", result: "succeeded" },
    { operation_id: "123-456", result: "failed", message: "apply failed" },
  ]) {
    const f = await subscriptionFixture();
    f.setCompletion(completion);
    await f.run(action);
    assert.deepEqual(f.waits, ["123-456"]);
    assert.equal(f.reloads(), 0);
    assert.ok(f.notifications.some(({ level }) => level === "danger"));
    assert.ok(!f.notifications.some(({ body }) => body.children === "Subscription downloaded and applied."));
  }
  const ok = await subscriptionFixture();
  ok.setCompletion({
    operation_id: "123-456", result: "succeeded", action_taken: "reload",
    subscription_result: action === "subscription-update" ? "updated" : "rolled_back",
  });
  await ok.run(action);
  assert.deepEqual(ok.waits, ["123-456"]);
  assert.equal(ok.reloads(), action === "subscription-rollback" ? 1 : 0);
  if (action === "subscription-update")
    assert.ok(ok.notifications.some(({ level, body }) => level === "info" && /downloaded and saved.*active configuration was applied/.test(body.children)));
}
console.log("Profile save/create/delete and subscription admission, operation identity and draft protection passed");

for (const [subscription_result, expected] of [
  ["disabled", /disabled.*No download/],
  ["unchanged", /unchanged/],
  ["updated", /downloaded and saved.*did not change/],
  ["replayed", /No new update/],
  [undefined, /unconfirmed/],
]) {
  const f = await subscriptionFixture();
  f.setCompletion({ operation_id: "123-456", result: "succeeded", action_taken: "none", subscription_result });
  await f.run("subscription-update");
  const final = f.notifications.at(-1).body.children;
  assert.match(final, expected);
  assert.doesNotMatch(final, /applied/i);
}
for (const [outcome, expected, dirty] of [
  [{ result: "succeeded", action_taken: "none" }, /saved.*did not change/, false],
  [{ result: "succeeded", action_taken: "restart" }, /saved and applied/, false],
  [{ result: "succeeded", action_taken: "stop" }, /Spike stopped/, false],
  [{ result: "failed", phase: "rolled_back" }, /rolled back/, true],
  [{ result: "failed", phase: "rollback_failed" }, /rollback failed/, true],
  [{ result: "idle" }, /unconfirmed/, true],
  [{ result: "succeeded", operation_id: "999-999" }, /unconfirmed/, true],
]) {
  const f = fixture();
  f.setCompletion({ operation_id: "123-456", message: "mock-secret", ...outcome });
  await f.run("save");
  assert.equal(f.page.editorDirty, dirty);
  assert.match(f.notifications.at(-1).body.children, expected);
  assert.doesNotMatch(JSON.stringify(f.notifications), /mock-secret/);
}

// Exercise the public form handler and polling loop with real RPC declarations.
const toolsSource = readFileSync(new URL("../luci-app-spike/htdocs/luci-static/resources/tools/spike.js", import.meta.url), "utf8");
function saveApplyFixture({ busy = false, noChanges = false, confirmation, failUci = false } = {}) {
  const id = "123-456";
  const calls = [], notices = [], listeners = new Map();
  const completion = Promise.withResolvers();
  const document = {
    addEventListener: (name, handler) => listeners.set(name, handler),
    removeEventListener: (name, handler) => { if (listeners.get(name) === handler) listeners.delete(name); },
  };
  const ui = {
    changes: { apply(checked) {
      calls.push(["apply", checked]);
      if (failUci) throw new Error("mock-secret");
      listeners.get("uci-applied")?.();
    } },
    addNotification: (_, body, level) => notices.push([body.children, level]),
  };
  let checks = 0;
  const rpc = { declare: ({ method }) => async (...args) => {
    calls.push([method, ...args]);
    if (method === "apply_reserve") return { ok: true, busy, operation_id: id };
    if (method === "apply_confirm") return confirmation || { ok: true, operation_id: id };
    assert.equal(method, "apply_status");
    assert.deepEqual(args, [id]);
    if (++checks === 1) return { operation_id: id, result: "running" };
    return completion.promise;
  } };
  const tools = new Function("baseclass", "rpc", "uci", "ui", "_", "E", "window", "document", toolsSource)(
    { extend: x => x }, rpc, { changes: async () => noChanges ? {} : { spike: [{}] } },
    ui, x => x, E, { setTimeout: fn => queueMicrotask(fn) }, document,
  );
  const pending = tools.handleSaveApply({ handleSave: async () => {} }, {}, "0");
  return { completion, pending, calls, notices, listeners };
}

for (const [outcome, text, options] of [
  [{ result: "succeeded", action_taken: "restart" }, /Configuration applied/],
  [{ result: "succeeded", action_taken: "none" }, /did not change/],
  [{ result: "failed", phase: "rolled_back" }, /rolled back/],
  [{ result: "failed", phase: "rollback_failed" }, /rollback failed/],
  [{ result: "failed" }, /apply failed/, { confirmation: { ok: false, error: "mock-secret" } }],
  [{ result: "failed" }, /apply failed/, { failUci: true }],
  [{ operation_id: "432-123", result: "succeeded" }, /unconfirmed/],
  [null, /unconfirmed/],
]) {
  const f = saveApplyFixture(options);
  let settled = false;
  f.pending.then(() => { settled = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false, "reservation alone must not complete a save");
  assert.deepEqual(f.calls.filter(([method]) => method === "apply_confirm"),
    options?.failUci ? [] : [["apply_confirm", "123-456"]]);
  if (options) assert.equal(f.notices[0][1], "warning");
  if (outcome) f.completion.resolve({ operation_id: "123-456", ...outcome });
  else f.completion.reject(new Error("mock-secret"));
  await f.pending;
  assert.equal(f.listeners.size, 0);
  assert.match(f.notices.at(-1)[0], text);
  assert.doesNotMatch(JSON.stringify(f.notices), /mock-secret/);
}
const busy = saveApplyFixture({ busy: true });
await busy.pending;
assert.deepEqual(busy.calls, [["apply_reserve"]]);
assert.equal(busy.notices[0][1], "danger");
const other = saveApplyFixture({ noChanges: true });
await other.pending;
assert.deepEqual(other.calls, [["apply", true]]);
console.log("Profile outcomes and operation-bound UCI confirmation, rollback and failure handling passed");
