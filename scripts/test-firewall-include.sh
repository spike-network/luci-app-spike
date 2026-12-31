#!/bin/sh

set -eu

ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM

mkdir -p "$TMP/bin" "$TMP/runtime"
export SPIKE_TEST_ROOT="$ROOT"
export SPIKE_RUNTIME_CONTEXT="$ROOT/scripts/fixtures/runtime-context"
export SPIKE_RUNTIME_DIR="$TMP/runtime"
export SPIKE_JSHN="$ROOT/scripts/fixtures/gateway-jshn.sh"
export SPIKE_API="$TMP/bin/api"
export FAKE_INTERFACES='["br-test"]'
cat > "$SPIKE_API" <<'EOF'
#!/bin/sh
[ "$*" = "GET /spike/status" ] || exit 1
[ "$SPIKE_RUNTIME_NAMESPACE" = process-one ] && [ -n "$SPIKE_RUNTIME_GENERATION" ] || exit 1
printf '{"ok":true,"gateway":{"forwarding_enabled":true,"ipv6_forwarding_enabled":true,"capture_ipv6_enabled":true,"interfaces":%s,"client_cidrs":["192.0.2.0/24","2001:db8:1::/64"]}}\n' "$FAKE_INTERFACES"
EOF
chmod 0755 "$SPIKE_API"
runtime_client() {
	printf '{"format":"spike-local-control-client","schema_version":1,"socket":"%s/control.sock","startup_generation":"%s","event_namespace":"process-one"}\n' \
		"$TMP/runtime" "$1" > "$TMP/runtime/control.sock.client.json"
	chmod 0600 "$TMP/runtime/control.sock.client.json"
}
runtime_client fixture-one
export PATH="$TMP/bin:$ROOT/scripts/fixtures:$PATH"
printf '%s\n' '{"version":1,"generation":"fixture-one","enabled":"1","gateway_enabled":"1","capture":"tproxy","tun_name":"spike0","gateway_interface":"br-test"}' > "$TMP/runtime/service-context.json"
: > "$TMP/runtime/service-context.lock"
cat >"$TMP/bin/uci" <<'EOF'
#!/bin/sh
[ -z "${FAKE_UCI_LOG:-}" ] || printf '%s\n' "$*" >>"$FAKE_UCI_LOG"
case "$*" in
"-q get spike.main.enabled") echo 1 ;;
"-q get spike.main.capture") echo "${FAKE_CAPTURE:-tproxy}" ;;
"-q get spike.main.gateway_enabled") echo 1 ;;
"-q get spike.main.tun_name") echo spike0 ;;
"-q get spike.main.gateway_interface") echo br-test ;;
"-q get firewall.spike_tun") [ "${FAKE_FW_ZONE:-0}" = 1 ] && echo zone || exit 1 ;;
"-q get firewall.spike_lan_to_tun"|"-q get firewall.spike_tun_to_lan") exit 1 ;;
"-q changes firewall")
	if [ "${FAKE_DIRTY_FW:-0}" = 1 ]; then
		echo "firewall.lan.input='REJECT'"
	fi
	exit 0
	;;
"set "*|"add_list "*|"-q delete "*)
	[ "${FAKE_UCI_FAIL:-}" != set ] || exit 1
	exit 0
	;;
"commit firewall")
	[ "${FAKE_UCI_FAIL:-}" != commit ] || exit 1
	exit 0
	;;
"-q revert firewall") exit 0 ;;
*) exit 1 ;;
esac
EOF
cat >"$TMP/bin/nft" <<'EOF'
#!/bin/sh
if [ "${1:-}" = -f ] && [ "${2:-}" = - ]; then
	while IFS= read -r line; do
		printf '%s\n' "$line" >>"$FAKE_NFT_LOG"
	done
else
	printf '%s\n' "$*" >>"$FAKE_NFT_LOG"
fi
EOF
chmod 0755 "$TMP/bin/uci" "$TMP/bin/nft"

FAKE_NFT_LOG="$TMP/nft.log"
FAKE_UCI_LOG="$TMP/uci.log"
export FAKE_NFT_LOG FAKE_UCI_LOG
PATH="$TMP/bin:$PATH" "$ROOT/spike/files/scripts/firewall.include"

grep -F 'add table inet spike_fw' "$FAKE_NFT_LOG" >/dev/null
grep -F 'flush table inet spike_fw' "$FAKE_NFT_LOG" >/dev/null
grep -F 'iifname "br-test" fib daddr type local ip saddr 192.0.2.0/24 udp dport 53 redirect to :5353' "$FAKE_NFT_LOG" >/dev/null
grep -F 'iifname "br-test" fib daddr type local ip6 saddr 2001:db8:1::/64 tcp dport 53 redirect to :5353' "$FAKE_NFT_LOG" >/dev/null

