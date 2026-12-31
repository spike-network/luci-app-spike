import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { fileURLToPath } from "node:url";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const root = fileURLToPath(new URL("../", import.meta.url)),
  origin = "http://luci.example.test";
const groups = [
  { name: "mock-one", kind: "select", members: ["mock-match", "mock-extra"] },
  { name: "mock-two", kind: "select", members: ["mock-match", "mock-other"] },
  { name: "mock-hidden", hidden: true, kind: "select", members: ["mock-match"] },
];
const requests = [],
  errors = [],
  tasks = new Map();
let taskID = 0,
  complete = false,
  hold,
  release;
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 900, height: 900 },
    serviceWorkers: "block",
  });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const get = async (path, body) => {
      const response = await fetch(
        "/mock/" + path,
        body ? { method: "POST", body: JSON.stringify(body) } : {},
      );
      return response.json();
    };
    window.SPIKE_PREVIEW_API = {
      groups: () => get("groups"),
      groupTestContext: () => get("context"),
      groupTestTasks: () => get("tasks"),
      groupTest: (group, member, namespace) => get("start", { group, member, namespace }),
      groupTestTask: (id, namespace) => get("read", { id, namespace }),
      groupTestCancel: (id, namespace) => get("cancel", { id, namespace }),
    };
  });
  await page.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    assert.equal(url.origin, origin, "all requests must remain inside the owned fixture");
    if (url.pathname.startsWith("/mock/")) {
      const path = url.pathname.slice(6),
        body = request.postDataJSON();
      requests.push({ path, body });
      let value;
      if (path === "groups" || path === "context")
        value = { ok: true, revision: 7, groups, event_namespace: "mock-runtime" };
      else if (path === "tasks") value = { ok: true, event_namespace: "mock-runtime", tasks: [], task_namespace: "mock-tasks" };
      else {
        assert.equal(body.namespace, "mock-runtime");
        if (path === "start") {
          assert.equal(body.member, "");
          value = {
            id: ++taskID,
            group: body.group,
            revision: 7,
            status: "running",
            completed: 0,
            total: 2,
            results: [],
            task_namespace: "mock-tasks",
            created_at_unix_ms: taskID,
            update_sequence: 1,
            event_namespace: "mock-runtime",
          };
          tasks.set(taskID, value);
          if (hold) {
            release = hold.resolve;
            await hold.promise;
            hold = null;
          }
        } else {
          value = tasks.get(Number(body.id));
          assert.ok(value);
          if (complete || path === "cancel")
            value = {
              ...value,
              status: path === "cancel" ? "cancelled" : "completed",
              completed: 2,
              update_sequence: 2,
            };
        }
      }
      await route.fulfill({ json: value });
      return;
    }
    const file = resolve(root, "." + url.pathname);
    assert.ok(file.startsWith(root));
    await route.fulfill({
      body: await readFile(file),
      contentType: {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".svg": "image/svg+xml",
      }[extname(file)],
    });
  });
  await page.goto(origin + "/scripts/preview/frame.html?view=groups");
  const start = page.getByRole("button", { name: "Test matching groups", exact: true });
  await page.getByPlaceholder("Search group or member").fill("mock-match");
  await start.click();
  await page.waitForFunction(() =>
    document.querySelector(".spike-group-batch")?.textContent.includes("0 / 2"),
  );
  assert.deepEqual(
    requests.filter((request) => request.path === "start").map((request) => request.body.group),
    ["mock-one"],
  );
  assert.equal(await start.isDisabled(), true);
  complete = true;
  await page.waitForFunction(() =>
    document.querySelector(".spike-group-batch")?.textContent.includes("2 / 2"),
  );
  assert.deepEqual(
    requests.filter((request) => request.path === "start").map((request) => request.body.group),
    ["mock-one", "mock-two"],
  );
  complete = false;
  let done;
  hold = { promise: new Promise((resolve) => (done = resolve)), resolve: () => done() };
  await start.click();
  for (let i = 0; !release && i < 100; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(release);
  await page.getByRole("button", { name: "Cancel batch", exact: true }).click();
  assert.equal(requests.filter((request) => request.path === "cancel").length, 0);
  release();
  release = null;
  await page.waitForFunction(() => !document.querySelector("#spike-batch-cancel"));
  assert.equal(requests.filter((request) => request.path === "cancel").length, 1);
  assert.equal(requests.filter((request) => request.path === "start").length, 3);
  await start.click();
  await page.waitForFunction(() => document.querySelector("#spike-batch-cancel"));
  const before = requests.filter((request) => request.path === "start").length;
  await page.evaluate(() => document.querySelector(".spike-group-batch").remove());
  await new Promise((resolve) => setTimeout(resolve, 850));
  assert.equal(
    requests.filter((request) => request.path === "start").length,
    before,
    "detached DOM cannot advance the queue",
  );
  assert.deepEqual(errors, []);
  console.log(
    "mounted LuCI batch controls: full matching groups, serial tasks, pending Cancel and detached-page retirement passed",
  );
} finally {
  if (release) release();
  await browser.close();
}
