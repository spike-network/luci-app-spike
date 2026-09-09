"use strict";
"require view";
"require form";
"require tools.spike as spike";

return view.extend({
  handleSaveApply: function (ev, mode) {
    return spike.handleSaveApply(this, ev, mode);
  },

  render: function () {
    const m = new form.Map(
      "spike",
      _("General settings"),
      _("Configure service startup, explicit proxy listeners, logging, and advanced runtime behavior."),
    );

    const s = m.section(form.NamedSection, "main", "spike", _("Runtime settings"));
    s.addremove = false;
    s.tab("startup", _("Startup"));
    s.tab("listeners", _("Listeners"));
    s.tab("logging", _("Logging"));
    s.tab("advanced", _("Advanced"));

    const enabled = s.taboption(
      "startup",
      form.Flag,
      "enabled",
      _("Start automatically at boot"),
      _("This controls boot behavior. Use the Overview page to start or stop the running service."),
    );
    enabled.default = "0";

    s.taboption(
      "startup",
      form.Flag,
      "check_profile",
      _("Validate profile before start"),
      _("Reject startup when the active Profile fails Core validation."),
    );

    s.taboption(
      "startup",
      form.Flag,
      "compat_strict",
      _("Strict compatibility"),
      _("Fail startup on parse-only or unsupported Profile capabilities."),
    );

    s.taboption(
      "listeners",
      form.Value,
      "listen",
      _("Listen address"),
      _("Bind address for the explicit mixed, HTTP, and SOCKS listeners."),
    );

    const mixedPort = s.taboption(
      "listeners",
      form.Value,
      "mixed_port",
      _("Mixed port"),
      _("Recommended explicit proxy endpoint for LAN clients."),
    );
    mixedPort.datatype = "port";

    const httpPort = s.taboption("listeners", form.Value, "http_port", _("HTTP port"));
    httpPort.datatype = "port";

    const socksPort = s.taboption("listeners", form.Value, "socks_port", _("SOCKS5 port"));
    socksPort.datatype = "port";

    const apiPort = s.taboption(
      "listeners",
      form.Value,
      "api_port",
      _("Control API port"),
      _("Loopback Control API used by this LuCI app. Leave 6153 unless it conflicts."),
    );
    apiPort.datatype = "port";

    s.taboption(
      "listeners",
      form.Flag,
      "wifi_access",
      _("LAN / Wi-Fi extra listeners"),
      _("Enable extra 0.0.0.0 HTTP/SOCKS listeners declared by the Profile."),
    );

    const wifiHttpPort = s.taboption(
      "listeners",
      form.Value,
      "wifi_http_port",
      _("Wi-Fi HTTP port"),
    );
    wifiHttpPort.datatype = "port";
    wifiHttpPort.depends("wifi_access", "1");

    const auth = s.taboption(
      "listeners",
      form.Value,
      "proxy_auth",
      _("Proxy authentication"),
      _(
        "Shared HTTP Basic / SOCKS5 credentials as username:password. Required for non-loopback listeners unless the Profile restricts proxy access to LAN.",
      ),
    );
    auth.password = true;

    const logFormat = s.taboption("logging", form.ListValue, "log_format", _("Log format"));
    logFormat.value("text", _("Text"));
    logFormat.value("json", _("JSON"));

    const logLevel = s.taboption(
      "logging",
      form.ListValue,
      "log_level",
      _("Log level"),
      _("Controls runtime tracing after Apply restarts Spike. Lifecycle logs are kept separately."),
    );
    logLevel.value("", _("Profile default"));
    logLevel.value("verbose", "verbose");
    logLevel.value("info", "info");
    logLevel.value("notify", "notify");
    logLevel.value("warning", "warning");

    const generalOverrides = s.taboption(
      "advanced",
      form.DynamicList,
      "general_override",
      _("[General] overrides"),
      _(
        "Ordered key=value entries applied only to the runtime copy. Profile source files remain unchanged.",
      ),
    );
    generalOverrides.placeholder = "ipv6=true";
    generalOverrides.validate = function (sectionId, value) {
      if (value == null || value === "") return true;
      const separator = value.indexOf("=");
      if (separator < 1) return _("Use key=value syntax.");
      const key = value.substring(0, separator).trim();
      if (!/^[A-Za-z0-9_-]+$/.test(key) || /[\r\n\t]/.test(value))
        return _(
          "The key may only contain letters, digits, underscores and hyphens, and the value must stay on one line.",
        );
      if (
        [
          "http-listen",
          "http-listen-port",
          "socks5-listen",
          "socks-port",
          "socks5-port",
          "always-real-ip",
        ].includes(key.toLowerCase())
      )
        return _("This option is managed by a dedicated field.");
      return true;
    };

    s.taboption(
      "advanced",
      form.Flag,
      "no_profile_watch",
      _("Disable profile file watch"),
      _("Use only when another process writes Profile files in incomplete steps."),
    );

    const applyTimeout = s.taboption(
      "advanced",
      form.Value,
      "apply_ready_timeout",
      _("Apply readiness timeout"),
      _("Seconds to wait for a new process before restoring the last known-good configuration."),
    );
    applyTimeout.datatype = "range(10,600)";
    applyTimeout.default = "120";

    return m.render().then((node) => spike.decorate(node, _("Runtime configuration")));
  },
});
