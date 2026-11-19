#!/bin/sh
# The applied snapshot, recovery journals and remote resource cache decide the
# next boot, so none of them may live on the in-memory /var tree.
set -eu

ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM
fail() { echo "FAIL: $*" >&2; exit 1; }

sed '/^case "${1:-}" in/,$d' "$ROOT/spike/files/spike-apply" > "$TMP/apply.sh"
(
	unset SPIKE_STATE SPIKE_STATE_ROOT SPIKE_CACHE SPIKE_ETC
	. "$TMP/apply.sh"
	[ "$SPIKE_STATE" = /etc/spike/control ] || fail "apply control state: $SPIKE_STATE"
	[ "$CORE_STATE" = /etc/spike/control/core ] || fail "apply Core state: $CORE_STATE"
	[ "$SPIKE_CACHE" = /etc/spike/cache ] || fail "apply cache: $SPIKE_CACHE"
	[ "$SPIKE_STATE_ROOT" = /var/lib/spike ] || fail "apply runtime state root: $SPIKE_STATE_ROOT"
)
(
	extra_command() { :; }
	. "$ROOT/spike/files/spike.init"
	[ "$CACHE_DIR" = /etc/spike/cache ] || fail "init cache: $CACHE_DIR"
	[ "$CONTROL_DIR" = /etc/spike/control ] || fail "init control state: $CONTROL_DIR"
)
for file in spike-ctl spike-gateway-guard; do
	(
		unset SPIKE_CACHE_DIR
		value="$(sed -n 's/^CACHE_DIR="\${SPIKE_CACHE_DIR:-\(.*\)}"$/\1/p' "$ROOT/spike/files/$file")"
		[ "$value" = /etc/spike/cache ] || fail "$file cache: $value"
	)
done
# Only the package migration may still name the legacy in-memory locations.
if grep -n '/var/cache/spike\|/var/lib/spike/control' \
	"$ROOT/spike/files/spike-apply" "$ROOT/spike/files/spike.init" "$ROOT/spike/files/spike-ctl" \
	"$ROOT/spike/files/spike-gateway-guard" "$ROOT/spike/files/uci-defaults/99_spike" \
	"$ROOT/luci-app-spike/root/usr/share/rpcd/ucode/luci.spike" "$ROOT/scripts/upload.sh"; then
	fail 'a shipped file still uses in-memory control or cache state'
fi
grep -qx '/etc/spike/control/active.snapshot' "$ROOT/spike/files/spike.upgrade" \
	|| fail 'sysupgrade does not keep the applied snapshot'
if grep -q '/etc/spike/cache' "$ROOT/spike/files/spike.upgrade"; then fail 'sysupgrade keeps the cache'; fi
echo 'persistent state tests passed'
