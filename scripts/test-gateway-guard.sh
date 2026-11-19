#!/bin/sh

set -eu

ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM

mkdir -p "$TMP/bin" "$TMP/runtime" "$TMP/log"
export SPIKE_TEST_ROOT="$ROOT"
export SPIKE_RUNTIME_CONTEXT="$ROOT/scripts/fixtures/runtime-context"
printf '%s\n' '{"version":1,"generation":"fixture-one","enabled":"1","gateway_enabled":"1","capture":"tun","tun_name":"spike0","gateway_interface":"br-test"}' > "$TMP/runtime/service-context.json"
: > "$TMP/runtime/service-context.lock"
python3 - "$TMP/runtime" <<'PY'
import json, os, pathlib, sys
root = pathlib.Path(sys.argv[1])
path = root / 'control.sock.client.json'
path.write_text(json.dumps({
    'format': 'spike-local-control-client', 'schema_version': 1,
    'socket': str(root / 'control.sock'), 'process_id': os.getpid(),
    'event_namespace': 'process-one', 'startup_generation': 'fixture-one', 'bearer': None,
}))
path.chmod(0o600)
PY
cat >"$TMP/bin/uci" <<'EOF'
#!/bin/sh
case "$*" in
*spike.main.enabled) echo 1 ;;
*spike.main.gateway_enabled) echo 1 ;;
*spike.main.capture) echo tun ;;
*) exit 1 ;;
esac
EOF
cp "$ROOT/scripts/fixtures/jsonfilter" "$TMP/bin/jsonfilter"
cp "$ROOT/scripts/fixtures/flock" "$TMP/bin/flock"
cat >"$TMP/bin/logger" <<'EOF'
#!/bin/sh
exit 0
EOF
cat >"$TMP/bin/pidof" <<'EOF'
#!/bin/sh
[ "${FAKE_PIDOF_STATUS:-0}" -eq 0 ] || exit "$FAKE_PIDOF_STATUS"
[ -z "${FAKE_PIDOF_PIDS:-}" ] || printf '%s\n' "$FAKE_PIDOF_PIDS"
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
chmod +x "$TMP/bin/uci" "$TMP/bin/jsonfilter" "$TMP/bin/flock" "$TMP/bin/logger" \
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
[ "$(cat "$TMP/runtime/guard.ready")" = 'fixture-one process-one' ]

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

# pidof also lists init script processes (the shell running as "spike"). They
# must not count as the runtime; a real runtime still must.
mkdir -p "$TMP/proc/11" "$TMP/proc/22"
ln -s /bin/busybox "$TMP/proc/11/exe"
ln -s /usr/bin/spike "$TMP/proc/22/exe"
run_pidof_case() {
	rm -f "$TMP/runtime/service-stopping"
	: >"$TMP/firewall.log"
	: >"$TMP/spike.log"
	PATH="$TMP/bin:$PATH" \
	SPIKE_API="$TMP/spike-api" \
	SPIKE_FIREWALL="$TMP/firewall" \
	SPIKE_PROG="$TMP/spike" \
	SPIKE_PROC="$TMP/proc" \
	SPIKE_EFFECTIVE_PROFILE="$TMP/effective.conf" \
	SPIKE_CACHE_DIR="$TMP/cache" \
	SPIKE_STATE_DIR="$TMP/state" \
	SPIKE_RUNTIME_DIR="$TMP/runtime" \
	SPIKE_GATEWAY_GUARD_READY="$TMP/runtime/guard.ready" \
	SPIKE_LOG_FILE="$TMP/log/spike.log" \
	SPIKE_GATEWAY_GUARD_ONCE=1 \
	FAKE_API_STATUS=1 \
	FAKE_PIDOF_PIDS="$1" \
	FAKE_FIREWALL_LOG="$TMP/firewall.log" \
	FAKE_SPIKE_LOG="$TMP/spike.log" \
	sh -c 'mkdir -p "$SPIKE_PROC/$$" && ln -s /bin/busybox "$SPIKE_PROC/$$/exe" && exec "$0"' \
		"$ROOT/spike/files/spike-gateway-guard"
}
run_pidof_case 11
grep -F -- 'capture-recover' "$TMP/spike.log" >/dev/null || { echo 'FAIL: init script process hid a stopped runtime' >&2; exit 1; }
run_pidof_case "11 22"
if grep -F -- 'capture-recover' "$TMP/spike.log" >/dev/null; then echo 'FAIL: running runtime triggered recovery' >&2; exit 1; fi

printf 'gateway guard tests passed\n'
