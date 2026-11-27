#!/bin/sh
# The applied snapshot, recovery journals and remote resource cache decide the
# next boot, so none of them may live on the in-memory /var tree.
set -eu

ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM
fail() { echo "FAIL: $*" >&2; exit 1; }

# The Rust coordinator's paths are exercised in the spike-apply integration tests.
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
	"$ROOT/spike/files/spike-apply-launch" "$ROOT/spike/files/spike.init" "$ROOT/spike/files/spike-ctl" \
	"$ROOT/spike/files/spike-gateway-guard" "$ROOT/spike/files/uci-defaults/99_spike" \
	"$ROOT/luci-app-spike/root/usr/share/rpcd/ucode/luci.spike" "$ROOT/scripts/upload.sh"; then
	fail 'a shipped file still uses in-memory control or cache state'
fi

# Package installs and development uploads share one migration of older state.
grep -qx '	/usr/libexec/spike-state-migrate' "$ROOT/spike/Makefile" \
	|| fail 'package install does not migrate older state'
grep -Eq '(^|[[:space:]])/usr/libexec/spike-state-migrate([[:space:];]|$)' "$ROOT/scripts/upload.sh" \
	|| fail 'upload does not migrate older state'
migrate() {
	SPIKE_LEGACY_CONTROL_DIR="$TMP/legacy/control" SPIKE_CONTROL_DIR="$TMP/etc/control" \
		SPIKE_LEGACY_CACHE_DIR="$TMP/legacy/cache" SPIKE_CACHE_DIR="$TMP/etc/cache" \
		sh "$ROOT/spike/files/spike-state-migrate"
}
mkdir -p "$TMP/legacy/control/core" "$TMP/legacy/control/configuration-recovery" "$TMP/legacy/cache/remote-generations"
echo journal > "$TMP/legacy/control/core/journal"
echo legacy > "$TMP/legacy/control/active.snapshot"
echo partial > "$TMP/legacy/control/active.uci"
echo legacy > "$TMP/legacy/cache/remote-cache.json"
mkdir -p "$TMP/etc/control/.core.next"
echo stale > "$TMP/etc/control/.core.next/stale"
echo current > "$TMP/etc/control/active.snapshot"
# A dangling symlink in the destination must not be replaced or followed.
mkdir -p "$TMP/legacy/control/profile-recovery"
echo recovery > "$TMP/legacy/control/profile-recovery/marker"
ln -s "$TMP/missing-target" "$TMP/etc/control/profile-recovery"
migrate
[ "$(cat "$TMP/etc/control/active.snapshot")" = current ] || fail 'migration replaced newer applied state'
[ -f "$TMP/legacy/control/active.snapshot" ] || fail 'migration dropped legacy state it did not move'
[ -d "$TMP/etc/control/core" ] && [ ! -e "$TMP/legacy/control/core" ] || fail 'migration did not move Core state'
[ -f "$TMP/etc/control/core/journal" ] || fail 'migration lost Core journal contents'
[ ! -e "$TMP/etc/control/core/core" ] || fail 'interrupted .next directory caused nested core/core'
[ ! -e "$TMP/etc/control/core/stale" ] || fail 'stale .next contents survived migration'
[ -d "$TMP/etc/control/configuration-recovery" ] || fail 'migration did not move the recovery journal'
[ -L "$TMP/etc/control/profile-recovery" ] && [ ! -e "$TMP/missing-target" ] \
	&& [ -f "$TMP/legacy/control/profile-recovery/marker" ] \
	|| fail 'migration overwrote or followed a dangling symlink'
rm -f "$TMP/etc/control/profile-recovery"
# A failed migration cleans up its .next staging directory and preserves legacy state.
mkdir -p "$TMP/fail-bin"
cat > "$TMP/fail-bin/mv" <<'EOF'
#!/bin/sh
exit 1
EOF
chmod +x "$TMP/fail-bin/mv"
if (PATH="$TMP/fail-bin:$PATH" migrate) 2>/dev/null; then
	fail 'migration succeeded despite mv failure'
fi
[ ! -e "$TMP/etc/control/.profile-recovery.next" ] || fail 'failed migration left .next staging entry'
[ -f "$TMP/legacy/control/profile-recovery/marker" ] || fail 'failed migration removed legacy state'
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
