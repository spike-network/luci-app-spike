#!/bin/sh
set -eu
ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"
if ! command -v jsonfilter >/dev/null 2>&1; then
	PATH="$ROOT/scripts/fixtures:$PATH"
	export PATH
fi
if [ "${1:-}" = _worker ]; then
	TMP="$2"
	WORKER_SCENARIO="$3"
	WORKER_SIGNAL="$4"
else
	TMP="$(mktemp -d)"
	trap 'rm -rf "$TMP"' EXIT INT TERM
fi
SPIKE_STATE="$TMP/state"
SPIKE_RUN="$TMP/run"
SPIKE_ETC="$TMP/etc"
SPIKE_BINARY="$TMP/bin/spike"
export SPIKE_STATE SPIKE_RUN SPIKE_ETC SPIKE_BINARY
sed '/^case "${1:-}" in/,$d' "${SPIKE_STATE_TEST_SOURCE:-$ROOT/spike/files/spike-apply}" > "$TMP/functions.sh"
. "$TMP/functions.sh"
CORE_RECOVERY="$CORE_STATE/recovery"

fail() { echo "FAIL: $*" >&2; exit 1; }
cat() {
	local payload
	if [ "$#" -gt 0 ]; then command cat "$@"; return; fi
	payload="$(command cat)"
	if [ "${WORKER_SCENARIO:-}" = committed ] && [ ! -f "$TMP/signalled" ]; then
		case "$payload" in
		*'"phase":"committed"'*) touch "$TMP/signalled"; kill -s "$WORKER_SIGNAL" "$$" ;;
		esac
	fi
	if [ "${STATE_FAULT:-}" = cat ] || {
		[ "${STATE_FAULT:-}" = committed ] && case "$payload" in *'"phase":"committed"'*) true ;; *) false ;; esac
	}; then
		command printf '%s' partial
		return 1
	fi
	command printf '%s\n' "$payload"
}
chmod() {
	case "${2:-}" in
	*/state.json.tmp.*) [ "${STATE_FAULT:-}" != chmod ] || return 1 ;;
	esac
	command chmod "$@"
}
mv() {
	if [ "${STATE_FAULT:-}" = source-outcome ] && [ "$1" = "$OPERATIONS_DIR/1000/.core-outcome-next" ]; then return 1; fi
	case "$1" in
	*/state.json.tmp.*) [ "${STATE_FAULT:-}" != rename ] || return 1 ;;
	esac
	command mv "$@"
}
current_epoch() { [ "${STATE_FAULT:-}" != clock ] || return 1; echo 100; }
sync() { :; }
is_running() { return 0; }
run_init_action() { echo "$1" >> "$TMP/actions"; }
wait_stopped() { :; }
wait_ready() { :; }
ready_timeout() { echo 10; }
render_candidate() { echo profile > "$1"; }
core_check_candidate() { :; }
core_capture_preflight() { :; }
core_doctor_preflight() {
	if [ "${WORKER_SCENARIO:-}" = blocked ]; then
		touch "$TMP/worker-ready"
		IFS= read -r resumed < "$TMP/continue-worker"
	fi
	if [ "${WORKER_SCENARIO:-}" = precommit ]; then
		kill -s "$WORKER_SIGNAL" "$$"
		echo continued-after-signal > "$TMP/continued"
	fi
}
core_download_candidate() { core_candidate_bin="$TMP/new"; }

if [ "${1:-}" = _worker ]; then
	if [ "$WORKER_SCENARIO" = recovery-snapshot ]; then
		worker_main 2000 core-rollback
		exit
	fi
	load_active_state() { mkdir -p "$operation_dir/active-baseline"; }
	worker_main 1000 core-install 1.2.3
	exit
fi

reset_fixture() {
	STATE_FAULT=""
	command rm -rf "$SPIKE_STATE" "$SPIKE_RUN" "$TMP/bin" "$CORE_STATE"
	mkdir -p "$SPIKE_STATE" "$CORE_STATE" "$OPERATIONS_DIR/1000" "$TMP/bin" "$SPIKE_ETC"
	operation_id=1000
	operation_dir="$OPERATIONS_DIR/$operation_id"
	operation_action=core-install
	operation_started=99
	operation_finished=0
	core_stopped=0
	core_replaced=0
	core_was_running=1
	printf '#!/bin/sh\necho old-core\n' > "$TMP/old"
	printf '#!/bin/sh\necho new-core\n' > "$TMP/new"
	cp "$TMP/old" "$SPIKE_BINARY"
	chmod 0755 "$SPIKE_BINARY" "$TMP/new"
	printf 'applied-options\n' > "$ACTIVE_UCI"
	printf 'applied-profile\n' > "$ACTIVE_EFFECTIVE"
	cp "$ACTIVE_EFFECTIVE" "$EFFECTIVE_PROFILE"
	CONFIGURATION_INPUT=""
	: > "$TMP/actions"
	command rm -f "$TMP/signalled" "$TMP/continued"
	write_state queued running initial
}

