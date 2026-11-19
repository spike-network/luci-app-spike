#!/bin/sh
# Run production lifecycle functions in their real conditional call context.
set -eu

ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM
SPIKE_STATE="$TMP/state"
SPIKE_RUN="$TMP/run"
SPIKE_ETC="$TMP/etc"
SPIKE_BINARY="$TMP/bin/spike"
SPIKE_CONFIG="$TMP/config"
export SPIKE_STATE SPIKE_RUN SPIKE_ETC SPIKE_BINARY SPIKE_CONFIG
sed '/^case "${1:-}" in/,$d' "$ROOT/spike/files/spike-apply" > "$TMP/functions.sh"
. "$TMP/functions.sh"

fail() { echo "FAIL: $*" >&2; exit 1; }
# The journal describes the installed binary, so it must outlive the in-memory state.
[ "$CORE_STATE" = "$SPIKE_ETC/core" ] || fail "Core state is not kept with persistent configuration: $CORE_STATE"
fault() {
	case " ${FAULTS:-} " in
	*" $1 "*) command printf '%s\n' "$1" >> "$TMP/hits"; return 1 ;;
	esac
}
mkdir() {
	case "${3:-}" in
	*/.recovery-next) fault prepare-directory || return 1 ;;
	esac
	command mkdir "$@"
}
printf() {
	local count
	count="$(cat "$TMP/writes")"
	count=$((count + 1))
	command printf '%s\n' "$count" > "$TMP/writes"
	if ! fault "prepare-write-$count"; then
		command printf '%s' partial
		return 1
	fi
	command printf "$@"
}
cp() {
	case "$2" in
	*/.recovery-next/previous) fault prepare-copy || return 1 ;;
	"$SPIKE_BINARY.new."*) fault install-copy || return 1 ;;
	"$SPIKE_BINARY.restore."*) fault restore-copy || return 1 ;;
	"$CORE_ROLLBACK.tmp."*) fault rollback-copy || return 1 ;;
	esac
	command cp "$@"
}
ln() {
	case "$2" in
	"$CORE_ROLLBACK.tmp."*) fault rollback-copy || return 1 ;;
	esac
	command ln "$@"
}
chmod() {
	case "$2" in
	*/.recovery-next/previous) fault prepare-mode || return 1 ;;
	"$SPIKE_BINARY.new."*) fault install-mode || return 1 ;;
	"$SPIKE_BINARY.restore."*) fault restore-mode || return 1 ;;
	"$CORE_ROLLBACK.tmp."*) fault rollback-mode || return 1 ;;
	esac
	command chmod "$@"
}
mv() {
	case "$1" in
	*/.recovery-next) fault prepare-publish || return 1 ;;
	"$SPIKE_BINARY.new."*) fault install-publish || return 1 ;;
	"$SPIKE_BINARY.restore."*) fault restore-publish || return 1 ;;
	"$CORE_ROLLBACK.tmp."*) fault rollback-publish || return 1 ;;
	esac
	command mv "$@"
}
rm() {
	case "${2:-}" in
	"$CORE_RECOVERY") fault journal-remove || return 1 ;;
	"$SPIKE_BINARY.new."*) fault staging-remove || return 1 ;;
	esac
	command rm "$@"
}
sync() { fault install-sync; }
is_running() { [ "$(cat "$TMP/running")" = 1 ]; }
run_init_action() {
	fault "service-$1" || return 1
	command printf '%s\n' "$1" >> "$TMP/service-actions"
	case "$1" in
	stop) command printf '0\n' > "$TMP/running" ;;
	start) command printf '1\n' > "$TMP/running" ;;
	esac
}
wait_stopped() { fault wait-stopped; }
wait_ready() { fault wait-ready; }
ready_timeout() { echo 10; }
write_state() { command printf '%s %s\n' "$1" "$2" > "$TMP/result"; command printf '%s\n' "$3" > "$TMP/message"; }
render_candidate() { echo candidate-profile > "$1"; }
core_check_candidate() { :; }
core_capture_preflight() { :; }
core_doctor_preflight() { fault doctor; }
core_download_candidate() {
	echo download >> "$TMP/downloads"
	core_candidate_bin="$TMP/new"
}

