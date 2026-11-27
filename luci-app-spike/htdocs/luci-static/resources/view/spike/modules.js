"use strict";
"require view";
"require ui";
"require tools.spike as spike";
"require tools.spike_module_updates as moduleUpdates";

const completionOf = (state) =>
  ["succeeded", "failed"].includes(state.phase) ? state.id + ":" + state.phase : null;

// Without persistent storage, the reference is kept for this page only and
// Core's running task still blocks a second submission.
function taskStorage() {
  try {
    window.localStorage.getItem("spike.luci.module-update");
    return {
      getItem: (key) => window.localStorage.getItem(key),
      setItem: (key, value) => window.localStorage.setItem(key, value),
      removeItem: (key) => window.localStorage.removeItem(key),
    };
  } catch {
    const entries = new Map();
    return {
      getItem: (key) => entries.get(key) ?? null,
      setItem: (key, value) => entries.set(key, value),
      removeItem: (key) => entries.delete(key),
    };
  }
}

return view.extend({
  load: function () {
    this.updates = moduleUpdates.create(spike, taskStorage());
    // The inventory is read after the task state, so a completion seen here is already reflected.
    return this.updates.check().then((state) => {
      this.completion = completionOf(state);
      return spike.modules().catch(() => ({ error: _("Request failed") }));
    });
  },

  render: function (data) {
    this.modules = data?.modules || [];
    this.listError = !Array.isArray(data?.modules) || !!data?.error;
    this.installButton = E(
      "button",
      { class: "btn cbi-button-positive", click: ui.createHandlerFn(this, "handleInstall") },
      _("Install"),
    );
    const body = E("div", { class: "cbi-map" }, [
      spike.pageHeader(
        _("Profile overlays"),
        _("Modules"),
        _(
          "Install, enable, disable, or uninstall Core-managed modules. Runtime reload remains transactional.",
        ),
        [],
      ),
      E("div", { class: "cbi-section" }, [
        E("h3", _("Install module")),
        E("div", { class: "spike-action-row" }, [
          E("input", { id: "module-name", class: "spike-control-medium", placeholder: _("Name") }),
          E("input", {
            id: "module-url",
            class: "spike-control-wide",
            type: "url",
            placeholder: "https://modules.example.test/example.sgmodule",
          }),
          this.installButton,
        ]),
      ]),
    ]);
    this.root = body;
    spike.decorate(body);
    this.taskBox = E("div", { class: "cbi-section", role: "status" });
    this.listBox = E("div", { class: "cbi-section" });
    body.appendChild(this.taskBox);
    body.appendChild(this.listBox);
    this.renderTask();
    this.renderModules();
    this.schedulePoll();
    return body;
  },

  locked: function () {
    return this.submitting || this.listError || this.updates.state().locked;
  },

  renderTask: function () {
    const state = this.updates.state();
    const labels = {
      submitting: _("Submitting…"),
      running: _("Updating…"),
      unknown: _("Result unconfirmed"),
      succeeded: _("Completed"),
      failed: _("Failed"),
    };
    this.taskBox.replaceChildren(
      E("h3", _("Module update")),
      state.id ? E("p", _("Task") + ": " + state.id) : "",
      this.submitting || state.phase
        ? E("p", labels[this.submitting ? "submitting" : state.phase])
        : "",
      state.error ? E("p", { class: "alert-message warning", role: "alert" }, state.error) : "",
      E(
        "button",
        { class: "btn", click: ui.createHandlerFn(this, "observeTask") },
        _("Retry status query"),
      ),
      state.canDismiss
        ? E(
            "button",
            { class: "btn", click: ui.createHandlerFn(this, "handleDismiss") },
            _("Forget observation…"),
          )
        : "",
    );
    this.installButton.disabled = this.locked();
  },

  schedulePoll: function () {
    clearTimeout(this.taskTimer);
    const state = this.updates.state();
    if (
      (state.phase !== "running" &&
        state.phase !== "submitting" &&
        !state.busy &&
        !(state.phase === "unknown" && !state.canDismiss)) ||
      this.queryFailures >= 3
    )
      return;
    this.taskTimer = setTimeout(() => {
      if (this.root.isConnected === false) return;
      this.observeTask(false);
    }, 1000);
  },

  observeTask: function (manual) {
    if (manual !== false) this.queryFailures = 0;
    return this.updates.check().then(async (state) => {
      this.queryFailures = state.queryFailed ? (this.queryFailures || 0) + 1 : 0;
      const completion = completionOf(state);
      if (completion && completion !== this.completion) {
        this.completion = completion;
        await this.reloadModules();
      }
      this.renderTask();
      this.renderModules();
      this.schedulePoll();
    });
  },

  submit: function (changes, legacy) {
    if (this.locked()) return this.observeTask();
    this.submitting = true;
    const pending = this.updates.start(changes, legacy);
    this.renderTask();
    this.renderModules();
    return pending
      .finally(() => {
        this.submitting = false;
      })
      .then(() => this.observeTask());
  },

  handleDismiss: function () {
    return ui.showModal(_("Forget module update observation"), [
      E(
        "p",
        _(
          "This only forgets the unconfirmed result. It does not cancel or roll back a module update. Inspect the module and runtime state before continuing.",
        ),
      ),
      E("div", { class: "right" }, [
        E("button", { class: "btn", click: ui.hideModal }, _("Cancel")),
        E(
          "button",
          {
            class: "btn cbi-button-negative",
            click: ui.createHandlerFn(this, async function () {
              ui.hideModal();
              try {
                await this.updates.dismissUnknown();
              } catch {
                ui.addNotification(
                  null,
                  E("p", _("Unable to check module updates. Retry the status query.")),
                  "danger",
                );
              }
              this.renderTask();
              this.renderModules();
            }),
          },
          _("Confirm"),
        ),
      ]),
    ]);
  },

  renderModules: function () {
    const rows = this.modules.map((module, index) =>
      E("tr", { class: "tr cbi-rowstyle-%d".format((index % 2) + 1) }, [
        E("td", { class: "td" }, module.name),
        E("td", { class: "td" }, module.source || "—"),
        E("td", { class: "td" }, module.enabled ? _("Enabled") : _("Disabled", 'spike')),
        E("td", { class: "td" }, module.url || "—"),
        E("td", { class: "td" }, [
          E(
            "button",
            {
              class: "btn cbi-button-action",
              disabled: this.locked() ? "" : null,
              click: ui.createHandlerFn(this, "handleToggle", module.name, !module.enabled),
            },
            module.enabled ? _("Disable", 'spike') : _("Enable"),
          ),
          " ",
          E(
            "button",
            {
              class: "btn cbi-button-negative",
              disabled: this.locked() ? "" : null,
              click: ui.createHandlerFn(this, "handleUninstall", module.name),
            },
            _("Uninstall"),
          ),
        ]),
      ]),
    );
    this.listBox.replaceChildren(
      E("h3", _("Installed modules")),
      E(
        "button",
        {
          class: "btn",
          click: ui.createHandlerFn(this, async function () {
            await this.reloadModules();
            return this.observeTask();
          }),
        },
        _("Refresh status"),
      ),
      this.listError
        ? E("p", { class: "alert-message warning", role: "alert" }, _("Request failed"))
        : "",
      rows.length
        ? E("table", { class: "table spike-data-table" }, [
            E("tr", { class: "tr table-titles" }, [
              E("th", { class: "th" }, _("Name")),
              E("th", { class: "th" }, _("Source", 'spike')),
              E("th", { class: "th" }, _("State")),
              E("th", { class: "th" }, _("URL")),
              E("th", { class: "th" }, _("Action")),
            ]),
            ...rows,
          ])
        : this.listError
          ? ""
          : E("p", _("No installed modules.")),
    );
  },

  reloadModules: function () {
    return spike
      .modules()
      .then((next) => {
        if (!Array.isArray(next?.modules) || next?.error)
          throw new Error("Invalid module inventory");
        this.modules = next.modules;
        this.listError = false;
      })
      .catch(() => {
        this.listError = true;
      })
      .finally(() => {
        this.renderTask();
        this.renderModules();
      });
  },

  handleInstall: function () {
    const name = document.getElementById("module-name").value.trim();
    const url = document.getElementById("module-url").value.trim();
    if (!name || !url)
      return ui.addNotification(null, E("p", _("Name and URL are required.")), "danger");
    return this.submit({ name, url }, () => spike.moduleInstall(name, url));
  },

  handleToggle: function (name, enabled) {
    return this.submit({ name, enabled: !!enabled }, () => spike.moduleToggle(name, enabled));
  },

  handleUninstall: function (name) {
    return ui.showModal(_("Uninstall module"), [
      E("p", _("Remove %s and reload the active Profile?").format(name)),
      E("p", _("The module source must be installed again before it can be re-enabled.")),
      E("div", { class: "right" }, [
        E("button", { class: "btn", click: ui.hideModal }, _("Cancel")),
        " ",
        E(
          "button",
          {
            class: "btn cbi-button-negative",
            click: ui.createHandlerFn(this, function () {
              ui.hideModal();
              return this.submit({ uninstall: name }, () => spike.moduleUninstall(name));
            }),
          },
          _("Uninstall"),
        ),
      ]),
    ]);
  },

  handleSaveApply: null,
  handleSave: null,
  handleReset: null,
});
