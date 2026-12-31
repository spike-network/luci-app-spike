import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../luci-app-spike/htdocs/luci-static/resources/", import.meta.url);
const helper = readFileSync(new URL("tools/spike_module_updates.js", root), "utf8");
const factory = new Function("baseclass", "_", helper)(
  { extend: (value) => value },
  (value) => value,
);

function fixture({ legacy = false } = {}) {
  const entries = new Map();
  const storage = {
    getItem: (key) => entries.get(key) || null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: (key) => entries.delete(key),
  };
  const context = {
    namespace: "mock-runtime",
    tasks: [],
    posts: 0,
    lost: false,
    disconnected: false,
    reply: null,
  };
  let serial = 0;
  const api = {
    modules: async () => ({ modules: [] }),
    moduleUpdateTasks: async () => {
      if (context.disconnected) throw new Error("mock-secret must not be displayed");
      return legacy
        ? { http_status: 404 }
        : {
            schema_version: 1,
            task_namespace: context.namespace,
            tasks: context.tasks,
          };
    },
    moduleUpdateStart: async (request) => {
      context.posts++;
      const saved = JSON.parse([...entries.values()][0]);
      assert.deepEqual(Object.keys(saved).sort(), ["id", "namespace", "phase"]);
      assert.equal(saved.phase, "submitting");
      assert.equal(saved.id, request.id);
      assert.equal(saved.namespace, request.task_namespace);
      if (context.reply) return context.reply;
      const task = {
        schema_version: 1,
        id: request.id,
        task_namespace: context.namespace,
        status: "running",
      };
      context.tasks.push(task);
      if (context.lost) throw new Error("mock receipt lost");
      return task;
    },
  };
  return {
    entries,
    storage,
    api,
    context,
    create: () => factory.create(api, storage, () => `mock-operation-${++serial}`),
  };
}

test("lost receipt recovers the same task after reopening without reposting or storing inputs", async () => {
  const f = fixture();
  f.context.lost = true;
  assert.equal(
    (await f.create().start({ name: "mock-module", url: "https://example.test/mock-secret" }))
      .phase,
    "unknown",
  );
  assert.doesNotMatch([...f.entries.values()][0], /mock-secret|example.test|url/);
  const reopened = f.create();
  assert.equal((await reopened.check()).phase, "running");
  assert.equal((await reopened.start({ "mock-module": true })).locked, true);
  assert.equal(f.context.posts, 1);
  f.context.tasks[0].status = "succeeded";
  assert.equal((await reopened.check()).locked, false);
});

test("namespace changes and failed reads retain the unknown result and guard dismissal", async () => {
  const f = fixture(),
    manager = f.create();
  await manager.start({ "mock-module": false });
  f.context.namespace = "mock-restarted";
  f.context.tasks = [];
  const unknown = await manager.check();
  assert.equal(unknown.phase, "unknown");
  assert.equal(unknown.canDismiss, true);
  f.context.disconnected = true;
  const failed = await manager.check();
  assert.equal(failed.locked, true);
  assert.equal(failed.canDismiss, false);
  assert.doesNotMatch(failed.error, /mock-secret/);
  await assert.rejects(manager.dismissUnknown());
  f.context.disconnected = false;
  assert.equal((await manager.dismissUnknown()).locked, false);
  assert.equal(f.context.posts, 1);
});

test("another active task prevents forgetting an unknown reference", async () => {
  const f = fixture(),
    manager = f.create();
  await manager.start({ "mock-module": false });
  f.context.namespace = "mock-restarted";
  f.context.tasks = [
    { schema_version: 1, id: "mock-other", task_namespace: f.context.namespace, status: "running" },
  ];
  assert.equal((await manager.check()).canDismiss, false);
  await assert.rejects(manager.dismissUnknown());
  assert.equal(f.context.posts, 1);
});

test("legacy inventory is not proof of success, and only explicit new actions submit", async () => {
  const f = fixture({ legacy: true });
  let legacyPosts = 0;
  const manager = f.create();
  await manager.start({ "mock-module": false }, async () => {
    legacyPosts++;
    throw new Error("mock lost receipt");
  });
  assert.equal((await f.create().check()).phase, "unknown");
  assert.equal(
    (
      await manager.start({}, async () => {
        legacyPosts++;
      })
    ).locked,
    true,
  );
  await manager.dismissUnknown();
  const success = await manager.start({ "mock-module": true }, async () => {
    legacyPosts++;
    return { ok: true };
  });
  assert.equal(success.phase, "succeeded");
  assert.equal(success.locked, false);
  assert.equal(legacyPosts, 2);
});

