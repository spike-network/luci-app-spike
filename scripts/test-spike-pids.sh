#!/bin/sh
# Lifecycle checks must not mistake init script processes for the runtime.
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
SPIKE_STATE="$TMP/state"
SPIKE_RUN="$TMP/run"
SPIKE_ETC="$TMP/etc"
SPIKE_PROC="$TMP/proc"
export SPIKE_STATE SPIKE_RUN SPIKE_ETC SPIKE_PROC
sed '/^case "${1:-}" in/,$d' "$ROOT/spike/files/spike-apply" > "$TMP/functions.sh"
. "$TMP/functions.sh"

fail() { echo "FAIL: $*" >&2; exit 1; }
pidof() { [ -n "$FAKE_PIDS" ] || return 1; printf '%s\n' "$FAKE_PIDS"; }
process() { mkdir -p "$SPIKE_PROC/$1"; [ -z "$2" ] || ln -s "$2" "$SPIKE_PROC/$1/exe"; }

process "$$" /bin/busybox
process 11 /bin/busybox
process 22 '/usr/bin/spike (deleted)'
process 33 ''

FAKE_PIDS="11"
if is_running; then fail 'an init script process counted as the runtime'; fi
if active_listener_owner_pid >/dev/null; then fail 'an init script process owned the listener'; fi

FAKE_PIDS="11 22"
is_running || fail 'the runtime was not detected next to an init script process'
[ "$(active_listener_owner_pid)" = 22 ] || fail 'the listener owner was not the runtime'

# An unreadable executable is kept, so a stop is never reported early.
FAKE_PIDS="11 33"
[ "$(spike_pids)" = 33 ] || fail "unreadable process was dropped: $(spike_pids || true)"

FAKE_PIDS=""
if is_running; then fail 'no process counted as running'; fi

echo 'spike pid tests passed'
