import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const origin = "http://luci.example.test";
const viewPath = "luci-app-spike/htdocs/luci-static/resources/view/spike/groups.js";
const baseline = process.env.LAS_BASELINE_REF;
if (baseline) assert.match(baseline, /^[a-f0-9]{7,40}$/);
const oldView = baseline && execFileSync("git", ["show", `${baseline}:${viewPath}`], { cwd: root });
const info = { name: "Leaf", type: "socks5", udp: true };
let memberInfo = [{ ...info, last_test_ok: true, last_test_ms: 17, last_test_at_unix_ms: 10 }];
let tasks = [];
let selected = "Leaf";
let fail = false;
let hold = false;
let reads = 0;
let active = 0;
let maxActive = 0;
const held = [];
const errors = [];
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1100, height: 850 }, serviceWorkers: "block" });
async function until(predicate) {
  const deadline = Date.now() + 10000;
  while (!(await predicate())) {
    assert.ok(Date.now() < deadline, "asynchronous condition timed out");
    await delay(20);
  }
}
try {
  await context.addInitScript(() => {
    const callbacks = new Set();
    window.SPIKE_PREVIEW_POLL = { add: (callback) => callbacks.add(callback), remove: (callback) => callbacks.delete(callback) };
    window.pollTasks = () => Promise.all([...callbacks].map((callback) => callback()));
    const get = async (path, options) => {
      const response = await fetch(`/mock/${path}`, options);
      if (!response.ok) throw new Error("mock unavailable");
      return response.json();
    };
    window.SPIKE_PREVIEW_API = {
      groups: () => get("groups"),
      groupTestTasks: () => get("tasks"),
      groupSelect: (group, member) => get("select", { method: "PUT", body: JSON.stringify({ group, member }) }),
    };
  });
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    try {
      assert.equal(url.origin, origin, "unexpected external request");
      if (url.pathname === "/mock/tasks") return await route.fulfill({ json: { ok: true, event_namespace: "mock-runtime", task_namespace: "mock-process", tasks } });
      if (url.pathname === "/mock/select") {
        selected = JSON.parse(route.request().postData()).member;
        return await route.fulfill({ json: { ok: true, member: selected } });
      }
      if (url.pathname === "/mock/groups") {
        reads++; active++; maxActive = Math.max(maxActive, active);
        const snapshot = structuredClone(memberInfo);
        const failed = fail;
        const groups = ["Outer", "Dependent"].map((name) => ({ name, kind: "select", selected, members: ["Leaf", "Other"], member_info: snapshot }));
        if (hold) {
          const gate = Promise.withResolvers();
          held.push(gate);
          await gate.promise;
        }
        try {
          return await route.fulfill({ status: failed ? 503 : 200, json: { ok: true, event_namespace: "mock-runtime", groups } });
        } finally { active--; }
      }
      const path = resolve(root, `.${url.pathname}`);
      assert.ok(path.startsWith(root));
      const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
      await route.fulfill({ body: oldView && url.pathname === `/${viewPath}` ? oldView : await readFile(path), contentType: types[extname(path)] });
    } catch (error) {
      errors.push(error.message);
      await route.abort();
    }
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${origin}/scripts/preview/frame.html?view=groups`);
  await page.locator("#spike-group-expand-mode").selectOption("expand-all");
  const badge = (group) => page.locator(`.spike-member-row[data-group="${group}"][data-member="Leaf"] .spike-member-latency`);
  const poll = () => page.evaluate(() => window.pollTasks());
  await until(async () => await badge("Outer").textContent() === "17ms");
  const result = { member: "Leaf", paths: [["Outer", "Leaf"]], ok: true, latency_ms: 99, tested_at_unix_ms: 100 };
  tasks = [{ id: 7, group: "Outer", task_namespace: "mock-process", status: "running", total: 20, completed: 1, update_sequence: 1, results: [result] }];
  memberInfo = [info];
  await poll();
  assert.equal(await badge("Outer").textContent(), "", "current absent health replaces historical latency");
  await poll();
  assert.equal(await badge("Outer").textContent(), "");

  memberInfo = [{ ...info, last_test_ok: true, last_test_ms: 31, last_test_at_unix_ms: 20 }];
  tasks[0] = { ...tasks[0], completed: 2, update_sequence: 2 };
  await poll();
  assert.equal(await badge("Outer").textContent(), "31ms");
  fail = true;
  tasks[0] = { ...tasks[0], completed: 3, update_sequence: 3 };
  await poll();
  assert.equal(await badge("Outer").textContent(), "31ms");
  fail = false;
  memberInfo = [info];
  await poll();
  assert.equal(await badge("Outer").textContent(), "", "unchanged task retries failed group reads");

  tasks[0] = { ...tasks[0], completed: 4, update_sequence: 4 };
  hold = true;
  const polling = poll();
  await until(() => held.length === 1);
  const beforeBurst = reads;
  const burst = page.evaluate(() => Promise.all(Array.from({ length: 20 }, () => window.pollTasks())));
  await delay(50);
  assert.equal(reads, beforeBurst);
  hold = false;
  held.shift().resolve();
  await polling;
  await burst;
  assert.equal(maxActive, 1);

  memberInfo = [{ ...info, last_test_ok: true, last_test_ms: 42, last_test_at_unix_ms: 30 }];
  tasks[0] = { ...tasks[0], status: "completed", update_sequence: 5 };
  await poll();
  assert.equal(await badge("Dependent").textContent(), "42ms");
  memberInfo = [info];
  await page.locator('.spike-member-row[data-group="Outer"][data-member="Other"]').click();
  await until(async () => await badge("Dependent").textContent() === "");
  assert.equal(await badge("Outer").textContent(), "");
  assert.deepEqual(errors, []);
  console.log("Mounted LuCI view: historical health isolation, progress, last-good/retry, single-flight and dependent selection refresh passed");
} finally {
  for (const gate of held) gate.resolve();
  await context.close();
  await browser.close();
}
