#!/bin/sh

set -eu

ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM

mkdir -p "$TMP/bin" "$TMP/cache" "$TMP/runtime" "$TMP/state" "$TMP/etc/profiles" "$TMP/log"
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
SPIKE_APPLY="${SPIKE_APPLY_TEST_BIN:?set SPIKE_APPLY_TEST_BIN to a local Rust spike-apply binary}"
touch "$SPIKE_ETC/profiles/.spike-effective" "$STOPPING_FILE" "$FAKE_LOGGER_FILE"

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
# Both journal identities survive an interrupted layout upgrade.
touch "$SPIKE_ETC/effective.conf"
FAKE_SUCCESS_ATTEMPT=1
service_stopped
[ "$(cat "$FAKE_COUNT_FILE")" -eq 2 ]
rm "$SPIKE_ETC/effective.conf"
: >"$FAKE_COUNT_FILE"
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
[ "$(restore_applied_effective)" = "$SPIKE_ETC/profiles/.spike-effective" ]
grep -F '# applied effective' "$SPIKE_ETC/profiles/.spike-effective" >/dev/null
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
grep -Fx '# archive generation one' "$SPIKE_ETC/profiles/.spike-effective" >/dev/null
grep -Fx '# module generation one' "$SPIKE_ETC/.client-policy.current.sgmodule" >/dev/null
[ ! -e "$APPLIED_STATE_DIR" ]
load_startup_config
lock="$SPIKE_ETC/.spike-publication/writer.lock"
mv "$lock" "$TMP/writer.lock"
mkdir "$lock"
if restore_applied_effective >/dev/null; then
	echo 'applied restore ignored a publication failure' >&2
	exit 1
fi
rmdir "$lock"
mv "$TMP/writer.lock" "$lock"
grep -Fx '# archive generation one' "$SPIKE_ETC/profiles/.spike-effective" >/dev/null
[ ! -e "$APPLIED_STATE_DIR" ]
for stage in "$SPIKE_ETC"/profiles/.spike-check-*; do [ ! -e "$stage" ]; done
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
exit "${FAKE_FIREWALL_STATUS:-0}"
EOF
chmod +x "$SPIKE_ETC/scripts/firewall.include"
export FAKE_FIREWALL_CALLS="$TMP/firewall.calls"
export SPIKE_TEST_ROOT="$ROOT"
SPIKE_RUNTIME_CONTEXT="$ROOT/scripts/fixtures/runtime-context"
printf '%s\n' '{"version":1,"generation":"gen-one","enabled":"1","gateway_enabled":"1","capture":"tproxy","tun_name":"spike0","gateway_interface":"br-test"}' > "$RUNTIME_DIR/service-context.json"
: > "$RUNTIME_DIR/service-context.lock"
touch "$STOPPING_FILE"
refresh_gateway
[ ! -e "$FAKE_FIREWALL_CALLS" ]
rm -f "$STOPPING_FILE"
# Missing ready file: refresh_gateway must defer activation to gateway-guard.
refresh_gateway
[ ! -e "$FAKE_FIREWALL_CALLS" ]
# Mismatched generation: refresh_gateway must not apply rules.
printf 'other-gen process-one\n' > "$RUNTIME_DIR/gateway-guard.ready"
refresh_gateway
[ ! -e "$FAKE_FIREWALL_CALLS" ]
# Matching generation: refresh_gateway applies rules.
printf 'gen-one process-one\n' > "$RUNTIME_DIR/gateway-guard.ready"
refresh_gateway
grep -Fx apply "$FAKE_FIREWALL_CALLS" >/dev/null

# stop_service logs a visible warning if firewall clear fails without aborting stop.
: > "$LOG_FILE"
sync_subscription_cron() { printf 'cron:%s\n' "$*" >> "$TMP/cron.calls"; }
FAKE_FIREWALL_STATUS=1 stop_service
grep -F 'gateway firewall clear failed; inspect firewall UCI' "$LOG_FILE" >/dev/null
grep -Fx 'cron:stop' "$TMP/cron.calls" >/dev/null
rm -f "$STOPPING_FILE"

