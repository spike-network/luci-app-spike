#!/bin/sh
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
SPIKE_STATE="$TMP/state"
SPIKE_RUN="$TMP/run"
SPIKE_ETC="$TMP/etc"
export SPIKE_STATE SPIKE_RUN SPIKE_ETC
sed '/^case "${1:-}" in/,$d' "$ROOT/spike/files/spike-apply" > "$TMP/functions.sh"
. "$TMP/functions.sh"

fail() { echo "FAIL: $*" >&2; exit 1; }

ready_value=""
configuration_uci() { printf '%s\n' "$ready_value"; }
check_ready() {
	ready_value="$1"
	actual="$(ready_timeout 2>"$TMP/stderr")"
	[ "$actual" = "$2" ] || fail "ready_timeout '$1': expected $2, got $actual"
	[ ! -s "$TMP/stderr" ] || fail "ready_timeout '$1' wrote to stderr: $(cat "$TMP/stderr")"
}
check_ready 120 120
check_ready 10 10
check_ready 600 600
check_ready 9 120
check_ready 601 120
check_ready "" 120
check_ready 0x20 120
check_ready 9223372036854775808 120
check_ready 99999999999999999999 120

stub_rollback=""
stub_holdoff=""
uci() {
	case "$3" in
	luci.apply.rollback) printf '%s\n' "$stub_rollback" ;;
	luci.apply.holdoff) printf '%s\n' "$stub_holdoff" ;;
	*) return 1 ;;
	esac
}
check_uci() {
	stub_rollback="$1"
	stub_holdoff="$2"
	actual="$(uci_apply_timeout 2>"$TMP/stderr")"
	[ "$actual" = "$3" ] || fail "uci_apply_timeout '$1+$2': expected $3, got $actual"
	[ ! -s "$TMP/stderr" ] || fail "uci_apply_timeout '$1+$2' wrote to stderr: $(cat "$TMP/stderr")"
}
check_uci 90 4 109
check_uci 285 0 300
check_uci 286 0 120
check_uci "" "" 109
check_uci 99999999999999999999 4 109
check_uci 90 99999999999999999999 109

echo "apply timeout tests passed"
