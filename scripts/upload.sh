#!/bin/sh
# Upload a host-built musl binary and LuCI files. Never compiles on the router.
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST="${SPIKE_HOST:-}"
PROXY="${SPIKE_PROXY:-}"
BIN="${SPIKE_BIN:-$ROOT/spike/files/bin/spike}"
APPLY_BIN="${SPIKE_APPLY_BIN:-$(dirname "$BIN")/spike-apply}"

if [ -z "$HOST" ]; then
	echo "error: set SPIKE_HOST to the OpenWrt SSH target" >&2
	exit 1
fi
case "$HOST" in
-*|*[!A-Za-z0-9._@:%-]*)
	echo "error: SPIKE_HOST contains unsupported characters" >&2
	exit 1
	;;
esac
case "$PROXY" in
-*|*[!A-Za-z0-9._:-]*)
	echo "error: SPIKE_PROXY must be an HTTP CONNECT host:port" >&2
	exit 1
	;;
esac

if [ -f /etc/openwrt_release ]; then
	echo "error: run upload.sh from the development host, not OpenWrt" >&2
	exit 1
fi

for binary in "$BIN" "$APPLY_BIN"; do
	if [ ! -f "$binary" ] || [ ! -x "$binary" ]; then
		echo "error: missing $binary — run scripts/cross-build.sh first" >&2
		exit 1
	fi
	case "$(file -b "$binary" 2>/dev/null || true)" in
	*Mach-O*)
		echo "error: $binary is a macOS binary; need OpenWrt musl binaries" >&2
		exit 1
		;;
	esac
done

SSH_WRAP="$(mktemp)"
if [ -n "$PROXY" ]; then
	cat > "$SSH_WRAP" <<EOF
#!/bin/sh
exec ssh -o BatchMode=yes -o ConnectTimeout=20 \\
	-o "ProxyCommand=connect -H $PROXY %h %p" "\$@"
EOF
	transport="HTTP CONNECT proxy"
else
	cat > "$SSH_WRAP" <<'EOF'
#!/bin/sh
exec ssh -o BatchMode=yes -o ConnectTimeout=20 "$@"
EOF
	transport="direct SSH"
fi
chmod 0700 "$SSH_WRAP"

ssh_ow() {
	"$SSH_WRAP" "$HOST" "$@"
}

rsync_ow() {
	# Dropbear has no SFTP; rsync still works over ssh exec.
	# Do not preserve staging root ownership or mode onto `/`, and do not pass
	# --delete against the target filesystem.
	rsync -rlt --omit-dir-times -e "$SSH_WRAP" "$@"
}

# Stock OpenWrt has no rsync. Busybox tar then unpacks regular files only, so
# existing directories keep their modes, and -o leaves the files owned by root.
tar_ow() {
	(cd "$STAGE" && find . -type f | COPYFILE_DISABLE=1 tar -cf - -T -) |
		ssh_ow 'tar -xof - -C /'
}

STAGE="$(mktemp -d)"
cleanup() { rm -rf "$STAGE" "$SSH_WRAP"; }
trap cleanup EXIT

# Compile before any remote operation so stale or missing language packs cannot
# leave the device with newer views and older translations.
PO2LMO="${PO2LMO:-po2lmo}"
if ! command -v "$PO2LMO" >/dev/null 2>&1; then
	echo "error: install po2lmo or set PO2LMO to the LuCI catalog compiler" >&2
	exit 1
fi
mkdir -p "$STAGE/usr/lib/lua/luci/i18n"
"$PO2LMO" "$ROOT/luci-app-spike/po/zh_Hans/spike.po" "$STAGE/usr/lib/lua/luci/i18n/spike.zh-cn.lmo"
test -s "$STAGE/usr/lib/lua/luci/i18n/spike.zh-cn.lmo"
chmod 0644 "$STAGE/usr/lib/lua/luci/i18n/spike.zh-cn.lmo"
mkdir -p "$STAGE/usr/share/spike"
python3 "$ROOT/luci-app-spike/release.py" version > "$STAGE/usr/share/spike/luci-version"
chmod 0644 "$STAGE/usr/share/spike/luci-version"

mkdir -p \
	"$STAGE/usr/bin" \
	"$STAGE/usr/libexec" \
	"$STAGE/etc/init.d" \
	"$STAGE/etc/spike/profiles" \
	"$STAGE/etc/spike/scripts" \
	"$STAGE/lib/upgrade/keep.d" \
	"$STAGE/www/luci-static/resources/view/spike" \
	"$STAGE/www/luci-static/resources/tools" \
	"$STAGE/usr/share/luci/menu.d" \
	"$STAGE/usr/share/rpcd/acl.d" \
	"$STAGE/usr/share/rpcd/ucode" \
	"$STAGE/usr/share/ucitrack"

