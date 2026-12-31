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
	*spike.main.dns_mode*) printf '%s\n' "${DESIRED_DNS_MODE:-${DNS_MODE:-profile}}" ;;
	*) return 1 ;;
	esac
}
config_get() {
	[ "$2.$3" = main.dns_mode ] || return 1
	eval "$1=\${DNS_MODE:-profile}"
}

# shellcheck disable=SC1090
. "$ROOT/spike/files/spike.init"

SPIKE_APPLY="${SPIKE_APPLY_TEST_BIN:?}"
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

# A saved UCI edit must not override the configuration already loaded for startup.
DNS_MODE=fake-ip DESIRED_DNS_MODE=redir-host prepare_run_profile "$SOURCE" "mock-user:mock-pass" tproxy "$TMP/frozen.conf" >/dev/null
if grep -qi '^[[:space:]]*always-real-ip[[:space:]]*=' "$TMP/frozen.conf"; then
	echo 'renderer consumed desired DNS mode instead of the loaded startup configuration' >&2
	exit 1
fi

cmp "$SOURCE" "$TMP/source.before"

printf 'rules:\n  - MATCH,DIRECT\n' > "$TMP/yaml.conf"
cp "$TMP/yaml.conf" "$TMP/yaml.before"
prepare_run_profile "$TMP/yaml.conf" mock-auth none "$TMP/rendered.conf" >/dev/null
cmp "$TMP/yaml.conf" "$TMP/yaml.before"
grep -Fx 'FINAL,DIRECT' "$TMP/rendered.conf" >/dev/null
printf '[ General ] # mock\r\nhttp-listen = 192.0.2.1:80\r\n[Proxy] ; mock\nhttp-listen = direct\n[Rule] // mock\nFINAL,http-listen\n' > "$TMP/ini.conf"
prepare_run_profile "$TMP/ini.conf" mock-auth none "$TMP/rendered.conf" >/dev/null
grep -Fx 'http-listen = direct' "$TMP/rendered.conf" >/dev/null
! grep -F '192.0.2.1:80' "$TMP/rendered.conf" >/dev/null || exit 1
printf 'rules: [mock-invalid\n' > "$TMP/yaml.conf"
if prepare_run_profile "$TMP/yaml.conf" mock-auth none "$TMP/invalid.conf" >/dev/null 2>&1; then
	exit 1
fi
[ ! -e "$TMP/invalid.conf" ]

# The renderer is called in conditionals; a failed source read must not become
# a successful General-only candidate through the last process in a pipeline.
for unreadable in "$TMP/missing.conf" "$TMP"; do
	if prepare_run_profile "$unreadable" "mock-user:mock-pass" none "$TMP/rejected.conf" >/dev/null 2>&1; then
		echo 'renderer accepted an unreadable Profile source' >&2
		exit 1
	fi
	[ ! -e "$TMP/rejected.conf" ]
done

GENERAL_OVERRIDE_FILE="$TMP/overrides"
: > "$GENERAL_OVERRIDE_FILE"
append_general_override 'always-real-ip=example.test'
[ "$GENERAL_OVERRIDE_INVALID" -eq 1 ]

# Exercise a source disappearing after the initial regular-file check.
cp "$SOURCE" "$TMP/racing-source.conf"
build_general_overrides() {
	: > "$1"
	rm -f "$TMP/racing-source.conf"
}
if prepare_run_profile "$TMP/racing-source.conf" "mock-user:mock-pass" none "$TMP/racing.conf" >/dev/null 2>&1; then
	echo 'renderer ignored a source read failure after validation' >&2
	exit 1
fi
[ ! -e "$TMP/racing.conf" ]