test("storage failure or corrupt references prevent submission", async () => {
  const f = fixture();
  const manager = factory.create(
    f.api,
    {
      ...f.storage,
      setItem() {
        throw new Error("mock storage denied");
      },
    },
    () => "mock-id",
  );
  assert.equal((await manager.start({ "mock-module": true })).locked, true);
  assert.equal(f.context.posts, 0);
  f.entries.set("spike.luci.module-update", "invalid JSON");
  const corrupt = f.create();
  assert.equal((await corrupt.start({ "mock-module": true })).locked, true);
  assert.equal(f.context.posts, 0);
  const unknown = await corrupt.check();
  assert.equal(unknown.phase, "unknown");
  assert.equal(unknown.canDismiss, true);
  assert.equal(unknown.queryFailed, false, "an unconfirmed reference is not a failed status query");
  assert.equal((await corrupt.dismissUnknown()).locked, false);
  assert.equal(f.entries.has("spike.luci.module-update"), false);
  assert.equal((await corrupt.start({ "mock-module": true })).phase, "running");
  assert.equal(f.context.posts, 1);
});

test("unreadable storage reports a storage error until a later check succeeds", async () => {
  const f = fixture();
  let denied = true;
  const manager = factory.create(f.api, {
    ...f.storage,
    getItem(key) {
      if (denied) throw new Error("mock storage denied");
      return f.storage.getItem(key);
    },
  });
  const failed = await manager.check();
  assert.match(failed.error, /storage/);
  assert.equal(failed.queryFailed, true);
  denied = false;
  assert.equal((await manager.check()).locked, false);
});

test("a task's own completion is reported before observing another running task", async () => {
  const f = fixture();
  const manager = f.create();
  const started = await manager.start({ "mock-module": true });
  f.context.tasks[0].status = "succeeded";
  f.context.tasks.push({
    schema_version: 1,
    id: "mock-other",
    task_namespace: "mock-runtime",
    status: "running",
  });
  const own = await manager.check();
  assert.equal(own.id, started.id);
  assert.equal(own.phase, "succeeded");
  assert.equal(own.locked, true);
  assert.equal(own.busy, true);
  const other = await manager.check();
  assert.equal(other.id, "mock-other");
  assert.equal(other.busy, false);
  f.context.tasks[1].status = "succeeded";
  assert.equal((await manager.check()).locked, false);
});

test("pending submission is not reclassified or submitted twice", async () => {
  const f = fixture();
  let finish;
  const original = f.api.moduleUpdateStart;
  f.api.moduleUpdateStart = async (request) => {
    const result = await original(request);
    await new Promise((resolve) => {
      finish = resolve;
    });
    return result;
  };
  const manager = f.create();
  const first = manager.start({ "mock-module": true });
  while (!finish) await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await manager.check()).phase, "submitting");
  assert.equal((await manager.start({ "mock-module": false })).locked, true);
  finish();
  await first;
  assert.equal(f.context.posts, 1);
});

test("definite rejection and terminal failure display only safe feedback", async () => {
  const f = fixture(),
    manager = f.create();
  f.context.reply = { http_status: 409, error: "mock-secret raw error" };
  let state = await manager.start({ "mock-module": false });
  assert.equal(state.phase, "failed");
  assert.equal(state.locked, false);
  assert.doesNotMatch(state.error, /mock-secret/);
  f.context.reply = null;
  await manager.start({ "mock-module": true });
  f.context.tasks[0].status = "failed";
  f.context.tasks[0].error = "mock-secret raw error";
  state = await manager.check();
  assert.equal(state.phase, "failed");
  assert.doesNotMatch(state.error, /mock-secret/);
});

test("a delayed response cannot overwrite another tab reference", async () => {
  const f = fixture();
  const original = f.api.moduleUpdateStart;
  f.api.moduleUpdateStart = async (request) => {
    const result = await original(request);
    f.entries.set(
      "spike.luci.module-update",
      JSON.stringify({ id: "mock-other-tab", namespace: "mock-runtime", phase: "running" }),
    );
    return result;
  };
  const state = await f.create().start({ "mock-module": true });
  assert.equal(state.locked, true);
  assert.equal(JSON.parse(f.entries.get("spike.luci.module-update")).id, "mock-other-tab");
});

