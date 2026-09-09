"use strict";
"require view";
"require ui";
"require tools.spike as spike";

return view.extend({
  load: function () {
    return spike.modules().catch(() => ({ modules: [] }));
  },

  render: function (data) {
    this.modules = data?.modules || [];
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
          E(
            "button",
            { class: "btn cbi-button-positive", click: ui.createHandlerFn(this, "handleInstall") },
            _("Install"),
          ),
        ]),
      ]),
    ]);
    spike.decorate(body);
    this.listBox = E("div", { class: "cbi-section" });
    body.appendChild(this.listBox);
    this.renderModules();
    return body;
  },

  renderModules: function () {
    const rows = this.modules.map((module, index) =>
      E("tr", { class: "tr cbi-rowstyle-%d".format((index % 2) + 1) }, [
        E("td", { class: "td" }, module.name),
        E("td", { class: "td" }, module.source || "—"),
        E("td", { class: "td" }, module.enabled ? _("Enabled") : _("Disabled")),
        E("td", { class: "td" }, module.url || "—"),
        E("td", { class: "td" }, [
          E(
            "button",
            {
              class: "btn cbi-button-action",
              click: ui.createHandlerFn(this, "handleToggle", module.name, !module.enabled),
            },
            module.enabled ? _("Disable") : _("Enable"),
          ),
          " ",
          E(
            "button",
            {
              class: "btn cbi-button-negative",
              click: ui.createHandlerFn(this, "handleUninstall", module.name),
            },
            _("Uninstall"),
          ),
        ]),
      ]),
    );
    this.listBox.replaceChildren(
      E("h3", _("Installed modules")),
      rows.length
        ? E("table", { class: "table spike-data-table" }, [
            E("tr", { class: "tr table-titles" }, [
              E("th", { class: "th" }, _("Name")),
              E("th", { class: "th" }, _("Source")),
              E("th", { class: "th" }, _("State")),
              E("th", { class: "th" }, _("URL")),
              E("th", { class: "th" }, _("Action")),
            ]),
            ...rows,
          ])
        : E("p", _("No installed modules.")),
    );
  },

  refresh: function (result) {
    const err = spike.errorText(result);
    if (err) return ui.addNotification(null, E("p", err), "danger");
    return spike.modules().then((next) => {
      this.modules = next?.modules || [];
      this.renderModules();
    });
  },

  handleInstall: function () {
    const name = document.getElementById("module-name").value.trim();
    const url = document.getElementById("module-url").value.trim();
    if (!name || !url)
      return ui.addNotification(null, E("p", _("Name and URL are required.")), "danger");
    return spike.moduleInstall(name, url).then(L.bind(this.refresh, this));
  },

  handleToggle: function (name, enabled) {
    return spike.moduleToggle(name, enabled).then(L.bind(this.refresh, this));
  },

  handleUninstall: function (name) {
    return ui.showModal(_("Uninstall module"), [
      E("p", _("Remove %s and reload the active Profile?").format(name)),
      E("p", _("The module source must be installed again before it can be re-enabled.")),
      E("div", { class: "right" }, [
        E("button", { class: "btn", click: ui.hideModal }, _("Cancel")),
        " ",
        E("button", {
          class: "btn cbi-button-negative",
          click: ui.createHandlerFn(this, function () {
            ui.hideModal();
            return spike.moduleUninstall(name).then(L.bind(this.refresh, this));
          }),
        }, _("Uninstall")),
      ]),
    ]);
  },

  handleSaveApply: null,
  handleSave: null,
  handleReset: null,
});
