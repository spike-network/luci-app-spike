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
    s.tab("startup", _("Startup", 'spike'));
    s.tab("listeners", _("Listeners"));
    s.tab("logging", _("Logging"));
    s.tab("advanced", _("Advanced"));

    const enabled = s.taboption(
      "startup",
      form.Flag,
      "enabled",
      _("Enable service"),
      _("Applying this setting starts or stops the service and sets whether it starts at boot. Start and Stop on the Overview page also save this setting."),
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

    const apiTcp = s.taboption(
      "listeners",
      form.Flag,
      "api_tcp",
      _("Enable TCP Control API"),
      _("LuCI uses the private Unix socket. Enable TCP only for local API clients."),
    );
    apiTcp.default = "0";

    const apiListen = s.taboption("listeners", form.ListValue, "api_listen", _("Control API address"));
    apiListen.value("127.0.0.1");
    apiListen.value("::1");
    apiListen.default = "127.0.0.1";
    apiListen.depends("api_tcp", "1");

    const apiPort = s.taboption(
      "listeners",
      form.Value,
      "api_port",
      _("Control API port"),
    );
    apiPort.datatype = "port";
    apiPort.default = "6153";
    apiPort.rmempty = false;
    apiPort.depends("api_tcp", "1");

    const apiToken = s.taboption("listeners", form.Value, "api_token", _("Control API bearer token"));
    apiToken.password = true;
    apiToken.rmempty = false;
    apiToken.depends("api_tcp", "1");
    apiToken.validate = function (sectionId, value) {
      return /^[!-~]+$/.test(value || "") || _("Use a token with printable ASCII characters and no spaces.");
    };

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
    logLevel.value("verbose", spike.stateLabel("verbose"));
    logLevel.value("info", spike.stateLabel("info"));
    logLevel.value("notify", spike.stateLabel("notify"));
    logLevel.value("warning", spike.stateLabel("warning"));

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
