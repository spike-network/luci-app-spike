#!/bin/sh
# Run the real check entry point from an unrelated, owned working directory.
set -eu
ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"
if ! command -v ucode >/dev/null 2>&1; then
	echo 'skip check output regression (native ucode is not installed)'
	exit 0
fi
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM
printf '%s\n' 'caller-owned output' > "$TMP/expected"
cp "$TMP/expected" "$TMP/uc.out"
if (cd "$TMP"; sh "$ROOT/scripts/check.sh") > "$TMP/check.log" 2>&1; then
	cat "$TMP/check.log"
else
	cat "$TMP/check.log" >&2
	exit 1
fi
grep -Fx 'ok  ucode -c luci.spike' "$TMP/check.log" >/dev/null
if ! cmp -s "$TMP/expected" "$TMP/uc.out"; then
	echo 'FAIL: check.sh overwrote the caller working directory output' >&2
	exit 1
fi
echo 'check.sh preserved caller-owned uc.out with native compilation enabled'