test("module view disables mutations, preserves inventory and offers read-only recovery", async () => {
  const f = fixture();
  f.api.modules = async () => ({
    event_namespace: "engine-a", profile_ref: "effective",
    modules: [
      { name: "mock-module", source: "installed", enabled: true, editable: true },
      { name: "mock-module", source: "local", file: "nested/mock-module.sgmodule", enabled: false, editable: true },
      { name: "declared", source: "local", profile_declared: true, enabled: false, effective_enabled: true, editable: false },
      { name: "url", source: "installed", enabled: true, editable: true },
    ],
  });
  String.prototype.format ??= function (...values) {
    let i = 0;
    return this.replace(/%[sd]/g, () => String(values[i++]));
  };
  function E(tag, attrs, children) {
    if (children === undefined && (typeof attrs !== "object" || Array.isArray(attrs))) {
      children = attrs;
      attrs = {};
    }
    return {
      tag,
      attrs: attrs || {},
      children: Array.isArray(children) ? children : [children],
      isConnected: true,
      appendChild(child) {
        this.children.push(child);
      },
      replaceChildren(...next) {
        this.children = next;
      },
    };
  }
  const ui = {
    createHandlerFn:
      (self, name, ...args) =>
      () =>
        typeof name === "function" ? name.apply(self, args) : self[name](...args),
  };
  const api = { ...f.api, pageHeader: () => E("header"), decorate() {} };
  const timers = [];
  const page = new Function(
    "view",
    "ui",
    "spike",
    "moduleUpdates",
    "E",
    "_",
    "window",
    "setTimeout",
    "clearTimeout",
    readFileSync(new URL("view/spike/modules.js", root), "utf8"),
  )(
    { extend: (value) => value },
    ui,
    api,
    { create: () => f.create() },
    E,
    (v) => v,
    { localStorage: f.storage },
    (fn) => {
      timers.push(fn);
      return timers.length;
    },
    () => {},
  );
  page.render(await page.load());
  f.context.lost = true;
  await page.submit({ "mock-module": false });
  assert.equal(page.installButton.disabled, true);
  assert.equal(page.updates.state().phase, "running");
  f.context.disconnected = true;
  await page.observeTask();
  assert.match(JSON.stringify(page.taskBox), /Unable to check/);
  assert.match(JSON.stringify(page.listBox), /mock-module/);
  assert.equal(f.context.posts, 1);
  await page.observeTask(false);
  const scheduled = timers.length;
  await page.observeTask(false);
  assert.equal(timers.length, scheduled, "three failed queries stop automatic polling");
  f.context.disconnected = false;
  f.context.tasks[0].status = "succeeded";
  await page.observeTask();
  assert.equal(page.updates.state().phase, "succeeded");
  assert.equal(page.installButton.disabled, false);
  assert.equal(f.context.posts, 1, "manual retry never repeats the mutation");

  let submittedChanges = null;
  const origStart = f.api.moduleUpdateStart;
  f.api.moduleUpdateStart = async (request) => {
    submittedChanges = request.changes;
    return origStart(request);
  };
  const rows = page.listBox.children.at(-1).children.slice(1);
  const actions = row => row.children.at(-1).children.filter(node => node?.tag === "button");
  assert.deepEqual(actions(rows[0]).map(node => node.children[0]), ["Disable", "Uninstall"]);
  assert.deepEqual(actions(rows[1]).map(node => node.children[0]), ["Enable"]);
  assert.match(JSON.stringify(rows[2]), /Enabled · Declared by profile/);
  assert.deepEqual(actions(rows[2]), []);
  await actions(rows[1])[0].attrs.click();
  assert.deepEqual(submittedChanges, {
    source: "local", file: "nested/mock-module.sgmodule", enabled: true,
    profile_ref: "effective", event_namespace: "engine-a",
  });
  f.context.tasks.at(-1).status = "succeeded";
  await page.observeTask();
  await page.handleToggle(page.modules[0]);
  assert.deepEqual(submittedChanges, { name: "mock-module", enabled: false });
  f.context.tasks.at(-1).status = "succeeded";
  await page.observeTask();
  await page.handleToggle(page.modules[3]);
  assert.deepEqual(
    submittedChanges,
    { name: "url", enabled: false },
    "module toggle uses explicit { name, enabled } payload even for reserved keys",
  );
  f.api.moduleUpdateStart = origStart;

  page.root.isConnected = false;
  timers.at(-1)?.();
});
