#!/bin/sh

set -eu

ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"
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
CONTROL_DIR="$STATE_DIR/control"
RUNTIME_DIR="$TMP/runtime"
STOPPING_FILE="$RUNTIME_DIR/service-stopping"
LOG_DIR="$TMP/log"
LOG_FILE="$LOG_DIR/spike.log"
export PATH="$TMP/bin:$PATH:$ROOT/scripts/fixtures"
export FAKE_COUNT_FILE="$TMP/count"
export FAKE_LOGGER_FILE="$TMP/logger.log"
SPIKE_APPLY="${SPIKE_APPLY_TEST_BIN:-$ROOT/spike/files/spike-apply}"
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
[ -f "$APPLIED_STATE_DIR/spike" ]
printf '%s\n' '# newer applied effective' > "$STATE_DIR/control/active.effective.conf"
[ "$(restore_applied_effective)" = "$SPIKE_ETC/effective.conf" ]
grep -F '# applied effective' "$SPIKE_ETC/effective.conf" >/dev/null
[ ! -e "$APPLIED_STATE_DIR" ]

SPIKE_STARTUP_CONFIG=desired load_startup_config
[ "$STARTUP_CONFIG_SOURCE" = desired ]
[ -z "$(cat "$TMP/config-dir")" ]
unset SPIKE_STARTUP_CONFIG

# Both startup inputs are pinned before a newer archive replaces the baseline.
mkdir "$TMP/snapshot"
cp "$STATE_DIR/control/active.uci" "$TMP/snapshot/active.uci"
printf '%s\n' '# archive generation one' > "$TMP/snapshot/active.effective.conf"
printf '%s\n' startup-one > "$TMP/snapshot/active.fingerprint"
printf '%s\n' source-one > "$TMP/snapshot/active.source.fingerprint"
printf '%s\n' '# module generation one' > "$TMP/snapshot/active.client-policy.sgmodule"
tar -cf "$STATE_DIR/control/active.snapshot" -C "$TMP/snapshot" active.uci active.effective.conf active.fingerprint active.source.fingerprint active.client-policy.sgmodule
load_startup_config
[ "$STARTUP_CONFIG_SOURCE" = applied ]
printf '%s\n' '# archive generation two' > "$TMP/snapshot/active.effective.conf"
tar -cf "$STATE_DIR/control/.next" -C "$TMP/snapshot" active.uci active.effective.conf active.fingerprint active.source.fingerprint
mv "$STATE_DIR/control/.next" "$STATE_DIR/control/active.snapshot"
restore_applied_effective >/dev/null
grep -Fx '# archive generation one' "$SPIKE_ETC/effective.conf" >/dev/null
grep -Fx '# module generation one' "$SPIKE_ETC/.client-policy.current.sgmodule" >/dev/null
[ ! -e "$APPLIED_STATE_DIR" ]
load_startup_config
if [ -n "${SPIKE_APPLY_TEST_BIN:-}" ]; then
	# Rust does not invoke chmod. Reject a malformed publication lease instead.
	lock="$SPIKE_ETC/.spike-publication/writer.lock"
	mv "$lock" "$TMP/writer.lock"
	mkdir "$lock"
else
	real_chmod="$(command -v chmod)"
	printf '#!/bin/sh\nexit 1\n' > "$TMP/bin/chmod"
	"$real_chmod" 0755 "$TMP/bin/chmod"
fi
if restore_applied_effective >/dev/null; then
	echo 'applied restore ignored a publication failure' >&2
	exit 1
fi
if [ -n "${SPIKE_APPLY_TEST_BIN:-}" ]; then
	rmdir "$lock"
	mv "$TMP/writer.lock" "$lock"
else
	rm "$TMP/bin/chmod"
fi
grep -Fx '# archive generation one' "$SPIKE_ETC/effective.conf" >/dev/null
[ ! -e "$APPLIED_STATE_DIR" ]
for stage in "$SPIKE_ETC"/.effective.conf.*; do [ ! -e "$stage" ]; done
printf '%s\n' broken > "$STATE_DIR/control/active.snapshot"
if load_startup_config 2>/dev/null; then
	echo 'startup fell back to desired/legacy after snapshot corruption' >&2
	exit 1
