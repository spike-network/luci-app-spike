"use strict";
"require view";
"require ui";
"require tools.spike as spike";
"require tools.spike_dns as dnsActions";

function pre(value) {
  return E(
    "pre",
    { class: "spike-output" },
    typeof value === "string" ? value : JSON.stringify(value, null, 2),
  );
}

function table(headers, rows) {
  const node = E("table", { class: "table spike-data-table" }, [
    E(
      "tr",
      { class: "tr table-titles" },
      headers.map((header) => E("th", { class: "th" }, header)),
    ),
  ]);
  (rows || []).forEach((row, index) =>
    node.appendChild(
      E(
        "tr",
        { class: "tr cbi-rowstyle-%d".format((index % 2) + 1) },
        row.map((value) =>
          E("td", { class: "td" }, value == null || value === "" ? "—" : String(value)),
        ),
      ),
    ),
  );
  return node;
}

// The declaring profile file or module, as "origin:line".
function ruleSource(source) {
  if (!source) return null;
  const origin =
    source.kind === "module"
      ? _("Module %s").format(source.module || "")
      : source.file
        ? source.file.split(/[\\/]/).pop()
        : _("Profile", "spike");
  return "%s:%d".format(origin, source.line);
}

function renderRoute(result) {
  if (!result?.ok) return pre(result);
  const resolution = result.resolution || {};
  const source = result.matched_rule?.source;
  return E("div", { class: "spike-diagnostic-result" }, [
    E("h4", "%s → %s".format(result.matched_rule?.id || _("Rule"), result.rule_policy || "—")),
    table(
      [_("Field"), _("Value")],
      [
        [_("Rule type"), result.matched_rule?.kind],
        [_("Rule value"), result.matched_rule?.value],
        [_("Resolved IP"), result.matched_rule?.resolved_ip],
        [_("Rule source"), ruleSource(source)],
        // Set entries that led to the match, innermost first.
        ...(source?.sets || []).map((set) => [
          set.type,
          "%s → %s".format(set.line ? "%s:%d".format(set.source, set.line) : set.source, set.entry),
        ]),
        [_("Policy chain"), (resolution.policy_chain || []).join(" → ")],
        [_("Final node"), resolution.final_node],
        [_("Outbound type"), resolution.outbound_type || resolution.builtin_action],
        [_("Underlying"), (resolution.underlying_chain || []).join(" → ")],
        [_("Resolution error"), resolution.error],
      ],
    ),
    (resolution.groups || []).length
      ? E("div", [
          E("h4", _("Group decisions")),
          table(
            [_("Group"), _("Type"), _("Selected"), _("Stage"), _("Basis")],
            resolution.groups.map((group) => [
              group.name,
              group.kind,
              group.selected,
              group.stage,
              group.basis,
            ]),
          ),
        ])
      : "",
  ]);
}

function renderDns(result) {
  if (!result?.ok) return pre(result);
  return E("div", { class: "spike-diagnostic-result" }, [
    E("h4", "%s %s".format(result.name || "", result.qtype || "")),
    table(
      [_("Mode"), _("Source", 'spike'), _("Cached"), _("Addresses")],
      [
        [
          spike.stateLabel(result.mode),
          spike.stateLabel(result.source),
          result.cached ? _("Yes") : _("No", 'spike'),
          (result.addresses || []).join(", "),
        ],
      ],
    ),
    (result.steps || []).length
      ? table(
          [_("DNS stage"), _("Status"), _("Latency")],
          result.steps.map((step) => [
            spike.stateLabel(step.stage),
            spike.stateLabel(step.status),
            "%d ms".format(step.latency_ms || 0),
          ]),
        )
      : "",
  ]);
}

function renderDoctor(result) {
  if (!result?.checks) return pre(result);
  return E("div", { class: "spike-diagnostic-result" }, [
    E(
      "h4",
      _("Doctor: %d passed, %d warnings, %d failures").format(
        result.summary?.passed || 0,
        result.summary?.warnings || 0,
        result.summary?.failures || 0,
      ),
    ),
    result.configuration_source === "applied" ? E("p", _("Checked the running configuration."))
      : result.configuration_source === "candidate" ? E("p", _("Service stopped. Checked the saved configuration."))
      : "",
    table(
      [_("Check"), _("Category"), _("Status"), _("Summary"), _("Remediation")],
      result.checks.map((check) => [
        check.id,
        spike.stateLabel(check.category),
        spike.stateLabel(check.status),
        spike.messageText(check.summary, spike.stateLabel(check.status)),
        check.status === 'pass' ? '—' : _('Review the technical details and check host prerequisites.', 'spike'),
      ]),
    ),
    E('details', [E('summary', _('Technical details')), pre(result)]),
  ]);
}

