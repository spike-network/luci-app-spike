"use strict";
"require view";
"require ui";
"require poll";
"require tools.spike as spike";

const HIDDEN_MODE_KEY = "spike.luci.hidden-groups-mode";
const EXPAND_MODE_KEY = "spike.luci.group-expand-mode";
const EXPAND_STATES_KEY = "spike.luci.group-expand-states";

function storageChoice(key, allowed, fallback) {
  try {
    const value = window.localStorage.getItem(key);
    return allowed.includes(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

function expansionStates() {
  try {
    const value = JSON.parse(window.localStorage.getItem(EXPAND_STATES_KEY) || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

function persist(key, value) {
  try {
    window.localStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value));
  } catch {
    /* Keep the current page usable when storage is unavailable. */
  }
}

function selectedMember(group) {
  return String(group?.override_member || group?.selected || "").trim();
}

function selectionBasisLabel(basis) {
  return (
    {
      manual_override: _("Selected manually"),
      configured_default: _("Configured default"),
      first_usable_member: _("First usable member"),
      network_condition: _("Network condition"),
      first_available_member: _("First available member"),
      retry_first_member: _("Retrying in order"),
      url_test_winner: _("Latency test winner"),
      last_smart_selection: _("Latest smart choice"),
      per_connection_preview: _("Chosen per connection"),
      empty_group_substitute: _("Empty group substitute"),
      cycle_substitute: _("Cycle substitute"),
      unavailable: _("No usable member"),
    }[String(basis || "")] || ""
  );
}

function hiddenFiltered(groups, mode) {
  if (mode === "show") return groups.slice();
  const byName = new Map(groups.map((group) => [group.name, group]));
  const visible = new Set(groups.filter((group) => !group.hidden).map((group) => group.name));
  if (mode === "smart") {
    const queue = Array.from(visible);
    while (queue.length) {
      const child = byName.get(selectedMember(byName.get(queue.pop())));
      if (!child?.hidden || visible.has(child.name)) continue;
      visible.add(child.name);
      queue.push(child.name);
    }
  }
  return groups.filter((group) => visible.has(group.name));
}

function searchFiltered(groups, query) {
  const needle = String(query || "")
    .trim()
    .toLowerCase();
  if (!needle) return groups;
  return groups.flatMap((group) => {
    if (group.name.toLowerCase().includes(needle)) return [group];
    const members = (group.members || []).filter((member) => member.toLowerCase().includes(needle));
    if (!members.length) return [];
    return [
      Object.assign({}, group, {
        members,
        member_info: (group.member_info || []).filter((info) => members.includes(info.name)),
      }),
    ];
  });
}

function latencyLabel(result, info) {
  if (result) return result.ok ? "%d ms".format(result.latency_ms || 0) : result.error || _("fail");
  return info?.last_test_ms == null ? "—" : "%d ms".format(info.last_test_ms);
}

function terminal(status) {
  return ["completed", "failed", "cancelled"].includes(status);
}

function displayedTasks(tasks) {
  return (tasks || [])
    .slice()
    .sort((a, b) => b.id - a.id)
    .slice(0, 20);
}

function taskDisplaySignature(tasks) {
  return JSON.stringify(
    displayedTasks(tasks).map((task) => [
      task.id,
      task.group || "",
      task.status || "",
      task.completed || 0,
      task.total || 0,
    ]),
  );
}

function latestTaskResults(tasks) {
  const results = new Map();
  (tasks || [])
    .slice()
    .sort((a, b) => a.id - b.id)
    .forEach((task) => {
      (task.results || []).forEach((result) =>
        results.set(task.group + "\0" + result.member, result),
      );
    });
  return results;
}

function taskResultSignature(tasks) {
  return JSON.stringify(
    Array.from(latestTaskResults(tasks).entries())
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, result]) => [key, !!result.ok, result.latency_ms ?? null, result.error || ""]),
  );
}

return view.extend({
  load: function () {
    return Promise.all([
      spike.groups().catch(() => ({ groups: [] })),
      spike.groupTestTasks(100).catch(() => ({ tasks: [] })),
    ]);
  },

  render: function (data) {
    this.groups = data[0]?.groups || [];
    this.tasks = data[1]?.tasks || [];
    this.renderedTaskSignature = taskDisplaySignature(this.tasks);
    this.renderedResultSignature = taskResultSignature(this.tasks);
    this.hiddenMode = storageChoice(HIDDEN_MODE_KEY, ["hide", "smart", "show"], "hide");
    this.expandMode = storageChoice(
      EXPAND_MODE_KEY,
      ["smart", "expand-all", "collapse-all", "remember"],
      "smart",
    );
    this.expanded = expansionStates();
    this.query = "";

    const box = E("div", { class: "cbi-map spike-groups" }, [
      E("h2", _("Groups")),
      E(
        "div",
        { class: "cbi-map-descr" },
        _(
          "Search, select, test, and resume Core-owned group tasks. Existing connections keep their established chain.",
        ),
      ),
    ]);
    spike.decorate(box, _("Policy control"));

    const controls = E("div", { class: "cbi-section spike-filter-bar" }, [
      E("label", { class: "spike-field-grow" }, [
        _("Search"),
        E("br"),
        E("input", {
          type: "search",
          placeholder: _("Search group or member"),
          input: (ev) => {
            this.query = ev.target.value;
            this.renderGroups();
          },
        }),
      ]),
      E("label", [
        _("Hidden"),
        E("br"),
        E(
          "select",
          {
            change: (ev) => {
              this.hiddenMode = ev.target.value;
              persist(HIDDEN_MODE_KEY, this.hiddenMode);
              this.renderGroups();
            },
          },
          [
            E(
              "option",
              { value: "hide", selected: this.hiddenMode === "hide" ? "" : null },
              _("Hide"),
            ),
            E(
              "option",
              { value: "smart", selected: this.hiddenMode === "smart" ? "" : null },
              _("Smart"),
            ),
            E(
              "option",
              { value: "show", selected: this.hiddenMode === "show" ? "" : null },
              _("Show all"),
            ),
          ],
        ),
      ]),
      E("label", [
        _("Expand"),
        E("br"),
        E(
          "select",
          {
            id: "spike-group-expand-mode",
            change: (ev) => {
              this.expandMode = ev.target.value;
              persist(EXPAND_MODE_KEY, this.expandMode);
              this.renderGroups();
            },
          },
          [
            E(
              "option",
              { value: "smart", selected: this.expandMode === "smart" ? "" : null },
              _("Smart"),
            ),
            E(
              "option",
              { value: "expand-all", selected: this.expandMode === "expand-all" ? "" : null },
              _("Expand all"),
            ),
            E(
              "option",
              { value: "collapse-all", selected: this.expandMode === "collapse-all" ? "" : null },
              _("Collapse all"),
            ),
            E(
              "option",
              { value: "remember", selected: this.expandMode === "remember" ? "" : null },
              _("Remember"),
            ),
          ],
        ),
      ]),
    ]);
    box.appendChild(controls);

    this.taskBox = E("div", { class: "cbi-section spike-group-task-panel" });
    this.groupBox = E("div", { class: "spike-group-grid" });
    box.appendChild(this.taskBox);
    box.appendChild(this.groupBox);
    this.renderTasks();
    this.renderGroups();
    poll.add(L.bind(this.refreshTasks, this));
    return box;
  },

  renderTasks: function () {
    if (!this.taskBox) return;
    const rows = displayedTasks(this.tasks);
    this.taskBox.hidden = !rows.length;
    if (!rows.length) {
      this.taskBox.replaceChildren();
      return;
    }
    const table = E("table", { class: "table spike-data-table" }, [
      E("tr", { class: "tr table-titles" }, [
        E("th", { class: "th" }, _("Task")),
        E("th", { class: "th" }, _("Group")),
        E("th", { class: "th" }, _("Status")),
        E("th", { class: "th" }, _("Progress")),
        E("th", { class: "th" }, _("Action")),
      ]),
    ]);
    rows.forEach((task, index) =>
      table.appendChild(
        E(
          "tr",
          {
            class: "tr cbi-rowstyle-%d".format((index % 2) + 1),
          },
          [
            E("td", { class: "td" }, "#%d".format(task.id)),
            E("td", { class: "td" }, task.group || "—"),
            E("td", { class: "td" }, task.status || "—"),
            E("td", { class: "td" }, "%d / %d".format(task.completed || 0, task.total || 0)),
            E(
              "td",
              { class: "td" },
              terminal(task.status)
                ? "—"
                : E(
                    "button",
                    {
                      class: "btn cbi-button-negative",
                      click: ui.createHandlerFn(this, "handleCancel", task.id),
                    },
                    _("Cancel"),
                  ),
            ),
          ],
        ),
      ),
    );
    this.taskBox.replaceChildren(E("h3", _("Group test tasks")), table);
  },

  renderGroups: function () {
    if (!this.groupBox) return;
    const groups = searchFiltered(hiddenFiltered(this.groups || [], this.hiddenMode), this.query);
    const activeSearch = !!String(this.query || "").trim();
    const taskResults = latestTaskResults(this.tasks);
    const cards = groups.map((group) => {
      const remembered = this.expanded[group.name];
      const open =
        activeSearch ||
        this.expandMode === "expand-all" ||
        (this.expandMode === "smart" && (group.members || []).length <= 8) ||
        (this.expandMode === "remember" && (remembered ?? (group.members || []).length <= 8));
      const members = group.members || [];
      const memberList = E("div", { class: "spike-member-list" });
      const current = selectedMember(group) || _("No active member");
      const selectionBasis = selectionBasisLabel(group.selection_basis);
      members.forEach((member) => {
        const info = (group.member_info || []).find((item) => item.name === member);
        const selected = group.selected === member || group.override_member === member;
        const result = taskResults.get(group.name + "\0" + member);
        const type = info ? (info.udp ? "%s/UDP".format(info.type) : info.type) : "—";
        const latency = result && !result.ok ? _("fail") : latencyLabel(result, info);
        memberList.appendChild(
          E("div", { class: "spike-member-row%s".format(selected ? " is-selected" : "") }, [
            E("div", { class: "spike-member-copy" }, [
              E("strong", { class: "spike-member-name", title: member }, member),
              E("div", { class: "spike-member-meta" }, [
                E("span", { class: "spike-member-type" }, type),
                E(
                  "span",
                  {
                    class: "spike-member-latency%s".format(
                      result && !result.ok ? " is-failed" : "",
                    ),
                    title: result?.error || latency,
                  },
                  latency,
                ),
              ]),
            ]),
            E("div", { class: "spike-member-actions" }, [
              selected ? E("span", { class: "spike-selected-pill" }, _("selected")) : "",
              E(
                "button",
                {
                  class: "btn cbi-button-apply",
                  disabled: selected ? "disabled" : null,
                  click: ui.createHandlerFn(this, "handleSelect", group.name, member),
                },
                _("Select"),
              ),
              " ",
              E(
                "button",
                {
                  class: "btn cbi-button-action",
                  click: ui.createHandlerFn(this, "handleTest", group.name, member),
                },
                _("Test"),
              ),
            ]),
          ]),
        );
      });
      const details = E(
        "details",
        { class: "cbi-section spike-group-card", open: open ? "" : null },
        [
          E("summary", [
            E("div", { class: "spike-group-heading" }, [
              E("div", { class: "spike-group-title-line" }, [
                E("h3", { title: group.name }, group.name),
                E("span", { class: "spike-group-kind" }, group.kind || "—"),
                group.hidden ? E("span", { class: "spike-selected-pill" }, _("hidden")) : "",
              ]),
              E("div", { class: "spike-group-meta" }, [
                E("strong", { title: current }, current),
                selectionBasis ? E("small", selectionBasis) : "",
                E("small", _("%d members").format(members.length)),
              ]),
            ]),
          ]),
          E("div", { class: "spike-action-row spike-group-actions" }, [
            E(
              "button",
              {
                class: "btn cbi-button-action",
                click: ui.createHandlerFn(this, "handleTest", group.name, ""),
              },
              _("Test all"),
            ),
            " ",
            E(
              "button",
              {
                class: "btn cbi-button-reset",
                click: ui.createHandlerFn(this, "handleAuto", group.name),
              },
              _("Resume automatic"),
            ),
          ]),
          memberList,
        ],
      );
      details.addEventListener("toggle", () => {
        if (activeSearch) return;
        this.expanded[group.name] = details.open;
        persist(EXPAND_STATES_KEY, this.expanded);
        if (this.expandMode !== "remember") {
          this.expandMode = "remember";
          persist(EXPAND_MODE_KEY, this.expandMode);
          const control = document.getElementById("spike-group-expand-mode");
          if (control) control.value = "remember";
        }
      });
      return details;
    });
    this.groupBox.replaceChildren(
      ...(cards.length ? cards : [E("p", _("No matching policy groups."))]),
    );
  },

  refreshGroups: function () {
    return spike.groups().then((result) => {
      this.groups = result?.groups || [];
      this.renderGroups();
    });
  },

  refreshTasks: function () {
    return spike
      .groupTestTasks(100)
      .then((result) => {
        const tasks = result?.tasks || [];
        const nextTaskSignature = taskDisplaySignature(tasks);
        const nextResultSignature = taskResultSignature(tasks);
        const displayChanged = nextTaskSignature !== this.renderedTaskSignature;
        const resultsChanged = nextResultSignature !== this.renderedResultSignature;

        this.tasks = tasks;
        this.renderedTaskSignature = nextTaskSignature;
        this.renderedResultSignature = nextResultSignature;

        if (displayChanged) this.renderTasks();
        if (resultsChanged) this.renderGroups();
      })
      .catch(() => null);
  },

  handleSelect: function (group, member) {
    return spike.groupSelect(group, member).then((result) => {
      const err = spike.errorText(result);
      if (err) return ui.addNotification(null, E("p", err), "danger");
      return this.refreshGroups();
    });
  },

  handleAuto: function (group) {
    return spike.groupAuto(group).then((result) => {
      const err = spike.errorText(result);
      if (err) return ui.addNotification(null, E("p", err), "danger");
      return this.refreshGroups();
    });
  },

  handleTest: function (group, member) {
    return spike.groupTest(group, member).then((task) => {
      const err = spike.errorText(task);
      if (err) return ui.addNotification(null, E("p", err), "danger");
      return this.refreshTasks();
    });
  },

  handleCancel: function (id) {
    return spike.groupTestCancel(id).then((result) => {
      const err = spike.errorText(result);
      if (err) return ui.addNotification(null, E("p", err), "danger");
      return this.refreshTasks();
    });
  },

  handleSaveApply: null,
  handleSave: null,
  handleReset: null,
});
