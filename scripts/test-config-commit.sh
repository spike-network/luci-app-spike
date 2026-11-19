#!/bin/sh
set -eu
ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"
[ "$#" -eq 4 ] && [ "$1" = _worker ] || exit 2
TMP="$2"
MODE="$3"
FAULT="$4"
if ! command -v jsonfilter >/dev/null 2>&1; then
	PATH="$ROOT/scripts/fixtures:$PATH"
	export PATH
fi
SPIKE_STATE="${SPIKE_STATE:-$TMP/state}"
SPIKE_RUN="$TMP/run"
SPIKE_ETC="$TMP/etc"
SPIKE_CONFIG="$TMP/config"
SPIKE_INIT="$TMP/init"
export SPIKE_STATE SPIKE_RUN SPIKE_ETC SPIKE_CONFIG SPIKE_INIT TMP
export FAULT
APPLY="$ROOT/spike/files/spike-apply"
sed '/^case "${1:-}" in/,$d' "$APPLY" > "$TMP/functions.sh"
. "$TMP/functions.sh"
fail() { echo "FAIL: $*" >&2; exit 1; }
cat() {
	local body
	if [ "$#" -gt 0 ]; then command cat "$@"; return; fi
	body="$(command cat)"
	if [ "${FAULT:-}" = metadata ]; then
		case "$body" in
		*'"phase":"committed"'*) command printf '%s' partial; return 1 ;;
		esac
	fi
	command printf '%s\n' "$body"
}
cp() {
	case "${2:-}" in
	*/.configuration-recovery-next/baseline/active.uci) [ "${FAULT:-}" != config-journal-copy ] || return 1 ;;
	"$SPIKE_CONFIG.restore."*) [ "${FAULT:-}" != config-restore-copy ] || return 1 ;;
	"$SPIKE_ETC/profiles/fixture.conf.restore."*) [ "${FAULT:-}" != profile-restore-copy ] || return 1 ;;
	*/.profile-recovery-next/previous.conf) [ "${FAULT:-}" != journal-copy ] || return 1 ;;
	esac
	command cp "$@"
}
chmod() {
	case "${2:-}" in
	"$SPIKE_CONFIG.restore."*) [ "${FAULT:-}" != config-restore-mode ] || return 1 ;;
	"$SPIKE_ETC/profiles/fixture.conf.restore."*) [ "${FAULT:-}" != profile-restore-mode ] || return 1 ;;
	esac
	command chmod "$@"
}
mv() {
	if [ "$2" = "$CONFIGURATION_RECOVERY/mutation-intent" ] && [ "${FAULT:-}" = config-journal-intent ]; then return 1; fi
	if [ "$2" = "$SPIKE_CONFIG" ] && [ "${FAULT:-}" = config-restore-rename ]; then return 1; fi
	if [ "${FAULT:-}" = source-outcome ] && [ "$2" = "$OPERATIONS_DIR/1000/profile-outcome.json" ]; then return 1; fi
	if [ "${FAULT:-}" = current-outcome ] && [ "$2" = "$operation_dir/profile-outcome.json" ]; then return 1; fi
	case "$1" in
	"$SPIKE_ETC/profiles/fixture.conf.restore."*) [ "${FAULT:-}" != profile-restore-rename ] || return 1 ;;
	esac
	if [ "$2" = "$PROFILE_RECOVERY/mutation-intent" ] && [ "${FAULT:-}" = journal-intent ]; then return 1; fi
	if [ "$2" = "$operation_dir/subscription-finalization.json" ] && [ "${FAULT:-}" = finalization-receipt ]; then return 1; fi
	if [ "$2" = "${SPIKE_STATE%/control}/subscriptions/fixture/rollback_operation_id" ] \
		|| [ "$2" = "${SPIKE_STATE%/control}/subscriptions/fixture/update_operation_id" ]; then
		cp "$operation_dir/state.json" "$TMP/status-before-cache-commit.json"
		[ "${FAULT:-}" != subscription-marker ] || return 1
	fi
	case "$2" in
	"${SPIKE_STATE%/control}/subscriptions/fixture/"*)
		[ "${FAULT:-}" != "cache-${2##*/}" ] || return 1
		;;
	esac
	case "$1" in
	*/state.json.tmp.*)
		if [ "${FAULT:-}" = status ]; then
			case "$(command cat "$1")" in *'"phase":"committed"'*) return 1 ;; esac
		fi
		;;
	esac
	if [ "$2" = "$ACTIVE_SNAPSHOT" ]; then
		case "${FAULT:-}" in snapshot|snapshot-stop-error) return 1 ;; esac
	fi
	command mv "$@" || return 1
	case "$2:${FAULT:-}" in
	"$SPIKE_ETC/profiles/fixture.conf:profile-kill"|"$PROFILE_RECOVERY/committed:profile-commit-kill"|"$PROFILE_RECOVERY/restored:profile-restored-kill") kill -KILL "$$" ;;
	esac
	case "$2:${FAULT:-}" in
	"$EFFECTIVE_PROFILE:effective-kill"|"$ACTIVE_SNAPSHOT:snapshot-kill"|"$CONFIGURATION_RECOVERY:set-up-kill"|"$CONFIGURATION_RECOVERY/settled.json:settled-kill") kill -KILL "$$" ;;
	esac
	if [ "$2" = "$EFFECTIVE_PROFILE" ] && [ "${FAULT:-}" = effective-signal ] && [ ! -e "$TMP/interrupted" ]; then
		touch "$TMP/interrupted"
		kill -TERM "$$"
	fi
	if [ "$2" = "$SPIKE_ETC/profiles/fixture.conf" ] && [ "${FAULT:-}" = profile-signal ] && [ ! -e "$TMP/profile-signalled" ]; then
		touch "$TMP/profile-signalled"
		kill -TERM "$$"
	fi
	if [ "$2" = "$ACTIVE_SNAPSHOT" ] && [ "${FAULT:-}" = signal ]; then kill -TERM "$$"; fi
}
rm() {
	command rm "$@" || return 1
	if [ "$#" -eq 2 ] && [ "$1" = -f ] && [ "$2" = "$SPIKE_ETC/profiles/fixture.conf" ] \
		&& [ "${FAULT:-}" = profile-delete-kill ]; then kill -KILL "$$"; fi
}
uci() {
	# File reads use the native-parser suite; this fixture injects lifecycle faults.
	case "${3:-}" in
	/proc/self/fd/3.*|/dev/fd/3.*) set -- "$1" "$2" "spike.${3#*/3.}" ;;
	esac
	case "$*:${FAULT:-}" in
	'-q set spike.main.enabled='*:uci-set|'-q commit spike:uci-commit'*) return 1 ;;
	'-q revert spike.main.enabled:uci-commit-revert') return 1 ;;
	'-q revert spike.main.enabled:uci-commit-revert-noop'|'-q revert spike.main.enabled:revert-noop') return 0 ;;
	'-q changes spike:uci-commit-changes'|'-q changes spike:changes-failed') return 1 ;;
	esac
	case "$*" in
	'-q get spike.main.enabled') echo "$ENABLED" ;;
	'-q set spike.main.enabled=0') ENABLED=0; echo 0 > "$TMP/enabled-delta" ;;
	'-q set spike.main.enabled=1') ENABLED=1; echo 1 > "$TMP/enabled-delta" ;;
	'-q commit spike'|'-q revert spike.main.enabled') rm -f "$TMP/enabled-delta" ;;
	'-q changes spike')
		if [ -f "$TMP/enabled-delta" ]; then printf "spike.main.enabled='%s'\n" "$(cat "$TMP/enabled-delta")"; fi
		if [ -f "$TMP/other-delta" ]; then command cat "$TMP/other-delta"; fi
		;;
	'-q get spike.fixture.name') echo fixture ;;
	'-q get spike.main.profile') if [ "${TEST_PROFILE_ACTIVE:-0}" = 1 ]; then echo fixture.conf; else echo other.conf; fi ;;
	*) return 1 ;;
	esac
}
profile_source_fingerprint() { echo source-fixture; }
startup_fingerprint() { echo "$DESIRED_STARTUP"; }
render_candidate() {
	if [ "$MODE" = subscription ] || [ "$MODE" = subscription-update ] || [ "$MODE" = profile-write ]; then cp "$SPIKE_ETC/profiles/fixture.conf" "$1"; else cp "$TMP/desired.conf" "$1"; fi
}
check_candidate() {
	if [ "${FAULT:-}" = runtime-intent ]; then
		cp "$PROFILE_RECOVERY/mutation-intent" "$TMP/runtime-intent-seen" || return 1
		return 1
	fi
	[ "${FAULT:-}" != validation ]
}
capture_plan_candidate() { :; }
doctor_candidate() { :; }
preview_reload() { :; }
preview_needs_restart() { return 1; }
bind_reload_runtime() { :; }
hot_reload() {
	echo reload >> "$TMP/actions"
	if [ "$MODE" = subscription-update ] && [ ! -d "$TMP/cache-at-runtime" ]; then
		cp -R "${SPIKE_STATE%/control}/subscriptions/fixture" "$TMP/cache-at-runtime"
	fi
	case "${FAULT:-}" in
	reload-rejected|profile-restore-*)
		if [ ! -f "$TMP/reload-rejected" ]; then touch "$TMP/reload-rejected"; return 1; fi
		;;
	esac
	cp "$EFFECTIVE_PROFILE" "$TMP/runtime.conf"
	if [ "${FAULT:-}" = runtime-kill ]; then kill -KILL "$$"; fi
	if [ "${FAULT:-}" = runtime-signal ] && [ ! -e "$TMP/interrupted" ]; then
		touch "$TMP/interrupted"
		kill -TERM "$$"
	fi
}
is_running() { [ "$(cat "$TMP/running")" = 1 ]; }
wait_ready() { [ "${FAULT:-}" != profile-readiness ] && [ "${FAULT:-}" != config-readiness ] && [ "$(cat "$TMP/running")" = 1 ]; }
wait_stopped() { [ "$(cat "$TMP/running")" = 0 ]; }
ready_timeout() { echo 10; }
configure_mode() {
	ENABLED=1
	DESIRED_STARTUP=startup-old
	REQUEST=apply
	case "$MODE" in
	stop) REQUEST=stop ;;
	start) REQUEST=start ;;
	restart) DESIRED_STARTUP=startup-new ;;
	subscription) REQUEST=subscription-rollback ;;
	subscription-update) REQUEST=subscription ;;
	config-recover|profile-recover|profile-write|profile-delete) REQUEST="$MODE" ;;
	esac
}
configure_mode
argument=fixture
case "$MODE" in profile-write|profile-delete) argument=fixture.conf ;; esac
if [ "${TEST_ACQUIRE_LOCK:-0}" = 1 ]; then
	prepare_dirs
	acquire_lock "${TEST_OPERATION_ID:-1000}"
fi
worker_main "${TEST_OPERATION_ID:-1000}" "$REQUEST" "$argument"
