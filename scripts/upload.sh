#!/bin/sh
# Upload a host-built musl binary and LuCI files. Never compiles on the router.
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST="${SPIKE_HOST:-root@10.0.0.2}"
PROXY="${SPIKE_PROXY:-127.0.0.1:2080}"
BIN="${SPIKE_BIN:-$ROOT/spike/files/bin/spike}"

if [ -f /etc/openwrt_release ]; then
	echo "error: run upload.sh from the development host, not OpenWrt" >&2
	exit 1
fi

if [ ! -x "$BIN" ]; then
	echo "error: missing $BIN — run scripts/cross-build.sh first" >&2
	exit 1
fi

case "$(file -b "$BIN" 2>/dev/null || true)" in
*Mach-O*)
	echo "error: $BIN is a macOS binary; need aarch64 musl" >&2
	exit 1
	;;
esac

SSH_WRAP="$(mktemp)"
cat > "$SSH_WRAP" <<EOF
#!/bin/sh
exec ssh -o BatchMode=yes -o ConnectTimeout=20 -o StrictHostKeyChecking=no \\
	-o UserKnownHostsFile=/dev/null \\
	-o "ProxyCommand=connect -H $PROXY %h %p" "\$@"
EOF
chmod 0755 "$SSH_WRAP"

ssh_ow() {
	"$SSH_WRAP" "$HOST" "$@"
}

rsync_ow() {
	# Dropbear has no SFTP; rsync still works over ssh exec.
	# Do not pass --delete against /.
	rsync -a -e "$SSH_WRAP" "$@"
}

STAGE="$(mktemp -d)"
cleanup() { rm -rf "$STAGE" "$SSH_WRAP"; }
trap cleanup EXIT

mkdir -p \
	"$STAGE/usr/bin" \
	"$STAGE/usr/libexec" \
	"$STAGE/etc/init.d" \
	"$STAGE/etc/spike/profiles" \
	"$STAGE/etc/spike/scripts" \
	"$STAGE/www/luci-static/resources/view/spike" \
	"$STAGE/www/luci-static/resources/tools" \
	"$STAGE/usr/share/luci/menu.d" \
	"$STAGE/usr/share/rpcd/acl.d" \
	"$STAGE/usr/share/rpcd/ucode" \
	"$STAGE/usr/share/ucitrack"

cp "$BIN" "$STAGE/usr/bin/spike"
cp "$ROOT/spike/files/spike-ctl" "$STAGE/usr/libexec/"
cp "$ROOT/spike/files/spike-api" "$STAGE/usr/libexec/"
cp "$ROOT/spike/files/spike.init" "$STAGE/etc/init.d/spike"
cp "$ROOT/spike/files/scripts/firewall.include" "$STAGE/etc/spike/scripts/"
cp "$ROOT/spike/files/scripts/update-subscription.sh" "$STAGE/etc/spike/scripts/"
cp "$ROOT/spike/files/profiles/example.conf" "$STAGE/etc/spike/profiles/"
cp "$ROOT/spike/files/spike.config" "$STAGE/etc/spike/spike.config.default"
cp "$ROOT/luci-app-spike/htdocs/luci-static/resources/tools/spike.js" "$STAGE/www/luci-static/resources/tools/"
cp "$ROOT/luci-app-spike/htdocs/luci-static/resources/view/spike/"*.js "$STAGE/www/luci-static/resources/view/spike/"
cp "$ROOT/luci-app-spike/root/usr/share/luci/menu.d/luci-app-spike.json" "$STAGE/usr/share/luci/menu.d/"
cp "$ROOT/luci-app-spike/root/usr/share/rpcd/acl.d/luci-app-spike.json" "$STAGE/usr/share/rpcd/acl.d/"
cp "$ROOT/luci-app-spike/root/usr/share/rpcd/ucode/luci.spike" "$STAGE/usr/share/rpcd/ucode/"
cp "$ROOT/luci-app-spike/root/usr/share/ucitrack/luci-app-spike.json" "$STAGE/usr/share/ucitrack/"
chmod 0755 "$STAGE/usr/bin/spike" "$STAGE/usr/libexec/"* "$STAGE/etc/init.d/spike" "$STAGE/etc/spike/scripts/"*

echo "uploading to $HOST via rsync (no remote compile)"
rsync_ow "$STAGE/" "$HOST:/"

ssh_ow 'chown root:root /usr/bin/spike /usr/libexec/spike-ctl /usr/libexec/spike-api /etc/init.d/spike
chmod 0755 /usr/bin/spike /usr/libexec/spike-ctl /usr/libexec/spike-api /etc/init.d/spike
mkdir -p /etc/spike/profiles /var/lib/spike /var/cache/spike /var/log/spike /run/spike
if [ ! -f /etc/config/spike ]; then
	cp /etc/spike/spike.config.default /etc/config/spike
fi
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache
/etc/init.d/rpcd restart
/etc/init.d/uhttpd restart
/usr/bin/spike --version
ubus call luci.spike version
'

echo "done"