function renderReload(result) {
  if (!result?.classification) return E("p", spike.errorText(result) || _("Request failed"));
  const invalid = result.ok !== true || result.classification === "invalid" || !!result.errors?.length || !!result.error;
  const changes = [
    ...(result.hot_applied || []).map((change) => [
      change.field,
      change.before,
      change.after,
      _("Hot applied"),
    ]),
    ...(result.restart_required || []).map((change) => [
      change.field,
      change.before,
      change.after,
      _("Restart required"),
    ]),
  ];
  return E("div", { class: "spike-diagnostic-result" }, [
    E("h4", _("Reload classification: %s").format(spike.stateLabel(result.classification))),
    invalid
      ? E("p", { class: "alert-message warning", role: "alert" }, _("Reload preview failed. Check the candidate profile."))
      : changes.length
        ? table([_("Field"), _("Before"), _("After"), _("Action")], changes)
        : result.classification === "no_change" ? E("p", _("No effective runtime changes.")) : "",
    (result.errors || []).length
      ? table(
          [_("Code"), _("Error")],
          result.errors.map((error) => [error.code, spike.coreError(error.code, error.args, error.message)]),
        )
      : "",
  ]);
}

return view.extend({
  render: function () {
    const box = E("div", { class: "cbi-map spike-diagnostics" }, [
      E("h2", _("Diagnostics", 'spike')),
      E(
        "div",
        { class: "cbi-map-descr" },
        _(
          "These actions query the running Spike instance. They do not reimplement routing or DNS.",
        ),
      ),

      E("div", { class: "cbi-section spike-tool-card" }, [
        E("h3", _("Explain route")),
        E("div", { class: "spike-tool-row" }, [
          E("input", { id: "diag-host", class: "spike-control-wide", placeholder: "example.test", "aria-label": _("Host") }),
          E("input", { id: "diag-port", class: "spike-control-narrow", value: "443" }),
          E("select", { id: "diag-proto", class: "spike-control-narrow" }, [
            E("option", { value: "TCP" }, "TCP"),
            E("option", { value: "UDP" }, "UDP"),
            E("option", { value: "HTTP" }, "HTTP"),
            E("option", { value: "HTTPS" }, "HTTPS"),
            E("option", { value: "QUIC" }, "QUIC"),
          ]),
          E("input", {
            id: "diag-src",
            class: "spike-control-medium",
            placeholder: _("source IP"),
          }),
          E(
            "button",
            {
              class: "btn cbi-button-apply",
              click: ui.createHandlerFn(this, "handleExplain"),
            },
            _("Explain"),
          ),
        ]),
        E("details", { class: "spike-diagnostic-context" }, [
          E("summary", _("Advanced request context")),
          E("div", { class: "spike-tool-row" }, [
            E("input", {
              id: "diag-src-port",
              class: "spike-control-narrow",
              placeholder: _("source port"),
            }),
            E("input", {
              id: "diag-in-port",
              class: "spike-control-narrow",
              placeholder: _("inbound port"),
            }),
            E("input", {
              id: "diag-dest-ip",
              class: "spike-control-medium",
              placeholder: _("destination IP"),
            }),
            E("input", {
              id: "diag-process",
              class: "spike-control-medium",
              placeholder: _("process name"),
            }),
            ...[
              ["diag-url", _("Request URL")], ["diag-user-agent", _("User-Agent")],
              ["diag-process-path", _("Process path")], ["diag-process-cgroup", _("Process cgroup")],
            ].map(([id, title]) => E("input", {
              id, class: "spike-control-wide", placeholder: title, "aria-label": title,
            })),
          ]),
        ]),
        E("div", { id: "diag-explain-out" }),
      ]),

      E("div", { class: "cbi-section spike-tool-card" }, [
        E("h3", _("DNS")),
        E("div", { class: "spike-tool-row" }, [
          E("input", { id: "diag-dns", class: "spike-control-wide", placeholder: "example.com" }),
          E("select", { id: "diag-qtype", class: "spike-control-narrow" }, [
            E("option", { value: "A" }, "A"),
            E("option", { value: "AAAA" }, "AAAA"),
          ]),
          E("label", { class: "spike-check-field" }, [
            E("input", { id: "diag-client", type: "checkbox" }),
            " ",
            _("client / fake-IP mode"),
          ]),
          E(
            "button",
            {
              class: "btn cbi-button-apply",
              click: ui.createHandlerFn(this, "handleDns"),
            },
            _("Query"),
          ),
          " ",
          E(
            "button",
            {
              class: "btn cbi-button-negative",
              click: ui.createHandlerFn(this, "handleFlush"),
            },
            _("Flush cache"),
          ),
        ]),
        E("div", { id: "diag-dns-out" }),
      ]),

      E("div", { class: "cbi-section spike-tool-card" }, [
        E("h3", _("Doctor / reload preview")),
        E("div", { class: "spike-tool-row" }, [
          E("label", { class: "spike-check-field" }, [
            E("input", { id: "diag-gateway", type: "checkbox" }),
            " ",
            _("include gateway checks"),
          ]),
          E(
            "button",
            {
              class: "btn cbi-button-action",
              click: ui.createHandlerFn(this, "handleDoctor"),
            },
            _("Run doctor"),
          ),
          " ",
          E(
            "button",
            {
              class: "btn cbi-button-action",
              click: ui.createHandlerFn(this, "handlePreview"),
            },
            _("Preview reload"),
          ),
          " ",
          E(
            "button",
            {
              class: "btn cbi-button-apply",
              click: ui.createHandlerFn(this, "handleProviders"),
            },
            _("Refresh providers"),
          ),
        ]),
        E("div", { id: "diag-misc-out" }),
      ]),
    ]);
    return spike.decorate(box, _("Runtime instruments"));
  },

  handleExplain: function () {
    const host = document.getElementById("diag-host").value.trim();
    const port = document.getElementById("diag-port").value.trim();
    const proto = document.getElementById("diag-proto").value;
    const src = document.getElementById("diag-src").value.trim();
    const srcPort = document.getElementById("diag-src-port").value.trim();
    const inPort = document.getElementById("diag-in-port").value.trim();
    const destIp = document.getElementById("diag-dest-ip").value.trim();
    const processName = document.getElementById("diag-process").value.trim();
    const url = document.getElementById("diag-url").value.trim();
    const userAgent = document.getElementById("diag-user-agent").value.trim();
    const processPath = document.getElementById("diag-process-path").value.trim();
    const processCgroup = document.getElementById("diag-process-cgroup").value.trim();
    const out = document.getElementById("diag-explain-out");
    out.replaceChildren(E("p", _("Querying…")));
    return spike
      .routeExplain({
        host,
        port,
        protocol: proto,
        source_ip: src,
        source_port: srcPort,
        in_port: inPort,
        destination_ip: destIp,
        process_name: processName,
        url, user_agent: userAgent, process_path: processPath, process_cgroup: processCgroup,
      })
      .then((result) => {
        out.replaceChildren(result?.ok === false && /^invalid route (context|host|port)/.test(result.error || "")
          ? E("p", _("Invalid route context. Check the input fields.")) : renderRoute(result));
      })
      .catch((err) => {
        out.replaceChildren(E("p", { class: "alert-message warning", role: "alert" }, spike.messageText(err?.message)));
      });
  },

  handleDns: function () {
    const name = document.getElementById("diag-dns").value.trim();
    const qtype = document.getElementById("diag-qtype").value;
    const client = document.getElementById("diag-client").checked;
    const out = document.getElementById("diag-dns-out");
    out.replaceChildren(E("p", _("Querying…")));
    return spike.dnsQuery(name, qtype, client).then((result) => {
      out.replaceChildren(renderDns(result));
    }).catch((err) => {
      out.replaceChildren(E("p", { class: "alert-message warning", role: "alert" }, spike.messageText(err?.message)));
    });
  },

  handleFlush: function () {
    const out = document.getElementById("diag-dns-out");
    let flush;
    return dnsActions.confirmFlush({
      root: out,
      onFlushed: (result) => { flush = result; out.replaceChildren(pre({ flush, cache: null })); },
      onCache: (cache) => out.replaceChildren(pre({ flush, cache })),
      onError: (result, retry) => {
        out.replaceChildren(pre({ flush, ...result }));
        if (retry) out.appendChild(E("button", { class: "btn", click: retry }, _("Refresh cache")));
      },
    });
  },

  handleDoctor: function () {
    const gateway = document.getElementById("diag-gateway").checked;
    const out = document.getElementById("diag-misc-out");
    out.replaceChildren(E("p", _("Running doctor…")));
    return spike.doctor(gateway).then((result) => out.replaceChildren(renderDoctor(result))).catch((err) => {
      out.replaceChildren(E("p", { class: "alert-message warning", role: "alert" }, spike.messageText(err?.message)));
    });
  },

  handlePreview: function () {
    const out = document.getElementById("diag-misc-out");
    out.replaceChildren(E("p", _("Previewing…")));
    return spike.reloadPreview().then((result) => out.replaceChildren(renderReload(result))).catch((err) => {
      out.replaceChildren(E("p", { class: "alert-message warning", role: "alert" }, spike.messageText(err?.message)));
    });
  },

  handleProviders: function () {
    const out = document.getElementById("diag-misc-out");
    return spike.providerRefresh("").then((result) => out.replaceChildren(pre(result)));
  },

  handleSaveApply: null,
  handleSave: null,
  handleReset: null,
});
