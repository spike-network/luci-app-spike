"use strict";
"require view";
"require ui";
"require poll";
"require tools.spike as spike";
"require tools.spike_group_batch as groupBatch";

const HIDDEN_MODE_KEY = "spike.luci.hidden-groups-mode";
const EXPAND_MODE_KEY = "spike.luci.group-expand-mode";
const EXPAND_STATES_KEY = "spike.luci.group-expand-states";
const PINNED_GROUPS_KEY = "spike.luci.pinned-groups";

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

function pinnedGroups() {
  try {
    const value = JSON.parse(window.localStorage.getItem(PINNED_GROUPS_KEY) || "[]");
    return new Set(Array.isArray(value) ? value.filter((name) => typeof name === "string") : []);
  } catch {
    return new Set();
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

// Groups whose automatic choice honors the core's avoidance set.
function avoidingGroup(kind) {
  return ["url-test", "fallback", "load-balance", "smart"].includes(
    String(kind || "").toLowerCase(),
  );
}

function automaticGroup(kind) {
  return ["url-test", "fallback", "load-balance", "smart", "subnet"].includes(
    String(kind || "").toLowerCase(),
  );
}

function groupMemberAction(group, member) {
  const kind = String(group?.kind || "").toLowerCase();
  if (
    !["select", "other", "url-test", "fallback", "load-balance", "smart", "subnet"].includes(kind)
  )
    return "none";
  if (automaticGroup(kind) && group?.override_member === member) return "auto";
  if (!automaticGroup(kind) && group?.selected === member) return "none";
  return "select";
}

function pinIcon() {
  return E("span", { class: "spike-pin-icon", "aria-hidden": "true" });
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

function terminal(status) {
  return ["completed", "failed", "cancelled"].includes(status);
}

function runtimeOf(result) {
  const value = result?.event_namespace;
  return typeof value === "string" && /^[A-Za-z0-9_.-]{1,128}$/.test(value) ? value : "";
}

function validGroups(result) {
  return result?.ok === true && runtimeOf(result) && Array.isArray(result.groups) &&
    result.groups.every(group => typeof group?.name === "string" && Array.isArray(group.members) &&
      group.members.every(member => typeof member === "string") &&
      (group.member_info == null || (Array.isArray(group.member_info) &&
        group.member_info.every(info => typeof info?.name === "string"))));
}

function validTasks(result) {
  const valid = task => Number.isSafeInteger(task?.id) && task.id > 0 &&
    task.task_namespace === result.task_namespace && typeof task.group === "string" &&
    typeof task.status === "string" && (task.results == null || (Array.isArray(task.results) &&
      task.results.every(item => typeof item?.member === "string")));
  return result?.ok === true && runtimeOf(result) && typeof result.task_namespace === "string" &&
    result.task_namespace && Array.isArray(result.tasks) && result.tasks.every(valid) &&
    (result.active_tasks == null || (Array.isArray(result.active_tasks) && result.active_tasks.every(valid)));
}

function taskSnapshots(result) {
  const snapshots = [...(result?.tasks || []), ...(result?.active_tasks || [])];
  const byId = new Map();
  snapshots.forEach((task) => {
    const key = String(task?.task_namespace || "legacy") + ":" + String(task?.id);
    const previous = byId.get(key);
    const previousSequence = Number(previous?.update_sequence || 0);
    const nextSequence = Number(task?.update_sequence || 0);
    if (
      previous &&
      (previousSequence || nextSequence
        ? nextSequence < previousSequence
        : (terminal(previous.status) && !terminal(task.status)) ||
          Number(task.completed || 0) < Number(previous.completed || 0))
    )
      return;
    byId.set(key, { ...task, event_namespace: result.event_namespace });
  });
  return Array.from(byId.values());
}

function activeGroupTask(tasks, group) {
  return (tasks || [])
    .filter((task) => task.group === group && !terminal(task.status))
    .sort((left, right) => right.id - left.id)[0];
}

function isDirectGroupProbeResult(group, result) {
  if (result.paths === undefined) return true;
  return (
    Array.isArray(result.paths) &&
    result.paths.some(
      (path) =>
        Array.isArray(path) && path.length === 2 && path[0] === group && path[1] === result.member,
    )
  );
}

function latestTaskResults(tasks) {
  const results = new Map();
  (tasks || [])
    .slice()
    .sort((a, b) => a.id - b.id)
    .forEach((task) => {
      (task.results || []).forEach((result) => {
        if (!isDirectGroupProbeResult(task.group, result)) return;
        const key = task.group + "\0" + result.member;
        const previous = results.get(key);
        const previousAt = Number(previous?.tested_at_unix_ms || 0);
        const nextAt = Number(result?.tested_at_unix_ms || 0);
        if (!previous || !previousAt || !nextAt || nextAt >= previousAt) results.set(key, result);
      });
    });
  return results;
}

function taskMember(task, targets) {
  const member = String(task?.requested_member || task?.member || "").trim();
  return member || targets?.get(String(task?.id)) || "";
}

function rememberTaskTargets(targets, tasks) {
  const retained = new Set();
  (tasks || []).forEach((task) => {
    const id = String(task?.id);
    retained.add(id);
    const member = String(task?.requested_member || task?.member || "").trim();
    if (member) targets.set(id, member);
  });
  Array.from(targets.keys()).forEach((id) => {
    if (!retained.has(id)) targets.delete(id);
  });
}

function memberTestPending(tasks, targets, group, member) {
  return (tasks || []).some(
    (task) =>
      task.group === group &&
      !terminal(task.status) &&
      (!taskMember(task, targets) || taskMember(task, targets) === member) &&
      !(task.results || []).some(
        (result) => result.member === member && isDirectGroupProbeResult(group, result),
      ),
  );
}

function paintLatency(button, result, info, pending) {
  if (pending) {
    button.className = "spike-member-latency is-testing";
    button.title = _("Testing...");
    button.replaceChildren();
    return;
  }

  // Current metadata is authoritative, including an absent health observation.
  const useResult = !info && !!result;
  const matchingResult = useResult || (result?.tested_at_unix_ms != null &&
    result.tested_at_unix_ms === info?.last_test_at_unix_ms);
  const outcome = useResult ? result?.ok : info?.last_test_ok;
  const useResultUdp = !info && typeof result?.udp_ok === "boolean";
  const udpOk = useResultUdp ? result?.udp_ok : info?.last_udp_test_ok;
  const udpLatency = useResultUdp ? result?.udp_latency_ms : info?.last_udp_test_ms;
  const udpSummary =
    udpOk === true
      ? " · UDP " + (udpLatency != null ? "%d ms".format(Number(udpLatency)) : _("OK", "spike"))
      : udpOk === false
        ? " · UDP " + ((matchingResult && result?.udp_ok === false &&
            spike.statusError(result, "udp_error")) || _("fail"))
        : "";
  if (outcome === false) {
    button.className = "spike-member-latency is-failed";
    const reason = matchingResult && result?.ok === false ? spike.statusError(result) : null;
    button.title = (reason || _("fail")) + udpSummary;
    button.textContent = _("fail");
    return;
  }

  const value = useResult ? result?.latency_ms : info?.last_test_ms;
  const latency = value === null || value === undefined || value === "" ? NaN : Number(value);
  if (Number.isFinite(latency)) {
    const state = latency < 120 ? "is-fast" : latency < 300 ? "is-medium" : "is-slow";
    button.className = "spike-member-latency %s".format(state);
    button.title = "%d ms".format(latency) + udpSummary;
    button.textContent = "%dms".format(latency);
    return;
  }

  button.className = "spike-member-latency is-empty";
  button.title = _("Test") + udpSummary;
  button.replaceChildren();
}

return view.extend({
  load: function () {
    return Promise.all([
      spike.groups().catch(() => null),
      spike.groupTestTasks(100).catch(() => null),
    ]);
  },

  render: function (data) {
    this.batch?.dispose();
    this.batch = null;
    this.batchRevision = null;
    this.eventNamespace = runtimeOf(data[1]) || runtimeOf(data[0]);
    this.groupReadFailed = !validGroups(data[0]) || runtimeOf(data[0]) !== this.eventNamespace;
    this.taskReadFailed = !validTasks(data[1]);
    this.groups = this.groupReadFailed ? [] : data[0].groups;
    this.tasks = this.taskReadFailed ? [] : taskSnapshots(data[1]);
    this.testTargets = new Map();
    this.submittingTests = new Set();
    this.submittingSelections = new Set();
    this.taskNamespace = this.taskReadFailed ? "" : data[1].task_namespace;
    this.taskRefresh = null;
    this.taskMonitorFailed = false;
    this.groupHealthRefreshNeeded = this.groupReadFailed;
    this.groupReadSequence = (this.groupReadSequence || 0) + 1;
    rememberTaskTargets(this.testTargets, this.tasks);
    this.hiddenMode = storageChoice(HIDDEN_MODE_KEY, ["hide", "smart", "show"], "hide");
    this.expandMode = storageChoice(
      EXPAND_MODE_KEY,
      ["smart", "expand-all", "collapse-all", "remember"],
      "smart",
    );
    this.expanded = expansionStates();
    this.pinned = pinnedGroups();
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
      E("label", { class: "spike-field-grow spike-group-search" }, [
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

    this.readWarning = E("div", { role: "status" });
    box.appendChild(this.readWarning);
    this.showReadWarning();
    this.batchBox = E("div", {
      class: "cbi-section spike-group-batch",
      "aria-label": _("Cross-group tests"),
    });
    box.appendChild(this.batchBox);

    this.groupBox = E("div", { class: "spike-group-list" });
    box.appendChild(this.groupBox);
    this.setupBatch(this.groupReadFailed ? undefined : data[0].revision);
    this.renderGroups();
    poll.add(L.bind(this.refreshTasks, this));
    return box;
  },

  renderGroups: function () {
    this.renderBatch();
    if (!this.groupBox) return;
    const groups = searchFiltered(
      hiddenFiltered(this.groups || [], this.hiddenMode),
      this.query,
    ).sort(
      (left, right) => Number(this.pinned.has(right.name)) - Number(this.pinned.has(left.name)),
    );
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
        const overridden = group.override_member === member;
        const action = groupMemberAction(group, member);
        const result = taskResults.get(group.name + "\0" + member);
        const type = info ? (info.udp ? "%s/UDP".format(info.type) : info.type) : "—";
        const latency = E("button", {
          type: "button",
          class: "spike-member-latency",
          "aria-label": _("Test") + ": " + member,
          disabled: this.batch?.reserved.includes(group.name) || false,
          click: (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            return this.handleTest(group.name, member);
          },
        });
        paintLatency(
          latency,
          result,
          info,
          memberTestPending(this.tasks, this.testTargets, group.name, member),
        );
        memberList.appendChild(
          E(
            "div",
            {
              class: "spike-member-row%s%s%s".format(
                selected ? " is-selected" : "",
                overridden ? " is-overridden" : "",
                action !== "none" ? " is-actionable" : "",
              ),
              "data-group": group.name,
              "data-member": member,
              role: action !== "none" ? "button" : null,
              tabindex: action !== "none" ? "0" : null,
              "aria-label": overridden
                ? _("Resume automatic selection")
                : _("Select") + ": " + member,
              "aria-pressed": action !== "none" ? (selected ? "true" : "false") : null,
              title: overridden ? _("Click to resume automatic selection") : null,
              click: () => this.handleMember(group.name, member),
              keydown: (ev) => {
                if (ev.target !== ev.currentTarget) return;
                if (ev.key !== "Enter" && ev.key !== " ") return;
                ev.preventDefault();
                return this.handleMember(group.name, member);
              },
            },
            [
              E("div", { class: "spike-member-choice" }, [
                E("div", { class: "spike-member-name-line" }, [
                  E(
                    "span",
                    { class: "spike-member-selection-marker", "aria-hidden": "true" },
                    overridden ? pinIcon() : "",
                  ),
                  E("strong", { class: "spike-member-name", title: member }, member),
                ]),
                E("div", { class: "spike-member-meta" }, [
                  E("span", { class: "spike-member-type" }, type),
                  avoidingGroup(group.kind)
                    ? E(
                        "button",
                        {
                          type: "button",
                          class: "spike-member-avoid%s".format(info?.avoided ? " is-avoided" : ""),
                          "aria-pressed": info?.avoided ? "true" : "false",
                          title: info?.avoided
                            ? _("Stop avoiding in automatic groups")
                            : _("Avoid in automatic groups"),
                          click: (ev) => {
                            ev.preventDefault();
                            ev.stopPropagation();
                            return this.handleAvoid(member, !info?.avoided);
                          },
                          keydown: (ev) => ev.stopPropagation(),
                        },
                        info?.avoided ? _("Avoided") : _("Avoid"),
                      )
                    : "",
                ]),
              ]),
              latency,
            ],
          ),
        );
      });
      const activeTask = activeGroupTask(this.tasks, group.name);
      const pinned = this.pinned.has(group.name);
      const pinButton = E(
        "button",
        {
          type: "button",
          class: "spike-group-pin%s".format(pinned ? " is-pinned" : ""),
          "data-group": group.name,
          title: pinned ? _("Remove from top") : _("Keep on top"),
          "aria-label": pinned ? _("Remove from top") : _("Keep on top"),
          "aria-pressed": pinned ? "true" : "false",
          click: (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            this.togglePinned(group.name);
          },
        },
        pinned ? _("On top") : _("Keep on top"),
      );
      const overrideBadge = E(
        "span",
        {
          class: "spike-selected-pill spike-override-pill",
          hidden: group.override_member ? null : "",
        },
        [pinIcon(), E("span", _("Pinned route"))],
      );
      const resumeAuto = E(
        "button",
        {
          type: "button",
          class: "spike-group-auto",
          "data-group": group.name,
          hidden: group.override_member ? null : "",
          title: _("Resume automatic selection"),
          "aria-label": _("Resume automatic selection"),
          click: (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            return this.handleAuto(group.name);
          },
        },
        "↺ " + _("Resume automatic"),
      );
      const groupTest = E(
        "button",
        {
          type: "button",
          class: "spike-group-test%s".format(activeTask ? " is-testing" : ""),
          "data-group": group.name,
          title: activeTask ? _("Cancel") : _("Test all"),
          "aria-label": activeTask ? _("Cancel") : _("Test all"),
          disabled: !activeTask && (this.batch?.reserved.includes(group.name) || false),
          click: (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            const running = groupTest.activeTask;
            return running ? this.handleCancel(running) : this.handleTest(group.name, "");
          },
        },
        activeTask ? _("Cancel") : _("Test all"),
      );
      groupTest.activeTask = activeTask;
      const details = E(
        "details",
        {
          class: "cbi-section spike-group-card",
          "data-group": group.name,
          open: open ? "" : null,
        },
        [
          E("summary", [
            E("div", { class: "spike-group-heading" }, [
              E("div", { class: "spike-group-title-line" }, [
                E("h3", { title: group.name }, group.name),
                E("span", { class: "spike-group-kind" }, group.kind || "—"),
                overrideBadge,
                group.hidden ? E("span", { class: "spike-selected-pill" }, _("hidden")) : "",
              ]),
              E("div", { class: "spike-group-meta" }, [
                E("strong", { class: "spike-group-current", title: current }, current),
                E("small", { class: "spike-group-selection-basis" }, selectionBasis),
                E("small", _("%d members").format(members.length)),
              ]),
            ]),
            E("div", { class: "spike-group-actions" }, [resumeAuto, pinButton, groupTest]),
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
      ...(cards.length ? cards : [E("p", this.groupReadFailed ? _("Unavailable") : _("No matching policy groups."))]),
    );
  },

  togglePinned: function (groupName) {
    if (this.pinned.has(groupName)) this.pinned.delete(groupName);
    else this.pinned.add(groupName);
    persist(PINNED_GROUPS_KEY, Array.from(this.pinned));
    this.renderGroups();
  },

  showReadWarning: function () {
    if (!this.readWarning) return;
    const warnings = [];
    if (this.groupReadFailed) warnings.push(E("p", _("Unable to update policy groups.")));
    if (this.taskReadFailed) warnings.push(E("p", _("Unable to update group test progress")));
    if (warnings.length)
      warnings.push(E("button", { class: "btn", click: async () => {
        if (this.groupReadFailed) {
          const applied = await this.refreshGroups().catch(() => false);
          if (applied) this.groupHealthRefreshNeeded = false;
        }
        return this.refreshTasks();
      } }, _("Retry")));
    this.readWarning.replaceChildren(...warnings);
  },

  adoptRuntime: function (result) {
    const namespace = runtimeOf(result);
    if (!namespace || namespace === this.eventNamespace) return false;
    const changed = !!this.eventNamespace;
    this.eventNamespace = namespace;
    if (!changed) return false;
    this.groupReadSequence++;
    this.groups = [];
    this.tasks = [];
    this.testTargets.clear();
    this.taskNamespace = "";
    this.groupReadFailed = this.taskReadFailed = this.groupHealthRefreshNeeded = true;
    this.setupBatch(undefined);
    this.renderGroups();
    this.showReadWarning();
    return true;
  },

  refreshGroups: function (groupName) {
    const sequence = (this.groupReadSequence = (this.groupReadSequence || 0) + 1);
    return spike.groups().then((result) => {
      if (sequence !== this.groupReadSequence) return false;
      const changed = this.adoptRuntime(result);
      if (!validGroups(result)) {
        this.groupReadFailed = this.groupHealthRefreshNeeded = true;
        this.showReadWarning();
        throw new Error(_("Unable to update policy groups."));
      }
      const redraw = changed || this.groupReadFailed || this.batchRevision !== result.revision;
      this.groupReadFailed = false;
      this.showReadWarning();
      this.groups = result.groups;
      this.setupBatch(result.revision);
      if (groupName != null && !redraw) {
        this.groups.forEach((group) => this.syncGroupSelection(group.name));
        this.syncTestState();
      } else this.renderGroups();
      return true;
    }, (error) => {
      if (sequence !== this.groupReadSequence) return false;
      this.groupReadFailed = this.groupHealthRefreshNeeded = true;
      this.showReadWarning();
      throw error;
    });
  },

  syncGroupSelection: function (groupName) {
    if (!this.groupBox) return;
    const group = this.groups.find((candidate) => candidate.name === groupName);
    if (!group) return;

    this.groupBox.querySelectorAll(".spike-member-row").forEach((row) => {
      if (row.dataset.group !== groupName) return;
      const selected =
        group.selected === row.dataset.member || group.override_member === row.dataset.member;
      const overridden = group.override_member === row.dataset.member;
      const action = groupMemberAction(group, row.dataset.member);
      row.classList.toggle("is-selected", selected);
      row.classList.toggle("is-overridden", overridden);
      row.classList.toggle("is-actionable", action !== "none");
      if (action === "none") {
        row.removeAttribute("role");
        row.removeAttribute("tabindex");
        row.removeAttribute("aria-pressed");
      } else {
        row.setAttribute("role", "button");
        row.setAttribute("tabindex", "0");
        row.setAttribute("aria-pressed", selected ? "true" : "false");
      }
      row.setAttribute(
        "aria-label",
        overridden ? _("Resume automatic selection") : _("Select") + ": " + row.dataset.member,
      );
      row.title = overridden ? _("Click to resume automatic selection") : "";
      const marker = row.querySelector(".spike-member-selection-marker");
      if (marker) marker.replaceChildren(...(overridden ? [pinIcon()] : []));
    });

    const card = Array.from(this.groupBox.querySelectorAll(".spike-group-card")).find(
      (candidate) => candidate.dataset.group === groupName,
    );
    if (!card) return;
    const current = selectedMember(group) || _("No active member");
    const currentNode = card.querySelector(".spike-group-current");
    if (currentNode) {
      currentNode.textContent = current;
      currentNode.title = current;
    }
    const basisNode = card.querySelector(".spike-group-selection-basis");
    if (basisNode) basisNode.textContent = selectionBasisLabel(group.selection_basis);
    const overrideBadge = card.querySelector(".spike-override-pill");
    if (overrideBadge) overrideBadge.hidden = !group.override_member;
    const resumeAuto = card.querySelector(".spike-group-auto");
    if (resumeAuto) resumeAuto.hidden = !group.override_member;
  },

  refreshTasks: function () {
    if (this.taskRefresh) return this.taskRefresh;
    const observed = this.eventNamespace;
    let tasksRead = false;
    this.taskRefresh = spike
      .groupTestTasks(100)
      .then((result) => {
        if (observed !== this.eventNamespace) return;
        const changed = this.adoptRuntime(result);
        if (!validTasks(result)) throw new Error(_("Unable to update group test progress"));
        tasksRead = true;
        this.taskReadFailed = false;
        this.showReadWarning();
        const namespace = result.task_namespace;
        const previousTasks = this.tasks || [];
        const namespaceChanged = changed || (this.taskNamespace && namespace !== this.taskNamespace);
        if (namespaceChanged) {
          this.testTargets.clear();
          this.tasks = [];
        }
        this.taskNamespace = namespace;
        const previouslyActive = new Set(
          (this.tasks || []).filter((task) => !terminal(task.status)).map((task) => task.id),
        );
        this.tasks = taskSnapshots(result);
        rememberTaskTargets(this.testTargets, this.tasks);
        this.syncTestState();
        if (this.taskMonitorFailed) {
          this.taskMonitorFailed = false;
          this.groupBox?.removeAttribute("data-task-monitor-error");
        }
        const settled = Array.from(previouslyActive).some(
          (id) => !this.tasks.some((task) => task.id === id && !terminal(task.status)),
        );
        const progressed = this.tasks.some((task) => {
          const previous = previousTasks.find(
            (candidate) =>
              candidate.id === task.id && candidate.task_namespace === task.task_namespace,
          );
          return Number(task.completed || 0) > Number(previous?.completed || 0);
        });
        if (namespaceChanged || settled || progressed || this.groupHealthRefreshNeeded) {
          this.groupHealthRefreshNeeded = true;
          return this.refreshGroups("").then((applied) => {
            if (applied) this.groupHealthRefreshNeeded = false;
          });
        }
        return null;
      })
      .catch((error) => {
        if (!tasksRead) this.taskReadFailed = true;
        this.showReadWarning();
        if (!this.taskMonitorFailed) {
          this.taskMonitorFailed = true;
          this.groupBox?.setAttribute("data-task-monitor-error", "true");
          ui.addNotification(
            null,
            E("p", {}, _("Unable to update group test progress") + ": " + spike.errorText(error)),
            "warning",
          );
        }
        return null;
      })
      .finally(() => {
        this.taskRefresh = null;
      });
    return this.taskRefresh;
  },

  syncTestState: function () {
    if (!this.groupBox) return;
    const taskResults = latestTaskResults(this.tasks);
    this.groupBox.querySelectorAll(".spike-member-row").forEach((row) => {
      const group = this.groups.find((candidate) => candidate.name === row.dataset.group);
      const member = row.dataset.member;
      const button = row.querySelector(".spike-member-latency");
      if (!group || !member || !button) return;
      button.disabled = this.batch?.reserved.includes(group.name) || false;
      const info = (group.member_info || []).find((candidate) => candidate.name === member);
      const result = taskResults.get(group.name + "\0" + member);
      paintLatency(
        button,
        result,
        info,
        memberTestPending(this.tasks, this.testTargets, group.name, member),
      );
    });
    this.groupBox.querySelectorAll(".spike-group-test").forEach((button) => {
      const active = activeGroupTask(this.tasks, button.dataset.group);
      button.activeTask = active;
      const label = active ? _("Cancel") : _("Test all");
      button.classList.toggle("is-testing", !!active);
      button.title = label;
      button.setAttribute("aria-label", label);
      button.textContent = label;
      button.disabled = !active && (this.batch?.reserved.includes(button.dataset.group) || false);
    });
  },

  handleMember: function (groupName, member) {
    if (this.submittingSelections.has(groupName)) return Promise.resolve();
    const group = this.groups.find((candidate) => candidate.name === groupName);
    const action = groupMemberAction(group, member);
    if (action === "auto") return this.handleAuto(groupName);
    if (action === "select") return this.handleSelect(groupName, member);
    return Promise.resolve();
  },

  setSelectionBusy: function (groupName, busy) {
    if (!this.groupBox) return;
    this.groupBox.querySelectorAll(".spike-member-row").forEach((row) => {
      if (row.dataset.group !== groupName) return;
      row.classList.toggle("is-busy", busy);
      row.setAttribute("aria-disabled", busy ? "true" : "false");
    });
    const button = this.groupBox.querySelector(
      '.spike-group-auto[data-group="%s"]'.format(CSS.escape(groupName)),
    );
    if (button) button.disabled = busy;
  },

  handleSelect: function (group, member) {
    if (this.submittingSelections.has(group)) return Promise.resolve();
    this.submittingSelections.add(group);
    this.setSelectionBusy(group, true);
    return spike
      .groupSelect(group, member)
      .then((result) => {
        const err = spike.errorText(result);
        if (err) return ui.addNotification(null, E("p", err), "danger");
        const current = this.groups.find((candidate) => candidate.name === group);
        if (current) {
          current.selected = result?.member || member;
          if (automaticGroup(current.kind)) {
            current.override_member = result?.member || member;
            current.selection_basis = "manual_override";
          }
          this.syncGroupSelection(group);
        }
        return this.refreshGroups(group).catch((error) =>
          ui.addNotification(
            null,
            E("p", _("Selection changed, but status refresh failed") + ": " + String(error)),
            "warning",
          ),
        );
      })
      .catch((error) => ui.addNotification(null, E("p", String(error)), "danger"))
      .finally(() => {
        this.submittingSelections.delete(group);
        this.setSelectionBusy(group, false);
      });
  },

  handleAuto: function (group) {
    if (this.submittingSelections.has(group)) return Promise.resolve();
    this.submittingSelections.add(group);
    this.setSelectionBusy(group, true);
    return spike
      .groupAuto(group)
      .then((result) => {
        const err = spike.errorText(result);
        if (err) return ui.addNotification(null, E("p", err), "danger");
        const current = this.groups.find((candidate) => candidate.name === group);
        if (current) {
          current.override_member = null;
          current.selected = result?.member || current.selected;
          current.selection_basis = null;
          this.syncGroupSelection(group);
        }
        return this.refreshGroups(group).catch((error) =>
          ui.addNotification(
            null,
            E("p", _("Selection changed, but status refresh failed") + ": " + String(error)),
            "warning",
          ),
        );
      })
      .catch((error) => ui.addNotification(null, E("p", String(error)), "danger"))
      .finally(() => {
        this.submittingSelections.delete(group);
        this.setSelectionBusy(group, false);
      });
  },

  handleAvoid: function (member, avoid) {
    if (this.submittingAvoidance) return Promise.resolve();
    this.submittingAvoidance = true;
    return spike
      .policyAvoid(avoid ? "add" : "remove", member)
      .then((result) => {
        const err = spike.errorText(result);
        if (err) return ui.addNotification(null, E("p", err), "danger");
        return this.refreshGroups();
      })
      .catch((error) => ui.addNotification(null, E("p", String(error)), "danger"))
      .finally(() => {
        this.submittingAvoidance = false;
      });
  },

  handleTest: function (group, member) {
    if (this.batch?.reserved.includes(group)) return Promise.resolve();
    const key = group + "\0" + (member || "*");
    if (this.submittingTests.has(key)) return Promise.resolve();
    if (
      this.tasks.some(
        (task) =>
          task.group === group &&
          !terminal(task.status) &&
          taskMember(task, this.testTargets) === member,
      )
    )
      return Promise.resolve();
    this.submittingTests.add(key);
    return spike
      .groupTest(group, member, this.eventNamespace)
      .then((task) => {
        const err = spike.errorText(task);
        if (err) return ui.addNotification(null, E("p", err), "danger");
        if (task?.id != null && task.event_namespace === this.eventNamespace &&
            task.task_namespace === this.taskNamespace) {
          if (Number(task.completed || 0) > 0) this.groupHealthRefreshNeeded = true;
          if (member) this.testTargets.set(String(task.id), member);
          this.tasks = [task, ...this.tasks.filter((candidate) => candidate.id !== task.id)];
          this.syncTestState();
        }
        return this.refreshTasks();
      })
      .finally(() => this.submittingTests.delete(key));
  },

  handleCancel: async function (task) {
    if (!task?.event_namespace || task.event_namespace !== this.eventNamespace ||
        !task.task_namespace || task.task_namespace !== this.taskNamespace ||
        !this.tasks.includes(task) || terminal(task.status)) {
      ui.addNotification(null, E("p", _("The runtime changed. Refresh its status before retrying.", "spike")), "warning");
      return this.refreshTasks();
    }
    try {
      const result = await spike.groupTestCancel(task.id, task.event_namespace);
      const err = spike.errorText(result);
      if (err) ui.addNotification(null, E("p", err), "danger");
    } catch (error) {
      ui.addNotification(null, E("p", spike.errorText(error)), "danger");
    }
    return this.refreshTasks();
  },

  setupBatch: function (revision) {
    if (revision === this.batchRevision) return;
    this.batch?.dispose();
    this.batch = null;
    this.batchRevision = revision;
    if (!Number.isSafeInteger(revision) || revision < 0 || !this.batchBox) {
      this.renderBatch();
      return;
    }
    const root = this.batchBox;
    let mounted = false;
    const current = () => {
      if (root.isConnected) mounted = true;
      return this.batchBox === root && this.batch === session && (!mounted || root.isConnected);
    };
    const read = async (operation) => {
      if (!current()) {
        session.dispose();
        throw new Error("Retired batch observation");
      }
      const value = await operation();
      if (!value || value.ok === false || Number(value.http_status) >= 400)
        throw new Error("Unconfirmed batch operation");
      return { value, namespace: value.event_namespace || null };
    };
    const session = groupBatch.create(
      {
        context: () => read(() => spike.groupTestContext()),
        start: (group, namespace) => read(() => spike.groupTest(group, "", namespace)),
        get: (id, namespace) => read(() => spike.groupTestTask(id, namespace)),
        cancel: async (id, namespace) => {
          const value = await spike.groupTestCancel(id, namespace);
          if (!value || value.ok === false || Number(value.http_status) >= 400)
            throw new Error("Unconfirmed batch cancellation");
          return { value, namespace: value.event_namespace || null };
        },
        active: (group) => Boolean(activeGroupTask(this.tasks, group)),
        record: (task) => {
          if (!current()) {
            session.dispose();
            return;
          }
          if (task.event_namespace !== this.eventNamespace) return;
          if (
            task.task_namespace &&
            this.taskNamespace &&
            task.task_namespace !== this.taskNamespace
          ) {
            this.tasks = [];
            this.testTargets.clear();
          }
          if (task.task_namespace) this.taskNamespace = task.task_namespace;
          this.tasks = [task, ...this.tasks.filter((item) => item.id !== task.id)];
          if (Number(task.completed || 0) > 0) this.groupHealthRefreshNeeded = true;
          this.syncTestState();
        },
      },
      revision,
      () => {
        if (!current()) {
          session.dispose();
          return;
        }
        this.renderBatch();
        this.syncTestState();
      },
    );
    this.batch = session;
    void session.load();
  },

  batchMessage: function (message) {
    switch (message) {
      case "Could not bind batch tests to this runtime. Reload the group catalog.":
        return _("Could not bind batch tests to this runtime. Reload the group catalog.");
      case "Batch runtime changed. Reload the group catalog before testing.":
        return _("Batch runtime changed. Reload the group catalog before testing.");
      case "Unable to confirm this group test. Retry status or stop observing.":
        return _("Unable to confirm this group test. Retry status or stop observing.");
      case "Group test start is unconfirmed. Check recent tasks before starting again.":
        return _("Group test start is unconfirmed. Check recent tasks before starting again.");
      case "Unable to confirm cancellation. Retry Cancel or inspect task status.":
        return _("Unable to confirm cancellation. Retry Cancel or inspect task status.");
      default:
        return _("Batch status is unavailable.");
    }
  },

  renderBatch: function () {
    if (!this.batchBox) return;
    const state = this.batch;
    const names = () =>
      searchFiltered(hiddenFiltered(this.groups || [], this.hiddenMode), this.query).map(
        (group) => group.name,
      );
    const buttons = [
      E(
        "button",
        {
          class: "btn",
          id: "spike-batch-start",
          disabled: !state?.ready || state.running || !names().length,
          click: () => state?.start(names()),
          type: "button",
        },
        _("Test matching groups"),
      ),
    ];
    if (state?.running)
      buttons.push(
        E(
          "button",
          {
            class: "btn",
            id: "spike-batch-cancel",
            disabled: state.cancelling,
            click: () => state.cancel(),
            type: "button",
          },
          _("Cancel batch"),
        ),
      );
    if (state?.paused && state.task)
      buttons.push(
        E(
          "button",
          {
            class: "btn",
            id: "spike-batch-retry",
            disabled: state.reading || state.cancelling,
            click: () => state.poll(),
            type: "button",
          },
          _("Retry status"),
        ),
      );
    if (state?.paused)
      buttons.push(
        E(
          "button",
          {
            class: "btn",
            id: "spike-batch-forget",
            disabled: state.starting || state.reading || state.cancelling,
            type: "button",
            click: () =>
              ui.showModal(_("Stop observing"), [
                E("p", _("Stop observing this batch? An accepted test may continue in Core.")),
                E("div", { class: "right" }, [
                  E("button", { class: "btn", click: () => ui.hideModal() }, _("Cancel")),
                  E(
                    "button",
                    {
                      class: "btn cbi-button-negative",
                      click: () => {
                        ui.hideModal();
                        state.forget();
                      },
                    },
                    _("Stop observing"),
                  ),
                ]),
              ]),
          },
          _("Stop observing"),
        ),
      );
    if (!state?.running)
      buttons.push(
        E(
          "button",
          {
            class: "btn",
            id: "spike-batch-reload",
            disabled: !state || state.reading,
            click: () => state?.load(),
            type: "button",
          },
          _("Reload group catalog"),
        ),
      );
    const content = [
      E("div", { class: "spike-filter-bar" }, buttons),
      E(
        "small",
        _(
          "Tests matching groups in full, one at a time. Closing this page stops the queue; an accepted test may continue in Core.",
        ),
      ),
    ];
    if (state?.total)
      content.push(
        E("p", { role: "status" }, _("%d / %d groups processed").format(state.done, state.total)),
      );
    if (state?.reading && !state.running)
      content.push(E("p", { role: "status" }, _("Loading group catalog...")));
    if (state?.message) content.push(E("p", { role: "status" }, this.batchMessage(state.message)));
    this.batchBox.replaceChildren(...content);
  },

  handleSaveApply: null,
  handleSave: null,
  handleReset: null,
});
