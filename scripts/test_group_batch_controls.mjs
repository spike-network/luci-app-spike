import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (path) => readFileSync(new URL("../luci-app-spike/" + path, import.meta.url), "utf8");
const rpcSource = read("root/usr/share/rpcd/ucode/luci.spike");
const batchModule = new Function(
  "baseclass",
  read("htdocs/luci-static/resources/tools/spike_group_batch.js"),
)({ extend: (value) => value });
let namespace = "mock-runtime",
  complete = false,
  failStart = false,
  hold,
  release;
const requests = [],
  tasks = new Map();
let taskID = 0;
const groups = [
  { name: "mock-one", kind: "select", members: ["mock-match", "mock-extra"] },
  { name: "mock-two", kind: "select", members: ["mock-match", "mock-other"] },
  { name: "mock-hidden", kind: "select", hidden: true, members: ["mock-match"] },
  { name: "mock-busy", kind: "select", members: ["mock-match"] },
];
const callApi = (method, path, body, includeStatus, expected) => {
  requests.push({ method, path, body, expected });
  if (expected && expected !== namespace) return { ok: false, http_status: 412 };
  if (path === "/spike/groups") return { revision: 7, groups };
  if (method === "POST") {
    assert.equal(path, "/spike/group-tests");
    assert.deepEqual(Object.keys(body), ["group"]);
    if (expected !== undefined) assert.equal(expected, namespace);
    if (failStart)
      return { ok: false, http_status: 503, error: "mock-secret https://example.test/mock" };
    const task = {
      id: ++taskID,
      revision: 7,
      group: body.group,
      status: "running",
      completed: 0,
      total: 2,
      results: [],
      created_at_unix_ms: taskID,
      task_namespace: "mock-tasks",
      update_sequence: 1,
    };
    tasks.set(task.id, task);
    return structuredClone(task);
  }
  const task = tasks.get(Number(path.split("/").at(-1)));
  assert.ok(task);
  if (expected !== undefined) assert.equal(expected, namespace);
  return structuredClone(
    method === "DELETE" || complete
      ? {
          ...task,
          status: method === "DELETE" ? "cancelled" : "completed",
          completed: 2,
          update_sequence: 2,
        }
      : task,
  );
};
const observed = new Function(
  "call_api",
  "runtime_namespace",
  rpcSource.slice(
    rpcSource.indexOf("function observed_api_request("),
    rpcSource.indexOf("\nfunction throughput_task_id("),
  ) + "\nreturn observed_api_request;",
)(callApi, () => namespace);
const handlers = {};
for (const name of ["group_test_context", "group_test", "group_test_task", "group_test_cancel"]) {
  const block = rpcSource.match(new RegExp("\\t" + name + ": \\{[\\s\\S]*?\\n\\t\\},"))[0];
  handlers[name] = new Function(
    "req_args",
    "observed_api_request",
    "call_api",
    "type",
    "match",
    "sprintf",
    "throughput_task_id", "index", "chr",
    "return ({" + block + "})." + name + ".call;",
  )(
    (request) => request.args,
    observed,
    callApi,
    (value) => typeof value,
    (value, pattern) => typeof value === "string" && value.match(pattern),
    (_format, value) => String(value),
    (value) => /^[1-9][0-9]{0,15}$/.test(value) && Number(value) <= Number.MAX_SAFE_INTEGER,
    (value, item) => value.indexOf(item), String.fromCharCode,
  );
}
const bridge = new Function(
  "baseclass",
  "rpc",
  read("htdocs/luci-static/resources/tools/spike.js"),
)(
  { extend: (value) => value },
  {
    declare:
      (spec) =>
      async (...values) => {
        const result = structuredClone(
          handlers[spec.method]({
            args: Object.fromEntries((spec.params || []).map((key, index) => [key, values[index]])),
          }),
        );
        if (spec.method === "group_test" && hold) {
          release = hold.resolve;
          await hold.promise;
        }
        return result;
      },
  },
);
const previousFormat = String.prototype.format;
String.prototype.format = function (...args) {
  let index = 0;
  return this.replace(/%[sd]/g, () => String(args[index++]));
};
class Node {
  constructor(tag, attrs, children) {
    this.tag = tag;
    this.attrs = attrs;
    this.children = [];
    this.isConnected = true;
    this.dataset = {};
    this.className = attrs.class || "";
    this.classList = {
      contains: (value) => this.className.split(/\s+/).includes(value),
      toggle: (value, on) => {
        const names = new Set(this.className.split(/\s+/).filter(Boolean));
        if (on) names.add(value);
        else names.delete(value);
        this.className = [...names].join(" ");
      },
    };
    for (const [key, value] of Object.entries(attrs))
      if (key.startsWith("data-")) this.dataset[key.slice(5)] = value;
    this.replaceChildren(...[children].flat().filter((value) => value != null));
  }
  appendChild(node) {
    this.children.push(node);
  }
  replaceChildren(...nodes) {
    this.children = nodes;
  }
  addEventListener() {}
  setAttribute(key, value) {
    this.attrs[key] = value;
  }
  removeAttribute(key) {
    delete this.attrs[key];
  }
  querySelectorAll(selector) {
    return descendants(this)
      .slice(1)
      .filter((node) => selector.startsWith(".") && node.classList.contains(selector.slice(1)));
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}
const descendants = (root) =>
  root instanceof Node ? [root, ...root.children.flatMap(descendants)] : [];
const E = (tag, attrs = {}, children) => {
  if (typeof attrs !== "object" || Array.isArray(attrs) || attrs instanceof Node) {
    children = attrs;
    attrs = {};
  }
  return new Node(tag, attrs, children);
};
let modal;
const ui = {
  showModal(_title, children) {
    modal = E("div", children);
  },
  hideModal() {
    modal = null;
  },
  addNotification() {},
};
const page = new Function(
  "view",
  "spike",
  "groupBatch",
  "E",
  "_",
  "ui",
  "poll",
  "L",
  "window",
  read("htdocs/luci-static/resources/view/spike/groups.js"),
)(
  { extend: (value) => value },
  { ...bridge, decorate() {}, statusError: (record, field = 'error') => record?.[field], errorText: (value) => value?.error || "" },
  batchModule,
  E,
  (text) => text,
  ui,
  { add() {} },
  { bind: (fn, owner) => fn.bind(owner) },
  {
    localStorage: {
      getItem() {
        return null;
      },
      setItem() {},
    },
  },
);
const data = () => [
  { ok: true, event_namespace: namespace, revision: 7, groups },
  {
    ok: true, task_namespace: "mock-tasks", event_namespace: namespace,
    tasks: [{ id: 99, task_namespace: "mock-tasks", revision: 7, group: "mock-busy", status: "running", results: [] }],
  },
];
const find = (id) => descendants(page.root).find((node) => node.attrs.id === id);
const settle = async (condition) => {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  assert.fail("mock page did not settle");
};
try {
  page.root = page.render([{ok: false}, {ok: false}]);
  const retry = descendants(page.readWarning).find(node => node.tag === "button");
  assert.ok(retry, "initial failure offers a read-only retry");
  page.root = page.render(data());
  await settle(() => page.batch.ready);
  assert.ok(
    requests.every((request) => request.method === "GET"),
    "opening a page must not start tests",
  );
  const search = descendants(page.root).find((node) => node.attrs.type === "search");
  search.attrs.input({ target: { value: "mock-match" } });
  find("spike-batch-start").attrs.click();
  find("spike-batch-start").attrs.click();
  await settle(() => !page.batch.starting);
  assert.deepEqual(
    requests.filter((request) => request.method === "POST").map((request) => request.body.group),
    ["mock-one"],
  );
  complete = true;
  await page.batch.poll();
  await settle(() => !page.batch.starting);
  await page.batch.poll();
  assert.deepEqual(
    requests.filter((request) => request.method === "POST").map((request) => request.body.group),
    ["mock-one", "mock-two"],
  );
  assert.equal(page.batch.done, 2);
  assert.equal(find("spike-batch-start").attrs.disabled, false);
  complete = false;
  let resolve;
  hold = { promise: new Promise((done) => (resolve = done)), resolve: () => resolve() };
  find("spike-batch-start").attrs.click();
  await settle(() => release != null);
  find("spike-batch-cancel").attrs.click();
  assert.equal(requests.filter((request) => request.method === "DELETE").length, 0);
  release();
  release = null;
  hold = null;
  await settle(() => !page.batch.running);
  assert.equal(requests.filter((request) => request.method === "DELETE").length, 1);
  assert.equal(requests.filter((request) => request.method === "POST").length, 3);
  failStart = true;
  find("spike-batch-start").attrs.click();
  await settle(() => page.batch.paused);
  assert.equal(find("spike-batch-start").attrs.disabled, true);
  assert.ok(
    !descendants(page.batchBox)
      .flatMap((node) => node.children.filter((child) => typeof child === "string"))
      .join(" ")
      .includes("mock-secret"),
  );
  find("spike-batch-forget").attrs.click();
  assert.ok(page.batch.running, "opening confirmation does not release the operation lock");
  const confirm = descendants(modal).find(
    (node) => node.tag === "button" && node.className.includes("cbi-button-negative"),
  );
  confirm.attrs.click();
  assert.equal(page.batch.ready, false);
  failStart = false;
  await find("spike-batch-reload").attrs.click();
  await settle(() => page.batch.ready);
  find("spike-batch-start").attrs.click();
  await settle(() => !page.batch.starting);
  const count = requests.filter((request) => request.method === "POST").length;
  namespace = "mock-restarted";
  await page.batch.poll();
  await page.batch.poll();
  await page.batch.poll();
  assert.equal(page.batch.paused, true);
  assert.equal(requests.filter((request) => request.method === "POST").length, count);
  namespace = "mock-runtime";
  page.root = page.render(data());
  await settle(() => page.batch.ready);
  find("spike-batch-start").attrs.click();
  await settle(() => !page.batch.starting);
  page.batchBox.isConnected = false;
  const before = requests.length;
  await page.batch.poll();
  assert.equal(requests.length, before, "a closed view cannot continue its queue");
  for (const id of ["0", "-1", "9007199254740992", "mock-id"]) {
    const before = requests.length;
    assert.equal(handlers.group_test_task({ args: { id, namespace: "mock-runtime" } }).ok, false);
    assert.equal(requests.length, before);
  }
  const postsBeforeMismatch = requests.filter((request) => request.method === "POST").length;
  assert.equal(
    handlers.group_test({ args: { group: "mock-one", namespace: "mock-old" } }).http_status,
    412,
  );
  assert.equal(requests.filter((request) => request.method === "POST").length, postsBeforeMismatch);
  const legacyBefore = requests.length;
  const legacy = await bridge.groupTest("mock-one");
  assert.equal(legacy.group, "mock-one");
  assert.equal(
    requests.length,
    legacyBefore + 1,
    "single-group calls observe the current runtime",
  );
  assert.equal(requests.at(-1).expected, namespace);
  assert.equal(legacy.event_namespace, namespace);
  page.tasks = [legacy];
  page.refreshTasks = async () => {};
  await page.handleCancel(legacy);
  assert.equal(requests.at(-1).method, "DELETE");
  assert.equal(requests.at(-1).expected, "mock-runtime");
  const beforeStale = requests.length;
  namespace = "mock-restarted";
  await page.handleCancel(legacy);
  assert.equal(requests.length, beforeStale, "a stale single cancellation cannot reach a reused id");
  assert.equal(handlers.group_test_cancel({ args: { id: "42" } }).http_status, 400);
  namespace = "mock-runtime";
  const invalidBefore = requests.length;
  assert.equal(
    handlers.group_test({ args: { group: "mock-one", namespace: "mock/bad" } }).http_status,
    400,
  );
  assert.equal(requests.length, invalidBefore);
  const acl = JSON.parse(read("root/usr/share/rpcd/acl.d/luci-app-spike.json"))["luci-app-spike"];
  assert.ok(acl.read.ubus["luci.spike"].includes("group_test_context"));
  assert.ok(!acl.read.ubus["luci.spike"].includes("group_test"));
  assert.ok(acl.write.ubus["luci.spike"].includes("group_test"));
  console.log(
    "actual group page → controls → bridge → RPC: matching full groups, serial admission, pending Cancel, confirmed recovery, namespace guards and closed views passed",
  );
} finally {
  page.batch?.dispose();
  if (release) release();
  if (previousFormat) String.prototype.format = previousFormat;
  else delete String.prototype.format;
}
