#!/bin/sh
set -eu
ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"
if [ "${1:-}" = _worker ] || [ "${1:-}" = _prepare ]; then
	TMP="$2"
	MODE="$3"
	FAULT="$4"
else
	TMP="$(mktemp -d)"
	trap 'rm -rf "$TMP"' EXIT INT TERM
fi
if ! command -v jsonfilter >/dev/null 2>&1; then
	PATH="$ROOT/scripts/fixtures:$PATH"
	export PATH
fi
if [ "${1:-}" = _worker ]; then SPIKE_STATE="${SPIKE_STATE:-$TMP/state}"; else SPIKE_STATE="$TMP/state"; fi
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
if [ "${1:-}" = _worker ]; then
	configure_mode
	argument=fixture
	case "$MODE" in profile-write|profile-delete) argument=fixture.conf ;; esac
	if [ "${TEST_ACQUIRE_LOCK:-0}" = 1 ]; then
		prepare_dirs
		acquire_lock "${TEST_OPERATION_ID:-1000}"
	fi
	worker_main "${TEST_OPERATION_ID:-1000}" "$REQUEST" "$argument"
	exit
fi

reset_fixture() {
	FAULT=""
	rm -f "$TMP/interrupted" "$TMP/enabled-delta"
	rm -rf "$SPIKE_STATE" "$SPIKE_RUN" "$SPIKE_ETC"
	mkdir -p "$SPIKE_STATE" "$OPERATIONS_DIR/1000" "$SPIKE_ETC"
	operation_id=""
	operation_action=""
	operation_started=""
	operation_finished=0
	runtime_change_kind=none
	configuration_transaction_active=0
	enabled_delta_pending=0
	CONFIGURATION_INPUT=""
	CONFIGURATION_SOURCE_FINGERPRINT=""
	operation_dir="$OPERATIONS_DIR/1000"
	echo config-old > "$SPIKE_CONFIG"
	echo effective-old > "$EFFECTIVE_PROFILE"
	cp "$EFFECTIVE_PROFILE" "$TMP/runtime.conf"
	save_active_state startup-old
	cp "$ACTIVE_SNAPSHOT" "$TMP/old.snapshot"
	operation_id=1000
	operation_started=99
	configure_mode
	operation_action="$REQUEST"
	echo 99 > "$operation_dir/started_at"
	if [ "$MODE" = start ]; then echo 0 > "$TMP/running"; else echo 1 > "$TMP/running"; fi
	echo config-new > "$SPIKE_CONFIG"
	if [ "$MODE" = none ]; then echo effective-old > "$TMP/desired.conf"; else echo effective-new > "$TMP/desired.conf"; fi
	: > "$TMP/actions"
	cat > "$SPIKE_INIT" <<'SH'
#!/bin/sh
set -eu
echo "$1" >> "$TMP/actions"
case "$1" in
stop) echo 0 > "$TMP/running" ;;
start|restart) echo 1 > "$TMP/running"; cp "$SPIKE_ETC/effective.conf" "$TMP/runtime.conf" ;;
sync_subscriptions) : ;;
*) exit 1 ;;
esac
if [ "$1" = restart ] && [ "${FAULT:-}" = config-restart ]; then exit 1; fi
if [ "${FAULT:-}" = runtime-kill ] && [ "$1" != sync_subscriptions ]; then kill -KILL "$PPID"; fi
if [ "$1" = stop ] && [ "${FAULT:-}" = snapshot-stop-error ]; then exit 1; fi
if [ "${FAULT:-}" = runtime-signal ] && [ "$1" != sync_subscriptions ] && [ ! -e "$TMP/interrupted" ]; then
	touch "$TMP/interrupted"
	kill -TERM "$PPID"
fi
SH
	chmod 0755 "$SPIKE_INIT"
	write_state queued running initial
}
if [ "${1:-}" = _prepare ]; then reset_fixture; exit; fi
assert_success() {
	python3 - "$1" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
assert (data['operation_id'], data['phase'], data['result']) == ('1000', 'committed', 'succeeded'), data
PY
}

