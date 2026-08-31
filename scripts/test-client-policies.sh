#!/bin/sh

set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM

extra_command() { :; }
config_list_foreach() { :; }
config_foreach() { "$1" client_one; }
config_get_bool() {
	eval "$1=1"
}
config_get() {
	case "$3" in
	source) value="192.0.2.8/32" ;;
	policy) value="${CLIENT_POLICY_VALUE:-Proxy}" ;;
	*) value="" ;;
	esac
	eval "$1=\$value"
}
uci() {
	case "$*" in
	*spike.main.dns_mode*) printf '%s\n' profile ;;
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
[Proxy]
Edge = direct
[Proxy Group]
Proxy = select, Edge
[Rule]
FINAL,DIRECT
EOF

prepare_run_profile "$SOURCE" "mock-user:mock-pass" none "$TMP/candidate.conf" >/dev/null
grep -Fx '[Module]' "$TMP/candidate.conf" >/dev/null
grep -Fx 'Spike-LAN-Client-Policies = Spike-LAN-Client-Policies.sgmodule' "$TMP/candidate.conf" >/dev/null
MODULE="$STATE_DIR/modules/Spike-LAN-Client-Policies.sgmodule"
grep -Fx '#!spike-managed-client-policy=true' "$MODULE" >/dev/null
grep -Fx 'SRC-IP,192.0.2.8/32,Proxy' "$MODULE" >/dev/null

CLIENT_POLICY_VALUE='Proxy,Injected'
if prepare_run_profile "$SOURCE" "mock-user:mock-pass" none "$TMP/invalid.conf" >/dev/null 2>&1; then
	echo 'client policy with a comma was accepted' >&2
	exit 1
fi

echo 'client policy tests passed'