for point in cat chmod rename clock; do
	reset_fixture
	cp "$operation_dir/state.json" "$TMP/initial.json"
	STATE_FAULT="$point"
	if write_state committed succeeded complete; then fail "$point state failure was ignored"; fi
	cmp -s "$operation_dir/state.json" "$TMP/initial.json" || fail "$point replaced previous status"
	for path in "$operation_dir"/state.json.tmp.*; do
		[ ! -e "$path" ] || fail "$point retained temporary status"
	done
done

# Failure before mutation never starts the transition; failure after commit cannot undo it.
reset_fixture
STATE_FAULT='cat'
if run_core_install 1.2.3; then fail 'initial status failure admitted an installation'; fi
cmp -s "$TMP/old" "$SPIKE_BINARY" || fail 'initial status failure changed Core'
[ ! -s "$TMP/actions" ] || fail 'initial status failure touched service'
[ "$operation_finished" = 0 ] || fail 'failed status publication marked operation finished'

reset_fixture
STATE_FAULT=committed
if run_core_install 1.2.3; then fail 'unpublished completion was reported successful'; fi
cmp -s "$TMP/new" "$SPIKE_BINARY" || fail 'status failure reverted committed Core'
[ -f "$CORE_RECOVERY/committed" ] || fail 'status failure lost committed journal'
[ "$operation_finished" = 0 ] || fail 'unpublished status marked operation finished'
cp "$TMP/actions" "$TMP/committed-actions"
mkdir "$operation_dir/core"
echo mock-secret > "$operation_dir/core/download-auth"
if worker_cleanup; then :; else fail 'cleanup changed successful caller exit status'; fi
[ ! -e "$operation_dir/core" ] || fail 'status failure retained download credentials'
cmp -s "$TMP/actions" "$TMP/committed-actions" || fail 'failed status retry repeated service actions'
[ -f "$CORE_RECOVERY/committed" ] || fail 'failed cleanup status retry discarded journal'
STATE_FAULT=""
worker_cleanup
[ ! -e "$CORE_RECOVERY" ] || fail 'successful status retry retained journal'
cmp -s "$TMP/new" "$SPIKE_BINARY" || fail 'successful status retry reverted Core'
cmp -s "$TMP/actions" "$TMP/committed-actions" || fail 'successful status retry repeated service actions'
python3 - "$operation_dir/state.json" <<'PY'
import json, os, stat, sys
data = json.load(open(sys.argv[1]))
assert (data['phase'], data['result']) == ('committed', 'succeeded')
assert stat.S_IMODE(os.stat(sys.argv[1]).st_mode) == 0o600
PY

# A recovered transition retains a different terminal marker until its own status is published.
reset_fixture
core_prepare_recovery
core_mark mutation-intent
cp "$TMP/new" "$SPIKE_BINARY"
operation_id=2000
operation_dir="$OPERATIONS_DIR/$operation_id"
mkdir "$operation_dir"
operation_action=core-rollback
STATE_FAULT=committed
if run_core_rollback; then fail 'recovery ignored status failure'; fi
cmp -s "$TMP/old" "$SPIKE_BINARY" || fail 'recovery did not restore Core'
[ -f "$CORE_RECOVERY/restored" ] || fail 'unpublished recovery lost terminal marker'
[ ! -f "$CORE_RECOVERY/committed" ] || fail 'restoration was confused with installation'
cp "$TMP/actions" "$TMP/restored-actions"
STATE_FAULT=""
worker_cleanup
cmp -s "$TMP/actions" "$TMP/restored-actions" || fail 'recovery status retry repeated restart'
[ ! -e "$CORE_RECOVERY" ] || fail 'recovery status retry did not finish'
python3 - "$operation_dir/state.json" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
assert (data['phase'], data['result']) == ('committed', 'succeeded')
PY

