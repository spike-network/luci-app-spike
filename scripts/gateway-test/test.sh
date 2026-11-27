#!/bin/sh
set -eu

HERE="$(cd "$(dirname "$0")" && pwd)"
SPIKE_GATEWAY_TEST_LIB=1
export SPIKE_GATEWAY_TEST_LIB
# shellcheck source=probe.sh
. "$HERE/probe.sh"

assert_eq() {
	if [ "$1" != "$2" ]; then
		printf 'FAIL expected <%s>, got <%s>\n' "$2" "$1" >&2
		exit 1
	fi
}

assert_contains() {
	case "$1" in
	*"$2"*) ;;
	*)
		printf 'FAIL expected <%s> to contain <%s>\n' "$1" "$2" >&2
		exit 1
		;;
	esac
}

numbered="$(parse_nslookup_addrs <<'EOF'
Server: 203.0.113.2
Address: 203.0.113.2#53

Name: www.example.test
Address 1: 2001:db8::1946
Address 2: 2001:db8::1947
EOF
)"
assert_eq "$numbered" "$(printf '%s\n%s' \
	'2001:db8::1946' \
	'2001:db8::1947')"

plain="$(parse_nslookup_addrs <<'EOF'
Name: www.example.test
Address: 198.18.2.90
EOF
)"
assert_eq "$plain" "198.18.2.90"

tmp="$(mktemp -d)"
token="fixture-$$"
state="/tmp/spike-gw-state.$token"
trap 'rm -rf "$tmp" "$state"' EXIT INT TERM

SPIKE_GATEWAY_RESOLV_CONF="$tmp/resolv.conf"
export SPIKE_GATEWAY_RESOLV_CONF
set_resolv="$(cmd_set_resolv 203.0.113.53)"
assert_contains "$set_resolv" '"result":"ok"'
assert_eq "$(cat "$SPIKE_GATEWAY_RESOLV_CONF")" "nameserver 203.0.113.53"

SPIKE_GATEWAY_RESOLV_CONF="$tmp/missing/resolv.conf"
export SPIKE_GATEWAY_RESOLV_CONF
if cmd_set_resolv 203.0.113.53 >/dev/null 2>&1; then
	echo "FAIL resolver write failure reported success" >&2
	exit 1
fi

mkdir -p "$tmp/bin" "$state"
cat > "$tmp/bin/ip" <<'EOF'
#!/bin/sh
if [ "$*" = "-4 route show default" ]; then
	cat "$SPIKE_GATEWAY_TEST_ROUTES"
	exit 0
fi
exit 1
EOF
chmod 0755 "$tmp/bin/ip"
printf 'default via 203.0.113.1 dev eth0\n' > "$tmp/routes"
cp "$tmp/routes" "$state/default.routes"
printf 'nameserver 203.0.113.53\n' > "$state/resolv.conf"
cp "$state/resolv.conf" "$tmp/resolv.conf"
SPIKE_GATEWAY_RESOLV_CONF="$tmp/resolv.conf"
SPIKE_GATEWAY_TEST_ROUTES="$tmp/routes"
PATH="$tmp/bin:$PATH"
export SPIKE_GATEWAY_RESOLV_CONF SPIKE_GATEWAY_TEST_ROUTES PATH
verify="$(cmd_verify_state "$token")"
assert_contains "$verify" '"route_match":true'
assert_contains "$verify" '"resolver_match":true'

printf 'nameserver 203.0.113.54\n' > "$tmp/resolv.conf"
if cmd_verify_state "$token" >/dev/null; then
	echo "FAIL resolver mismatch reported success" >&2
	exit 1
fi

printf 'default via 203.0.113.1 dev eth0 metric 10\ndefault via 203.0.113.254 dev eth1 metric 20\n' > "$tmp/routes"
cp "$tmp/routes" "$state/default.routes"
printf 'nameserver 203.0.113.53\n' > "$tmp/resolv.conf"
verify_multi="$(cmd_verify_state "$token")"
assert_eq "$(printf '%s\n' "$verify_multi" | wc -l | awk '{print $1}')" "1"
python3 -c '
import json, sys
data = json.loads(sys.argv[1])
assert data["route_match"] is True
assert data["resolver_match"] is True
assert "203.0.113.1" in data["current_routes"]
assert "203.0.113.254" in data["current_routes"]
' "$verify_multi"

echo "gateway probe fixtures passed"