cp "$BIN" "$STAGE/usr/bin/spike.next"
cp "$ROOT/spike/files/spike-ctl" "$STAGE/usr/libexec/"
cp "$ROOT/spike/files/spike-api" "$STAGE/usr/libexec/"
cp "$ROOT/spike/files/spike-apply-launch" "$STAGE/usr/libexec/spike-apply.next"
cp "$APPLY_BIN" "$STAGE/usr/libexec/spike-apply.pkg"
cp "$ROOT/spike/files/spike-gateway-guard" "$STAGE/usr/libexec/"
cp "$ROOT/spike/files/spike-runtime-context" "$STAGE/usr/libexec/"
cp "$ROOT/spike/files/spike-state-migrate" "$STAGE/usr/libexec/"
cp "$ROOT/spike/files/spike.init" "$STAGE/etc/init.d/spike"
cp "$ROOT/spike/files/scripts/firewall.include" "$STAGE/etc/spike/scripts/"
cp "$ROOT/spike/files/scripts/update-subscription.sh" "$STAGE/etc/spike/scripts/"
cp "$ROOT/spike/files/profiles/example.conf" "$STAGE/etc/spike/profiles/"
cp "$ROOT/spike/files/spike.config" "$STAGE/etc/spike/spike.config.default"
cp "$ROOT/spike/files/spike.upgrade" "$STAGE/lib/upgrade/keep.d/spike"
cp "$ROOT/luci-app-spike/htdocs/luci-static/resources/tools/"*.js "$STAGE/www/luci-static/resources/tools/"
cp "$ROOT/luci-app-spike/htdocs/luci-static/resources/spike.css" "$STAGE/www/luci-static/resources/"
cp "$ROOT/luci-app-spike/htdocs/luci-static/resources/design-tokens.css" "$STAGE/www/luci-static/resources/"
cp "$ROOT/luci-app-spike/htdocs/luci-static/resources/view/spike/"*.js "$STAGE/www/luci-static/resources/view/spike/"
cp "$ROOT/luci-app-spike/root/usr/share/luci/menu.d/luci-app-spike.json" "$STAGE/usr/share/luci/menu.d/"
cp "$ROOT/luci-app-spike/root/usr/share/rpcd/acl.d/luci-app-spike.json" "$STAGE/usr/share/rpcd/acl.d/"
cp "$ROOT/luci-app-spike/root/usr/share/rpcd/ucode/luci.spike" "$STAGE/usr/share/rpcd/ucode/"
cp "$ROOT/luci-app-spike/root/usr/share/ucitrack/luci-app-spike.json" "$STAGE/usr/share/ucitrack/"
chmod 0755 "$STAGE/usr/bin/spike.next" "$STAGE/usr/libexec/"* "$STAGE/etc/init.d/spike" "$STAGE/etc/spike/scripts/"*

ssh_ow 'command -v flock >/dev/null 2>&1 || { echo "error: install the OpenWrt flock package before uploading Spike" >&2; exit 1; }'
ssh_ow 'command -v jshn >/dev/null 2>&1 && test -r /usr/share/libubox/jshn.sh || { echo "error: install the OpenWrt jshn package before uploading Spike" >&2; exit 1; }'

if command -v rsync >/dev/null 2>&1 && ssh_ow 'command -v rsync >/dev/null 2>&1'; then
	echo "uploading to $HOST via rsync and $transport (no remote compile)"
	rsync_ow "$STAGE/" "$HOST:/"
else
	echo "uploading to $HOST via tar and $transport (no remote compile)"
	tar_ow
fi

ssh_ow 'set -e
chown root:root /usr/bin/spike.next /usr/libexec/spike-ctl /usr/libexec/spike-api /usr/libexec/spike-apply.next /usr/libexec/spike-apply.pkg /usr/libexec/spike-gateway-guard /usr/libexec/spike-runtime-context /usr/libexec/spike-state-migrate /etc/init.d/spike
chmod 0755 /usr/bin/spike.next /usr/libexec/spike-ctl /usr/libexec/spike-api /usr/libexec/spike-apply.next /usr/libexec/spike-apply.pkg /usr/libexec/spike-gateway-guard /usr/libexec/spike-runtime-context /usr/libexec/spike-state-migrate /etc/init.d/spike
mkdir -p /etc/spike/profiles /etc/spike/cache /etc/spike/control /var/lib/spike /var/log/spike /run/spike/apply
chmod 0700 /etc/spike/cache /etc/spike/control /var/lib/spike /run/spike /run/spike/apply
if /usr/libexec/spike-apply.pkg activate-coordinator /usr/libexec/spike-apply.active; then
	mv -f /usr/libexec/spike-apply.next /usr/libexec/spike-apply
else
	code=$?
	echo "error: Spike coordinator activation refused (exit $code)" >&2
	exit "$code"
fi
if ! /usr/libexec/spike-state-migrate; then
	echo "error: Spike state migration failed; the core binary was not replaced, rerun the upload" >&2
	exit 1
fi
mv -f /usr/bin/spike.next /usr/bin/spike
if [ ! -f /etc/config/spike ]; then
	cp /etc/spike/spike.config.default /etc/config/spike
fi
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache
/etc/init.d/rpcd restart
/etc/init.d/uhttpd restart
/usr/bin/spike --version
i=0
while [ "$i" -lt 20 ]; do
	if ubus list luci.spike >/dev/null 2>&1; then
		break
	fi
	i=$((i + 1))
	sleep 1
done
ubus call luci.spike version
'

echo "done"
