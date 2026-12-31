"use strict";
"require view";
"require ui";
"require poll";
"require tools.spike as spike";

function safeNode(value) {
  if (value instanceof Node) return value;
  return document.createTextNode(value == null ? "—" : String(value));
}

function badge(ok, okText, failText, id) {
  return E(
    "span",
    {
      class: "spike-status-pill " + (ok ? "is-ok" : "is-bad"),
      id: id || null,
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

function diffValue(field, value) {
  if (value === "unset") return _("Not configured", "spike");
  if (value === "configured" && ["api_token", "core_github_token", "proxy_auth"].includes(field))
    return _("Configured");
  if (["general_override", "client_policy", "subscription"].includes(field))
    return spike.changeCountLabel(value);
  const choices = {
    profile_source: { unknown: _("Unknown"), "apply required": _("Apply required"), applied: _("Applied"), modified: _("Modified") },
    capture: { none: _("Explicit proxy only"), tun: _("TUN gateway"), tproxy: _("Managed TPROXY gateway") },
    dns_mode: { profile: _("Use Profile setting"), "fake-ip": _("Fake IP"), "redir-host": _("Redir host") },
    tproxy_mode: { managed: _("Managed by Spike"), manual: _("External owner") },
    log_format: { text: _("Text"), json: _("JSON") },
    core_download_source: { auto: _("Through Spike, then direct"), direct: _("Direct GitHub"),
      spike: _("Through running Spike"), ghfast: _("ghfast public mirror") },
    release_channel: { stable: _("Stable releases"), beta: _("Stable and beta releases"),
      dev: _("Development builds"), manual: _("Manual (exact version)") },
  };
  if (field === "log_level") return spike.stateLabel(value);
  const key = ["core_release_channel", "luci_release_channel", "apply_release_channel"].includes(field) ? "release_channel" : field;
  if (Object.hasOwn(choices, key) && Object.hasOwn(choices[key], value)) return choices[key][value];
  return value;
}

function diffTable(changes) {
  const fields = {
    enabled: _("Enable service"), profile: _("Profile", "spike"), profile_source: _("Profile source"),
    general_override: _("[General] overrides"), listen: _("Listen address"), mixed_port: _("Mixed port"),
    http_port: _("HTTP port"), socks_port: _("SOCKS5 port"), api_port: _("Control API port"),
    api_tcp: _("Enable TCP Control API"), api_listen: _("Control API address"), api_token: _("Control API bearer token"),
    wifi_access: _("LAN / Wi-Fi extra listeners"), wifi_http_port: _("Wi-Fi HTTP port"), proxy_auth: _("Proxy authentication"),
    log_format: _("Log format"), log_level: _("Log level"), capture: _("Capture mode"), dns_mode: _("DNS response mode"),
    tun_name: _("TUN name"), tun_mtu: _("TUN MTU"), tun_auto_route: _("Install TUN policy routes"),
    tproxy_port: _("TPROXY port"), tproxy_mode: _("TPROXY ownership"), gateway_enabled: _("Admit LAN clients"),
    gateway_interface: _("LAN interface"), gateway_client_cidr: _("Client CIDRs"), ensure_forwarding: _("Ensure IP forwarding"),
    disable_skip_proxy: _("Disable skip-proxy"), check_profile: _("Validate profile before start"),
    compat_strict: _("Strict compatibility"), apply_ready_timeout: _("Apply readiness timeout"),
    core_release_channel: _("Core release channel"), luci_release_channel: _("LuCI release channel"),
    apply_release_channel: _("spike-apply release channel"), update_auto_check: _("Check on page open"),
    core_download_source: _("Download path"), core_github_token: _("GitHub token"),
    client_policy: _("Source policies"), subscription: _("Subscriptions"),
  };
  const table = E("table", { class: "table spike-diff-table" }, [
    E("tr", { class: "tr table-titles" }, [
      E("th", { class: "th left" }, [safeNode(_("Field"))]),
      E("th", { class: "th left" }, [safeNode(_("Last applied"))]),
      E("th", { class: "th left" }, [safeNode(_("Current"))]),
    ]),
  ]);
  changes.forEach((change, index) => {
    const field = Object.hasOwn(fields, change.field) ? fields[change.field] : change.field;
    const before = diffValue(change.field, change.before);
    let after = diffValue(change.field, change.after);
    if (change.sensitive && change.before === change.after)
      after = "%s (%s)".format(after, _("changed"));
    table.appendChild(
      E(
        "tr",
        { class: index % 2 ? "tr cbi-rowstyle-2" : "tr cbi-rowstyle-1" },
        [
          E("td", { class: "td left" }, [
            safeNode(field),
          ]),
          E("td", { class: "td left" }, [safeNode(before)]),
          E("td", { class: "td left" }, [safeNode(after)]),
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
      E("th", { class: "th left" }, [safeNode(_("Active", 'spike'))]),
      E("th", { class: "th left" }, [safeNode(_("Reuse / miss"))]),
      E("th", { class: "th left" }, [safeNode(_("Created / rebuilt / evicted"))]),
      E("th", { class: "th left" }, [safeNode(_("Failures"))]),
    ]),
  ]);
  pools.forEach((pool, index) => {
    const failures = pool.last_failure
      ? "%s · %s".format(pool.failures_total ?? 0, pool.last_failure)
      : String(pool.failures_total ?? 0);
    table.appendChild(
      E(
        "tr",
        { class: index % 2 ? "tr cbi-rowstyle-2" : "tr cbi-rowstyle-1" },
        [
          E("td", { class: "td left" }, [safeNode(pool.name)]),
          E("td", { class: "td left" }, [
            safeNode(
              _("%s/%s keys · %s sessions · %s/key", "spike").format(
                pool.keys ?? 0,
                pool.max_keys ?? "—",
                pool.sessions ?? 0,
                pool.max_sessions_per_key ?? "—",
              ),
            ),
          ]),
          E("td", { class: "td left" }, [safeNode(pool.active ?? "—")]),
          E("td", { class: "td left" }, [
            safeNode("%s / %s".format(pool.reuses_total ?? 0, pool.misses_total ?? 0)),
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

function humanDuration(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value < 0) return "—";
  if (value < 60) return _("%d sec").format(Math.floor(value));
  if (value < 3600)
    return _("%d min").format(Math.floor(value / 60));
  if (value < 86400)
    return _("%d hr %d min").format(Math.floor(value / 3600), Math.floor((value % 3600) / 60));
  return _("%d d %d hr").format(Math.floor(value / 86400), Math.floor((value % 86400) / 3600));
}

function navLink(path, label, className) {
  return E(
    "a",
    {
      class: className || "spike-inline-link",
      href: L.url("admin/services/spike/" + path),
    },
    label,
  );
}

function summaryCard(label, value, detail, path, options) {
  const attrs = options || {};
  const card = E("div", { class: "spike-summary-card " + (attrs.tone || "") }, [
    E("span", { class: "spike-summary-label" }, label),
    E("strong", { class: "spike-summary-value", id: attrs.valueId || null }, value),
    E("span", { class: "spike-summary-detail", id: attrs.detailId || null }, detail),
  ]);
  return path
    ? E("a", { class: "spike-summary-link", href: L.url("admin/services/spike/" + path) }, card)
    : card;
}

function actionButton(id, label, handler, style, disabled) {
  return E(
    "button",
    {
      class: "btn spike-button " + (style || "cbi-button-action"),
      click: ui.createHandlerFn(this, handler),
      id: id,
      disabled: disabled ? "" : null,
    },
    [label],
  );
}

const problemSeverities = ["warning", "error"];

function loadProblems() {
  return Promise.all(problemSeverities.map(severity =>
    spike.events(30, "", severity, true).catch(() => null)));
}

function readinessFor(gateway, result) {
  if (!gateway?.running || !gateway.event_namespace || gateway.event_namespace !== result?.event_namespace)
    return null;
  const expected = result.status === "ready" || result.status === "degraded";
  if ((!expected && result.status !== "not_ready") || result.ok !== expected || !Array.isArray(result.checks))
    return null;
  return result;
}

function readinessDetail(check) {
  const components = {
    snapshot: _("Configuration snapshot", "spike"), runtime: _("Runtime", "spike"),
    listeners: _("Listeners"), capture: _("Capture", "spike"), providers: _("Providers"),
  };
  // The attention panel excludes ready checks.
  const reasons = {
    snapshot_unavailable: _("No active configuration snapshot", "spike"),
    runtime_starting: _("Starting", "spike"), runtime_shutting_down: _("Stopping", "spike"),
    expected_listeners_inactive: _("Some listeners are inactive", "spike"),
    expected_capture_inactive: _("Traffic capture is not fully active", "spike"),
    provider_refresh_failed: _("Provider refresh failed", "spike"),
    provider_resources_missing: _("Some external resources are missing", "spike"),
    provider_refresh_in_progress: _("Refreshing external resources", "spike"),
  };
  const component = Object.hasOwn(components, check.name) ? components[check.name] : check.name;
  const reason = Object.hasOwn(reasons, check.reason) ? reasons[check.reason] : check.reason;
  return "%s · %s · %s".format(component, spike.stateLabel(check.status), reason || "—");
}

function attentionPanel(running, enabled, readiness, operation, configDiff) {
  const items = [];
  if (operation.result === "running") {
    items.push(
      E("li", { class: "is-progress" }, [
        E("strong", _("Operation in progress")),
        E("span", "%s · %s".format(spike.stateLabel(operation.action || "apply"), spike.messageText(operation.message, spike.stateLabel(operation.phase)))),
        navLink("troubleshooting/operations", _("View activity")),
      ]),
    );
  }
  if (enabled && running === false) {
    items.push(
      E("li", { class: "is-error" }, [
        E("strong", _("Service needs attention")),
        E("span", _("The saved setting enables the service, but the process is stopped.")),
      ]),
    );
  }
  if (running && readiness?.status !== "ready") {
    const checks = (readiness?.checks || []).filter(check => check && check.status !== "ready");
    items.push(
      E("li", { class: readiness?.status === "not_ready" ? "is-error" : "is-warning" }, [
        E("strong", _("Readiness needs attention")),
        E("span", readiness ? spike.stateLabel(readiness.status) : _("Readiness is unavailable.")),
        ...checks.map(check => E("span", readinessDetail(check))),
        navLink("troubleshooting/diagnostics", _("View diagnostics")),
      ]),
    );
  }
  if (["failed", "error"].includes(String(operation.result || "").toLowerCase())) {
    items.push(
      E("li", { class: "is-error" }, [
        E("strong", _("Operation failed")),
        E("span", spike.messageText(operation.message, _("Review the failed or incomplete step before applying."))),
        navLink("troubleshooting/operations", _("View activity")),
      ]),
    );
  }
  if (configDiff?.source_error) {
    items.push(
      E("li", { class: "is-warning" }, [
        E("strong", _("Configuration status unavailable")),
        E("span", _("The active Profile dependencies could not be inspected.")),
        navLink("troubleshooting/operations", _("View activity")),
      ]),
    );
  } else if (configDiff?.baseline_available === false) {
    items.push(
      E("li", { class: "is-warning" }, [
        E("strong", _("No applied baseline")),
        E("span", _("Apply the current settings once to establish a known-good baseline.")),
      ]),
    );
  } else if (configDiff && configDiff.in_sync === false) {
    const sourcePending = configDiff.changes?.some((change) => change.field === "profile_source");
    items.push(
      E("li", { class: "is-warning" }, [
        E("strong", _("Configuration pending")),
        E(
          "span",
          _("%d change(s) have not been applied.").format(configDiff.changes?.length || 0),
        ),
        navLink(
          sourcePending ? "resources/profile" : "settings/config",
          sourcePending ? _("Review Profile") : _("Review settings"),
        ),
      ]),
    );
  }
  return items.length
    ? E("section", { class: "spike-attention", "aria-label": _("Needs attention") }, [
        E("h3", _("Needs attention")),
        E("ul", items),
      ])
    : null;
}

function modeControls(outbound, policies, disabled) {
  const mode = outbound?.mode || "rule";
  const policy = outbound?.global_policy || "";
  const buttons = ["rule", "global", "direct"].map((value) =>
    E(
      "button",
      {
        type: "button",
        class: "spike-mode-option" + (mode === value ? " is-selected" : ""),
        "data-mode": value,
        "aria-pressed": mode === value ? "true" : "false",
        disabled: disabled ? "" : null,
        click: ui.createHandlerFn(this, "handleOutboundMode", value),
      },
      value === "rule" ? _("Rule") : value === "global" ? _("Global") : _("Direct"),
    ),
  );
  return E("div", { class: "spike-mode-control" }, [
    E("div", { class: "spike-mode-heading" }, [
      E("span", _("Outbound mode")),
      E("strong", { id: "spike-current-outbound" }, spike.stateLabel(mode)),
    ]),
    E("div", { class: "spike-segmented", role: "group", "aria-label": _("Outbound mode") }, buttons),
    E(
      "div",
      {
        class: "spike-global-policy",
        id: "spike-global-policy-wrap",
        hidden: mode === "global" ? null : "",
      },
      [
        E("label", [
          E("span", _("Global policy")),
          E(
            "select",
            { id: "spike-outbound-policy", disabled: disabled ? "" : null },
            [
              E("option", { value: "" }, _("Select global policy")),
              ...policies.map((item) =>
                E(
                  "option",
                  {
                    value: item.name,
                    selected: policy === item.name ? "" : null,
                  },
                  item.name,
                ),
              ),
            ],
          ),
        ]),
        E(
          "button",
          {
            class: "btn cbi-button-apply",
            disabled: disabled ? "" : null,
            click: ui.createHandlerFn(this, "handleGlobalPolicy"),
          },
          _("Apply policy"),
        ),
      ],
    ),
  ]);
}

return view.extend({
  load: function () {
    return Promise.all([
      spike.settingsSummary(),
      spike.version().catch(() => ({})),
      spike.gatewayStatus().catch(() => null),
      spike.runtimeStatus().catch(() => null),
      spike.metrics().catch(() => null),
      spike.outbound().catch(() => null),
      spike.policies().catch(() => ({ policies: [] })),
      spike.applyStatus("").catch(() => ({ phase: "idle", result: "idle" })),
      spike.configurationDiff().catch(() => null),
      spike.ready().catch(() => null),
      loadProblems(),
    ]);
  },

  render: function (data) {
    const version = data[1] || {};
    this.liveRead = (this.liveRead || 0) + 1;
    const gateway = data[2]?.ok === true ? data[2] : null;
    const running = gateway?.running;
    this.displayedRuntime = running ? gateway.event_namespace || "" : running;
    const observed = (item) => running && gateway.event_namespace &&
      item?.event_namespace === gateway.event_namespace && item.ok !== false && !item.error ? item : null;
    const status = observed(data[3]);
    const metrics = observed(data[4]);
    const outbound = observed(data[5]);
    const policies = observed(data[6])?.policies || [];
    const operation = data[7] || { phase: "idle", result: "idle" };
    const configDiff = data[8];
    const transitioning = operation.result === "running";
    this.transitioning = transitioning;
    this.profileRecoveryPending = operation.profile_recovery_pending === true;
    this.configurationRecoveryPending = operation.configuration_recovery_pending === true;
    const lifecycleBlocked = running == null || transitioning || this.profileRecoveryPending || this.configurationRecoveryPending;
    this.savedEnabled = data[0]?.enabled === true;
    this.configDiff = configDiff;
    const profile = data[0]?.profile || "example.conf";
    const capture = data[0]?.capture || "none";

    const body = E("div", { class: "spike-app spike-overview-page" });
    body.appendChild(
      spike.pageHeader(
        _("Control center"),
        _("Overview"),
        _("Check service health, change the active policy, and reach common tasks without searching through settings."),
        [
          spike.signal(
            running == null ? _("Unavailable") : running ? _("Running") : _("Stopped"),
            _("Process"),
            running ? "is-good" : "is-warn",
          ),
          spike.signal(capture === "none" ? _("None", "spike") : capture.toUpperCase(), _("Capture"), capture === "none" ? "" : "is-good"),
          spike.signal(
            transitioning
              ? spike.stateLabel(operation.phase)
              : configDiff?.in_sync === true
                ? _("In sync")
                : configDiff
                  ? _("Pending")
                  : _("Unknown"),
            _("Configuration"),
            transitioning || !configDiff?.in_sync ? "is-warn" : "is-good",
          ),
        ],
      ),
    );

    this.alertsNode = E("div");
    this.healthNode = E("p", { role: "status" });
    this.enabledNode = E("span");
    this.updateHealth(gateway, data[9], operation);
    body.appendChild(this.alertsNode);

    body.appendChild(
      E("section", { class: "cbi-section spike-primary-controls" }, [
        E("div", { class: "spike-control-block" }, [
          E("div", { class: "spike-section-heading" }, [
            E("div", [
              E("h3", _("Service control")),
              this.healthNode,
            ]),
            badge(running, _("Running"), running == null ? _("Unavailable") : _("Stopped"), "spike-live-state"),
          ]),
          E("div", { class: "spike-action-row" }, [
            running
              ? actionButton.call(
                  this,
                  "btn-stop",
                  _("Stop"),
                  "handleStop",
                  "cbi-button-negative",
                  lifecycleBlocked,
                )
              : actionButton.call(
                  this,
                  "btn-start",
                  _("Start", 'spike'),
                  "handleStart",
                  "cbi-button-save",
                  lifecycleBlocked,
                ),
            actionButton.call(
              this,
              "btn-reload",
              _("Apply configuration"),
              "handleApplyConfiguration",
              "cbi-button-apply",
              lifecycleBlocked || !running,
            ),
            actionButton.call(
              this,
              "btn-refresh",
              _("Refresh"),
              "handleRefresh",
              "cbi-button-neutral",
              transitioning,
            ),
            actionButton.call(
              this,
              "btn-restart",
              _("Restart service"),
              "handleRestart",
              "cbi-button-action",
              lifecycleBlocked || !running,
            ),
            this.profileRecoveryPending
              ? actionButton.call(this, "btn-profile-recover", _("Recover Profile"),
                  "handleRecoverProfile", "cbi-button-negative", transitioning)
              : null,
            this.configurationRecoveryPending
              ? actionButton.call(this, "btn-configuration-recover", _("Recover configuration"),
                  "handleRecoverConfiguration", "cbi-button-negative", transitioning)
              : null,
            navLink("troubleshooting/operations", _("Activity"), "btn cbi-button-neutral"),
          ]),
          E(
            "p",
            { class: "spike-control-note" },
            _(
              "Start and Stop also save the service setting for future boots. Apply configuration builds and validates the runtime configuration from the active Profile and saved LuCI options, then hot reloads Spike or restarts it when required. Restart service always recreates the process.",
            ),
          ),
        ]),
        modeControls.call(this, outbound, policies, transitioning || !running),
      ]),
    );

    body.appendChild(
      E("section", { class: "spike-summary-grid", "aria-label": _("Live summary") }, [
        summaryCard(
          _("Service"),
          running == null ? _("Unavailable") : running ? _("Running") : _("Stopped"),
          version.version || _("Not installed"),
          "settings/core",
          { tone: running ? "is-good" : "is-warning", valueId: "spike-summary-service" },
        ),
        summaryCard(
          _("Live traffic"),
          this.summaryRates(metrics?.traffic),
          _("%s live connection(s)").format(metrics?.connections?.live ?? "—"),
          "traffic/connections",
          {
            tone: "is-accent",
            valueId: "spike-summary-rates",
            detailId: "spike-summary-connections",
          },
        ),
        summaryCard(
          _("Policy"),
          spike.stateLabel(outbound?.mode),
          outbound?.mode === "global"
            ? outbound.global_policy || _("No global policy selected")
            : _("Open policy groups"),
          "groups",
          { valueId: "spike-summary-outbound" },
        ),
        summaryCard(
          _("Active profile"),
          profile,
          capture === "none" ? _("Explicit proxy only") : _("%s capture").format(capture.toUpperCase()),
          "resources/profile",
        ),
      ]),
    );

    if (configDiff?.changes?.length) {
      const sourcePending = configDiff.changes.some((change) => change.field === "profile_source");
      body.appendChild(
        E("section", { class: "cbi-section spike-config-state" }, [
          E("div", { class: "spike-section-heading" }, [
            E("div", [
              E("h3", _("Pending configuration")),
              E("p", _("Review the values that differ from the last successful apply.")),
            ]),
            navLink(
              sourcePending ? "resources/profile" : "settings/config",
              sourcePending ? _("Open Profile") : _("Open settings"),
            ),
          ]),
          diffTable(configDiff.changes),
        ]),
      );
    }

    this.problemNode = E("div");
    this.problemPages = new Map();
    this.updateProblems(data[10], running && gateway.event_namespace);
    body.appendChild(this.problemNode);

    body.appendChild(
      E("details", { class: "cbi-section spike-runtime-details" }, [
        E("summary", [
          E("strong", _("Runtime details")),
          E("span", _("Listeners, counters, configuration metadata, and session pool internals")),
        ]),
        E("div", { class: "spike-detail-grid" }, [
          E("section", [
            E("h3", _("Runtime")),
            kvTable([
              [_("Uptime", 'spike'), E("span", { id: "spike-runtime-uptime" }, humanDuration(metrics?.uptime_seconds))],
              [_("Started / finished"), "%s / %s".format(
                metrics?.connections?.started_total ?? "—",
                metrics?.connections?.finished_total ?? "—",
              )],
              [_("Upload"), spike.formatBytes(metrics?.traffic?.upload_bytes_total)],
              [_("Download"), spike.formatBytes(metrics?.traffic?.download_bytes_total)],
              [_("DNS cache / fake-IP"), "%s / %s".format(
                metrics?.dns?.cache_entries ?? "—",
                metrics?.dns?.fake_ip_entries ?? "—",
              )],
            ]),
          ]),
          E("section", [
            E("h3", _("Configuration")),
            kvTable([
              [_("Saved service setting"), this.enabledNode],
              [_("Revision", 'spike'), status?.revision != null ? String(status.revision) : "—"],
              [_("Groups / leaves / rules"), status
                ? "%d / %d / %d".format(status.groups || 0, status.leaves || 0, status.rules || 0)
                : "—"],
              [_("GeoIP"), status ? (status.geoip_loaded ? _("Loaded") : _("Not loaded")) : "—"],
              [_("Last operation"), operation.phase === "idle"
                ? _("Idle")
                : "%s · %s · %s".format(
                    spike.stateLabel(operation.action || "apply"),
                    spike.stateLabel(operation.phase),
                    spike.stateLabel(operation.result),
                  )],
            ]),
          ]),
        ]),
        E("section", { class: "spike-detail-section" }, [
          E("h3", _("Listeners")),
          status?.listeners?.length
            ? kvTable(status.listeners.map((item) => [item.kind, item.address]))
            : E("p", _("No active listeners. Start Spike with a valid profile.")),
        ]),
        E("section", { class: "spike-detail-section" }, [
          E("h3", _("Session pools")),
          metrics?.session_pools?.length
            ? sessionPoolTable(metrics.session_pools)
            : E("p", _("No session pool metrics are available.")),
        ]),
      ]),
    );

    if (transitioning) {
      poll.add(
        L.bind(function () {
          return spike.applyStatus(operation.operation_id || "").catch(() => null).then((next) => {
            if (next && next.result !== "running") location.reload();
          });
        }, this),
        1,
      );
    }
    if (!this.livePollRegistered) {
      this.livePollRegistered = true;
      poll.add(L.bind(this.refreshLiveStats, this), 5);
    }
    return body;
  },

  updateProblems: function (pages, namespace) {
    if (!namespace || this.problemNamespace !== namespace) this.problemPages.clear();
    this.problemNamespace = namespace;
    this.problemReadFailed = false;
    if (!namespace) {
      this.problemNode.replaceChildren();
      return;
    }
    problemSeverities.forEach((severity, index) => {
      const page = pages?.[index];
      if (page?.ok !== true || page.event_namespace !== namespace || !Array.isArray(page.events) ||
          !page.events.every(event => typeof event?.kind === "string" && typeof event.severity === "string" &&
            (!event.event_namespace || event.event_namespace === namespace))) {
        this.problemReadFailed = true;
        return;
      }
      // Older engines may ignore exclude_logs or severity.
      this.problemPages.set(severity, page.events.filter(event =>
        event.kind !== "log" && event.severity === severity));
    });
    const problems = [...this.problemPages.values()].flat()
      .sort((a, b) => (b.sequence || 0) - (a.sequence || 0) ||
        (b.occurred_at_unix_ms || 0) - (a.occurred_at_unix_ms || 0)).slice(0, 5);
    if (!problems.length && !this.problemReadFailed) {
      this.problemNode.replaceChildren();
      return;
    }
    this.problemNode.replaceChildren(
      E("section", { class: "cbi-section spike-recent-problems" }, [
        E("div", { class: "spike-section-heading" }, [
          E("div", [
            E("h3", _("Recent warnings")),
            E("p", this.problemReadFailed ? _("Unable to update all recent warnings. Refresh to retry.") :
              _("The latest warning and error events reported by Spike Core.")),
          ]),
          navLink("troubleshooting/events", _("All events")),
        ]),
        E("ul", problems.map(event =>
          E("li", { class: "is-" + event.severity }, [
            E("span", { class: "spike-event-time" }, event.occurred_at_unix_ms
              ? new Date(event.occurred_at_unix_ms).toLocaleString() : "—"),
            E("strong", spike.eventSummary(event) || "—"),
            E("span", spike.stateLabel(event.category || "runtime")),
          ]))),
      ]),
    );
  },

  updateHealth: function (gateway, result, operation) {
    const readiness = readinessFor(gateway, result);
    const enabled = gateway?.enabled ?? this.savedEnabled;
    const guard = !gateway ? _("Unavailable") : !gateway.running || gateway.guard_expected === false ? _("Inactive")
      : gateway.guard_expected !== true ? _("Unavailable")
        : gateway.guard_ready ? _("Ready") : _("Not ready", "spike");
    const service = enabled ? _("Enabled at boot") : _("Disabled at boot");
    this.enabledNode.textContent = service;
    this.healthNode.textContent = _("Readiness %s · Gateway guard %s · %s").format(
      readiness ? spike.stateLabel(readiness.status) : _("Unavailable"), guard, service);
    const attention = attentionPanel(gateway?.running, enabled, readiness, operation || {}, this.configDiff);
    this.alertsNode.replaceChildren(...(attention ? [attention] : []));
  },

  // Decides which expensive reads a tick needs. The refresh summary is one
  // cheap call; metrics are re-read when the runtime revision moves (and
  // slowly, for uptime) and the outbound mode when an event was published.
  // Without a usable summary (older core, transient error) every read runs.
  planLive: function (summary, now) {
    const usable = summary?.ok !== false && summary?.connections != null &&
      Number.isSafeInteger(summary.runtime_revision) && Number.isSafeInteger(summary.event_sequence);
    const seen = this.liveSeen;
    const same = usable && seen != null && seen.revision === summary.runtime_revision &&
      seen.namespace === summary.event_namespace;
    return {
      usable,
      metrics: !same || this.liveMetrics == null || now - this.liveMetricsAt >= 30000,
      outbound: !same || this.liveOutbound == null || seen.sequence !== summary.event_sequence,
      problems: !same || this.problemReadFailed || seen.sequence !== summary.event_sequence,
    };
  },

  summaryRates: function (traffic) {
    // Allow a narrow card to break between directions only.
    const rate = (value) => spike.formatRate(value).replace(" ", "\u00a0");
    return "%s\u00a0↓\u00a0· %s\u00a0↑".format(
      rate(traffic?.download_bytes_per_second),
      rate(traffic?.upload_bytes_per_second),
    );
  },

  refreshLiveStats: function () {
    const read = this.liveRead = (this.liveRead || 0) + 1;
    const now = Date.now();
    const summaryCall = this.refreshModel === false ? Promise.resolve(null)
      : spike.refreshSummary().catch(() => null);
    return Promise.all([
      spike.gatewayStatus().catch(() => null),
      spike.ready().catch(() => null),
      summaryCall,
      spike.applyStatus("").catch(() => ({ phase: "idle", result: "idle" })),
    ]).then(([gateway, readiness, summary, operation]) => {
      if (read !== this.liveRead) return;
      const running = gateway?.ok === true ? gateway.running : undefined;
      const namespace = running && gateway.event_namespace;
      if (this.healthNode && this.displayedRuntime !== (running ? namespace || "" : running)) {
        this.liveSeen = this.liveMetrics = this.liveOutbound = null;
        this.refreshModel = undefined;
        return this.handleRefresh();
      }
      if (this.healthNode) this.updateHealth(gateway?.ok === true ? gateway : null, readiness, operation);
      if (summary?.http_status === 404 || summary?.http_status === 405) this.refreshModel = false;
      if (running !== true) return [running, null, operation];
      if (summary?.event_namespace !== namespace) summary = null;
      if (namespace !== this.liveNamespace) {
        this.liveNamespace = namespace;
        this.liveSeen = this.liveMetrics = this.liveOutbound = undefined;
      }
      const plan = this.planLive(summary, now);
      return Promise.all([
        plan.metrics ? spike.metrics().catch(() => null) : undefined,
        plan.outbound ? spike.outbound().catch(() => null) : undefined,
        plan.problems && this.problemNode && namespace ? loadProblems() : undefined,
      ]).then(([fetchedMetrics, fetchedOutbound, pages]) => {
        if (read !== this.liveRead) return;
        if (pages) this.updateProblems(pages, namespace);
        const valid = item => !!namespace && item?.event_namespace === namespace && item.ok !== false && !item.error;
        const metricsOk = valid(fetchedMetrics);
        const outboundOk = valid(fetchedOutbound);
        if (metricsOk) {
          this.liveMetrics = fetchedMetrics;
          this.liveMetricsAt = now;
        }
        if (outboundOk) this.liveOutbound = fetchedOutbound;
        const prev = this.liveSeen;
        const metricsFailed = fetchedMetrics !== undefined && !metricsOk;
        const outboundFailed = fetchedOutbound !== undefined && !outboundOk;
        this.liveSeen = plan.usable ? {
          revision: metricsFailed ? prev?.revision : summary.runtime_revision,
          namespace: metricsFailed ? prev?.namespace : summary.event_namespace,
          sequence: outboundFailed ? null : summary.event_sequence,
        } : null;
        return [running, plan.usable ? summary : null, operation];
      });
    }).then((data) => {
      if (!data || read !== this.liveRead) return;
      const running = data[0] === true;
      if (!running) {
        this.liveMetrics = null;
        this.liveMetricsAt = 0;
        this.liveOutbound = null;
        this.liveSeen = null;
      }
      const summary = running ? data[1] : null;
      const metrics = this.liveMetrics;
      const outbound = this.liveOutbound;
      const operation = data[2];
      // Cheap values come from the summary; uptime is advanced locally between
      // metrics reads.
      const traffic = summary?.connections ?? metrics?.traffic;
      const liveCount = summary?.connections?.live ?? metrics?.connections?.live;
      const uptimeSeconds = metrics?.uptime_seconds != null
        ? metrics.uptime_seconds + Math.max(0, Math.floor((now - this.liveMetricsAt) / 1000)) : undefined;
      if (operation?.profile_recovery_pending !== undefined &&
          operation.profile_recovery_pending !== this.profileRecoveryPending ||
          operation?.configuration_recovery_pending !== undefined &&
          operation.configuration_recovery_pending !== this.configurationRecoveryPending) {
        location.reload();
        return;
      }
      if (!this.transitioning && operation?.result === "running") {
        location.reload();
        return;
      }
      const processLabel = data[0] == null ? _("Unavailable") : running ? _("Running") : _("Stopped");
      const state = document.getElementById("spike-live-state");
      if (state) {
        state.textContent = processLabel;
        state.classList.toggle("is-ok", running);
        state.classList.toggle("is-bad", !running);
      }
      const summaryService = document.getElementById("spike-summary-service");
      if (summaryService) summaryService.textContent = processLabel;
      const rates = document.getElementById("spike-summary-rates");
      if (rates) rates.textContent = running ? this.summaryRates(traffic) : "—";
      const connections = document.getElementById("spike-summary-connections");
      if (connections)
        connections.textContent = _("%s live connection(s)").format(liveCount ?? "—");
      const uptime = document.getElementById("spike-runtime-uptime");
      if (uptime) uptime.textContent = humanDuration(uptimeSeconds);
      const mode = document.getElementById("spike-summary-outbound");
      if (mode) mode.textContent = spike.stateLabel(outbound?.mode);
    });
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
        if (result?.busy) {
          ui.addNotification(null, E("p", _("Another operation is running. This request was not submitted.")), "warning");
          return;
        }
        if (!result || result.ok === false || !result.operation_id) {
          ui.addNotification(
            null,
            E("p", spike.errorText(result, _("Operation submission failed")) || _("Operation submission failed")),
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

  handleRecoverProfile: function () {
    if (!this.profileRecoveryPending) return;
    return ui.showModal(_("Recover Profile"), [
      E("p", _("Restore the retained Profile and previous running state? Active connections may be interrupted. Already committed changes will not be undone.")),
      E("div", { class: "right" }, [
        E("button", { class: "btn", click: ui.hideModal }, _("Cancel")),
        E("button", {
          class: "btn cbi-button-negative important",
          click: ui.createHandlerFn(this, function () {
            ui.hideModal();
            return this.runTransition("profile-recover");
          }),
        }, _("Recover Profile")),
      ]),
    ]);
  },

  handleRecoverConfiguration: function () {
    if (!this.configurationRecoveryPending) return;
    return ui.showModal(_("Recover configuration"), [
      E("p", _("Restore the retained configuration and previous running state? Active connections may be interrupted. Already committed changes will not be undone.")),
      E("div", { class: "right" }, [
        E("button", { class: "btn", click: ui.hideModal }, _("Cancel")),
        E("button", {
          class: "btn cbi-button-negative important",
          click: ui.createHandlerFn(this, function () {
            ui.hideModal();
            return this.runTransition("config-recover");
          }),
        }, _("Recover configuration")),
      ]),
    ]);
  },

  handleApplyConfiguration: function () {
    return this.runTransition("reload");
  },

  handleRefresh: function () {
    const refresh = this.refreshRead = (this.refreshRead || 0) + 1;
    this.liveRead++;
    return this.load().then(
      L.bind(function (data) {
        if (refresh !== this.refreshRead) return;
        const node = this.render(data);
        const current = document.querySelector("#view > div");
        if (current && current.parentNode) current.parentNode.replaceChild(node, current);
      }, this),
    );
  },

  updateModeControls: function (mode) {
    document.querySelectorAll(".spike-mode-option").forEach((button) => {
      const selected = button.dataset.mode === mode;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-pressed", selected ? "true" : "false");
    });
    const current = document.getElementById("spike-current-outbound");
    if (current) current.textContent = spike.stateLabel(mode);
    const summary = document.getElementById("spike-summary-outbound");
    if (summary) summary.textContent = spike.stateLabel(mode);
    const globalPolicy = document.getElementById("spike-global-policy-wrap");
    if (globalPolicy) globalPolicy.hidden = mode !== "global";
  },

  applyOutbound: function (mode, policy) {
    return spike.outboundSet(mode, policy || "").then((result) => {
      const err = spike.errorText(result);
      if (err) {
        ui.addNotification(null, E("p", err), "danger");
        return false;
      }
      this.updateModeControls(mode);
      ui.addNotification(null, E("p", _("Outbound mode updated.")), "info");
      return true;
    });
  },

  handleOutboundMode: function (mode) {
    const policy = document.getElementById("spike-outbound-policy")?.value || "";
    if (mode === "global" && !policy) {
      const globalPolicy = document.getElementById("spike-global-policy-wrap");
      if (globalPolicy) globalPolicy.hidden = false;
      document.getElementById("spike-outbound-policy")?.focus();
      ui.addNotification(null, E("p", _("Choose a global policy to continue.")), "warning");
      return;
    }
    return this.applyOutbound(mode, policy);
  },

  handleGlobalPolicy: function () {
    const policy = document.getElementById("spike-outbound-policy")?.value || "";
    if (!policy)
      return ui.addNotification(null, E("p", _("Choose a global policy to continue.")), "warning");
    return this.applyOutbound("global", policy);
  },

  handleSaveApply: null,
  handleSave: null,
  handleReset: null,
});
