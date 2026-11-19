#!/bin/sh
set -eu
ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"
TMP="$(mktemp -d)"
worker=""
cleanup() {
	if [ -n "$worker" ]; then kill -KILL "$worker" 2>/dev/null || true; wait "$worker" 2>/dev/null || true; fi
	rm -rf "$TMP"
}
trap cleanup EXIT INT TERM
if ! command -v jsonfilter >/dev/null 2>&1; then
	PATH="$ROOT/scripts/fixtures:$PATH"
	export PATH
fi
SPIKE_STATE="$TMP/state"
SPIKE_RUN="$TMP/run"
SPIKE_ETC="$TMP/etc"
SPIKE_BINARY="$TMP/bin/spike"
SPIKE_STATE_ROOT="$TMP/state-root"
export SPIKE_STATE SPIKE_RUN SPIKE_ETC SPIKE_BINARY SPIKE_STATE_ROOT
LEGACY="${SPIKE_RECONCILE_TEST_SOURCE:-$ROOT/spike/files/spike-apply}"
APPLY="${SPIKE_APPLY_TEST_BIN:-$LEGACY}"
sed '/^case "${1:-}" in/,$d' "$LEGACY" > "$TMP/functions.sh"
. "$TMP/functions.sh"
fail() { echo "FAIL: $*" >&2; exit 1; }
reset_fixture() {
	rm -rf "$SPIKE_STATE" "$SPIKE_RUN" "${TMP:?}/bin" "$CORE_STATE"
	mkdir -p "$SPIKE_STATE" "$CORE_STATE" "$OPERATIONS_DIR/1000" "$LOCK_DIR" "$TMP/bin" "$SPIKE_ETC"
	operation_id=1000
	operation_dir="$OPERATIONS_DIR/$operation_id"
	operation_action=core-install
	operation_started=99
	core_was_running=1
	printf '#!/bin/sh\necho old-core\n' > "$TMP/old"
	printf '#!/bin/sh\necho new-core\n' > "$TMP/new"
	cp "$TMP/old" "$SPIKE_BINARY"
	chmod 0755 "$SPIKE_BINARY" "$TMP/new"
	printf 'applied-options\n' > "$ACTIVE_UCI"
	printf 'applied-profile\n' > "$ACTIVE_EFFECTIVE"
	cp "$ACTIVE_EFFECTIVE" "$EFFECTIVE_PROFILE"
	echo 99 > "$operation_dir/started_at"
	echo "$operation_id" > "$LOCK_DIR/operation_id"
	write_state queued running initial restart
}
status() { "$APPLY" status "$operation_id" > "$TMP/status.json"; }
assert_status() {
	python3 - "$TMP/status.json" "$1" "$2" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
assert (data['phase'], data['result']) == tuple(sys.argv[2:]), data
assert data['operation_id'] in ('1000', '2000')
assert data['action'] in ('core-install', 'core-rollback')
assert data['started_at'] == 99
PY
}

reset_fixture
echo "$$" > "$LOCK_DIR/pid"
status
assert_status queued running
# A live process for a different operation does not keep this operation running.
echo 2000 > "$LOCK_DIR/operation_id"
status
assert_status interrupted failed

# SIGKILL prevents every EXIT handler. Query the actual CLI after waiting for death.
reset_fixture
mkfifo "$TMP/continue-worker"
sh "$ROOT/scripts/test-operation-state.sh" _worker "$TMP" blocked NONE > "$TMP/worker.log" 2>&1 &
worker=$!
attempt=0
while [ ! -f "$TMP/worker-ready" ]; do
	attempt=$((attempt + 1))
	[ "$attempt" -lt 100 ] || fail 'worker did not reach preflight'
	kill -0 "$worker" 2>/dev/null || fail 'worker exited before barrier'
	sleep 0.05