# safe_profile_name rejects empty, dot, parent, and root paths.
for bad_name in '' '.' '..' '/'; do
	if safe_profile_name "$bad_name" >/dev/null 2>&1; then
		echo "safe_profile_name accepted invalid name: $bad_name" >&2
		exit 1
	fi
done

# A pending Core journal hands startup to Core recovery, except for the worker.
cat > "$TMP/fake-apply" <<'EOF'
#!/bin/sh
printf '%s %s\n' "$*" "${SPIKE_CORE_RECOVERY_START:-}" >> "$FAKE_APPLY_CALLS"
if (printf 'leaked:%s\n' "$*" >&1000) 2>/dev/null; then
	exit 99
fi
exit "${FAKE_APPLY_STATUS:-0}"
EOF
chmod +x "$TMP/fake-apply"
export FAKE_APPLY_CALLS="$TMP/apply.calls"
# A failed package activation can leave the new init script with an old
# transaction. Do not load a new baseline or delegate it to another worker.
(
	SPIKE_APPLY="$TMP/fake-apply"
	CONTROL_DIR="$SPIKE_ETC/control"
	load_startup_config() { touch "$TMP/startup-loaded"; return 1; }
	mkdir -p "$STATE_DIR/control/core" "$SPIKE_ETC/core" "$CONTROL_DIR/core"
	echo previous > "$SPIKE_ETC/core/spike.rollback"
	check_legacy_recovery
	for journal in "$STATE_DIR/control/core/recovery" "$SPIKE_ETC/core/recovery" \
		"$STATE_DIR/control/configuration-recovery" "$STATE_DIR/control/profile-recovery"; do
		mkdir "$journal"
		: > "$LOG_FILE"
		if boot; then echo "boot ignored $journal" >&2; exit 1; fi
		grep -F "legacy recovery pending at $journal" "$LOG_FILE" >/dev/null
		echo pending > "$journal/marker"
		if start_service; then echo "start ignored $journal" >&2; exit 1; fi
		[ "$(cat "$journal/marker")" = pending ]
		rm "$journal/marker"
		rmdir "$journal"
		check_legacy_recovery
	done
	ln -s "$TMP/missing-journal" "$SPIKE_ETC/core/recovery"
	mkdir "$CONTROL_DIR/core/recovery"
	if (SPIKE_CORE_TRANSITION=1 start_service); then echo 'legacy journal bypassed' >&2; exit 1; fi
	if start_service; then echo 'legacy journal passed to current worker' >&2; exit 1; fi
	[ ! -e "$FAKE_APPLY_CALLS" ]
	[ ! -e "$TMP/startup-loaded" ]
	[ -L "$SPIKE_ETC/core/recovery" ]
	rm "$SPIKE_ETC/core/recovery"
	start_service
	grep -Fx 'submit core-rollback 1' "$FAKE_APPLY_CALLS" >/dev/null
	[ "$(cat "$SPIKE_ETC/core/spike.rollback")" = previous ]
	rm "$FAKE_APPLY_CALLS"
)
(
	SPIKE_APPLY="$TMP/fake-apply"
	if defer_to_core_recovery; then echo 'deferred without a Core journal' >&2; exit 1; fi
	[ ! -e "$FAKE_APPLY_CALLS" ]
	mkdir -p "$CONTROL_DIR/core/recovery"
	: > "$LOG_FILE"
	# Here CONTROL_DIR coincides with the former volatile control directory.
	start_service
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
	(
		# shellcheck disable=SC3045
		ulimit -n 2048 2>/dev/null || true
		# shellcheck disable=SC3023
		exec 1000>"$TMP/fd1000.leak"
		reload_service
		reload_profile
	)
	[ ! -s "$TMP/fd1000.leak" ]
	grep -Fx 'submit apply ' "$FAKE_APPLY_CALLS" >/dev/null
	grep -Fx 'submit reload ' "$FAKE_APPLY_CALLS" >/dev/null
	rm -rf "$CONTROL_DIR/core"
)
printf 'init recovery tests passed\n'
