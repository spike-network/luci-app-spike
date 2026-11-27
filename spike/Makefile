include $(TOPDIR)/rules.mk

PKG_NAME:=spike
PKG_VERSION:=0.1.0_beta1
PKG_RELEASE:=2

SPIKE_VERSION:=0.1.0-beta.1

PKG_LICENSE:=MIT
PKG_MAINTAINER:=Spike OpenWrt packaging <spike@local>

ifeq ($(ARCH),x86_64)
  SPIKE_RUST_TARGET:=x86_64-unknown-linux-musl
else ifeq ($(ARCH),aarch64)
  SPIKE_RUST_TARGET:=aarch64-unknown-linux-musl
else
  SPIKE_RUST_TARGET:=
endif

# Prefer a locally supplied binary so the package can be built without a
# GitHub Release. Set SPIKE_LOCAL_BIN or place spike/files/bin/spike.
SPIKE_LOCAL_FILE:=$(if $(SPIKE_LOCAL_BIN),$(SPIKE_LOCAL_BIN),$(wildcard $(CURDIR)/files/bin/spike))
SPIKE_LOCAL_APPLY_FILE:=$(if $(SPIKE_LOCAL_APPLY_BIN),$(SPIKE_LOCAL_APPLY_BIN),$(dir $(SPIKE_LOCAL_FILE))spike-apply)

# Release archives are verified like any other download. When bumping
# SPIKE_VERSION, copy the digests from the release's RELEASE-MANIFEST.json;
# SPIKE_SHA256=<digest> overrides them for a one-off build. An archive
# without a digest is refused.
SPIKE_SHA256_x86_64-unknown-linux-musl:=
SPIKE_SHA256_aarch64-unknown-linux-musl:=
SPIKE_SHA256?=$(SPIKE_SHA256_$(SPIKE_RUST_TARGET))

ifeq ($(SPIKE_LOCAL_FILE),)
  PKG_SOURCE:=spike-v$(SPIKE_VERSION)-$(SPIKE_RUST_TARGET).tar.gz
  PKG_SOURCE_URL:=https://github.com/spike-network/spike/releases/download/v$(SPIKE_VERSION)
  PKG_HASH:=$(SPIKE_SHA256)
endif

PKG_BUILD_PARALLEL:=1

include $(INCLUDE_DIR)/package.mk

define Package/spike
  SECTION:=net
  CATEGORY:=Network
  SUBMENU:=Web Servers/Proxies
  TITLE:=Linux headless runtime for compatible profiles
  URL:=https://github.com/spike-network/spike
  DEPENDS:=@(aarch64||x86_64) +ca-bundle +coreutils-cksum +curl +flock +jshn +jsonfilter +ip-full +kmod-tun +kmod-nft-tproxy +kmod-nft-socket +firewall4
  USERID:=spike=455:spike=455
endef

define Package/spike/description
  Spike runs an existing compatible profile as a Linux proxy engine. This package
  installs the OpenWrt service, directories, and (when available) a static
  musl binary for aarch64 or x86_64.
endef

define Package/spike/conffiles
/etc/config/spike
/etc/spike/profiles/
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	if [ -n "$(SPIKE_LOCAL_FILE)" ]; then \
		if [ ! -x "$(SPIKE_LOCAL_FILE)" ] || [ ! -x "$(SPIKE_LOCAL_APPLY_FILE)" ]; then \
			echo "error: local packaging requires both spike and spike-apply" >&2; \
			exit 1; \
		fi; \
		$(CP) "$(SPIKE_LOCAL_FILE)" $(PKG_BUILD_DIR)/spike; \
		$(CP) "$(SPIKE_LOCAL_APPLY_FILE)" $(PKG_BUILD_DIR)/spike-apply; \
	elif [ -f "$(DL_DIR)/$(PKG_SOURCE)" ]; then \
		if ! printf '%s' "$(PKG_HASH)" | grep -Eqx '[0-9a-f]{64}' || \
			[ "$$($(MKHASH) sha256 "$(DL_DIR)/$(PKG_SOURCE)")" != "$(PKG_HASH)" ]; then \
			echo "error: $(PKG_SOURCE) has no matching SHA-256 digest; set SPIKE_SHA256_$(SPIKE_RUST_TARGET) in spike/Makefile." >&2; \
			exit 1; \
		fi; \
		archive=spike-v$(SPIKE_VERSION)-$(SPIKE_RUST_TARGET); \
		$(TAR) -C $(PKG_BUILD_DIR) --strip-components=1 -xzf "$(DL_DIR)/$(PKG_SOURCE)" \
			"$$archive/spike" "$$archive/spike-apply" || exit 1; \
	else \
		echo "error: no spike binary. Set SPIKE_LOCAL_BIN, place files/bin/spike, or provide a GitHub release archive." >&2; \
		exit 1; \
	fi
	test -f $(PKG_BUILD_DIR)/spike -a ! -L $(PKG_BUILD_DIR)/spike
	test -f $(PKG_BUILD_DIR)/spike-apply -a ! -L $(PKG_BUILD_DIR)/spike-apply
	chmod 0755 $(PKG_BUILD_DIR)/spike $(PKG_BUILD_DIR)/spike-apply
endef

# Never compile Spike on the router or inside this package. Ship a
# host-cross-built musl binary via SPIKE_LOCAL_BIN or files/bin/spike.
define Build/Compile
endef

