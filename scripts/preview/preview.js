/* Offline fixtures only. No LuCI RPC or router requests are made. */
"use strict";
const resourceRoot = "../../luci-app-spike/htdocs/luci-static/resources/";
window._ = (text) => text;
String.prototype.format = function (...values) {
  let index = 0;
  return this.replace(/%([\d.]*)[sdf]/g, (match, precision) => {
    const value = values[index++];
    return match.endsWith("f")
      ? Number(value).toFixed(Number(precision.split(".")[1] || 0))
      : String(value);
  });
};
window.E = function (tag, attrs, children) {
  if (
    attrs == null ||
    typeof attrs !== "object" ||
    Array.isArray(attrs) ||
    attrs instanceof Node
  ) {
    children = attrs;
    attrs = {};
  }
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (typeof value === "function") node.addEventListener(key, value);
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  function append(value) {
    if (Array.isArray(value)) value.forEach(append);
    else if (value != null)
      node.append(
        value instanceof Node ? value : document.createTextNode(String(value)),
      );
  }
  append(children);
  return node;
};
window.L = {
  resource: (name) => resourceRoot + name,
  url: (...parts) => "#" + parts.join("/"),
  env: {},
  bind: (fn, target, ...args) => fn.bind(target, ...args),
};
const ui = {
  createHandlerFn:
    (target, fn, ...args) =>
    (event) =>
      (typeof fn === "function" ? fn : target[fn]).call(target, ...args, event),
  addNotification: () => {},
};
const uci = {
  get: (_package, _section, key) =>
    ({ enabled: "1", profile: "example.conf", capture: "tproxy" })[key],
};
const rpc = { declare: () => async () => ({ ok: true }) };
const poll = window.SPIKE_PREVIEW_POLL || { add: () => {}, remove: () => {} };
async function moduleAt(path, names, values) {
  const response = await fetch(resourceRoot + path);
  if (!response.ok) throw Error(path + ": " + response.status);
  return new Function(...names, await response.text())(...values);
}
const members = [
  "Edge A",
  "Edge B",
  "Long-node-name-with-regional-routing-details.example.test",
  "Backup D",
];
const groups =
  window.SPIKE_DESIGN_FIXTURE?.groups ||
  ["Automatic", "Streaming", "Work"].map((name, index) => ({
    name,
    kind: index ? "select" : "smart",
    members,
    selected: members[0],
    hidden: false,
    selection_basis: index ? "manual" : "last_smart_selection",
    member_info: members.map((name, i) => ({
      name,
      type: "shadowsocks",
      last_test_ok: i !== 3,
      last_test_ms: i === 3 ? null : 24 + i * 37,
    })),
  }));
