include $(TOPDIR)/rules.mk

LUCI_TITLE:=LuCI support for Spike
LUCI_DEPENDS:=+luci-base +spike +ucode-mod-socket +ucode-mod-ubus +diffutils
LUCI_PKGARCH:=all

PKG_LICENSE:=GPL-2.0-only
PKG_MAINTAINER:=Spike OpenWrt packaging <spike@local>

define Build/Prepare/luci-app-spike
	$(INSTALL_DIR) $(PKG_BUILD_DIR)/root/usr/share/luci/menu.d
	python3 ./release.py menu > $(PKG_BUILD_DIR)/root/usr/share/luci/menu.d/luci-app-spike.json
	$(INSTALL_DIR) $(PKG_BUILD_DIR)/root/usr/share/spike
	if [ ! -s $(PKG_BUILD_DIR)/root/usr/share/spike/luci-version ]; then \
		python3 ./release.py version > $(PKG_BUILD_DIR)/root/usr/share/spike/luci-version; \
	fi
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