define Package/spike/install
	$(INSTALL_DIR) $(1)/usr/bin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/spike $(1)/usr/bin/spike

	$(INSTALL_DIR) $(1)/usr/libexec
	$(INSTALL_BIN) ./files/spike-ctl $(1)/usr/libexec/spike-ctl
	$(INSTALL_BIN) ./files/spike-api $(1)/usr/libexec/spike-api
	$(INSTALL_BIN) ./files/spike-apply-launch $(1)/usr/libexec/spike-apply
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/spike-apply $(1)/usr/libexec/spike-apply.pkg
	$(INSTALL_BIN) ./files/spike-gateway-guard $(1)/usr/libexec/spike-gateway-guard
	$(INSTALL_BIN) ./files/spike-runtime-context $(1)/usr/libexec/spike-runtime-context
	$(INSTALL_BIN) ./files/spike-state-migrate $(1)/usr/libexec/spike-state-migrate

	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files/spike.init $(1)/etc/init.d/spike

	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_CONF) ./files/spike.config $(1)/etc/config/spike

	$(INSTALL_DIR) $(1)/etc/spike/profiles
	$(INSTALL_DATA) ./files/profiles/example.conf $(1)/etc/spike/profiles/example.conf

	$(INSTALL_DIR) $(1)/etc/spike/scripts
	$(INSTALL_BIN) ./files/scripts/firewall.include $(1)/etc/spike/scripts/firewall.include
	$(INSTALL_BIN) ./files/scripts/update-subscription.sh $(1)/etc/spike/scripts/update-subscription.sh

	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_BIN) ./files/uci-defaults/99_spike $(1)/etc/uci-defaults/99_spike

	$(INSTALL_DIR) $(1)/lib/upgrade/keep.d
	$(INSTALL_DATA) ./files/spike.upgrade $(1)/lib/upgrade/keep.d/spike
endef

define Package/spike/preinst
#!/bin/sh
set -e
libexec="$${IPKG_INSTROOT%/}/usr/libexec"
entry="$$libexec/spike-apply"
active="$$entry.active"
# The previous executable must remain reachable after the launcher unpacks.
if [ -L "$$active" ] || { [ -e "$$active" ] && [ ! -f "$$active" ]; }; then
	echo 'error: invalid active Spike coordinator' >&2
	exit 1
fi
if [ -e "$$entry" ] && [ ! -e "$$active" ]; then
	if grep -qx '# Spike coordinator launcher' "$$entry"; then
		echo 'error: Spike launcher has no active coordinator' >&2
		exit 1
	fi
	tmp=$$(mktemp "$$active.XXXXXX")
	trap 'rm -f "$$tmp"' EXIT
	cp -p "$$entry" "$$tmp"
	mv -f "$$tmp" "$$active"
fi
endef

define Package/spike/postinst
#!/bin/sh
set -e
libexec="$${IPKG_INSTROOT%/}/usr/libexec"
entry="$$libexec/spike-apply"
if [ -n "$${IPKG_INSTROOT}" ]; then
	# Image construction has no running workers and cannot execute the target ELF.
	tmp=$$(mktemp "$$entry.active.XXXXXX")
	trap 'rm -f "$$tmp"' EXIT
	cp -p "$$entry.pkg" "$$tmp"
	mv -f "$$tmp" "$$entry.active"
else
	retries=0
	while :; do
		if output=$$("$$entry.pkg" activate-coordinator "$$entry.active" 2>&1); then
			[ -z "$$output" ] || printf '%s\n' "$$output"
			break
		else
			code=$$?
		fi
		if [ "$$code" -ne 3 ] || [ "$$retries" -ge 60 ]; then
			[ -z "$$output" ] || printf '%s\n' "$$output" >&2
			echo "error: Spike coordinator activation refused (exit $$code)" >&2
			exit "$$code"
		fi
		retries=$$((retries + 1))
		sleep 1
	done
fi
[ -n "$${IPKG_INSTROOT}" ] || {
	mkdir -p /etc/spike/cache /etc/spike/control /var/lib/spike /var/log/spike /run/spike/apply
	chmod 0750 /etc/spike /etc/spike/profiles 2>/dev/null || true
	chmod 0700 /etc/spike/cache /etc/spike/control /var/lib/spike /var/log/spike /run/spike /run/spike/apply 2>/dev/null || true
	# Older releases kept the control state and cache in memory.
	/usr/libexec/spike-state-migrate
	/etc/init.d/spike enabled || /etc/init.d/spike enable
}
exit 0
endef

define Package/spike/postrm
#!/bin/sh
if [ -z "$${IPKG_INSTROOT}" ]; then
	rm -f /usr/libexec/spike-apply.active
	nft delete table inet spike_fw 2>/dev/null || true
	if [ -z "$$(uci -q changes firewall 2>/dev/null)" ]; then
		changed=0
		for section in spike_lan_to_tun spike_tun_to_lan spike_tun; do
			if uci -q get "firewall.$$section" >/dev/null; then
				uci -q delete "firewall.$$section" || true
				changed=1
			fi
		done
		if [ "$$changed" -eq 1 ]; then
			uci commit firewall
			fw4 reload >/dev/null 2>&1 || /etc/init.d/firewall reload >/dev/null 2>&1 || true
		fi
	fi
fi
exit 0
endef

$(eval $(call BuildPackage,spike))