: >"$FAKE_NFT_LOG"
FAKE_CAPTURE=none
export FAKE_CAPTURE
# Saving a different desired mode cannot change the active runtime rules.
PATH="$TMP/bin:$PATH" "$ROOT/spike/files/scripts/firewall.include"
grep -F 'add table inet spike_fw' "$FAKE_NFT_LOG" >/dev/null
: >"$FAKE_NFT_LOG"
printf '%s\n' '{"version":1,"generation":"fixture-two","enabled":"1","gateway_enabled":"1","capture":"none","tun_name":"spike0","gateway_interface":"br-test"}' > "$TMP/runtime/service-context.json"
PATH="$TMP/bin:$PATH" "$ROOT/spike/files/scripts/firewall.include"
grep -F 'delete table inet spike_fw' "$FAKE_NFT_LOG" >/dev/null
if grep -F 'add table inet spike_fw' "$FAKE_NFT_LOG" >/dev/null; then
	echo 'disabled capture unexpectedly installed DNS redirect rules' >&2
	exit 1
fi

# Dirty UCI firewall must not block deleting inet spike_fw on clear, while still returning non-zero.
: >"$FAKE_NFT_LOG"
if FAKE_FW_ZONE=1 FAKE_DIRTY_FW=1 PATH="$TMP/bin:$PATH" "$ROOT/spike/files/scripts/firewall.include" clear 2>"$TMP/clear.err"; then
	echo 'clear unexpectedly succeeded with pending firewall UCI changes' >&2
	exit 1
fi
grep -F 'delete table inet spike_fw' "$FAKE_NFT_LOG" >/dev/null
grep -F 'firewall has pending changes' "$TMP/clear.err" >/dev/null

# Dirty UCI firewall on disabled apply also deletes inet spike_fw first and returns non-zero.
: >"$FAKE_NFT_LOG"
if FAKE_FW_ZONE=1 FAKE_DIRTY_FW=1 PATH="$TMP/bin:$PATH" "$ROOT/spike/files/scripts/firewall.include" apply 2>"$TMP/apply-clear.err"; then
	echo 'disabled apply unexpectedly succeeded with pending firewall UCI changes' >&2
	exit 1
fi
grep -F 'delete table inet spike_fw' "$FAKE_NFT_LOG" >/dev/null

# Failed UCI commit reverts partial firewall UCI mutations on both clear and ensure_fw4_zone.
: >"$FAKE_NFT_LOG"
: >"$FAKE_UCI_LOG"
if FAKE_FW_ZONE=1 FAKE_UCI_FAIL=commit PATH="$TMP/bin:$PATH" "$ROOT/spike/files/scripts/firewall.include" clear 2>/dev/null; then
	echo 'clear unexpectedly succeeded when uci commit failed' >&2
	exit 1
fi
grep -F 'delete table inet spike_fw' "$FAKE_NFT_LOG" >/dev/null
grep -Fx -- '-q revert firewall' "$FAKE_UCI_LOG" >/dev/null

: >"$FAKE_NFT_LOG"
: >"$FAKE_UCI_LOG"
printf '%s\n' '{"version":1,"generation":"fixture-three","enabled":"1","gateway_enabled":"1","capture":"tun","tun_name":"spike0","gateway_interface":"br-test"}' > "$TMP/runtime/service-context.json"
runtime_client fixture-three
if FAKE_UCI_FAIL=commit PATH="$TMP/bin:$PATH" "$ROOT/spike/files/scripts/firewall.include" apply 2>/dev/null; then
	echo 'tun apply unexpectedly succeeded when uci commit failed' >&2
	exit 1
fi
grep -Fx -- '-q revert firewall' "$FAKE_UCI_LOG" >/dev/null

# Invalid or wildcard interface names are rejected before invoking nft; valid dotted names are quoted.
runtime_client fixture-bad
for bad_if in 'br*' 'br-quote"\\' 'toolonginterfacename'; do
	: >"$FAKE_NFT_LOG"
	python3 - "$TMP/runtime/service-context.json" "$bad_if" <<'PY'
import json, pathlib, sys
pathlib.Path(sys.argv[1]).write_text(json.dumps({
    "version": 1, "generation": "fixture-bad", "enabled": "1",
    "gateway_enabled": "1", "capture": "tproxy", "tun_name": "spike0",
    "gateway_interface": sys.argv[2],
}))
PY
	if PATH="$TMP/bin:$PATH" "$ROOT/spike/files/scripts/firewall.include" apply 2>/dev/null; then
		echo "invalid interface name was accepted: $bad_if" >&2
		exit 1
	fi
	[ ! -s "$FAKE_NFT_LOG" ]
done

: >"$FAKE_NFT_LOG"
printf '%s\n' '{"version":1,"generation":"fixture-multi","enabled":"1","gateway_enabled":"1","capture":"tproxy","tun_name":"spike0","gateway_interface":"br-test eth0.100"}' > "$TMP/runtime/service-context.json"
runtime_client fixture-multi
export FAKE_INTERFACES='["eth0.100","br-test"]'
PATH="$TMP/bin:$PATH" "$ROOT/spike/files/scripts/firewall.include" apply
grep -F 'iifname { "br-test", "eth0.100" } fib daddr type local ip saddr 192.0.2.0/24 udp dport 53 redirect to :5353' "$FAKE_NFT_LOG" >/dev/null
grep -F 'iifname { "br-test", "eth0.100" } fib daddr type local ip6 saddr 2001:db8:1::/64 tcp dport 53 redirect to :5353' "$FAKE_NFT_LOG" >/dev/null

echo 'firewall include tests passed'
