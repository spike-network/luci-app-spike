import { presentation } from './fixtures/presentation.mjs';
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const resources = new URL("../luci-app-spike/htdocs/luci-static/resources/", import.meta.url);
String.prototype.format ??= function (...args) {
  let index = 0;
  return this.replace(/%[sd]/g, () => String(args[index++]));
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
    appendChild(node) {
      this.children.push(node);
    },
    replaceChildren(...nodes) {
      this.children = nodes;
    },
  };
}
const descendants = (node) =>
  !node || typeof node !== "object" ? [] : [node, ...(node.children || []).flatMap(descendants)];
function fixture() {
  const state = { posts: 0, reads: 0, failFlush: false, failCache: false, cache: null };
  let modal, hidePage;
  const ui = {
    showModal: (_title, children) => {
      modal = E("div", {}, children);
      return modal;
    },
    hideModal() {},
  };
  const api = {
    dnsFlush: async () => {
      state.posts++;
      return state.failFlush
        ? { ok: false, error: "mock-secret must not be displayed" }
        : {
            ok: true,
            revision: 3,
            event_namespace: "current",
            cache_entries_removed: 1,
            fake_ip_entries_removed: 0,
            real_ip_mappings_removed: 0,
          };
    },
    dnsCache: async () => {
      state.reads++;
      if (state.failCache) throw new Error("mock-secret must not be displayed");
      return (
        state.cache || { event_namespace: "current", dnsCache: [{ domain: "mock-new.example.test", address: "192.0.2.1" }] }
      );
    },
  };
  const actions = new Function(
    "window",
    "baseclass",
    "ui",
    "spike",
    "E",
    "_",
    readFileSync(new URL("tools/spike_dns.js", resources), "utf8"),
  )({ addEventListener: (_, cb) => { hidePage = cb; } }, { extend: (value) => value }, ui, api, E, (value) => value);
  const output = E("div", {}, "mock-old.example.test");
  function page(name) {
    const view = new Function(
      "spike",
      "view",
      "dnsActions",
      "document",
      "E",
      "_",
      readFileSync(new URL(`view/spike/${name}.js`, resources), "utf8"),
    )(presentation, { extend: (value) => value }, actions, { getElementById: () => output }, E, (value) => value);
    view.resultBox = output;
    view.cacheBox = E("div", {}, "mock-old.example.test");
    return view;
  }
  return {
    state,
    page,
    output,
    hidePage,
    modal: () => modal,
    click: (label) =>
      descendants(modal)
        .find((node) => node.tag === "button" && node.children.includes(label))
        .attrs.click(),
  };
}

for (const name of ["dns", "diagnostics"]) {
  test(`${name}: shared confirmation, scoped invalidation and current cache read`, async () => {
    const f = fixture(),
      page = f.page(name);
    page.handleFlush();
    assert.match(JSON.stringify(f.modal()), /fake-IP\/real-IP mappings/);
    f.click("Cancel");
    assert.equal(f.state.posts, 0);
    page.handleFlush();
    const cache = Promise.withResolvers();
    f.state.cache = cache.promise;
    const pending = f.click("Flush");
    await new Promise((resolve) => setImmediate(resolve));
    const current = () => JSON.stringify(name === "dns" ? page.cacheBox : f.output);
    assert.doesNotMatch(
      current(),
      /mock-old.example.test/,
      "confirmation invalidates the old snapshot before the new read finishes",
    );
    await f.click("Flush");
    assert.equal(f.state.posts, 1, "one confirmation cannot be submitted twice");
    cache.resolve({ event_namespace: "current", dnsCache: [{ domain: "mock-new.example.test", address: "192.0.2.1" }] });
    await pending;
    assert.match(current(), /mock-new.example.test/);
    assert.equal(f.state.reads, 1);
  });

  test(`${name}: flush failure keeps the snapshot and reports a safe unconfirmed outcome`, async () => {
    const f = fixture(),
      page = f.page(name);
    f.state.failFlush = true;
    page.handleFlush();
    await f.click("Flush");
    assert.equal(f.state.reads, 0);
    if (name === "dns") assert.match(JSON.stringify(page.cacheBox), /mock-old.example.test/);
    assert.match(JSON.stringify(f.output), /Unable to confirm DNS cache flush/);
    assert.doesNotMatch(JSON.stringify(f.output), /mock-secret/);
  });

  test(`${name}: cache read failure remains distinct from the confirmed flush`, async () => {
    const f = fixture(),
      page = f.page(name);
    f.state.failCache = true;
    page.handleFlush();
    await f.click("Flush");
    assert.match(JSON.stringify(f.output), /cache was cleared/);
    assert.doesNotMatch(JSON.stringify(f.output), /mock-secret/);
    if (name === "dns")
      assert.doesNotMatch(JSON.stringify(page.cacheBox), /mock-old.example.test|cache is empty/);
    f.state.failCache = false;
    const retry = descendants(f.output).find(
      (node) => node.tag === "button" && node.children.includes("Refresh cache"),
    );
    assert.ok(retry);
    await retry.attrs.click();
    assert.equal(f.state.posts, 1, "cache recovery never repeats the flush");
    assert.doesNotMatch(JSON.stringify(f.output), /current contents could not be read/);
    assert.match(
      JSON.stringify(name === "dns" ? page.cacheBox : f.output),
      /mock-new.example.test/,
    );
  });
}

