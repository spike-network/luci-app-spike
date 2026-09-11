#!/bin/sh
# Exercise the real functions in their conditional (errexit-disabled) context.
set -eu

ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"
if ! command -v flock >/dev/null 2>&1; then
	PATH="$PATH:$ROOT/scripts/fixtures"
	export PATH
fi
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM
SPIKE_STATE="$TMP/state"
SPIKE_ETC="$TMP/etc"
SPIKE_CONFIG="$TMP/config"
SPIKE_RUN="$TMP/run"
SPIKE_INIT="$(command -v true)"
export SPIKE_STATE SPIKE_ETC SPIKE_CONFIG SPIKE_RUN SPIKE_INIT
mkdir -p "$SPIKE_STATE" "$SPIKE_ETC" "$SPIKE_RUN"
sed '/^case "${1:-}" in/,$d' "${SPIKE_SNAPSHOT_TEST_SOURCE:-$ROOT/spike/files/spike-apply}" > "$TMP/functions.sh"
. "$TMP/functions.sh"
operation_dir="$TMP/operation"
mkdir "$operation_dir"

profile_source_fingerprint() { command printf '%s\n' "$SOURCE_FINGERPRINT"; }
write_state() { command printf '%s\n' "$1 $2" > "$TMP/result"; }
source_inputs() {
	command printf '%s\n' "config-$1" > "$SPIKE_CONFIG"
	command printf '%s\n' "effective-$1" > "$EFFECTIVE_PROFILE"
	SOURCE_FINGERPRINT="source-$1"
}

source_inputs old
# This first check also runs against the pre-fix script as a negative control.
if (
	cp() { [ "$1" != "$SPIKE_CONFIG" ] || return 1; command cp "$@"; }
	if save_active_state startup-old; then exit 1; fi
); then
	:
else
	echo 'UCI copy failure was reported as a successful snapshot save' >&2
	exit 1
fi
save_active_state startup-old
python3 - "$ACTIVE_SNAPSHOT" <<'PY'
import os
import stat
import sys
assert stat.S_IMODE(os.stat(sys.argv[1]).st_mode) == 0o600
PY
command cp "$ACTIVE_SNAPSHOT" "$TMP/old.snapshot"
load_active_state
source_inputs new
save_active_state startup-new
command cp "$ACTIVE_SNAPSHOT" "$TMP/new.snapshot"

fault() {
	[ "${INJECT:-0}" = 1 ] || return 0
	local count
	count="$(cat "$TMP/count")"
	count=$((count + 1))
	command printf '%s\n' "$count" > "$TMP/count"
	command printf '%s %s\n' "$count" "$*" >> "$TMP/steps"
	[ "$count" != "${FAIL_AT:-0}" ]
}
cp() {
	fault cp "$@" || return 1
	command cp "$@" || return 1
	if [ "${RACE_COMMIT:-0}" = 1 ] && [ "$1" = "$ACTIVE_SNAPSHOT" ]; then
		command cp "$TMP/new.snapshot" "$SPIKE_STATE/.next"
		command mv "$SPIKE_STATE/.next" "$ACTIVE_SNAPSHOT"
	fi
}
chmod() { fault chmod "$@" || return 1; command chmod "$@"; }
mkdir() { fault mkdir "$@" || return 1; command mkdir "$@"; }
mktemp() { fault mktemp "$@" || return 1; command mktemp "$@"; }
mv() { fault mv "$@" || return 1; command mv "$@"; }
tar() { fault tar "$@" || return 1; command tar "$@"; }
printf() {
	if ! fault printf "$@"; then
		# A short write followed by ENOSPC must not become a successful commit.
		command printf '%s' partial
		return 1
	fi
	command printf "$@"
}

