"use strict";
"require view";
"require poll";
"require ui";
"require tools.spike as spike";
"require tools.spike_journal as journal";

function formatFields(fields) {
  if (!fields || typeof fields !== "object") return "";
  return Object.keys(fields)
    .sort()
    .map((key) => "%s=%s".format(key, JSON.stringify(fields[key])))
    .join(" ");
}

function formatEntry(entry) {
  const timestamp = entry.occurred_at_unix_ms
    ? new Date(entry.occurred_at_unix_ms).toLocaleString()
    : "—";
  const fields = formatFields(entry.fields);
  return "%s [%s] %s %s%s".format(
    timestamp,
    entry.level || "",
    entry.target || "",
    entry.message || "",
    fields ? " " + fields : "",
  );
}

function isProblem(entry) {
  const level = (entry.level || "").toLowerCase();
  return level === "warn" || level === "error" || entry.fields?.error != null;
}

const FILE_LOG_LIMIT = 131072;

function filterFileLog(content, keyword, exclude, newestFirst) {
  const source = String(content || "");
  const lines = source.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  const filtered = lines.filter(function (line) {
    if (!keyword) return true;
    const matched = line.toLowerCase().includes(keyword);
    return exclude ? !matched : matched;
  });
  if (newestFirst) filtered.reverse();
  return filtered.join("\n");
}

function appendFileLog(previous, current) {
  if (!current || current === previous) return "";
  if (!previous) return current;
  if (current.startsWith(previous)) return current.slice(previous.length);

  const anchor = previous.slice(-Math.min(previous.length, 4096));
  const anchorOffset = current.indexOf(anchor);
  return anchorOffset >= 0 ? current.slice(anchorOffset + anchor.length) : current;
}

function apiSequence(response) {
  return Math.max(
    Number(response?.sequence || 0),
    ...(response?.entries || []).map((entry) => Number(entry.sequence || 0)),
  );
}

function sortApiLog(entries, newestFirst) {
  return entries.sort((left, right) => {
    const timeDifference =
      Number(left.occurred_at_unix_ms || 0) - Number(right.occurred_at_unix_ms || 0);
    const sequenceDifference = Number(left.sequence || 0) - Number(right.sequence || 0);
    const comparison = timeDifference || sequenceDifference;
    return newestFirst ? -comparison : comparison;
  });
}

function fieldMatches(entry, names, needle) {
  if (!needle) return true;
  const fields = entry.fields || {};
  return names.some(
    (name) => fields[name] != null && String(fields[name]).toLowerCase().includes(needle),
  );
}

function redactText(value) {
  return String(value)
    .replace(/\b(?:Bearer|Basic)\s+[^\s,;]+/gi, "<authorization>")
    .replace(
      /\b(?:token|password|passwd|secret|psk|credential)=([^\s&]+)/gi,
      (raw) => raw.slice(0, raw.indexOf("=")) + "=<redacted>",
    )
    .replace(/https?:\/\/[^\s"'<>]+/gi, (raw) => {
      try {
        const parsed = new URL(raw);
        return "%s//%s/<redacted>".format(parsed.protocol, parsed.host);
      } catch {
        return "<url>";
      }
    })
    .replace(
      /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi,
      "<uuid>",
    )
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "<ip>");
}

function redact(value, key) {
  if (
    /(?:auth|password|passwd|token|secret|cookie|private.?key|psk|credential|subscription|url|host|domain|address|peer|client.?ip)/i.test(
      key || "",
    )
  )
    return "<redacted>";
  if (Array.isArray(value)) return value.map((item) => redact(item, ""));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([childKey, childValue]) => [
        childKey,
        redact(childValue, childKey),
      ]),
    );
  return typeof value === "string" ? redactText(value) : value;
}

function settled(result) {
  return result.status === "fulfilled"
    ? result.value
    : {
        unavailable: true,
        error: redactText(result.reason?.message || result.reason || "unknown error"),
      };
}

