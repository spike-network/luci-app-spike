#!/bin/sh
set -eu
ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM
if ! command -v jsonfilter >/dev/null 2>&1; then
	PATH="$ROOT/scripts/fixtures:$PATH"
	export PATH
fi
SPIKE_STATE="$TMP/state/control"
SPIKE_STATE_ROOT="$TMP/state"
SPIKE_RUN="$TMP/run"
SPIKE_ETC="$TMP/etc"
SPIKE_CONFIG="$TMP/config"
SPIKE_INIT="$TMP/init"
SPIKE_CTL="$TMP/ctl"
export SPIKE_STATE SPIKE_STATE_ROOT SPIKE_RUN SPIKE_ETC SPIKE_CONFIG SPIKE_INIT SPIKE_CTL TMP
sed '/^case "${1:-}" in/,$d' "$ROOT/spike/files/spike-apply" > "$TMP/functions.sh"
. "$TMP/functions.sh"
state="$TMP/state/subscriptions/fixture"
fail() { echo "FAIL: $*" >&2; exit 1; }
fault() { if [ "${FAULT:-}" = "$1" ]; then echo "$1" >> "$TMP/hits"; return 1; fi; }
profile_source_fingerprint() { echo source-fixture; }
cp() {
	[ "$2" != "$TMP/state/subscriptions/fixture/.previous.apply-next" ] || fault cache-copy || return 1
	command cp "$@"
}
chmod() {
	[ "$2" != "$TMP/state/subscriptions/fixture/.previous.apply-next" ] || fault cache-mode || return 1
	[ "$2" != "$TMP/state/subscriptions/fixture" ] || fault state-mode || return 1
	command chmod "$@"
}
mv() {
	case "$2" in "$TMP/state/subscriptions/fixture/"*) fault "publish-${2##*/}" || return 1 ;; esac
	command mv "$@"
}
rm() {
	[ "${2:-}" != "$TMP/state/subscriptions/fixture/etag" ] || fault validators || return 1
	command rm "$@"
}
reset_fixture() {
	FAULT=""
	command rm -rf "$TMP/state" "$SPIKE_RUN" "$SPIKE_ETC"
	mkdir -p "$state" "$OPERATIONS_DIR/1000" "$SPIKE_ETC/profiles"
	operation_id=1000
	operation_action=subscription-rollback
	operation_started=99
	operation_dir="$OPERATIONS_DIR/$operation_id"
	subscription_commit_section=fixture
	runtime_change_kind=reload
	profile_target="$SPIKE_ETC/profiles/fixture.conf"
	echo profile-current > "$operation_dir/profile.backup"
	echo profile-previous > "$profile_target"
	cp "$profile_target" "$EFFECTIVE_PROFILE"
	echo config > "$SPIKE_CONFIG"
	echo profile-previous > "$state/previous.conf"
	echo mock-etag > "$state/etag"
	echo mock-modified > "$state/last_modified"
	echo updated > "$state/last_result"
	: > "$TMP/hits"
	save_active_state startup-fixture
}
assert_complete() {
	[ "$(cat "$state/previous.conf")" = profile-current ] || fail 'rollback binary payload was not rotated'
	[ "$(cat "$state/last_result")" = rolled_back ] || fail 'rollback result missing'
	[ "$(cat "$state/rollback_operation_id")" = 1000 ] || fail 'completion identity missing'
	[ -z "$(cat "$state/last_error")" ] || fail 'old error retained'
	[ ! -e "$state/etag" ] && [ ! -e "$state/last_modified" ] || fail 'stale validators retained'
	[ ! -e "$state/.previous.apply-next" ] && [ ! -e "$state/.apply-next" ] || fail 'cache staging retained'
	python3 - "$state" "$profile_target" <<'PY'
import hashlib, pathlib, stat, sys
state = pathlib.Path(sys.argv[1])
profile = pathlib.Path(sys.argv[2]).read_bytes()
assert int((state / 'size_bytes').read_text()) == len(profile)
assert (state / 'sha256').read_text().strip() == hashlib.sha256(profile).hexdigest()
for path in state.iterdir():
    if path.is_file():
        assert stat.S_IMODE(path.stat().st_mode) == 0o600, path
PY
	active_operation_committed 1000 subscription-rollback > "$TMP/completed.json"
}