fi
for stage in "$RUNTIME_DIR"/.applied.*; do [ ! -e "$stage" ]; done

# A committed disabled configuration need not have a rendered Profile yet.
# Saving a different desired enabled value must not opt it into boot startup.
(
	STATE_DIR="$TMP/disabled-state"
	CONTROL_DIR="$STATE_DIR/control"
	mkdir -p "$STATE_DIR/control" "$TMP/disabled-snapshot"
	printf '%s\n' "config spike 'main'" "option enabled '0'" > "$TMP/disabled-snapshot/active.uci"
	printf '%s\n' startup-disabled > "$TMP/disabled-snapshot/active.fingerprint"
	printf '%s\n' source-disabled > "$TMP/disabled-snapshot/active.source.fingerprint"
	tar -cf "$STATE_DIR/control/active.snapshot" -C "$TMP/disabled-snapshot" \
		active.uci active.fingerprint active.source.fingerprint
	config_load() {
		BOOT_ENABLED=1
		if [ "$1" != spike ]; then
			grep -Fx "option enabled '0'" "$1" >/dev/null || return 1
			BOOT_ENABLED=0
		fi
	}
	config_get_bool() {
		[ "$2:$3" = main:enabled ] || return 1
		eval "$1=\$BOOT_ENABLED"
	}
	start() { touch "$TMP/boot-started"; }
	boot
	if [ -e "$TMP/boot-started" ]; then
		echo 'disabled applied snapshot fell back to desired enabled state at boot' >&2
		exit 1
	fi
	load_startup_config
	[ "$STARTUP_CONFIG_SOURCE" = applied ]
	[ -f "$APPLIED_STATE_DIR/spike" ]
	if restore_applied_effective >/dev/null; then
		echo 'missing applied Profile was treated as a usable runtime configuration' >&2
		exit 1
	fi
	cleanup_applied_state
	STATE_DIR="$TMP/first-boot-state"
	CONTROL_DIR="$STATE_DIR/control"
	boot
	[ -e "$TMP/boot-started" ]
)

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

# A pending Core journal hands startup to Core recovery, except for the worker.
cat > "$TMP/fake-apply" <<'EOF'
#!/bin/sh
printf '%s %s\n' "$*" "${SPIKE_CORE_RECOVERY_START:-}" >> "$FAKE_APPLY_CALLS"
exit "${FAKE_APPLY_STATUS:-0}"
EOF
chmod +x "$TMP/fake-apply"
export FAKE_APPLY_CALLS="$TMP/apply.calls"
(
	SPIKE_APPLY="$TMP/fake-apply"
	if defer_to_core_recovery; then echo 'deferred without a Core journal' >&2; exit 1; fi
	[ ! -e "$FAKE_APPLY_CALLS" ]
	mkdir -p "$CONTROL_DIR/core/recovery"
	: > "$LOG_FILE"
	defer_to_core_recovery
	grep -Fx 'submit core-rollback 1' "$FAKE_APPLY_CALLS" >/dev/null
	grep -F 'recovering the previous Core' "$LOG_FILE" >/dev/null
	FAKE_APPLY_STATUS=3; export FAKE_APPLY_STATUS
	defer_to_core_recovery
	grep -F 'owned by an active operation' "$LOG_FILE" >/dev/null
	FAKE_APPLY_STATUS=4; export FAKE_APPLY_STATUS
	defer_to_core_recovery
	grep -F 'could not be recovered automatically (exit 4)' "$LOG_FILE" >/dev/null
	unset FAKE_APPLY_STATUS
	: > "$FAKE_APPLY_CALLS"
	SPIKE_CORE_TRANSITION=1
	if defer_to_core_recovery; then echo 'worker start was deferred' >&2; exit 1; fi
	[ ! -s "$FAKE_APPLY_CALLS" ]
	reload_service
	reload_profile
	grep -Fx 'submit apply ' "$FAKE_APPLY_CALLS" >/dev/null
	grep -Fx 'submit reload ' "$FAKE_APPLY_CALLS" >/dev/null
	rm -rf "$CONTROL_DIR/core"
)
printf 'init recovery tests passed\n'