reset_fixture() {
	FAULTS=""
	command rm -rf "$SPIKE_STATE" "$SPIKE_RUN" "$TMP/bin" "$CORE_STATE"
	mkdir -p "$SPIKE_STATE" "$CORE_STATE" "$OPERATIONS_DIR" "$TMP/bin" "$SPIKE_ETC"
	operation_id=1000
	operation_dir="$OPERATIONS_DIR/$operation_id"
	mkdir "$operation_dir"
	command printf '#!/bin/sh\necho old-core\n' > "$TMP/old"
	command printf '#!/bin/sh\necho new-core\n' > "$TMP/new"
	command cp "$TMP/old" "$SPIKE_BINARY"
	command chmod 0755 "$SPIKE_BINARY" "$TMP/new"
	command printf 'applied-options\n' > "$ACTIVE_UCI"
	command printf 'applied-profile\n' > "$ACTIVE_EFFECTIVE"
	command cp "$ACTIVE_EFFECTIVE" "$EFFECTIVE_PROFILE"
	CONFIGURATION_INPUT=""
	command printf '1\n' > "$TMP/running"
	: > "$TMP/hits"
	: > "$TMP/service-actions"
	: > "$TMP/downloads"
	: > "$TMP/result"
	command printf '0\n' > "$TMP/writes"
	operation_finished=0
	core_stopped=0
	core_replaced=0
	core_was_running=1
}
assert_old() { cmp -s "$TMP/old" "$SPIKE_BINARY" || fail 'old Core was not restored'; }
assert_journal() {
	[ -d "$CORE_RECOVERY" ] || fail 'recovery journal was lost'
	cmp -s "$TMP/old" "$CORE_RECOVERY/previous" || fail 'recovery copy was changed'
}
assert_no_staging() {
	for path in "$SPIKE_BINARY".new.* "$SPIKE_BINARY".restore.* "$CORE_ROLLBACK".tmp.*; do
		[ ! -e "$path" ] || fail "staging survived: $path"
	done
}
prepare_interrupted() {
	core_prepare_recovery
	core_mark mutation-intent
	command cp "$TMP/new" "$SPIKE_BINARY"
	core_stopped=1
	core_replaced=1
}

reset_fixture
operation_action=core-install
if run_core_install 1.2.3; then :; else fail 'successful install failed'; fi
grep -q '^Core installed successfully: ' "$TMP/message" || fail "install reported: $(cat "$TMP/message")"
cmp -s "$TMP/new" "$SPIKE_BINARY" || fail 'candidate was not installed'
cmp -s "$TMP/old" "$CORE_ROLLBACK" || fail 'rollback version missing'
[ ! -e "$CORE_RECOVERY" ] || fail 'successful journal was not cleaned'
assert_no_staging
operation_action=core-rollback
if run_core_rollback; then :; else fail 'ordinary rollback failed'; fi
grep -q '^Core rolled back successfully: ' "$TMP/message" || fail "rollback reported: $(cat "$TMP/message")"
operation_action=""
assert_old
cmp -s "$TMP/new" "$CORE_ROLLBACK" || fail 'rollback toggle lost the newer version'

for point in prepare-directory prepare-copy prepare-mode prepare-write-1 prepare-write-2 prepare-write-3 prepare-write-4 prepare-publish doctor install-copy install-mode install-sync install-publish rollback-copy rollback-mode rollback-publish; do
	reset_fixture
	FAULTS="$point"
	if run_core_install 1.2.3; then fail "$point was reported successful"; fi
	[ -s "$TMP/hits" ] || fail "$point was not reached"
	assert_old
	[ "$(cat "$TMP/running")" = 1 ] || fail "$point did not restart the old runtime"
	[ ! -e "$CORE_RECOVERY" ] || fail "$point left a recovered journal"
	[ ! -e "$CORE_STATE/.recovery-next" ] || fail "$point left preparation staging"
	assert_no_staging
done

for point in service-stop wait-stopped; do
	reset_fixture
	FAULTS="$point"
	if run_core_install 1.2.3; then fail "$point install was reported successful"; fi
	[ -s "$TMP/hits" ] || fail "$point install was not reached"
	[ "$(cat "$TMP/result")" = 'rollback_failed failed' ] || fail "$point recovery failure missing"
	assert_journal
	FAULTS=""
	if run_core_rollback; then :; else fail "$point service recovery retry failed"; fi
	assert_old
done

# Once the previous Core is back, a runtime which does not come up is reported,
# but it must not keep a journal which blocks every later operation.
for point in service-start wait-ready; do
	reset_fixture
	FAULTS="$point"
	if run_core_install 1.2.3; then fail "$point install was reported successful"; fi
	[ "$(cat "$TMP/result")" = 'rolled_back failed' ] || fail "$point reported: $(cat "$TMP/result")"
	grep -q 'previous Core was restored, but Spike did not become ready' "$TMP/message" || fail "$point message: $(cat "$TMP/message")"
	assert_old
	[ ! -e "$CORE_RECOVERY" ] || fail "$point kept the journal after restoring the previous Core"
	assert_no_staging

	reset_fixture
	prepare_interrupted
	operation_id=2000
	FAULTS="$point"
	if run_core_rollback; then fail "$point recovery was reported successful"; fi
	[ "$(cat "$TMP/result")" = 'failed failed' ] || fail "$point recovery reported: $(cat "$TMP/result")"
	grep -q 'previous Core was restored, but Spike did not become ready' "$TMP/message" || fail "$point recovery message: $(cat "$TMP/message")"
	assert_old
	[ ! -e "$CORE_RECOVERY" ] || fail "$point recovery kept the journal after restoring the previous Core"
	assert_no_staging
