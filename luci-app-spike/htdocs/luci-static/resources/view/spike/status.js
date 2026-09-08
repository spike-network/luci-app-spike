"use strict";
"require view";
"require ui";
"require uci";
"require poll";
"require tools.spike as spike";

function badge(ok, okText, failText) {
  return E(
    "span",
    {
      class: "spike-status-pill " + (ok ? "is-ok" : "is-bad"),
    },
    ok ? okText : failText,
  );
}

function kvTable(rows) {
  const table = E("table", { class: "table spike-kv-table" });
  rows.forEach((row, index) => {
    table.appendChild(
      E(
        "tr",
        { class: index % 2 ? "tr cbi-rowstyle-2" : "tr cbi-rowstyle-1" },
        [
          E("td", { class: "td left" }, [safeNode(row[0])]),
          E("td", { class: "td left" }, [safeNode(row[1])]),
        ],
      ),
    );
  });
  return table;
}

function sessionPoolTable(pools) {
  const table = E("table", { class: "table spike-session-pools" }, [
    E("tr", { class: "tr table-titles" }, [
      E("th", { class: "th left" }, [safeNode(_("Pool"))]),
      E("th", { class: "th left" }, [safeNode(_("Occupancy"))]),
      E("th", { class: "th left" }, [safeNode(_("Active"))]),
      E("th", { class: "th left" }, [safeNode(_("Reuse / miss"))]),
      E("th", { class: "th left" }, [
        safeNode(_("Created / rebuilt / evicted")),
      ]),
      E("th", { class: "th left" }, [safeNode(_("Failures"))]),
    ]),
  ]);
  pools.forEach((pool, index) => {
    const occupancy = "%s/%s keys · %s sessions · %s/key".format(
      pool.keys ?? 0,
      pool.max_keys ?? "—",
      pool.sessions ?? 0,
      pool.max_sessions_per_key ?? "—",
    );
    const failures = pool.last_failure
      ? "%s · %s".format(pool.failures_total ?? 0, pool.last_failure)
      : String(pool.failures_total ?? 0);
    table.appendChild(
      E(
        "tr",
        { class: index % 2 ? "tr cbi-rowstyle-2" : "tr cbi-rowstyle-1" },
        [
          E("td", { class: "td left" }, [safeNode(pool.name)]),
          E("td", { class: "td left" }, [safeNode(occupancy)]),
          E("td", { class: "td left" }, [safeNode(pool.active ?? "—")]),
          E("td", { class: "td left" }, [
            safeNode(
              "%s / %s".format(pool.reuses_total ?? 0, pool.misses_total ?? 0),
            ),
          ]),
          E("td", { class: "td left" }, [
            safeNode(
              "%s / %s / %s".format(
                pool.created_total ?? 0,
                pool.rebuilds_total ?? 0,
                pool.evictions_total ?? 0,
              ),
            ),
          ]),
          E("td", { class: "td left" }, [safeNode(failures)]),
        ],
      ),
    );
  });
  return table;
}

function safeNode(value) {
  if (value instanceof Node) return value;
  return document.createTextNode(value == null ? "—" : String(value));
}

function diffTable(changes) {
  const table = E("table", { class: "table spike-diff-table" }, [
    E("tr", { class: "tr table-titles" }, [
      E("th", { class: "th left" }, [safeNode(_("Field"))]),
      E("th", { class: "th left" }, [safeNode(_("Last applied"))]),
      E("th", { class: "th left" }, [safeNode(_("Desired UCI"))]),
    ]),
  ]);
  changes.forEach((change, index) => {
    let after = change.after;
    if (change.sensitive && change.before === change.after)
      after = "%s (%s)".format(after, _("changed"));
    table.appendChild(
      E(
        "tr",
        { class: index % 2 ? "tr cbi-rowstyle-2" : "tr cbi-rowstyle-1" },
        [
          E("td", { class: "td left" }, [
            safeNode((change.field || "").replace(/_/g, " ")),
          ]),
          E("td", { class: "td left" }, [safeNode(change.before)]),
          E("td", { class: "td left" }, [safeNode(after)]),
        ],
      ),
    );
  });
  return table;
}

function actionButton(id, label, handler, style, disabled) {
  return E(
    "button",
    {
      class: "btn spike-button " + (style || "cbi-button-apply"),
      click: ui.createHandlerFn(this, handler),
      id: id,
      disabled: disabled ? "" : null,
    },
    [label],
  );
}