const connection = {
  id: 42,
  peer: "192.0.2.12:52000",
  host: "very-long-service-name-for-responsive-review.example.test",
  port: 443,
  policy: "Automatic",
  kind: "socks5",
  upload_bytes: 1048576,
  download_bytes: 15728640,
  client: { device_name: "Work laptop" },
  decision_trace: {
    rule: "DOMAIN-SUFFIX#2",
    dns: { mode: "cache", addresses: ["203.0.113.10"] },
    route: { policy_chain: ["Automatic", "Edge A"] },
  },
};
async function main() {
  const spike = await moduleAt(
    "tools/spike.js",
    ["baseclass", "rpc", "uci", "ui"],
    [{ extend: (obj) => obj }, rpc, uci, ui],
  );
  spike.groupSelect = async (group, member) => {
    groups.find((g) => g.name === group).selected = member;
    return { ok: true };
  };
  spike.groups = async () => ({ ok: true, event_namespace: "mock-runtime", groups });
  spike.groupTestTasks = async () => ({ ok: true, event_namespace: "mock-runtime", task_namespace: "mock-tasks", tasks: [] });
  spike.connectionKill = async () => ({ ok: true });
  Object.assign(spike, window.SPIKE_PREVIEW_API || {});
  const name = new URLSearchParams(location.search).get("view") || "status";
  const groupBatch = await moduleAt("tools/spike_group_batch.js", ["baseclass"], [{ extend: (obj) => obj }]);
  if (!["status", "groups", "connections", "form"].includes(name))
    throw Error("Unknown fixture");
  const view = await moduleAt(
    "view/spike/" + (name === "form" ? "status" : name) + ".js",
    ["view", "ui", "uci", "poll", "spike", "groupBatch"],
    [{ extend: (obj) => obj }, ui, uci, poll, spike, groupBatch],
  );
  const data =
    name === "groups"
      ? await view.load()
      : name === "connections"
        ? {
            event_namespace: "mock-runtime",
            live: [connection],
            recent: [
              {
                ...connection,
                id: 41,
                host: "203.0.113.12",
                ok: false,
                error: "Upstream connection timed out",
                duration_ms: 5100,
              },
            ],
          }
        : [
            { enabled: true, profile: "example.conf", capture: "tproxy" },
            { version: "0.1.0-beta.3" },
            { ok: true, running: true, enabled: true, event_namespace: "mock-runtime", guard_expected: true, guard_ready: true },
            {
              event_namespace: "mock-runtime", revision: 4,
              groups: 3,
              leaves: 12,
              rules: 128,
              geoip_loaded: true,
              listeners: [{ kind: "mixed", address: "127.0.0.1:6152" }],
            },
            {
              event_namespace: "mock-runtime", uptime_seconds: 86400,
              connections: {
                live: 12,
                started_total: 1042,
                finished_total: 1030,
              },
              traffic: {
                upload_bytes_total: 1073741824,
                download_bytes_total: 8589934592,
                upload_bytes_per_second: 4096,
                download_bytes_per_second: 524288,
              },
              dns: { cache_entries: 256, fake_ip_entries: 32 },
              session_pools: [],
            },
            { event_namespace: "mock-runtime", mode: "rule" },
            { event_namespace: "mock-runtime", policies: [{ name: "Automatic" }, { name: "DIRECT" }] },
            { phase: "idle" },
            { ok: true, in_sync: true, changes: [] },
            { ok: true, event_namespace: "mock-runtime", status: "ready", checks: [] },
            ["warning", "error"].map(() => ({ ok: true, event_namespace: "mock-runtime", events: [] })),
          ];
  if (name === "form") {
    const section = E("div", { class: "cbi-section" }, []);
    for (const [label, value, description] of [
      [
        "Listen address",
        "127.0.0.1",
        "Bind address for mixed, HTTP and SOCKS listeners.",
      ],
      ["Mixed port", "6152", ""],
      ["HTTP port", "", ""],
      [
        "Profile",
        "example.conf",
        "Long descriptions must wrap within the form field without enlarging the page.",
      ],
    ]) {
      const id = "fixture-" + label.replaceAll(" ", "-");
      section.append(
        E("div", { class: "cbi-value" }, [
          E("label", { class: "cbi-value-title", for: id }, label),
          E("div", { class: "cbi-value-field" }, [
            E("input", { id, value }),
            E("div", { class: "cbi-value-description" }, description),
          ]),
        ]),
      );
    }
    document
      .getElementById("maincontent")
      .append(
        spike.decorate(
          E("div", { class: "cbi-map" }, [E("h2", "Service"), section]),
        ),
      );
  } else document.getElementById("maincontent").append(await view.render(data));
  function report() {
    const app = document.querySelector(".spike-app");
    const overflow = document.documentElement.scrollWidth > innerWidth + 1;
    parent.postMessage(
      name +
        " / " +
        innerWidth +
        "px / " +
        (document.documentElement.classList.contains("spike-theme-dark")
          ? "dark"
          : "light") +
        " / horizontal overflow: " +
        overflow +
        " / title: " +
        getComputedStyle(app.querySelector("h2")).color,
      location.origin,
    );
  }
  new ResizeObserver(report).observe(document.body);
  new MutationObserver(report).observe(document.documentElement, {
    attributes: true,
  });
  document.getElementById("spike-design").addEventListener("load", report);
  report();
}
main().catch((error) => {
  document.getElementById("maincontent").textContent = error.stack;
});