command printf '0\n' > "$TMP/count"
: > "$TMP/steps"
INJECT=1 save_active_state startup-new
steps="$(cat "$TMP/count")"
[ "$steps" -gt 10 ]
i=1
while [ "$i" -le "$steps" ]; do
	command cp "$TMP/old.snapshot" "$ACTIVE_SNAPSHOT"
	source_inputs new
	command printf '0\n' > "$TMP/count"
	if INJECT=1 FAIL_AT="$i" record_active_state startup-new; then
		echo "snapshot step $i unexpectedly reported success" >&2
		exit 1
	fi
	cmp "$ACTIVE_SNAPSHOT" "$TMP/old.snapshot"
	[ "$(cat "$TMP/result")" = 'rolled_back failed' ]
	[ "$(cat "$SPIKE_CONFIG")" = config-old ]
	[ "$(cat "$EFFECTIVE_PROFILE")" = effective-old ]
	for stage in "$SPIKE_STATE"/.active.*; do
		[ ! -e "$stage" ] || { echo "staging leaked: $stage" >&2; exit 1; }
	done
	i=$((i + 1))
done

# A concurrent commit after the reader copies the archive cannot mix its files.
INJECT=0
FAIL_AT=0
mkdir "$TMP/reader-old" "$TMP/reader-new"
RACE_COMMIT=1 read_active_state "$TMP/reader-old"
RACE_COMMIT=0
read_active_state "$TMP/reader-new"
for version in old new; do
	dir="$TMP/reader-$version"
	[ "$(cat "$dir/active.uci")" = "config-$version" ]
	[ "$(cat "$dir/active.effective.conf")" = "effective-$version" ]
	[ "$(cat "$dir/active.fingerprint")" = "startup-$version" ]
	[ "$(cat "$dir/active.source.fingerprint")" = "source-$version" ]
done
python3 - "$TMP/reader-old" <<'PY'
import os
import stat
import sys
for name in os.listdir(sys.argv[1]):
    assert stat.S_IMODE(os.stat(os.path.join(sys.argv[1], name)).st_mode) == 0o600
PY

# Missing optional effective state must not accidentally retain the old file.
rm "$EFFECTIVE_PROFILE"
save_active_state startup-stopped
mkdir "$TMP/stopped"
read_active_state "$TMP/stopped"
[ ! -e "$TMP/stopped/active.effective.conf" ]

# A disabled baseline without an effective Profile must not retain a failed candidate.
(
	operation_dir="$TMP/stopped-operation"
	mkdir "$operation_dir"
	load_active_state
	command printf '%s\n' failed-candidate > "$EFFECTIVE_PROFILE"
	restore_active_files
	[ ! -e "$EFFECTIVE_PROFILE" ]
)

# A corrupt new snapshot must fail, not silently resurrect a legacy baseline.
command printf '%s\n' legacy > "$SPIKE_STATE/active.uci"
command printf '%s\n' invalid-archive > "$ACTIVE_SNAPSHOT"
mkdir "$TMP/corrupt"
if read_active_state "$TMP/corrupt" 2>/dev/null; then
	echo 'corrupt snapshot silently accepted' >&2
	exit 1
fi
rm "$ACTIVE_SNAPSHOT"
mkdir "$TMP/legacy"
read_active_state "$TMP/legacy"
[ "$(cat "$TMP/legacy/active.uci")" = legacy ]

# Tar members are never extracted as filesystem paths, and unexpected or
# duplicate entries must not be accepted as a committed generation.
for invalid in extra duplicate symlink; do
	mkdir "$TMP/$invalid"
	if [ "$invalid" = extra ]; then
		command printf '%s\n' data > "$TMP/reader-new/unexpected"
		command tar -cf "$ACTIVE_SNAPSHOT" -C "$TMP/reader-new" active.uci active.fingerprint active.source.fingerprint unexpected
	elif [ "$invalid" = duplicate ]; then
		command tar -cf "$ACTIVE_SNAPSHOT" -C "$TMP/reader-new" active.uci active.fingerprint active.source.fingerprint active.uci
	else
		rm "$TMP/reader-new/active.uci"
		ln -s missing "$TMP/reader-new/active.uci"
		command tar -cf "$ACTIVE_SNAPSHOT" -C "$TMP/reader-new" active.uci active.fingerprint active.source.fingerprint
	fi
	if read_active_state "$TMP/$invalid"; then
		echo "$invalid snapshot was accepted" >&2
		exit 1
	fi
done