return view.extend({
  load: function () {
    return Promise.all([
      uci.load("spike"),
      spike.version().catch(() => ({})),
      spike.status(),
      spike.runtimeStatus().catch(() => null),
      spike.metrics().catch(() => null),
      spike.outbound().catch(() => null),
      spike.policies().catch(() => ({ policies: [] })),
      spike.applyStatus("").catch(() => ({ phase: "idle", result: "idle" })),
      spike.configurationDiff().catch(() => null),
    ]);
  },

  render: function (data) {
    const version = data[1] || {};
    const running = data[2] === true || version.running === true;
    const status = data[3] && !data[3].error ? data[3] : null;
    const metrics = data[4] && !data[4].error ? data[4] : null;
    const outbound = data[5] && !data[5].error ? data[5] : null;
    const policies = data[6]?.policies || [];
    const operation = data[7] || { phase: "idle", result: "idle" };
    const configDiff = data[8];
    const transitioning = operation.result === "running";
    const enabled = uci.get("spike", "main", "enabled") === "1";
    const profile = uci.get("spike", "main", "profile") || "example.conf";
    const capture = uci.get("spike", "main", "capture") || "none";

    const body = E("div", { class: "spike-app spike-dashboard" });
    const overview = E("div", { class: "cbi-section spike-overview" }, [
      E("h3", _("Overview")),
      kvTable([
        [_("Service"), badge(running, _("Running"), _("Stopped"))],
        [_("Enabled at boot"), enabled ? _("Yes") : _("No")],
        [_("Version"), version.version || _("Not installed")],
        [_("Profile"), profile],
        [_("Capture"), capture],
        [
          _("Revision"),
          status?.revision != null ? String(status.revision) : "—",
        ],
        [
          _("Groups / leaves / rules"),
          status
            ? "%d / %d / %d".format(
                status.groups || 0,
                status.leaves || 0,
                status.rules || 0,
              )
            : "—",
        ],
        [
          _("GeoIP"),
          status ? (status.geoip_loaded ? _("Loaded") : _("Not loaded")) : "—",
        ],
        [_("Outbound mode"), outbound?.mode || "—"],
        [
          _("Configuration operation"),
          operation.phase === "idle"
            ? _("Idle")
            : "%s · %s · %s · %s".format(
                operation.action || "apply",
                operation.phase || "—",
                operation.result || "—",
                operation.action_taken || "none",
              ),
        ],
      ]),
    ]);

    const operationRows =
      operation.phase === "idle"
        ? []
        : [
            [_("Operation ID"), operation.operation_id || "—"],
            [_("Action"), operation.action || "apply"],
            [_("Phase"), operation.phase || "—"],
            [_("Result"), operation.result || "—"],
            [_("Runtime action"), operation.action_taken || "none"],
            [_("Message"), operation.message || "—"],
          ];
    const configState = E("div", { class: "cbi-section spike-config-state" }, [
      E("h3", _("Configuration state")),
      configDiff?.baseline_available === false
        ? E("p", [
            safeNode(_("No successful apply baseline is available yet.")),
          ])
        : configDiff?.in_sync === true
          ? E("p", [
              badge(
                true,
                _("Desired UCI matches the last successful apply"),
                _("Pending changes"),
              ),
            ])
          : configDiff?.changes?.length
            ? diffTable(configDiff.changes)
            : E("p", [safeNode(_("Configuration difference is unavailable."))]),
      operationRows.length ? E("h4", _("Latest operation")) : "",
      operationRows.length ? kvTable(operationRows) : "",
      configDiff?.runtime_preview
        ? E("p", [
            safeNode(
              _("Core reload preview: %s").format(
                configDiff.runtime_preview.classification || "—",
              ),
            ),
          ])
        : "",
    ]);

    const listeners = E("div", { class: "cbi-section spike-listeners" }, [
      E("h3", _("Listeners")),
      status?.listeners && status.listeners.length
        ? kvTable(status.listeners.map((item) => [item.kind, item.address]))
        : E("p", _("No active listeners. Start Spike with a valid profile.")),
    ]);

    const traffic = E("div", { class: "cbi-section spike-runtime" }, [
      E("h3", _("Runtime")),
      metrics
        ? kvTable([
            [_("Uptime"), "%d s".format(metrics.uptime_seconds || 0)],
            [_("Live connections"), String(metrics.connections?.live ?? "—")],
            [
              _("Started / finished"),
              "%s / %s".format(
                metrics.connections?.started_total ?? "—",
                metrics.connections?.finished_total ?? "—",
              ),
            ],
            [
              _("Upload"),
              spike.formatBytes(metrics.traffic?.upload_bytes_total),
            ],
            [
              _("Download"),
              spike.formatBytes(metrics.traffic?.download_bytes_total),
            ],
            [
              _("Upload rate"),
              spike.formatRate(metrics.traffic?.upload_bytes_per_second),
            ],
            [
              _("Download rate"),
              spike.formatRate(metrics.traffic?.download_bytes_per_second),
            ],
            [
              _("DNS cache / fake-IP"),
              "%s / %s".format(
                metrics.dns?.cache_entries ?? "—",
                metrics.dns?.fake_ip_entries ?? "—",
              ),
            ],
          ])
        : E("p", _("Metrics are unavailable while Spike is stopped.")),
    ]);
    const sessionPools = E(
      "div",
      { class: "cbi-section spike-session-pools-section" },
      [
        E("h3", _("Session pools")),
        E(
          "p",
          _(
            "Bounded reusable sessions and lifecycle counters reported by Spike core.",
          ),
        ),
        metrics?.session_pools?.length
          ? sessionPoolTable(metrics.session_pools)
          : E("p", _("No session pool metrics are available.")),
      ],
    );

    const controls = E("div", { class: "cbi-section spike-controls" }, [
      E("h3", _("Control")),
      E("div", { class: "cbi-page-actions spike-action-row" }, [
        !running
          ? actionButton.call(
              this,
              "btn-start",
              _("Start"),
              this.handleStart,
              "cbi-button-save",
              transitioning,
            )
          : "",
        " ",
        actionButton.call(
          this,
          "btn-reload",
          _("Reload profile"),
          this.handleReload,
          running ? "cbi-button-apply" : "cbi-button-action",
          transitioning,
        ),
        " ",
        actionButton.call(
          this,
          "btn-refresh",
          _("Refresh"),
          this.handleRefresh,
          "cbi-button-action",
        ),
        E("details", { class: "spike-more-actions" }, [
          E("summary", _("More")),
          E("div", { class: "spike-action-row" }, [
            actionButton.call(
              this,
              "btn-stop",
              _("Stop"),
              this.handleStop,
              "cbi-button-negative",
              transitioning,
            ),
            actionButton.call(
              this,
              "btn-restart",
              _("Restart"),
              this.handleRestart,
              "cbi-button-action",
              transitioning,
            ),
          ]),
        ]),
      ]),
      E("div", { class: "spike-filter-bar spike-outbound-controls" }, [
        E("label", [
          E("span", _("Outbound")),
          E("select", { id: "spike-outbound-mode" }, [
            E(
              "option",
              {
                value: "rule",
                selected: outbound?.mode === "rule" ? "" : null,
              },
              _("Rule"),
            ),
            E(
              "option",
              {
                value: "direct",
                selected: outbound?.mode === "direct" ? "" : null,
              },
              _("Direct"),
            ),
            E(
              "option",
              {
                value: "global",
                selected: outbound?.mode === "global" ? "" : null,
              },
              _("Global"),
            ),
          ]),
        ]),
        E("label", { class: "spike-field-grow" }, [
          E("span", _("Global policy")),
          E(
            "select",
            {
              id: "spike-outbound-policy",
            },
            [
              E("option", { value: "" }, _("Select global policy")),
              ...policies.map((policy) =>
                E(
                  "option",
                  {
                    value: policy.name,
                    selected:
                      outbound?.global_policy === policy.name ? "" : null,
                  },
                  policy.name,
                ),
              ),
            ],
          ),
        ]),
        actionButton.call(
          this,
          "btn-outbound",
          _("Apply mode"),
          this.handleOutbound,
          "cbi-button-apply",
        ),
      ]),
    ]);

    body.appendChild(
      spike.pageHeader(
        _("Service"),
        _("Spike"),
        _("Profile: %s").format(profile),
        [
          spike.signal(
            running ? _("Online") : _("Offline"),
            _("Service"),
            running ? "is-good" : "is-warn",
          ),
          spike.signal(
            capture.toUpperCase(),
            _("Capture"),
            capture === "none" ? "" : "is-good",
          ),
          spike.signal(
            transitioning
              ? operation.phase
              : configDiff?.in_sync
                ? _("In sync")
                : _("Pending"),
            _("Configuration"),
            transitioning ? "is-warn" : "is-good",
          ),
        ],
      ),
    );
    body.appendChild(controls);
    body.appendChild(configState);
    body.appendChild(overview);
    body.appendChild(traffic);
    body.appendChild(listeners);
    body.appendChild(sessionPools);
    if (transitioning) {
      poll.add(
        L.bind(function () {
          return spike
            .applyStatus(operation.operation_id || "")
            .then((next) => {
              if (next.result !== "running") location.reload();
            });
        }, this),
        1,
      );
    }
    return body;
  },

  runTransition: function (action) {
    ui.addNotification(
      null,
      E("p", _("Submitting Spike configuration operation…")),
      "info",
    );
    return spike
      .applySubmit(action)
      .then((result) => {
        if ((!result || result.ok === false) && !result?.busy) {
          ui.addNotification(
            null,
            E("p", result?.error || _("Operation submission failed")),
            "danger",
          );
          return;
        }
        location.reload();
      })
      .catch((err) => {
        ui.addNotification(null, E("p", err?.message || String(err)), "danger");
      });
  },

  handleStart: function () {
    return this.runTransition("start");
  },

  handleStop: function () {
    return this.runTransition("stop");
  },

  handleRestart: function () {
    return this.runTransition("restart");
  },

  handleReload: function () {
    return this.runTransition("reload");
  },

  handleRefresh: function () {
    return this.load().then(
      L.bind(function (data) {
        const node = this.render(data);
        const current = document.querySelector("#view > div");
        if (current && current.parentNode)
          current.parentNode.replaceChild(node, current);
      }, this),
    );
  },

  handleOutbound: function () {
    const mode = document.getElementById("spike-outbound-mode").value;
    const policy = document.getElementById("spike-outbound-policy").value;
    return spike.outboundSet(mode, policy).then((result) => {
      const err = spike.errorText(result);
      if (err) ui.addNotification(null, E("p", err), "danger");
      else
        ui.addNotification(null, E("p", _("Outbound mode updated.")), "info");
    });
  },

  handleSaveApply: null,
  handleSave: null,
  handleReset: null,
});
