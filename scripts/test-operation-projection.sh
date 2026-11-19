#!/bin/sh
# Local state publication and actual child-process ownership; no OpenWrt services.
set -eu
ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"
if [ "${1:-}" = _hold ]; then TMP="$2"; else TMP="$(mktemp -d)"; fi
PATH="$PATH:$ROOT/scripts/fixtures"
SPIKE_STATE="$TMP/state"
SPIKE_RUN="$TMP/run"
SPIKE_ETC="$TMP/etc"
SPIKE_STATE_ROOT="$TMP/state-root"
export PATH SPIKE_STATE SPIKE_RUN SPIKE_ETC SPIKE_STATE_ROOT
LEGACY="$ROOT/spike/files/spike-apply"
APPLY="${SPIKE_APPLY_TEST_BIN:-$LEGACY}"
sed '/^case "${1:-}" in/,$d' "$LEGACY" > "$TMP/functions.sh"
. "$TMP/functions.sh"
worker=""
cleanup() {
	if [ -n "$worker" ]; then kill -KILL "$worker" 2>/dev/null || true; wait "$worker" 2>/dev/null || true; fi
	rm -rf "$TMP"
}
if [ "${1:-}" = _hold ]; then
	prepare_dirs
	acquire_lock 1000
	touch "$TMP/worker-ready"
	IFS= read -r resumed < "$TMP/release-worker"
	exit
fi
trap cleanup EXIT INT TERM
prepare_dirs
operation_id=1000
operation_action=apply
operation_started=99
operation_dir="$OPERATIONS_DIR/1000"
mkdir "$operation_dir"
write_state queued running initial none
cp "$operation_dir/state.json" "$TMP/initial.json"
fail() { echo "FAIL: $*" >&2; exit 1; }
assert_status() {
	python3 - "$TMP/status.json" "$1" "$2" <<'PY'
import json, sys
with open(sys.argv[1]) as stream:
    data = json.load(stream)
assert (data['phase'], data['result']) == tuple(sys.argv[2:]), data
assert data['operation_id'] == '1000', data
PY
}

for point in write chmod rename clock; do
	if (
		cat() { if [ "$#" = 0 ] && [ "$point" = write ]; then command printf partial; return 1; fi; command cat "$@"; }
		chmod() { [ "$point" != chmod ] || return 1; command chmod "$@"; }
		mv() { [ "$point" != rename ] || return 1; command mv "$@"; }
		current_epoch() { [ "$point" != clock ] || return 1; echo 100; }
		if write_state committed succeeded complete; then exit 1; fi
	); then :; else fail "$point write failure was ignored"; fi
	cmp "$operation_dir/state.json" "$TMP/initial.json"
	for path in "$operation_dir"/state.json.tmp.*; do [ ! -e "$path" ] || fail 'temporary status leaked'; done
done

mkfifo "$TMP/release-worker"
sh "$0" _hold "$TMP" &
worker=$!
attempt=0
while [ ! -e "$TMP/worker-ready" ]; do
	attempt=$((attempt + 1))
	[ "$attempt" -lt 100 ] && kill -0 "$worker" || fail 'worker did not acquire its lease'
	sleep 0.05
done
"$APPLY" status 1000 > "$TMP/status.json"
assert_status queued running
# A live lease for a different ID cannot keep an old operation alive.
echo 2000 > "$LOCK_DIR/operation_id"
"$APPLY" status 1000 > "$TMP/status.json"
assert_status interrupted failed
echo 1000 > "$LOCK_DIR/operation_id"
kill -KILL "$worker"
if wait "$worker" 2>/dev/null; then fail 'killed worker succeeded'; fi
worker=""
"$APPLY" status 1000 > "$TMP/status.json"
assert_status interrupted failed
cmp "$operation_dir/state.json" "$TMP/initial.json"
[ -d "$LOCK_DIR" ] || fail 'status removed the abandoned lock'
"$APPLY" history 20 > "$TMP/history.json"
python3 - "$TMP/status.json" "$TMP/history.json" <<'PY'
import json, sys
with open(sys.argv[1]) as stream:
    status = json.load(stream)
with open(sys.argv[2]) as stream:
    history = json.load(stream)
assert history['operations'] == [status], history
PY

# A completion published during the dead-owner check must win over the first read.
write_state committed succeeded complete none
cp "$operation_dir/state.json" "$TMP/final.json"
write_state waiting_ready running waiting none
operation_worker_is_live() { cp "$TMP/final.json" "$operation_dir/state.json"; return 1; }
project_operation_state 1000 > "$TMP/status.json"
assert_status committed succeeded

echo invalid-json > "$operation_dir/state.json"
if "$APPLY" status 1000 > "$TMP/status.json" 2>/dev/null; then fail 'corrupt state accepted'; fi
if "$APPLY" history 20 > "$TMP/history.json" 2>/dev/null; then fail 'corrupt history accepted'; fi
python3 - "$TMP/status.json" "$TMP/history.json" <<'PY'
import json, sys
for path in sys.argv[1:]:
    with open(path) as stream:
        data = json.load(stream)
    assert data['ok'] is False and data['error'], data
PY
echo 'Operation projection passed (I/O faults, live lease, mismatched owner, SIGKILL, race and corrupt state)'