# Candidate activation and rollback also run under if; test each required step.
source_inputs old
command printf '%s\n' candidate > "$TMP/candidate"
for action in activate restore; do
	for initialized in 0 1; do
		reset_publication() {
			command rm -rf "$SPIKE_ETC/.spike-publication"
			if [ "$initialized" = 1 ]; then activate_candidate "$TMP/candidate"; fi
			source_inputs old
			command printf '0\n' > "$TMP/count"
		}
		reset_publication
		if [ "$action" = activate ]; then
			INJECT=1 FAIL_AT=0 activate_candidate "$TMP/candidate"
		else
			INJECT=1 FAIL_AT=0 restore_active_files
		fi
		count="$(cat "$TMP/count")"
		[ "$count" -ge 5 ]
		i=1
		while [ "$i" -le "$count" ]; do
			reset_publication
			if [ "$action" = activate ]; then
				if INJECT=1 FAIL_AT="$i" activate_candidate "$TMP/candidate"; then exit 1; fi
			else
				if INJECT=1 FAIL_AT="$i" restore_active_files; then exit 1; fi
			fi
			[ "$(cat "$TMP/count")" -ge "$i" ] || { echo "publication fault $i was not reached" >&2; exit 1; }
			i=$((i + 1))
		done
	done
done

# Run the actual worker entry point, mocking only OpenWrt process/UCI boundaries.
mkdir -p "$TMP/bin" "$SPIKE_ETC/profiles" "$SPIKE_RUN/lock" "$SPIKE_RUN/operations/100-1"
command cp "$TMP/old.snapshot" "$ACTIVE_SNAPSHOT"
source_inputs new
command printf '%s\n' '[Rule]' 'FINAL,DIRECT' > "$SPIKE_ETC/profiles/fixture.conf"
command printf '1\n' > "$SPIKE_RUN/operations/100-1/started_at"
command printf '100-1\n' > "$SPIKE_RUN/lock/operation_id"
# `command -v` can see the injection function; use a clean shell's executable.
REAL_CP="$(sh -c 'command -v cp')"
export REAL_CP
cat > "$TMP/bin/cp" <<'EOF'
#!/bin/sh
if [ "${WORKER_FAIL_SAVE:-0}" = 1 ]; then
	case "${2:-}" in
	"$SPIKE_STATE"/.active.*/active.uci)
		: > "$SPIKE_RUN/snapshot-copy-failed"
		exit 1
		;;
	esac
fi
exec "$REAL_CP" "$@"
EOF
cat > "$TMP/bin/uci" <<'EOF'
#!/bin/sh
case "${3:-}" in
/proc/self/fd/3.*|/dev/fd/3.*) set -- "$1" "$2" "spike.${3#*/3.}" ;;
esac
case "$*" in
*-q\ get\ spike.main.profile) printf '%s\n' fixture.conf ;;
*-q\ get\ spike.main.enabled) printf '%s\n' 0 ;;
*) exit 1 ;;
esac
EOF
cat > "$TMP/bin/pidof" <<'EOF'
#!/bin/sh
exit 1
EOF
command chmod 0755 "$TMP/bin/"*
if PATH="$TMP/bin:$PATH" WORKER_FAIL_SAVE=1 "$ROOT/spike/files/spike-apply" _run 100-1 apply; then
	echo 'worker reported success after snapshot failure' >&2
	exit 1
fi
python3 - "$SPIKE_RUN/operations/100-1/state.json" <<'PY'
import json
import sys
with open(sys.argv[1]) as stream:
    state = json.load(stream)
assert state['phase'] == 'rolled_back', state
assert state['result'] == 'failed', state
assert state['action_taken'] == 'none', state
PY
cmp "$ACTIVE_SNAPSHOT" "$TMP/old.snapshot"
[ -f "$SPIKE_RUN/snapshot-copy-failed" ]
[ "$(cat "$SPIKE_CONFIG")" = config-new ]
[ "$(cat "$EFFECTIVE_PROFILE")" = effective-old ]
[ ! -d "$SPIKE_RUN/lock" ]
[ ! -d "$SPIKE_RUN/operations/100-1/active-baseline" ]

echo "active snapshot tests passed ($steps commit failure points, reader race, rollback and legacy)"