return view.extend({
  load: function () {
    return Promise.all([
      spike.readLog(131072).catch(() => ({ content: "" })),
      spike.logs(500).catch(() => ({ entries: [] })),
    ]);
  },

  render: function (data) {
    const fileLog = data[0]?.content || "";
    const apiResponse = data[1] || {};
    const apiLog = apiResponse.entries || [];
    this.fileLogRaw = fileLog;
    this.fileLog = fileLog;
    this.apiLog = apiLog;
    this.apiLogSequence = apiSequence(apiResponse);
    this.apiLogNamespace = apiResponse.event_namespace || "";
    this.journal = journal.create();
    this.journal.accept(apiLog, this.apiLogNamespace);
    this.viewCleared = false;
    const fileNode = E("textarea", {
      id: "spike-file-log",
      class: "spike-log-console",
      readonly: "readonly",
      wrap: "off",
    });
    const apiNode = E("pre", {
      id: "spike-api-log",
      class: "spike-output",
    });
    const countNode = E("span", { id: "spike-log-count", class: "spike-log-count" });
    this.apiLogNode = apiNode;
    this.apiLogCountNode = countNode;
    fileNode.value = fileLog;
    const box = E("div", { class: "cbi-map" }, [
      E("h2", _("Log")),
      E("div", { class: "cbi-page-actions spike-action-row" }, [
        E(
          "button",
          {
            class: "btn cbi-button-action",
            click: ui.createHandlerFn(this, "handleRefresh"),
          },
          _("Refresh"),
        ),
        " ",
        E(
          "button",
          {
            class: "btn cbi-button-neutral",
            click: ui.createHandlerFn(this, "handleClearView"),
          },
          _("Clear current view"),
        ),
        " ",
        E(
          "button",
          {
            class: "btn cbi-button-negative",
            click: ui.createHandlerFn(this, "handleClearServiceLog"),
          },
          _("Clear service log file"),
        ),
        " ",
        E(
          "button",
          {
            class: "btn cbi-button-neutral",
            click: ui.createHandlerFn(this, "handleSupportBundle"),
          },
          _("Download support bundle"),
        ),
      ]),
      E(
        "p",
        {},
        _(
          "Clear current view only hides logs loaded in this browser. Clear service log file permanently deletes the lifecycle log stored on the router.",
        ),
      ),
      E("div", { class: "cbi-section spike-log-card" }, [
        E("h3", _("Service lifecycle log")),
        E(
          "p",
          {},
          _(
            "Startup, validation, apply and recovery messages. Runtime log levels do not filter this source.",
          ),
        ),
        E("div", { class: "spike-filter-bar" }, [
          E("label", [
            _("Keyword"),
            E("br"),
            E("input", {
              id: "spike-service-log-keyword",
              type: "search",
              input: L.bind(this.handleFilter, this),
              placeholder: _("message text"),
            }),
          ]),
          E("label", [
            _("Text match"),
            E("br"),
            E(
              "select",
              {
                id: "spike-service-log-match",
                change: L.bind(this.handleFilter, this),
              },
              [
                E("option", { value: "include" }, _("Include matches")),
                E("option", { value: "exclude" }, _("Exclude matches")),
              ],
            ),
          ]),
          E("label", [
            _("Display order"),
            E("br"),
            E(
              "select",
              {
                id: "spike-service-log-order",
                change: L.bind(this.handleFilter, this),
              },
              [
                E("option", { value: "newest" }, _("Newest first")),
                E("option", { value: "oldest" }, _("Oldest first")),
              ],
            ),
          ]),
        ]),
        fileNode,
      ]),
      E("div", { class: "cbi-section spike-log-card" }, [
        E("h3", _("Runtime structured log")),
        E("div", { class: "spike-action-row" }, [
          this.pauseButton = E("button", { class: "btn", click: () => {
            this.journal.toggle(); this.handleFilter();
          } }, _("Pause observation")),
          E("button", { class: "btn", click: () => {
            this.journal.clear(); this.handleFilter();
          } }, _("Clear runtime view")),
          E("button", { class: "btn", click: () => this.exportRecords(true) }, _("Export JSONL")),
          E("button", { class: "btn", click: () => this.exportRecords(false) }, _("Export Text")),
        ]),
        E(
          "p",
          {},
          _(
            "Collected from the running Spike process. Level, status and field filters apply only to this source.",
          ),
        ),
        E("div", { class: "spike-filter-bar" }, [
          E("label", [
            _("Keyword"),
            E("br"),
            E("input", {
              id: "spike-log-keyword",
              type: "search",
              input: L.bind(this.handleFilter, this),
              placeholder: _("message, target or field"),
            }),
          ]),
          E("label", [ _("Exclude keyword"), E("br"), E("input", {
            id: "spike-log-exclude", type: "search", placeholder: _("message, target or field"),
            input: L.bind(this.handleFilter, this),
          }) ]),
          E("label", [
            _("Text match"),
            E("br"),
            E(
              "select",
              {
                id: "spike-log-match",
                change: L.bind(this.handleFilter, this),
              },
              [
                E("option", { value: "include" }, _("Include matches")),
                E("option", { value: "exclude" }, _("Exclude matches")),
              ],
            ),
          ]),
          E("label", [
            _("Display order"),
            E("br"),
            E(
              "select",
              {
                id: "spike-log-order",
                change: L.bind(this.handleFilter, this),
              },
              [
                E("option", { value: "newest" }, _("Newest first")),
                E("option", { value: "oldest" }, _("Oldest first")),
              ],
            ),
          ]),
          E("label", [
            _("Level"),
            E("br"),
            E(
              "select",
              {
                id: "spike-log-level",
                change: L.bind(this.handleFilter, this),
              },
              [
                E("option", { value: "all" }, _("All levels")),
                E("option", { value: "trace" }, spike.stateLabel("trace")),
                E("option", { value: "debug" }, spike.stateLabel("debug")),
                E("option", { value: "info" }, spike.stateLabel("info")),
                E("option", { value: "warn" }, spike.stateLabel("warn")),
                E("option", { value: "error" }, spike.stateLabel("error")),
              ],
            ),
          ]),
          E("label", [
            _("Status"),
            E("br"),
            E(
              "select",
              {
                id: "spike-log-status",
                change: L.bind(this.handleFilter, this),
              },
              [
                E("option", { value: "all" }, _("All statuses")),
                E("option", { value: "problem" }, _("Warnings / errors")),
                E("option", { value: "normal" }, _("Without warnings / errors")),
              ],
            ),
          ]),
          E("label", [
            _("Connection"),
            E("br"),
            E("input", {
              id: "spike-log-connection",
              type: "search",
              input: L.bind(this.handleFilter, this),
              placeholder: _("connection ID"),
            }),
          ]),
          E("label", [
            _("Client"),
            E("br"),
            E("input", {
              id: "spike-log-client",
              type: "search",
              input: L.bind(this.handleFilter, this),
              placeholder: _("source IP or client"),
            }),
          ]),
          E("label", [
            _("Policy"),
            E("br"),
            E("input", {
              id: "spike-log-policy",
              type: "search",
              input: L.bind(this.handleFilter, this),
              placeholder: _("policy, group or chain"),
            }),
          ]),
        ]),
        countNode,
        apiNode,
      ]),
    ]);
    spike.decorate(box, _("Observability"));

    this.handleFilter();
    poll.add(L.bind(this.handleRefresh, this), 6);
    return box;
  },

  handleFilter: function (backgroundRefresh) {
    const serviceKeywordNode = document.getElementById("spike-service-log-keyword");
    const serviceMatchNode = document.getElementById("spike-service-log-match");
    const serviceOrderNode = document.getElementById("spike-service-log-order");
    const keywordNode = document.getElementById("spike-log-keyword");
    const matchNode = document.getElementById("spike-log-match");
    const orderNode = document.getElementById("spike-log-order");
    const levelNode = document.getElementById("spike-log-level");
    const statusNode = document.getElementById("spike-log-status");
    const connectionNode = document.getElementById("spike-log-connection");
    const clientNode = document.getElementById("spike-log-client");
    const policyNode = document.getElementById("spike-log-policy");
    const output = document.getElementById("spike-api-log") || this.apiLogNode;
    const count = document.getElementById("spike-log-count") || this.apiLogCountNode;
    if (!output) return;
    const serviceKeyword = (serviceKeywordNode?.value || "").trim().toLowerCase();
    const serviceExclude = serviceMatchNode?.value === "exclude";
    const serviceNewestFirst = serviceOrderNode?.value !== "oldest";
    const fileOutput = document.getElementById("spike-file-log");
    if (fileOutput)
      fileOutput.value = filterFileLog(
        this.fileLog,
        serviceKeyword,
        serviceExclude,
        serviceNewestFirst,
      );
    if (backgroundRefresh === true && this.journal.frozen !== null) return;
    const keyword = (keywordNode?.value || "").trim().toLowerCase();
    const excluded = (document.getElementById("spike-log-exclude")?.value || "").trim().toLowerCase();
    const exclude = matchNode?.value === "exclude";
    const newestFirst = orderNode?.value !== "oldest";
    const level = levelNode?.value || "all";
    const status = statusNode?.value || "all";
    const connection = (connectionNode?.value || "").trim().toLowerCase();
    const client = (clientNode?.value || "").trim().toLowerCase();
    const policy = (policyNode?.value || "").trim().toLowerCase();
    const filtered = sortApiLog(
      this.journal.rows().filter((entry) => {
        if (level !== "all" && (entry.level || "").toLowerCase() !== level) return false;
        const problem = isProblem(entry);
        if (status === "problem" && !problem) return false;
        if (status === "normal" && problem) return false;
        if (!fieldMatches(entry, ["connection", "connection_id"], connection)) return false;
        if (!fieldMatches(entry, ["client", "client_ip", "source", "source_ip", "peer"], client))
          return false;
        if (!fieldMatches(entry, ["policy", "group", "chain", "policy_chain", "selected"], policy))
          return false;
        const text = formatEntry(entry).toLowerCase();
        if (excluded && text.includes(excluded)) return false;
        if (!keyword) return true;
        const matches = text.includes(keyword);
        return exclude ? !matches : matches;
      }),
      newestFirst,
    );
    this.visibleRecords = filtered;
    this.pauseButton.textContent = this.journal.frozen === null ? _("Pause observation") : _("Resume observation");
    output.textContent = filtered.length
      ? filtered.map(formatEntry).join("\n")
      : _("No Control API log entries match the filters.");
    if (count)
      count.textContent = _("%d of %d entries").format(filtered.length, this.journal.rows().length);
  },

  handleRefresh: function () {
    const read = this.readGeneration = (this.readGeneration || 0) + 1;
    return this.load().then((data) => {
      if (read !== this.readGeneration) return;
      const nextFileLog = data[0]?.content || "";
      const apiResponse = data[1] || {};
      const nextSequence = apiSequence(apiResponse);
      const namespace = apiResponse.event_namespace || "";
      if (namespace && namespace !== this.apiLogNamespace) {
        this.apiLogNamespace = namespace;
        this.apiLogSequence = 0;
        this.apiLogFloor = 0;
      }
      if (this.viewCleared) {
        const appended = appendFileLog(this.fileLogRaw, nextFileLog);
        this.fileLog = (this.fileLog + appended).slice(-FILE_LOG_LIMIT);
        this.apiLog = (apiResponse.entries || []).filter(
          (entry) => Number(entry.sequence || 0) > this.apiLogFloor,
        );
      } else {
        this.fileLog = nextFileLog;
        this.apiLog = apiResponse.entries || [];
      }
      this.fileLogRaw = nextFileLog;
      this.apiLogSequence = Math.max(this.apiLogSequence || 0, nextSequence);
      this.journal.accept(apiResponse.entries || [], namespace);
      this.handleFilter(true);
    });
  },

  handleClearView: function () {
    this.fileLog = "";
    this.journal.clear();
    this.apiLog = this.journal.current;
    this.apiLogFloor = this.journal.floor;
    this.viewCleared = true;
    this.handleFilter();
  },

  exportRecords: function (json) {
    try { journal.download(this.visibleRecords || [], json, "spike-logs"); }
    catch { ui.addNotification(null, E("p", _("Unable to export the selected records.")), "error"); }
  },

  handleClearServiceLog: function () {
    return ui.showModal(_("Clear service log file"), [
      E("p", _("Permanently delete the lifecycle log stored on this router?")),
      E("p", _("This does not clear the bounded Control API log.")),
      E("div", { class: "right" }, [
        E("button", { class: "btn", click: ui.hideModal }, _("Cancel")),
        " ",
        E("button", {
          class: "btn cbi-button-negative",
          click: ui.createHandlerFn(this, function () {
            ui.hideModal();
            return spike.clearLog().then((result) => {
              if (result?.ok === false || result?.error) {
                ui.addNotification(
                  null,
                  E("p", spike.errorText(result, _("Request failed"))),
                  "danger",
                );
                return;
              }
              return this.handleRefresh();
            });
          }),
        }, _("Delete log")),
      ]),
    ]);
  },

  handleSupportBundle: function () {
    return Promise.allSettled([
      spike.version(),
      spike.runtimeStatus(),
      spike.ready(),
      spike.metrics(),
      spike.doctor(false),
      spike.configurationDiff(),
      spike.gatewayStatus(),
      spike.logs(200),
    ]).then((results) => {
      const bundle = redact(
        {
          schema_version: 1,
          generated_at: new Date().toISOString(),
          version: settled(results[0]),
          status: settled(results[1]),
          readiness: settled(results[2]),
          metrics: settled(results[3]),
          doctor: settled(results[4]),
          configuration: settled(results[5]),
          gateway: settled(results[6]),
          logs: settled(results[7]),
        },
        "",
      );
      const blob = new Blob([JSON.stringify(bundle, null, 2) + "\n"], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "spike-support-%s.json".format(
        new Date().toISOString().replace(/[:.]/g, "-"),
      );
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      ui.addNotification(null, E("p", _("A redacted support bundle was downloaded.")), "info");
    });
  },

  handleSaveApply: null,
  handleSave: null,
  handleReset: null,
});