for MODE in start stop; do
	for failure in uci-set uci-commit; do
		reset_fixture
		load_active_state
		FAULT="$failure"
		if run_operation "$REQUEST"; then fail "$MODE/$failure ignored required UCI write failure"; fi
		cmp -s "$ACTIVE_SNAPSHOT" "$TMP/old.snapshot" || fail "$MODE/$failure replaced baseline"
		[ "$(cat "$SPIKE_CONFIG")" = config-new ] || fail "$MODE/$failure overwrote saved UCI"
		[ "$(cat "$TMP/runtime.conf")" = effective-old ] || fail "$MODE/$failure changed runtime"
		if [ "$MODE" = start ]; then expected_running=0; else expected_running=1; fi
		[ "$(cat "$TMP/running")" = "$expected_running" ] || fail "$MODE/$failure changed running state"
		[ "$(jsonfilter -i "$operation_dir/state.json" -e '@.result')" = failed ] || fail "$MODE/$failure reported success"
		[ ! -f "$TMP/enabled-delta" ] || fail "$MODE/$failure left a staged enabled change"
	done
done

MODE=start
for failure in uci-commit-revert uci-commit-revert-noop uci-commit-changes; do
	reset_fixture
	load_active_state
	FAULT="$failure"
	if run_operation "$REQUEST"; then fail 'failed UCI cleanup reported success'; fi
	[ "$(jsonfilter -i "$operation_dir/state.json" -e '@.phase')" = rollback_failed ] || fail "$failure UCI cleanup failure was not visible"
	if [ "$failure" != uci-commit-changes ]; then
		[ -f "$TMP/enabled-delta" ] || fail 'UCI cleanup fault was not exercised'
	fi
done

MODE=start
reset_fixture
load_active_state
FAULT=snapshot-stop-error
if run_operation "$REQUEST"; then fail 'failed rollback stop reported success'; fi
[ "$(cat "$TMP/running")" = 0 ] || fail 'stop error did not exercise ancillary service cleanup'
[ "$(jsonfilter -i "$operation_dir/state.json" -e '@.phase')" = rollback_failed ] || fail 'stop error was ignored after the process stopped'

for MODE in none stop start restart reload; do
	for failure in metadata snapshot status; do
		reset_fixture
		load_active_state
		FAULT="$failure"
		if run_operation "$REQUEST"; then fail "$MODE/$failure returned success"; fi
		if [ "$failure" != status ]; then
			cmp -s "$ACTIVE_SNAPSHOT" "$TMP/old.snapshot" || fail "$MODE/$failure replaced baseline"
			[ "$(cat "$SPIKE_CONFIG")" = config-new ] || fail "$MODE/$failure overwrote saved UCI"
			[ "$(cat "$EFFECTIVE_PROFILE")" = effective-old ] || fail "$MODE/$failure did not restore effective"
			if [ "$MODE" != start ]; then
				[ "$(cat "$TMP/runtime.conf")" = effective-old ] || fail "$MODE/$failure did not restore runtime"
			fi
			if [ "$MODE" = start ]; then expected_running=0; else expected_running=1; fi
			[ "$(cat "$TMP/running")" = "$expected_running" ] || fail "$MODE/$failure changed original running state"
			[ "$(jsonfilter -i "$operation_dir/state.json" -e '@.result')" = failed ] || fail 'rollback failure result missing'
			continue
		fi
		[ "$operation_finished" = 0 ] || fail 'unpublished status marked finished'
		active_commit_status 1000 > "$TMP/proof.json"
		assert_success "$TMP/proof.json"
		mkdir "$TMP/committed"
		read_active_state "$TMP/committed"
		[ "$(cat "$TMP/committed/active.uci")" = config-new ] || fail 'committed UCI was reverted'
		if [ "$MODE" = none ] || [ "$MODE" = stop ]; then expected_effective=effective-old; else expected_effective=effective-new; fi
		[ "$(cat "$TMP/committed/active.effective.conf")" = "$expected_effective" ] || fail 'committed effective changed'
		rm -rf "$TMP/committed"
		cp "$TMP/actions" "$TMP/committed-actions"
		worker_cleanup
		cmp -s "$TMP/actions" "$TMP/committed-actions" || fail 'failed status retry repeated runtime actions'
		sh "$APPLY" status 1000 > "$TMP/status.json"
		assert_success "$TMP/status.json"
		FAULT=""
		worker_cleanup
		assert_success "$operation_dir/state.json"
		cmp -s "$TMP/actions" "$TMP/committed-actions" || fail 'successful status retry repeated runtime actions'
	done
