include $(TOPDIR)/rules.mk

LUCI_TITLE:=LuCI support for Spike
LUCI_DEPENDS:=+luci-base +spike +ucode-mod-socket +ucode-mod-ubus +diffutils
LUCI_PKGARCH:=all

PKG_LICENSE:=GPL-2.0-only
PKG_MAINTAINER:=Spike OpenWrt packaging <spike@local>

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
