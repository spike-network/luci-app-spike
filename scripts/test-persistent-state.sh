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

# Package installs and development uploads share one migration of older state.
grep -qx '	/usr/libexec/spike-state-migrate' "$ROOT/spike/Makefile" \
	|| fail 'package install does not migrate older state'
grep -qx '/usr/libexec/spike-state-migrate' "$ROOT/scripts/upload.sh" \
	|| fail 'upload does not migrate older state'
migrate() {
	SPIKE_LEGACY_CONTROL_DIR="$TMP/legacy/control" SPIKE_CONTROL_DIR="$TMP/etc/control" \
		SPIKE_LEGACY_CACHE_DIR="$TMP/legacy/cache" SPIKE_CACHE_DIR="$TMP/etc/cache" \
		sh "$ROOT/spike/files/spike-state-migrate"
}
mkdir -p "$TMP/legacy/control/core" "$TMP/legacy/control/configuration-recovery" "$TMP/legacy/cache/remote-generations"
echo legacy > "$TMP/legacy/control/active.snapshot"
echo partial > "$TMP/legacy/control/active.uci"
echo legacy > "$TMP/legacy/cache/remote-cache.json"
mkdir -p "$TMP/etc/control"
echo current > "$TMP/etc/control/active.snapshot"
migrate
[ "$(cat "$TMP/etc/control/active.snapshot")" = current ] || fail 'migration replaced newer applied state'
[ -f "$TMP/legacy/control/active.snapshot" ] || fail 'migration dropped legacy state it did not move'
[ -d "$TMP/etc/control/core" ] && [ ! -e "$TMP/legacy/control/core" ] || fail 'migration did not move Core state'
[ -d "$TMP/etc/control/configuration-recovery" ] || fail 'migration did not move the recovery journal'
[ ! -e "$TMP/etc/control/active.uci" ] || fail 'migration moved a partial legacy baseline'
[ "$(cat "$TMP/etc/cache/remote-cache.json")" = legacy ] || fail 'migration did not seed the cache'
[ "$(stat -c %a "$TMP/etc/control" 2>/dev/null || stat -f %Lp "$TMP/etc/control")" = 700 ] \
	|| fail 'migrated control state is not private'
echo newer > "$TMP/etc/cache/remote-cache.json"
migrate
[ "$(cat "$TMP/etc/cache/remote-cache.json")" = newer ] || fail 'migration reseeded a populated cache'
ls -A "$TMP/etc/control" | grep -q '^\.' && fail 'migration left a staging entry'

grep -qx '/etc/spike/control/active.snapshot' "$ROOT/spike/files/spike.upgrade" \
	|| fail 'sysupgrade does not keep the applied snapshot'
if grep -q '/etc/spike/cache' "$ROOT/spike/files/spike.upgrade"; then fail 'sysupgrade keeps the cache'; fi
echo 'persistent state tests passed'