for point in state-mode cache-copy cache-mode publish-previous.conf publish-last_success publish-size_bytes publish-sha256 publish-last_error validators publish-last_result publish-rollback_operation_id; do
	reset_fixture
	cp "$ACTIVE_SNAPSHOT" "$TMP/committed.snapshot"
	FAULT="$point"
	if finalize_active_subscription; then fail "$point was reported successful"; fi
	[ -s "$TMP/hits" ] || fail "$point not reached"
	if active_operation_committed 1000; then fail "$point exposed premature success"; fi
	cmp -s "$ACTIVE_SNAPSHOT" "$TMP/committed.snapshot" || fail 'failed cache write changed recovery snapshot'
	[ ! -d "$operation_dir/subscription-finalize" ] || fail 'failed cache write leaked extracted secrets'
	scrub_operation_artifacts
	[ ! -e "$operation_dir/profile.backup" ] || fail 'operation scrub fixture did not run'
	FAULT=""
	if finalize_active_subscription; then :; else fail "$point recovery failed"; fi
	assert_complete
	echo future-profile > "$state/previous.conf"
	finalize_active_subscription
	[ "$(cat "$state/previous.conf")" = future-profile ] || fail 'acknowledged intent replayed over a later cache'
done

# Invalid intent cannot redirect cache writes or acknowledge incomplete recovery.
for invalid in missing-payload wrong-operation invalid-section invalid-digest; do
	reset_fixture
	mkdir "$TMP/invalid-intent"
	read_active_state "$TMP/invalid-intent"
	python3 - "$TMP/invalid-intent" "$invalid" <<'PY'
import json, pathlib, sys
root = pathlib.Path(sys.argv[1])
path = root / 'active.subscription.json'
data = json.loads(path.read_text())
if sys.argv[2] == 'missing-payload':
    (root / 'active.subscription.previous.conf').unlink()
elif sys.argv[2] == 'wrong-operation':
    data['operation_id'] = '2000'
elif sys.argv[2] == 'invalid-section':
    data['section'] = '../outside'
else:
    data['sha256'] = 'invalid'
path.write_text(json.dumps(data))
PY
	if finalize_active_subscription "$TMP/invalid-intent"; then fail "$invalid intent accepted"; fi
	[ "$(cat "$state/previous.conf")" = profile-previous ] || fail 'invalid intent changed cache'
	[ ! -e "$state/rollback_operation_id" ] || fail 'invalid intent acknowledged'
	rm -rf "$TMP/invalid-intent"
done

# Execute the actual subscription rollback worker and prove that its public success
# is delayed until the last cache write, including finalization failure and restart.
for failure in none subscription-marker; do
	reset_fixture
	operation_id=""
	operation_action=""
	subscription_commit_section=""
	echo profile-current > "$profile_target"
	cp "$profile_target" "$EFFECTIVE_PROFILE"
	save_active_state startup-old
	operation_id=1000
	operation_action=subscription-rollback
	operation_finished=0
	mkdir "$LOCK_DIR"
	echo 1000 > "$LOCK_DIR/operation_id"
	echo 99 > "$operation_dir/started_at"
	echo 1 > "$TMP/running"
	: > "$TMP/actions"
	printf '#!/bin/sh\nexit 0\n' > "$SPIKE_CTL"
	cat > "$SPIKE_INIT" <<'SH'
#!/bin/sh
set -eu
echo "$1" >> "$TMP/actions"
case "$1" in
stop) echo 0 > "$TMP/running" ;;
start|restart) echo 1 > "$TMP/running" ;;
sync_subscriptions) : ;;
*) exit 1 ;;
esac
SH
	chmod 0755 "$SPIKE_CTL" "$SPIKE_INIT"
	if sh "$ROOT/scripts/test-config-commit.sh" _worker "$TMP" subscription "$failure"; then
		[ "$failure" = none ] || fail 'cache failure returned worker success'
	else
		code=$?
		[ "$code" = 1 ] || fail "unexpected subscription worker exit $code"
		[ "$failure" = subscription-marker ] || fail 'subscription worker failed'
	fi
	python3 - "$TMP/status-before-cache-commit.json" "$operation_dir/state.json" "$failure" <<'PY'
import json, sys
before = json.load(open(sys.argv[1]))
after = json.load(open(sys.argv[2]))
assert before['result'] == 'running', before
assert before['phase'] == 'finishing', before
expected = 'succeeded' if sys.argv[3] == 'none' else 'failed'
assert after['result'] == expected, after
PY
	[ ! -d "$LOCK_DIR" ] || fail 'worker lock retained'
	cp "$TMP/actions" "$TMP/previous-actions"
	if [ "$failure" != none ]; then
		[ ! -e "$operation_dir/profile.backup" ] || fail 'worker scrub did not run'
		operation_id=2000
		operation_dir="$OPERATIONS_DIR/$operation_id"
		mkdir "$operation_dir" "$LOCK_DIR"
		echo "$operation_id" > "$LOCK_DIR/operation_id"
		echo 99 > "$operation_dir/started_at"
		write_state queued running retry
		if TEST_OPERATION_ID=2000 sh "$ROOT/scripts/test-config-commit.sh" _worker "$TMP" subscription none; then :; else fail 'new worker could not finalize pending rollback'; fi
		[ "$(jsonfilter -i "$operation_dir/state.json" -e '@.result')" = succeeded ] || fail 'retry success missing'
		[ "$(jsonfilter -i "$operation_dir/state.json" -e '@.action_taken')" = none ] || fail 'retry changed runtime'
	fi
	assert_complete
	cmp -s "$TMP/actions" "$TMP/previous-actions" || fail 'cache recovery repeated runtime apply'