done

# Faults in recovery must retain the only old copy, including after history pruning.
for point in staging-remove service-stop wait-stopped restore-copy restore-mode restore-publish; do
	reset_fixture
	prepare_interrupted
	FAULTS="$point"
	if core_restore_runtime; then fail "$point recovery was reported successful"; fi
	[ -s "$TMP/hits" ] || fail "$point recovery was not reached"
	assert_journal
	[ "$core_stopped" = 1 ] || fail "$point cleared recovery flags"
	scrub_operation_artifacts
	prune_operations different-operation
	assert_journal
	if run_core_install 1.2.4; then fail 'install replaced a pending recovery'; fi
	[ ! -s "$TMP/downloads" ] || fail 'pending recovery admitted a download'
	FAULTS=""
	operation_id=2000
	operation_dir="$OPERATIONS_DIR/$operation_id"
	mkdir "$operation_dir"
	if run_core_rollback; then :; else fail "$point recovery retry failed"; fi
	assert_old
	[ "$(cat "$TMP/running")" = 1 ] || fail 'retry lost original running state'
	[ ! -e "$CORE_RECOVERY" ] || fail 'retry left pending recovery'
	assert_no_staging
done

# Cleanup failure after a published terminal outcome is not another failed install.
reset_fixture
FAULTS=journal-remove
if run_core_install 1.2.3; then :; else fail 'post-commit cleanup failed the installation'; fi
[ "$(cat "$TMP/result")" = 'committed succeeded' ] || fail 'committed installation lost success'
assert_journal
[ -f "$CORE_RECOVERY/committed" ] || fail 'committed marker was lost'
command cp "$TMP/service-actions" "$TMP/committed-actions"
FAULTS=""
if run_core_rollback; then :; else fail 'committed cleanup retry failed'; fi
cmp -s "$TMP/new" "$SPIKE_BINARY" || fail 'cleanup retry rolled back committed install'
cmp -s "$TMP/committed-actions" "$TMP/service-actions" || fail 'cleanup retry restarted runtime'
[ ! -e "$CORE_RECOVERY" ] || fail 'cleanup retry retained journal'

reset_fixture
FAULTS='install-publish restore-copy'
if run_core_install 1.2.3; then fail 'failed install and failed rollback succeeded'; fi
[ "$(cat "$TMP/result")" = 'rollback_failed failed' ] || fail 'missing rollback failure status'
assert_journal
scrub_operation_artifacts
assert_journal
FAULTS=""
if run_core_rollback; then :; else fail 'explicit recovery failed'; fi
assert_old

# A stopped installation stays stopped. First-install failure removes the candidate.
for original in stopped absent; do
	reset_fixture
	command printf '0\n' > "$TMP/running"
	core_was_running=0
	[ "$original" != absent ] || command rm "$SPIKE_BINARY"
	prepare_interrupted
	if core_restore_runtime; then :; else fail "$original recovery failed"; fi
	if [ "$original" = absent ]; then
		[ ! -e "$SPIKE_BINARY" ] || fail 'first-install recovery retained candidate'
	else
		assert_old
	fi
	[ "$(cat "$TMP/running")" = 0 ] || fail 'recovery started originally stopped runtime'
done

# Invalid metadata cannot authorize stop or replacement of the current runtime.
for invalid in missing-copy invalid-state invalid-pid symlink-copy; do
	reset_fixture
	prepare_interrupted
	case "$invalid" in
	missing-copy) command rm "$CORE_RECOVERY/previous" ;;
	invalid-state) echo invalid > "$CORE_RECOVERY/was-running" ;;
	invalid-pid) echo invalid > "$CORE_RECOVERY/worker-pid" ;;
	symlink-copy) command rm "$CORE_RECOVERY/previous"; ln -s "$TMP/old" "$CORE_RECOVERY/previous" ;;
	esac
	if core_restore_runtime; then fail "$invalid journal accepted"; fi
	[ ! -s "$TMP/service-actions" ] || fail "$invalid stopped runtime"
	cmp -s "$TMP/new" "$SPIKE_BINARY" || fail "$invalid changed binary"
	[ -d "$CORE_RECOVERY" ] || fail "$invalid journal was deleted"
done