# Cleanup must preserve the original operation's outcome before deleting its proof.
for outcome in committed restored; do
	reset_fixture
	core_prepare_recovery
	core_mark mutation-intent
	[ "$outcome" != committed ] || core_mark committed
	cp "$TMP/new" "$SPIKE_BINARY"
	cp "$operation_dir/state.json" "$TMP/original-status.json"
	operation_id=2000
	operation_action=core-rollback
	operation_dir="$OPERATIONS_DIR/2000"
	mkdir "$operation_dir"
	STATE_FAULT=source-outcome
	if run_core_rollback; then fail 'lost source outcome was accepted'; fi
	[ -d "$CORE_RECOVERY" ] || fail 'source status failure discarded recovery proof'
	cmp "$OPERATIONS_DIR/1000/state.json" "$TMP/original-status.json"
	cp "$TMP/actions" "$TMP/recovery-actions"
	STATE_FAULT=""
	operation_finished=0
	run_core_rollback
	[ ! -e "$CORE_RECOVERY" ] || fail 'source status retry did not finish'
	cmp "$TMP/actions" "$TMP/recovery-actions"
	sh "$ROOT/spike/files/spike-apply" status 1000 > "$TMP/original-outcome.json"
	python3 - "$TMP/original-outcome.json" "$outcome" <<'PY'
import json, sys
with open(sys.argv[1]) as stream:
    data = json.load(stream)
expected = ('committed', 'succeeded') if sys.argv[2] == 'committed' else ('rolled_back', 'failed')
assert (data['phase'], data['result']) == expected, data
assert data['operation_id'] == '1000', data
PY
done

# Marker redirection failures must return to the caller even in a conditional context.
for marker in mutation-intent committed restored; do
	reset_fixture
	core_prepare_recovery
	mkdir "$CORE_RECOVERY/$marker"
	if core_mark "$marker" 2>/dev/null; then fail "$marker directory accepted as marker"; fi
	cmp -s "$TMP/old" "$CORE_RECOVERY/previous" || fail 'marker failure lost backup'
done

# Execute actual worker_main and its signal/EXIT traps in an isolated child shell.
for scenario in precommit committed; do
	for signal in TERM INT HUP; do
		reset_fixture
		mkdir "$LOCK_DIR"
		echo "$operation_id" > "$LOCK_DIR/operation_id"
		echo 99 > "$operation_dir/started_at"
		if sh "$0" _worker "$TMP" "$scenario" "$signal"; then
			fail "$scenario $signal worker resumed after signal"
		else
			code=$?
		fi
		case "$signal:$code" in TERM:143|INT:130|HUP:129) ;; *) fail "unexpected signal exit $signal:$code" ;; esac
		[ ! -e "$TMP/continued" ] || fail 'worker continued the transition after signal cleanup'
		[ ! -e "$LOCK_DIR" ] || fail 'worker leaked lifecycle lock'
		[ ! -e "$operation_dir/active-baseline" ] || fail 'worker leaked pinned active state'
		[ ! -e "$CORE_RECOVERY" ] || fail 'worker failed to complete recoverable outcome'
		if [ "$scenario" = precommit ]; then
			cmp -s "$TMP/old" "$SPIKE_BINARY" || fail 'precommit signal installed candidate'
		else
			cmp -s "$TMP/new" "$SPIKE_BINARY" || fail 'postcommit signal reverted candidate'
		fi
		python3 - "$operation_dir/state.json" "$scenario" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
expected = ('rolled_back', 'failed') if sys.argv[2] == 'precommit' else ('committed', 'succeeded')
assert (data['phase'], data['result']) == expected, data
PY
	done
done

reset_fixture
core_prepare_recovery
core_mark mutation-intent
core_mark committed
cp "$TMP/new" "$SPIKE_BINARY"
printf 'corrupt-snapshot\n' > "$ACTIVE_SNAPSHOT"
operation_id=2000
operation_dir="$OPERATIONS_DIR/$operation_id"
mkdir "$LOCK_DIR" "$operation_dir"
echo "$operation_id" > "$LOCK_DIR/operation_id"
echo 99 > "$operation_dir/started_at"
if sh "$0" _worker "$TMP" recovery-snapshot NONE; then :; else fail 'corrupt snapshot blocked journal recovery'; fi
[ ! -e "$CORE_RECOVERY" ] || fail 'independent journal recovery did not finish'
[ ! -e "$LOCK_DIR" ] || fail 'independent recovery retained lock'
cmp -s "$TMP/new" "$SPIKE_BINARY" || fail 'committed recovery reverted binary'
[ ! -s "$TMP/actions" ] || fail 'committed recovery touched service'
[ "$(cat "$ACTIVE_SNAPSHOT")" = corrupt-snapshot ] || fail 'binary recovery rewrote damaged configuration'
python3 - "$operation_dir/state.json" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
assert (data['phase'], data['result']) == ('committed', 'succeeded'), data
PY
echo 'Operation status publication and Core terminal outcome tests passed'
