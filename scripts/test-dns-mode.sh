#!/bin/sh

set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM

extra_command() { :; }
config_list_foreach() { :; }
config_foreach() { :; }
uci() {
	case "$*" in
	*spike.main.dns_mode*) printf '%s\n' "${DNS_MODE:-profile}" ;;
	*) return 1 ;;
	esac
}

# shellcheck disable=SC1090
. "$ROOT/spike/files/spike.init"

SPIKE_ETC="$TMP/etc"
PROFILE_DIR="$SPIKE_ETC/profiles"
CACHE_DIR="$TMP/cache"
STATE_DIR="$TMP/state"
RUNTIME_DIR="$TMP/run"
LOG_DIR="$TMP/log"
LOG_FILE="$LOG_DIR/spike.log"
mkdir -p "$PROFILE_DIR"

SOURCE="$PROFILE_DIR/source.conf"
cat > "$SOURCE" <<'EOF'
[General]
hijack-dns = 192.0.2.53:53
always-real-ip = *.local

[Rule]
FINAL,DIRECT
EOF
cp "$SOURCE" "$TMP/source.before"

DNS_MODE=profile prepare_run_profile "$SOURCE" "mock-user:mock-pass" tproxy "$TMP/profile.conf" >/dev/null
grep -Fx 'always-real-ip = *.local' "$TMP/profile.conf" >/dev/null
grep -Fx 'hijack-dns = *:5353,[::]:5353' "$TMP/profile.conf" >/dev/null

DNS_MODE=fake-ip prepare_run_profile "$SOURCE" "mock-user:mock-pass" tproxy "$TMP/fake-ip.conf" >/dev/null
if grep -qi '^[[:space:]]*always-real-ip[[:space:]]*=' "$TMP/fake-ip.conf"; then
	echo 'fake-ip mode retained always-real-ip' >&2
	exit 1
fi

DNS_MODE=redir-host prepare_run_profile "$SOURCE" "mock-user:mock-pass" tproxy "$TMP/redir-host.conf" >/dev/null
[ "$(grep -ci '^[[:space:]]*always-real-ip[[:space:]]*=' "$TMP/redir-host.conf")" -eq 1 ]
grep -Fx 'always-real-ip = *' "$TMP/redir-host.conf" >/dev/null

cmp "$SOURCE" "$TMP/source.before"

GENERAL_OVERRIDE_FILE="$TMP/overrides"
: > "$GENERAL_OVERRIDE_FILE"
append_general_override 'always-real-ip=example.test'
[ "$GENERAL_OVERRIDE_INVALID" -eq 1 ]