done
status
assert_status checking_host running
kill -KILL "$worker"
if wait "$worker" 2>/dev/null; then fail 'SIGKILL worker exited successfully'; fi
worker=""
cp "$operation_dir/state.json" "$TMP/killed-state.json"
status
assert_status interrupted failed
cmp -s "$operation_dir/state.json" "$TMP/killed-state.json" || fail 'status rewrote stale state'
cmp -s "$TMP/old" "$CORE_RECOVERY/previous" || fail 'status changed recovery binary'
[ -d "$LOCK_DIR" ] || fail 'read-only status removed dead lock'
"$APPLY" history 20 > "$TMP/history.json"
python3 - "$TMP/status.json" "$TMP/history.json" <<'PY'
import json, sys
status = json.load(open(sys.argv[1]))
history = json.load(open(sys.argv[2]))
assert history['ok'] is True
assert history['operations'] == [status]
PY

# Only a marker bound to this operation is proof; bare/foreign/corrupt markers are not.
for marker in committed restored; do
	reset_fixture
	core_prepare_recovery
	core_mark mutation-intent
	core_mark "$marker"
	cp "$operation_dir/state.json" "$TMP/unpublished-state.json"
	status
	if [ "$marker" = committed ]; then assert_status committed succeeded; else assert_status rolled_back failed; fi
	cmp -s "$operation_dir/state.json" "$TMP/unpublished-state.json" || fail 'projection rewrote status'
	[ -f "$CORE_RECOVERY/$marker" ] || fail 'projection cleaned journal'
	if [ "$marker" = committed ]; then
		echo 2000 > "$CORE_RECOVERY/$marker"
		status
		assert_status interrupted failed
	fi
	for invalid in empty invalid symlink; do
		rm -f "$CORE_RECOVERY/$marker"
		case "$invalid" in
		empty) : > "$CORE_RECOVERY/$marker" ;;
		invalid) echo 'not-an-operation' > "$CORE_RECOVERY/$marker" ;;
		symlink) echo 1000 > "$TMP/foreign-marker"; ln -s "$TMP/foreign-marker" "$CORE_RECOVERY/$marker" ;;
		esac
		status
		assert_status interrupted failed
	done
done

# A recovery operation has its own ID, distinct from the original installation.
reset_fixture
core_prepare_recovery
core_mark mutation-intent
operation_id=2000
operation_action=core-rollback
operation_dir="$OPERATIONS_DIR/$operation_id"
mkdir "$operation_dir"
write_state rolling_back running recovering restart
core_mark restored
status
assert_status committed succeeded
operation_id=1000
status
assert_status rolled_back failed

# Finishing cleanup of an already committed installation succeeds for both IDs.
reset_fixture
core_prepare_recovery
core_mark mutation-intent
core_mark committed
operation_id=2000
operation_action=core-rollback
operation_dir="$OPERATIONS_DIR/$operation_id"
mkdir "$operation_dir"
write_state rolling_back running recovering restart
if core_restore_runtime; then :; else fail 'committed cleanup could not be prepared'; fi
status
assert_status committed succeeded
operation_id=1000
status
assert_status committed succeeded

# Re-read the state published just before a worker releases its lock.
reset_fixture
write_state committed succeeded complete restart
cp "$operation_dir/state.json" "$TMP/final-state.json"
write_state waiting_ready running waiting restart
operation_worker_is_live() { cp "$TMP/final-state.json" "$operation_dir/state.json"; return 1; }
project_operation_state 1000 > "$TMP/status.json"
assert_status committed succeeded

# Corruption produces a complete error response, including when listing history.
reset_fixture
echo invalid-json > "$operation_dir/state.json"
if status 2>/dev/null; then fail 'corrupt status was accepted'; fi
if "$APPLY" history 20 > "$TMP/history.json" 2>/dev/null; then fail 'corrupt history was accepted'; fi
python3 - "$TMP/status.json" "$TMP/history.json" <<'PY'
import json, sys
for path in sys.argv[1:]:
    result = json.load(open(path))
    assert result['ok'] is False
    assert result['error']
PY
echo 'Operation reconciliation tests passed (live/dead ownership, SIGKILL, terminal proofs, race and read-only status/history)'