done

# SIGTERM immediately after rename, before save returns, cannot undo the committed snapshot.
for MODE in none stop start restart reload; do
	reset_fixture
	mkdir "$LOCK_DIR"
	echo 1000 > "$LOCK_DIR/operation_id"
	if sh "$0" _worker "$TMP" "$MODE" signal; then fail 'signal worker did not exit'; else code=$?; fi
	[ "$code" = 143 ] || fail "unexpected signal exit $code"
	assert_success "$operation_dir/state.json"
	[ ! -d "$LOCK_DIR" ] || fail 'signal worker leaked lock'
	[ ! -d "$operation_dir/active-baseline" ] || fail 'signal worker leaked baseline'
	active_commit_status 1000 > "$TMP/proof.json"
	assert_success "$TMP/proof.json"
done

for failure in effective-signal runtime-signal; do
	for MODE in stop start restart reload; do
		[ "$failure/$MODE" != effective-signal/stop ] || continue
		reset_fixture
		mkdir "$LOCK_DIR"
		echo 1000 > "$LOCK_DIR/operation_id"
		if sh "$0" _worker "$TMP" "$MODE" "$failure"; then fail "$MODE/$failure worker did not exit"; else code=$?; fi
		[ "$code" = 143 ] || fail "$MODE/$failure unexpected signal exit $code"
		[ ! -d "$LOCK_DIR" ] || fail "$MODE/$failure leaked lock"
		cmp -s "$ACTIVE_SNAPSHOT" "$TMP/old.snapshot" || fail "$MODE/$failure replaced baseline"
		[ "$(cat "$SPIKE_CONFIG")" = config-new ] || fail "$MODE/$failure overwrote saved UCI"
		[ "$(cat "$EFFECTIVE_PROFILE")" = effective-old ] || fail "$MODE/$failure did not restore effective"
		if [ "$MODE" = start ]; then expected_running=0; else expected_running=1; fi
		[ "$(cat "$TMP/running")" = "$expected_running" ] || fail "$MODE/$failure did not restore running state"
		if [ "$expected_running" = 1 ]; then
			[ "$(cat "$TMP/runtime.conf")" = effective-old ] || fail "$MODE/$failure did not restore runtime"
		fi
		[ "$(jsonfilter -i "$operation_dir/state.json" -e '@.phase')" = rolled_back ] || fail "$MODE/$failure rollback was not confirmed"
		[ "$(jsonfilter -i "$operation_dir/state.json" -e '@.result')" = failed ] || fail "$MODE/$failure reported success"
	done
done

MODE=reload
reset_fixture
load_active_state
run_operation apply
if active_operation_committed 2000; then fail 'snapshot proved another operation'; fi
if active_operation_committed 1000 core-install; then fail 'snapshot proved a different action'; fi
operation_id=2000
operation_action=subscription-rollback
operation_dir="$OPERATIONS_DIR/2000"
mkdir "$operation_dir"
save_active_state startup-old
active_commit_status 2000 > "$TMP/proof.json"
if active_operation_committed 2000; then fail 'snapshot proved unfinished subscription cache rotation'; fi
configuration_transaction_active=1
operation_finished=0
cp "$SPIKE_CONFIG" "$TMP/compound-config"
cp "$EFFECTIVE_PROFILE" "$TMP/compound-effective"
cp "$TMP/actions" "$TMP/compound-actions"
worker_cleanup
cmp "$SPIKE_CONFIG" "$TMP/compound-config"
cmp "$EFFECTIVE_PROFILE" "$TMP/compound-effective"
cmp "$TMP/actions" "$TMP/compound-actions"
if active_operation_committed 2000; then fail 'cleanup proved unfinished subscription work'; fi
echo 'Configuration commit tests passed (five action paths, snapshot/status failures, terminal proof and pre/postcommit signals)'
