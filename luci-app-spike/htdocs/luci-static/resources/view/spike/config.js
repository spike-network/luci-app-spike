"use strict";
"require view";
"require form";
"require uci";
"require network";
"require tools.spike as spike";

return view.extend({
  handleSaveApply: function (ev, mode) {
    return spike.handleSaveApply(this, ev, mode);
  },

  load: function () {
    return Promise.all([
      uci.load("spike"),
      spike.listProfiles().catch(() => ({ profiles: [] })),
      network.getNetworks(),
    ]);
  },

  render: function (data) {
    const profiles = (data[1]?.profiles || []).map((item) => item.name);
    const networks = data[2] || [];
    const m = new form.Map(
      "spike",
      _("Spike"),
      _(
        "Run a Surge profile as an OpenWrt proxy. UCI only stores service options; routing still comes from the profile.",
      ),
    );

    const s = m.section(form.NamedSection, "main", "spike", _("Service"));
    s.addremove = false;

    s.option(form.Flag, "enabled", _("Enable"));

    const oProfile = s.option(
      form.ListValue,
      "profile",
      _("Active profile"),
      _("Files in /etc/spike/profiles. Upload or edit them on the Profile page."),
    );
    if (!profiles.length) oProfile.value("example.conf", "example.conf");
    profiles.forEach((name) => oProfile.value(name, name));

    const generalOverrides = s.option(
      form.DynamicList,
      "general_override",
      _("[General] overrides"),
      _(
        "Optional key=value entries applied to the runtime copy of the active Profile. Core validation and reload preview still decide whether each value is valid and whether a restart is required. Listener keys managed below are not accepted.",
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
        return _("This option is managed by a dedicated field below.");
      return true;
    };

    s.option(
      form.Value,
      "listen",
      _("Listen address"),
      _(
        "Bind for mixed/HTTP/SOCKS. Use 0.0.0.0 for LAN clients. Public listeners require proxy authentication or proxy-restricted-to-lan in the profile.",
      ),
    );
    s.option(form.Value, "mixed_port", _("Mixed port")).datatype = "port";
    s.option(form.Value, "http_port", _("HTTP port")).datatype = "port";
    s.option(form.Value, "socks_port", _("SOCKS5 port")).datatype = "port";
    const apiPort = s.option(
      form.Value,
      "api_port",
      _("Control API port"),
      _("Loopback Control API used by this LuCI app. Leave 6153 unless it conflicts."),
    );
    apiPort.datatype = "port";

    s.option(
      form.Flag,
      "wifi_access",
      _("LAN / Wi-Fi extra listeners"),
      _("Enable extra 0.0.0.0 HTTP/SOCKS listeners from the profile."),
    );
    s.option(form.Value, "wifi_http_port", _("Wi-Fi HTTP port")).datatype = "port";

    const auth = s.option(
      form.Value,
      "proxy_auth",
      _("Proxy authentication"),
      _(
        "Shared HTTP Basic / SOCKS5 credentials as username:password. Required for non-loopback listeners unless the profile sets proxy-restricted-to-lan.",
      ),
    );
    auth.password = true;

    const logFormat = s.option(form.ListValue, "log_format", _("Log format"));
    logFormat.value("text", _("Text"));
    logFormat.value("json", _("JSON"));

    const logLevel = s.option(
      form.ListValue,
      "log_level",
      _("Log level"),
      _(
        "Controls runtime tracing after Apply restarts Spike. The service lifecycle log on the Log page is a separate source.",
      ),
    );
    logLevel.value("", _("Profile default"));
    logLevel.value("verbose", "verbose");
    logLevel.value("info", "info");
    logLevel.value("notify", "notify");
    logLevel.value("warning", "warning");

    const capture = s.option(
      form.ListValue,
      "capture",
      _("Traffic capture"),
      _(
        "none: explicit proxy only (clients must set HTTP/SOCKS to this node). tun: transparent gateway — LAN clients set this node as default gateway and DNS. tproxy: managed nft TPROXY. TUN and TPROXY cannot be combined. Stop OpenClash/Clash before enabling TUN.",
      ),
    );
    capture.value("none", _("Explicit proxy only"));
    capture.value("tun", _("TUN"));
    capture.value("tproxy", _("TPROXY"));

    const dnsMode = s.option(
      form.ListValue,
      "dns_mode",
      _("DNS response mode"),
      _(
        "Profile default preserves always-real-ip from the active Profile. Fake IP removes it from the runtime copy. Redir host returns real addresses and keeps client-scoped domain mappings for transparent routing.",
      ),
    );
    dnsMode.value("profile", _("Profile default"));
    dnsMode.value("fake-ip", _("Fake IP"));
    dnsMode.value("redir-host", _("Redir host"));
    dnsMode.default = "profile";
    dnsMode.depends("capture", "tun");
    dnsMode.depends("capture", "tproxy");

    const tunName = s.option(form.Value, "tun_name", _("TUN name"));
    tunName.depends("capture", "tun");
    const tunMtu = s.option(form.Value, "tun_mtu", _("TUN MTU"));
    tunMtu.depends("capture", "tun");
    tunMtu.datatype = "range(576,65535)";
    s.option(
      form.Flag,
      "tun_auto_route",
      _("TUN auto-route"),
      _("Let Spike install its IPv4/IPv6 policy routes. Required for gateway mode."),
    ).depends("capture", "tun");

    const tproxyPort = s.option(form.Value, "tproxy_port", _("TPROXY port"));
    tproxyPort.depends("capture", "tproxy");
    tproxyPort.datatype = "port";
    const tproxyMode = s.option(form.ListValue, "tproxy_mode", _("TPROXY mode"));
    tproxyMode.depends("capture", "tproxy");
    tproxyMode.value("managed", _("Managed (Spike owns nft/route)"));
    tproxyMode.value("manual", _("Manual (external nft owner)"));

    s.option(
      form.Flag,
      "gateway_enabled",
      _("LAN gateway"),
      _(
        "Admit forwarded clients from the selected interface. Required for other machines that use this node as gateway. Spike never changes sysctl by itself unless Ensure forwarding is enabled.",
      ),
    );

    const iface = s.option(form.Value, "gateway_interface", _("Gateway interface"));
    iface.depends("gateway_enabled", "1");
    networks.forEach((net) => {
      const device = net.getDevice();
      if (device) iface.value(device.getName(), "%s (%s)".format(device.getName(), net.getName()));
    });
    iface.value("br-lan", "br-lan");

    const cidr = s.option(
      form.DynamicList,
      "gateway_client_cidr",
      _("Client CIDRs"),
      _(
        "Optional. When empty, Spike uses its LAN CIDR set if the profile leaves gateway-restricted-to-lan enabled.",
      ),
    );
    cidr.depends("gateway_enabled", "1");
    cidr.datatype = "or(cidr4,cidr6)";

    s.option(
      form.Flag,
      "ensure_forwarding",
      _("Ensure IP forwarding"),
      _(
        "Set net.ipv4.ip_forward and IPv6 forwarding when gateway capture starts. Spike itself will not write sysctl.",
      ),
    ).depends("gateway_enabled", "1");

    s.option(
      form.Flag,
      "disable_skip_proxy",
      _("Disable skip-proxy"),
      _(
        "Ignore [General] skip-proxy so captured traffic still hits rules. Recommended for TUN/TPROXY.",
      ),
    );
    s.option(form.Flag, "check_profile", _("Validate profile before start"));
    s.option(
      form.Flag,
      "compat_strict",
      _("Strict compatibility"),
      _("Fail startup on parse-only or unsupported profile capabilities."),
    );
    s.option(form.Flag, "no_profile_watch", _("Disable profile file watch"));
    const applyTimeout = s.option(
      form.Value,
      "apply_ready_timeout",
      _("Apply readiness timeout"),
      _(
        "Maximum seconds to wait for a new Spike process before restoring the last known good configuration.",
      ),
    );
    applyTimeout.datatype = "range(10,600)";
    applyTimeout.default = "120";

    const coreChannel = s.option(
      form.ListValue,
      "core_release_channel",
      _("Core release channel"),
      _(
        "Controls which exact semantic versions may be installed. It does not automatically replace Core.",
      ),
    );
    coreChannel.value("stable", _("Stable releases"));
    coreChannel.value("beta", _("Stable and pre-release"));
    coreChannel.value("manual", _("Any exact semantic version"));
    coreChannel.default = "stable";

    const coreSource = s.option(
      form.ListValue,
      "core_download_source",
      _("Core download path"),
      _(
        "Direct uses GitHub. Through Spike sends GitHub HTTPS through the running local mixed proxy. ghfast accelerates public release archives, while the checksum manifest still comes from GitHub.",
      ),
    );
    coreSource.value("direct", _("Direct GitHub"));
    coreSource.value("spike", _("Through running Spike"));
    coreSource.value("ghfast", _("ghfast public mirror"));
    coreSource.default = "direct";

    const githubToken = s.option(
      form.Value,
      "core_github_token",
      _("GitHub token"),
      _(
        "Optional. Required while the release repository is private. Stored in UCI, never returned by the API or written to operation logs. Third-party mirrors are disabled when a token is configured.",
      ),
    );
    githubToken.password = true;
    githubToken.datatype = "and(minlength(1),maxlength(255))";

    return m.render().then((node) => spike.decorate(node, _("Runtime configuration")));
  },
});
