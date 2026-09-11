#!/bin/sh

set -eu

ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM

mkdir -p "$TMP/bin" "$TMP/runtime"
export SPIKE_TEST_ROOT="$ROOT"
export SPIKE_RUNTIME_CONTEXT="$ROOT/scripts/fixtures/runtime-context"
export SPIKE_RUNTIME_DIR="$TMP/runtime"
export PATH="$TMP/bin:$ROOT/scripts/fixtures:$PATH"
printf '%s\n' '{"version":1,"generation":"fixture-one","enabled":"1","gateway_enabled":"1","capture":"tproxy","tun_name":"spike0","gateway_interface":"br-test"}' > "$TMP/runtime/service-context.json"
: > "$TMP/runtime/service-context.lock"
cat >"$TMP/bin/uci" <<'EOF'
#!/bin/sh
case "$*" in
"-q get spike.main.enabled") echo 1 ;;
"-q get spike.main.capture") echo "${FAKE_CAPTURE:-tproxy}" ;;
"-q get spike.main.gateway_enabled") echo 1 ;;
"-q get spike.main.tun_name") echo spike0 ;;
"-q get spike.main.gateway_interface") echo br-test ;;
"-q changes firewall") exit 0 ;;
*) exit 1 ;;
esac
EOF
cat >"$TMP/bin/nft" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$FAKE_NFT_LOG"
EOF
chmod 0755 "$TMP/bin/uci" "$TMP/bin/nft"

FAKE_NFT_LOG="$TMP/nft.log"
export FAKE_NFT_LOG
PATH="$TMP/bin:$PATH" "$ROOT/spike/files/scripts/firewall.include"

grep -F 'add table inet spike_fw' "$FAKE_NFT_LOG" >/dev/null
grep -F 'iifname br-test fib daddr type local udp dport 53 redirect to :5353' "$FAKE_NFT_LOG" >/dev/null
grep -F 'iifname br-test fib daddr type local tcp dport 53 redirect to :5353' "$FAKE_NFT_LOG" >/dev/null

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

echo 'firewall include tests passed'
