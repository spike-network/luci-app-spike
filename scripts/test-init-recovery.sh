#!/bin/sh

set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM

mkdir -p "$TMP/bin" "$TMP/cache" "$TMP/runtime" "$TMP/state" "$TMP/etc" "$TMP/log"
cat >"$TMP/bin/spike" <<'EOF'
#!/bin/sh
count="$(cat "$FAKE_COUNT_FILE" 2>/dev/null || echo 0)"
count=$((count + 1))
printf '%s\n' "$count" >"$FAKE_COUNT_FILE"
if [ "${FAKE_FAILURE_MODE:-owner}" = nonowner ]; then
	echo 'capture journal is malformed'
	exit 1
fi
if [ "$count" -lt "${FAKE_SUCCESS_ATTEMPT:-1}" ]; then
	echo 'another Spike process owns Linux route state'
	exit 1
fi
echo '{"ok":true}'
EOF
cat >"$TMP/bin/logger" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$FAKE_LOGGER_FILE"
EOF
cat >"$TMP/bin/sleep" <<'EOF'
#!/bin/sh
exit 0
EOF
chmod +x "$TMP/bin/spike" "$TMP/bin/logger" "$TMP/bin/sleep"

extra_command() {
	:
}

# shellcheck disable=SC1090
. "$ROOT/spike/files/spike.init"
PROG="$TMP/bin/spike"
SPIKE_ETC="$TMP/etc"
PROFILE_DIR="$SPIKE_ETC/profiles"
CACHE_DIR="$TMP/cache"
STATE_DIR="$TMP/state"
RUNTIME_DIR="$TMP/runtime"
STOPPING_FILE="$RUNTIME_DIR/service-stopping"
LOG_DIR="$TMP/log"
LOG_FILE="$LOG_DIR/spike.log"
export PATH="$TMP/bin:$PATH"
export FAKE_COUNT_FILE="$TMP/count"
export FAKE_LOGGER_FILE="$TMP/logger.log"
touch "$SPIKE_ETC/effective.conf" "$STOPPING_FILE" "$FAKE_LOGGER_FILE"

FAKE_SUCCESS_ATTEMPT=8
export FAKE_SUCCESS_ATTEMPT
service_stopped
[ "$(cat "$FAKE_COUNT_FILE")" -eq 8 ]
grep -F '{"ok":true}' "$LOG_FILE" >/dev/null
! grep -F 'capture recovery failed' "$LOG_FILE" >/dev/null
[ ! -e "$STOPPING_FILE" ]

: >"$FAKE_COUNT_FILE"
: >"$LOG_FILE"
: >"$FAKE_LOGGER_FILE"
touch "$STOPPING_FILE"
FAKE_FAILURE_MODE=nonowner
export FAKE_FAILURE_MODE
service_stopped
[ "$(cat "$FAKE_COUNT_FILE")" -eq 1 ]
grep -F 'capture journal is malformed' "$LOG_FILE" >/dev/null
grep -F 'capture recovery failed' "$LOG_FILE" >/dev/null
grep -F 'capture recovery failed' "$FAKE_LOGGER_FILE" >/dev/null
[ ! -e "$STOPPING_FILE" ]

mkdir -p "$STATE_DIR/control"
printf '%s\n' "config spike 'main'" > "$STATE_DIR/control/active.uci"
printf '%s\n' '# applied effective' > "$STATE_DIR/control/active.effective.conf"
config_load() {
	printf '%s\n' "${UCI_CONFIG_DIR-}" > "$TMP/config-dir"
	printf '%s\n' "$1" > "$TMP/config-package"
	case "$1" in
	/proc/self/fd/3|/dev/fd/3) cmp "$1" "$STATE_DIR/control/active.uci" ;;
	esac
}
unset UCI_CONFIG_DIR
load_startup_config
[ "$STARTUP_CONFIG_SOURCE" = applied ]
[ -z "$(cat "$TMP/config-dir")" ]
case "$(cat "$TMP/config-package")" in /proc/self/fd/3|/dev/fd/3) ;; *) exit 1 ;; esac
[ -f "$RUNTIME_DIR/applied-uci/spike" ]
[ "$(restore_applied_effective)" = "$SPIKE_ETC/effective.conf" ]
grep -F '# applied effective' "$SPIKE_ETC/effective.conf" >/dev/null

SPIKE_STARTUP_CONFIG=desired load_startup_config
[ "$STARTUP_CONFIG_SOURCE" = desired ]
[ -z "$(cat "$TMP/config-dir")" ]

mkdir -p "$SPIKE_ETC/scripts"
cat > "$SPIKE_ETC/scripts/firewall.include" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >> "$FAKE_FIREWALL_CALLS"
EOF
chmod +x "$SPIKE_ETC/scripts/firewall.include"
export FAKE_FIREWALL_CALLS="$TMP/firewall.calls"
touch "$STOPPING_FILE"
refresh_gateway
[ ! -e "$FAKE_FIREWALL_CALLS" ]
rm -f "$STOPPING_FILE"
refresh_gateway
grep -Fx apply "$FAKE_FIREWALL_CALLS" >/dev/null

printf 'init recovery tests passed\n'