done

# A cleanup-only retry is a new operation. Its receipt must bind it to the old
# commit, and remains evidence when its own final state cannot be published.
for failure in status finalization-receipt subscription-marker; do
	reset_fixture
	operation_id=2000
	operation_dir="$OPERATIONS_DIR/$operation_id"
	mkdir "$operation_dir" "$LOCK_DIR"
	echo "$operation_id" > "$LOCK_DIR/operation_id"
	echo 99 > "$operation_dir/started_at"
	write_state queued running retry none
	: > "$TMP/actions"
	cp "$ACTIVE_SNAPSHOT" "$TMP/before-retry.snapshot"
	if TEST_OPERATION_ID=2000 sh "$ROOT/scripts/test-config-commit.sh" _worker "$TMP" subscription "$failure"; then
		fail "$failure retry unexpectedly succeeded"
	else
		code=$?
		[ "$code" = 1 ] || fail "unexpected retry worker exit $code"
	fi
	[ ! -s "$TMP/actions" ] || fail 'retry failure changed runtime'
	cmp -s "$ACTIVE_SNAPSHOT" "$TMP/before-retry.snapshot" || fail 'retry rewrote configuration snapshot'
	[ ! -d "$LOCK_DIR" ] || fail 'failed retry retained lock'
	[ ! -e "$operation_dir/.subscription-finalization.next" ] || fail 'receipt staging retained'
	if [ "$failure" != status ]; then
		[ ! -e "$state/rollback_operation_id" ] || fail 'cache changed without durable retry identity'
		if [ "$failure" = finalization-receipt ]; then
			[ ! -e "$operation_dir/subscription-finalization.json" ] || fail 'failed receipt was published'
		else
			[ -f "$operation_dir/subscription-finalization.json" ] || fail 'pending receipt fixture missing'
		fi
		if subscription_finalization_complete 2000; then fail 'missing receipt or acknowledgment proved completion'; fi
		continue
	fi
	[ "$(cat "$state/rollback_operation_id")" = 1000 ] || fail 'retry did not finish the original cache'
	[ "$(jsonfilter -i "$operation_dir/state.json" -e '@.result')" = running ] || fail 'status failure fixture did not retain running state'
	subscription_finalization_complete 2000 || fail 'new operation could not prove its completed finalization'
	cp "$operation_dir/state.json" "$TMP/retry-state.json"
	sh "$ROOT/spike/files/spike-apply" status 2000 > "$TMP/retry-status.json"
	python3 - "$TMP/retry-status.json" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
assert (data['operation_id'], data['result'], data['action_taken']) == ('2000', 'succeeded', 'none'), data
PY
	cmp -s "$operation_dir/state.json" "$TMP/retry-state.json" || fail 'query rewrote failed status publication'
	scrub_operation_artifacts
	subscription_finalization_complete 2000 || fail 'scrubbing deleted the completion receipt'
	cp "$operation_dir/subscription-finalization.json" "$TMP/retry-receipt.json"
	for field in operation_id source_operation_id section; do
		python3 - "$TMP/retry-receipt.json" "$operation_dir/subscription-finalization.json" "$field" <<'PY'
import json, pathlib, sys
data = json.loads(pathlib.Path(sys.argv[1]).read_text())
data[sys.argv[3]] = '3000' if sys.argv[3] != 'section' else '../outside'
pathlib.Path(sys.argv[2]).write_text(json.dumps(data))
PY
		if subscription_finalization_complete 2000; then fail "$field mismatch proved completion"; fi
	done
	cp "$TMP/retry-receipt.json" "$operation_dir/subscription-finalization.json"
	operation_finished=0
	worker_cleanup
	[ "$(jsonfilter -i "$operation_dir/state.json" -e '@.result')" = succeeded ] || fail 'successful retry status repair failed'
	[ ! -s "$TMP/actions" ] || fail 'status repair repeated runtime work'
done
echo 'Subscription rollback commit tests passed (11 cache faults, durable retry, validators, deferred completion and retry receipts)'