test("a late cache retry cannot replace a later confirmed flush snapshot", async () => {
  const f = fixture(),
    page = f.page("dns");
  f.state.failCache = true;
  page.handleFlush();
  await f.click("Flush");
  f.state.failCache = false;
  const oldCache = Promise.withResolvers();
  f.state.cache = oldCache.promise;
  const retry = descendants(f.output).find(
    (node) => node.tag === "button" && node.children.includes("Refresh cache"),
  );
  const previous = retry.attrs.click();
  f.state.cache = { event_namespace: "current", dnsCache: [{ domain: "mock-latest.example.test", address: "192.0.2.2" }] };
  page.handleFlush();
  await f.click("Flush");
  oldCache.resolve({ dnsCache: [{ domain: "mock-stale.example.test", address: "192.0.2.1" }] });
  await previous;
  assert.match(JSON.stringify(page.cacheBox), /mock-latest.example.test/);
  assert.doesNotMatch(JSON.stringify(page.cacheBox), /mock-stale.example.test/);
  assert.equal(f.state.posts, 2);
});

test("malformed cache rows fail safely on load, refresh and post-flush reads", async () => {
  const f = fixture(), page = f.page("dns");
  for (const row of [null, [], "mock-secret"]) {
    f.state.cache = { event_namespace: "current", dnsCache: [row] };
    assert.deepEqual(await page.load(), { error: "Request failed" });
    await page.handleRefresh();
    assert.match(JSON.stringify(f.output), /Request failed/);
    assert.match(JSON.stringify(page.cacheBox), /mock-old/);
  }
  page.handleFlush();
  await f.click("Flush");
  assert.match(JSON.stringify(f.output), /cache was cleared/);
  assert.doesNotMatch(JSON.stringify(page.cacheBox), /mock-old|mock-secret|cache is empty/);
  assert.equal(f.state.posts, 1);
});

test("a manual DNS read cannot restore rows after a successful flush", async () => {
  const f = fixture(), page = f.page("dns");
  const old = Promise.withResolvers();
  f.state.cache = old.promise;
  const pending = page.handleRefresh();
  page.handleFlush();
  f.state.cache = { event_namespace: "current", dnsCache: [] };
  await f.click("Flush");
  old.resolve({ event_namespace: "current", dnsCache: [{ domain: "mock-stale" }] });
  await pending;
  assert.match(JSON.stringify(page.cacheBox), /DNS cache is empty/);
  assert.doesNotMatch(JSON.stringify(page.cacheBox), /mock-stale/);
  assert.equal(f.state.posts, 1);
});

test("a replacement runtime invalidates prior reads and cannot confirm a flush snapshot", async () => {
  const f = fixture(), page = f.page("dns");
  const old = Promise.withResolvers();
  f.state.cache = old.promise;
  const pending = page.handleRefresh();
  f.state.cache = { ok: false, code: "runtime_changed" };
  await page.handleRefresh();
  old.resolve({ dnsCache: [{ domain: "mock-stale" }] });
  await pending;
  assert.doesNotMatch(JSON.stringify(page.cacheBox), /mock-/);
  page.handleFlush();
  f.state.cache = { event_namespace: "replacement", dnsCache: [{ domain: "mock-other" }] };
  await f.click("Flush");
  assert.doesNotMatch(JSON.stringify(page.cacheBox), /mock-other/);
  assert.match(JSON.stringify(f.output), /runtime changed/);
  await page.handleRefresh();
  assert.match(JSON.stringify(page.cacheBox), /mock-other/);
});

test("leaving the page invalidates manual cache reads", async () => {
  const f = fixture(), page = f.page("dns");
  const old = Promise.withResolvers();
  f.state.cache = old.promise;
  const pending = page.handleRefresh();
  f.hidePage();
  old.resolve({ dnsCache: [] });
  await pending;
  assert.match(JSON.stringify(page.cacheBox), /mock-old/);
});
