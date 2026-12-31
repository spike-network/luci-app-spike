#!/bin/sh
# Explicit integration gate: run as root on an authorized OpenWrt test host.
# All daemons and configuration live in an owned chroot; no production reloads.
set -eu
ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
[ "$(id -u)" = 0 ] || { echo 'requires root on an authorized OpenWrt test host' >&2; exit 1; }
for command in ubusd rpcd uhttpd ucode ubus curl ldd chroot; do
	command -v "$command" >/dev/null || { echo "missing $command" >&2; exit 1; }
done
PORT="${RPC_TEST_PORT:-38187}"
case "$PORT" in ''|*[!0-9]*) exit 1 ;; esac
[ "$PORT" -gt 1024 ] && [ "$PORT" -lt 65536 ] || exit 1
TMP_ROOT="${RPC_TEST_TMPDIR:-/tmp}"
case "$TMP_ROOT" in /*) ;; *) echo 'RPC_TEST_TMPDIR must be an absolute path' >&2; exit 1 ;; esac
[ -d "$TMP_ROOT" ] && [ -w "$TMP_ROOT" ] \
	|| { echo 'RPC_TEST_TMPDIR must be an existing writable directory' >&2; exit 1; }
TMP="$(mktemp -d "$TMP_ROOT/spike-rpcd-acl.XXXXXX")"
UBUSD_PID= RPCD_PID= HTTP_PID=
cleanup() {
	for pid in "$HTTP_PID" "$RPCD_PID" "$UBUSD_PID"; do
		[ -z "$pid" ] || kill "$pid" 2>/dev/null || true
	done
	for pid in "$HTTP_PID" "$RPCD_PID" "$UBUSD_PID"; do
		[ -z "$pid" ] || wait "$pid" 2>/dev/null || true
	done
	rm -rf "$TMP"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
JAIL="$TMP/root"
mkdir -p "$JAIL/etc/config" "$JAIL/usr/share/rpcd/acl.d" "$JAIL/usr/share/rpcd/ucode" \
	"$JAIL/dev" "$JAIL/tmp" "$JAIL/run/spike/apply/operations/123-456" "$JAIL/www" \
	"$JAIL/etc/spike/profiles" "$JAIL/usr/libexec" "$JAIL/bin" "$JAIL/var/run"
copy_file() {
	mkdir -p "$JAIL$(dirname "$1")"
	cp -L "$1" "$JAIL$1"
}
copy_runtime() {
	copy_file "$1"
	ldd "$1" > "$TMP/ldd" 2>&1 || true
	awk '$1 ~ /^\// { print $1 } $2 == "=>" && $3 ~ /^\// { print $3 }' "$TMP/ldd" > "$TMP/dependencies"
	while IFS= read -r dependency; do copy_file "$dependency"; done < "$TMP/dependencies"
}
for file in /sbin/ubusd /sbin/rpcd /usr/sbin/uhttpd /bin/busybox /usr/bin/ucode \
	/usr/lib/uhttpd_ubus.so /usr/lib/rpcd/ucode.so /usr/lib/ucode/fs.so /usr/lib/ucode/uci.so; do
	copy_runtime "$file"
done
for applet in sh mkdir; do ln -s busybox "$JAIL/bin/$applet"; done
mknod "$JAIL/dev/null" c 1 3
mknod "$JAIL/dev/urandom" c 1 9
mknod "$JAIL/dev/kmsg" c 1 11
chmod 666 "$JAIL/dev/null" "$JAIL/dev/urandom"
chmod 600 "$JAIL/dev/kmsg"
ACL="${RPC_TEST_ACL:-$ROOT/luci-app-spike/root/usr/share/rpcd/acl.d/luci-app-spike.json}"
cp "$ACL" "$JAIL/usr/share/rpcd/acl.d/luci-app-spike.json"
cp "$ROOT/luci-app-spike/root/usr/share/rpcd/ucode/luci.spike" "$JAIL/usr/share/rpcd/ucode/luci.spike"
cat > "$JAIL/usr/share/rpcd/acl.d/fixture.json" <<'EOF'
{
  "unauthenticated": {
    "description": "Allow fixture login",
    "read": { "ubus": { "session": ["login"] } }
  },
  "fixture-transport": {
    "description": "Allow fixture transport calls",
    "read": { "ubus": { "session": ["access"] } }
  },
  "fixture-admin-transport": {
    "description": "Allow administrator fixture transport calls",
    "read": { "ubus": { "uci": ["get"] } }
  }
}
EOF
HASH="$(uhttpd -m mock-pass)"
for user in reader writer; do
	cat >> "$JAIL/etc/config/rpcd" <<EOF
config login
	option username 'acl-$user'
	option password '$HASH'
	list read 'fixture-transport'
	list $([ "$user" = reader ] && echo read || echo write) 'luci-app-spike'
EOF
	if [ "$user" = writer ]; then
		printf "\tlist read 'fixture-admin-transport'\n" >> "$JAIL/etc/config/rpcd"
	fi
done
cat > "$JAIL/etc/config/spike" <<'EOF'
config spike 'main'
	option enabled '1'
	option profile 'mock.conf'
	option capture 'none'
	option proxy_auth 'mock-user:mock-pass'
	list general_override 'http-api = mock-secret@127.0.0.1:6170'
EOF
cat > "$JAIL/etc/passwd" <<'EOF'
root:x:0:0:root:/root:/bin/sh
EOF
cat > "$JAIL/etc/group" <<'EOF'
root:x:0:
EOF
printf '%s\n' '[General]' 'http-api = mock-secret@127.0.0.1:6170' > "$JAIL/etc/spike/profiles/mock.conf"
# The namespace-aware RPC handlers require a valid generation and client file.
mkdir -p "$JAIL/proc/self"
cat > "$JAIL/run/spike/service-context.json" <<'EOF'
{"version":1,"generation":"mock-generation","enabled":1,"gateway_enabled":0,"capture":"none","tun_name":"mock-tun","gateway_interface":"mock-lan"}
EOF
cat > "$JAIL/run/spike/control.sock.client.json" <<'EOF'
{"format":"spike-local-control-client","schema_version":1,"startup_generation":"mock-generation","socket":"/run/spike/control.sock","event_namespace":"mock-runtime","bearer":"mock"}
EOF
chmod 600 "$JAIL/run/spike/control.sock.client.json"
cat > "$JAIL/usr/libexec/spike-api" <<'EOF'
#!/bin/sh
printf '%s %s\n' "$1" "$2" >> /tmp/api-calls
printf '{"ok":true,"method":"%s","path":"%s"}\n' "$1" "$2"
if [ "$SPIKE_API_INCLUDE_STATUS" = 1 ]; then printf '200'; fi
EOF
cat > "$JAIL/usr/libexec/spike-apply" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >> /tmp/apply-calls
if [ "$1" = update-status ]; then
	printf '{"ok":true,"core":{"prepared":"1.2.3"},"luci":{"prepared":"1.2.3"},"apply":{"prepared":"1.2.3"}}\n'
	exit 0
fi
printf '{"ok":true,"operation_id":"123-456"}\n'
EOF
cp "$JAIL/usr/libexec/spike-apply" "$JAIL/usr/libexec/spike-ctl"
mkdir -p "$JAIL/usr/bin"
cp "$JAIL/usr/libexec/spike-apply" "$JAIL/usr/bin/spike"
chmod 755 "$JAIL/usr/libexec/"* "$JAIL/usr/bin/spike"
printf '%s\n' "$TMP" > "$JAIL/www/fixture-owner"
chroot "$JAIL" /sbin/ubusd -s /ubus.sock > "$TMP/ubusd.log" 2>&1 &
UBUSD_PID=$!
attempt=0
until [ -S "$JAIL/ubus.sock" ] \
	&& ubus -s "$JAIL/ubus.sock" list >/dev/null 2>&1; do
	kill -0 "$UBUSD_PID" 2>/dev/null && [ "$attempt" -lt 10 ] || { cat "$TMP/ubusd.log" >&2; exit 1; }
	attempt=$((attempt + 1)); sleep 1
done
chroot "$JAIL" /sbin/rpcd -s /ubus.sock > "$TMP/rpcd.log" 2>&1 &
RPCD_PID=$!
attempt=0
until ubus -s "$JAIL/ubus.sock" list luci.spike 2>/dev/null | grep -qx luci.spike; do
	[ "$attempt" -lt 10 ] && kill -0 "$RPCD_PID" 2>/dev/null || { cat "$TMP/rpcd.log" >&2; exit 1; }
	attempt=$((attempt + 1)); sleep 1
done
attempt=0
until ubus -s "$JAIL/ubus.sock" call session access \
	'{"ubus_rpc_session":"00000000000000000000000000000000","scope":"ubus","object":"session","function":"login"}' \
	2>/dev/null | grep -q '"access": true'; do
	[ "$attempt" -lt 10 ] && kill -0 "$RPCD_PID" 2>/dev/null || { cat "$TMP/rpcd.log" >&2; exit 1; }
	attempt=$((attempt + 1)); sleep 1
done
chroot "$JAIL" /usr/sbin/uhttpd -f -h /www -p "127.0.0.1:$PORT" -U /ubus.sock -u /ubus > "$TMP/http.log" 2>&1 &
HTTP_PID=$!
attempt=0
until [ "$(curl -fsS --max-time 1 "http://127.0.0.1:$PORT/fixture-owner" 2>/dev/null)" = "$TMP" ]; do
	[ "$attempt" -lt 10 ] && kill -0 "$HTTP_PID" 2>/dev/null || { cat "$TMP/http.log" >&2; exit 1; }
	attempt=$((attempt + 1)); sleep 1
done
kill -0 "$HTTP_PID"
ucode "$ROOT/scripts/test-rpcd-acl.uc" "$PORT" "$JAIL" "$ROOT/luci-app-spike/root/usr/share/rpcd/acl.d/luci-app-spike.json"
echo 'Real rpcd/uhttpd read-only and administrator authorization passed'