# Corrupt marker files cannot suppress rollback or authorize service changes.
for marker in mutation-intent committed restored; do
	for invalid in empty malformed symlink directory; do
		reset_fixture
		prepare_interrupted
		command rm -f "$CORE_RECOVERY/$marker"
		case "$invalid" in
		empty) : > "$CORE_RECOVERY/$marker" ;;
		malformed) echo not-an-operation > "$CORE_RECOVERY/$marker" ;;
		symlink) echo 1000 > "$TMP/foreign"; ln -s "$TMP/foreign" "$CORE_RECOVERY/$marker" ;;
		directory) mkdir "$CORE_RECOVERY/$marker" ;;
		esac
		if core_restore_runtime; then fail "$marker/$invalid was accepted"; fi
		[ ! -s "$TMP/service-actions" ] || fail "$marker/$invalid changed the service"
		cmp "$SPIKE_BINARY" "$TMP/new"
		assert_journal
	done
done
for marker in mutation-intent committed; do
	reset_fixture
	prepare_interrupted
	echo 2000 > "$CORE_RECOVERY/$marker"
	if core_restore_runtime; then fail "$marker accepted another operation ID"; fi
	[ ! -s "$TMP/service-actions" ] || fail 'foreign marker changed the service'
done

# Committed and pre-mutation journals only clean owned staging, never revert Core.
for state in committed prepared; do
	reset_fixture
	core_prepare_recovery
	if [ "$state" = committed ]; then
		core_mark mutation-intent
		core_mark committed
	fi
	command cp "$TMP/new" "$SPIKE_BINARY"
	echo 42 > "$CORE_RECOVERY/worker-pid"
	: > "$SPIKE_BINARY.new.42"
	: > "$SPIKE_BINARY.restore.42"
	: > "$CORE_ROLLBACK.tmp.42"
	: > "$SPIKE_BINARY.new.43"
	if core_restore_runtime; then :; else fail "$state cleanup failed"; fi
	cmp -s "$TMP/new" "$SPIKE_BINARY" || fail "$state reverted current Core"
	[ ! -s "$TMP/service-actions" ] || fail "$state touched runtime"
	[ -e "$SPIKE_BINARY.new.43" ] || fail 'cleanup removed unowned staging'
	[ ! -e "$SPIKE_BINARY.new.42" ] || fail 'cleanup missed old worker staging'
	[ ! -e "$SPIKE_BINARY.restore.42" ] || fail 'cleanup missed old restore staging'
	[ ! -e "$CORE_ROLLBACK.tmp.42" ] || fail 'cleanup missed old rollback staging'
done

reset_fixture
mkdir "$OPERATIONS_DIR/100"
command cp "$TMP/old" "$OPERATIONS_DIR/100/core-previous"
for id in $(seq 101 130); do mkdir "$OPERATIONS_DIR/$id"; done
prune_operations 1000
cmp -s "$TMP/old" "$OPERATIONS_DIR/100/core-previous" || fail 'legacy recovery was pruned'
# Recovery requested by the init script starts a service the journal saw stopped.
for journal in interrupted committed; do
	reset_fixture
	core_was_running=0
	command printf '0\n' > "$TMP/running"
	prepare_interrupted
	[ "$journal" = interrupted ] || core_mark committed
	core_stopped=0
	core_replaced=0
	operation_id=2000
	# A prefix assignment on a function call may persist in POSIX shells.
	SPIKE_CORE_RECOVERY_START=1
	if run_core_rollback; then :; else fail "$journal init recovery failed"; fi
	unset SPIKE_CORE_RECOVERY_START
	[ "$(cat "$TMP/running")" = 1 ] || fail "$journal init recovery did not start Spike"
	[ "$(tail -n 1 "$TMP/service-actions")" = start ] || fail "$journal init recovery did not end with start"
	[ ! -e "$CORE_RECOVERY" ] || fail "$journal init recovery kept the journal"
	if [ "$journal" = interrupted ]; then assert_old; else cmp -s "$TMP/new" "$SPIKE_BINARY" || fail 'committed Core was replaced'; fi
done
reset_fixture
core_was_running=0
command printf '0\n' > "$TMP/running"
prepare_interrupted
operation_id=2000
if run_core_rollback; then :; else fail 'manual recovery failed'; fi
[ "$(cat "$TMP/running")" = 0 ] || fail 'manual recovery started a service the journal saw stopped'
reset_fixture
core_was_running=0
command printf '0\n' > "$TMP/running"
prepare_interrupted
operation_id=2000
FAULTS=wait-ready
SPIKE_CORE_RECOVERY_START=1
if run_core_rollback; then fail 'unready start after recovery was reported successful'; fi
unset SPIKE_CORE_RECOVERY_START
grep -q '^failed failed' "$TMP/result" || fail "unready start reported: $(cat "$TMP/result")"
assert_old
[ ! -e "$CORE_RECOVERY" ] || fail 'restored journal was kept after an unready start'
echo 'Core recovery tests passed'
