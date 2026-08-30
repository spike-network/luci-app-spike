#!/bin/sh

set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM

mkdir -p "$TMP/bin" "$TMP/runtime" "$TMP/log"
cat >"$TMP/bin/uci" <<'EOF'
#!/bin/sh
case "$*" in
*spike.main.enabled) echo 1 ;;
*spike.main.gateway_enabled) echo 1 ;;
*spike.main.capture) echo tun ;;
*) exit 1 ;;
esac
EOF
cat >"$TMP/bin/jsonfilter" <<'EOF'
#!/bin/sh
case "$*" in
*'@.status'*) echo ready ;;
*'@.ok'*) echo true ;;
*) exit 1 ;;
esac
EOF
cat >"$TMP/bin/logger" <<'EOF'
#!/bin/sh
exit 0
EOF
cat >"$TMP/bin/pidof" <<'EOF'
#!/bin/sh
exit "${FAKE_PIDOF_STATUS:-0}"
EOF
cat >"$TMP/spike-api" <<'EOF'
#!/bin/sh
[ "${FAKE_API_STATUS:-0}" -eq 0 ] || exit "$FAKE_API_STATUS"
printf '{"ok":true,"status":"ready"}\n'
EOF
cat >"$TMP/firewall" <<'EOF'
#!/bin/sh
printf '%s\n' "$1" >>"$FAKE_FIREWALL_LOG"
EOF
cat >"$TMP/spike" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$FAKE_SPIKE_LOG"
EOF
chmod +x "$TMP/bin/uci" "$TMP/bin/jsonfilter" "$TMP/bin/logger" \
	"$TMP/bin/pidof" "$TMP/spike-api" "$TMP/firewall" "$TMP/spike"
touch "$TMP/effective.conf"

PATH="$TMP/bin:$PATH" \
SPIKE_API="$TMP/spike-api" \
SPIKE_FIREWALL="$TMP/firewall" \
SPIKE_PROG="$TMP/spike" \
SPIKE_EFFECTIVE_PROFILE="$TMP/effective.conf" \
SPIKE_CACHE_DIR="$TMP/cache" \
SPIKE_STATE_DIR="$TMP/state" \
SPIKE_RUNTIME_DIR="$TMP/runtime" \
SPIKE_GATEWAY_GUARD_READY="$TMP/runtime/guard.ready" \
SPIKE_LOG_FILE="$TMP/log/spike.log" \
SPIKE_GATEWAY_GUARD_ONCE=1 \
FAKE_FIREWALL_LOG="$TMP/firewall.log" \
FAKE_SPIKE_LOG="$TMP/spike.log" \
"$ROOT/spike/files/spike-gateway-guard"

[ "$(cat "$TMP/firewall.log")" = apply ]
[ "$(cat "$TMP/runtime/guard.ready")" = ready ]

: >"$TMP/firewall.log"
rm -f "$TMP/runtime/guard.ready"
PATH="$TMP/bin:$PATH" \
SPIKE_API="$TMP/spike-api" \
SPIKE_FIREWALL="$TMP/firewall" \
SPIKE_PROG="$TMP/spike" \
SPIKE_EFFECTIVE_PROFILE="$TMP/effective.conf" \
SPIKE_CACHE_DIR="$TMP/cache" \
SPIKE_STATE_DIR="$TMP/state" \
SPIKE_RUNTIME_DIR="$TMP/runtime" \
SPIKE_GATEWAY_GUARD_READY="$TMP/runtime/guard.ready" \
SPIKE_LOG_FILE="$TMP/log/spike.log" \
SPIKE_GATEWAY_GUARD_ONCE=1 \
FAKE_API_STATUS=1 \
FAKE_PIDOF_STATUS=1 \
FAKE_FIREWALL_LOG="$TMP/firewall.log" \
FAKE_SPIKE_LOG="$TMP/spike.log" \
"$ROOT/spike/files/spike-gateway-guard"

[ "$(cat "$TMP/firewall.log")" = clear ]
grep -F -- '--cache-dir' "$TMP/spike.log" >/dev/null
grep -F -- 'capture-recover' "$TMP/spike.log" >/dev/null
test ! -e "$TMP/runtime/guard.ready"

: >"$TMP/firewall.log"
: >"$TMP/spike.log"
touch "$TMP/runtime/service-stopping"
PATH="$TMP/bin:$PATH" \
SPIKE_API="$TMP/spike-api" \
SPIKE_FIREWALL="$TMP/firewall" \
SPIKE_PROG="$TMP/spike" \
SPIKE_EFFECTIVE_PROFILE="$TMP/effective.conf" \
SPIKE_CACHE_DIR="$TMP/cache" \
SPIKE_STATE_DIR="$TMP/state" \
SPIKE_RUNTIME_DIR="$TMP/runtime" \
SPIKE_STOPPING_FILE="$TMP/runtime/service-stopping" \
SPIKE_GATEWAY_GUARD_READY="$TMP/runtime/guard.ready" \
SPIKE_LOG_FILE="$TMP/log/spike.log" \
SPIKE_GATEWAY_GUARD_ONCE=1 \
FAKE_API_STATUS=1 \
FAKE_PIDOF_STATUS=1 \
FAKE_FIREWALL_LOG="$TMP/firewall.log" \
FAKE_SPIKE_LOG="$TMP/spike.log" \
"$ROOT/spike/files/spike-gateway-guard"

[ "$(cat "$TMP/firewall.log")" = clear ]
test ! -s "$TMP/spike.log"

printf 'gateway guard tests passed\n'
