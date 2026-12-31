#!/bin/sh

set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM

extra_command() { :; }
logger() { :; }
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

DIGEST='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
cat > "$TMP/fake-apply" <<EOF
#!/bin/sh
case "\$1" in
profile-text) exec "\${SPIKE_APPLY_TEST_BIN:?}" "\$@" ;;
client-policy-version) printf '0\n' ;;
client-policy-publish)
	[ -f "\$2" ] || exit 1
	printf '%s\n' '$DIGEST'
	;;
*) exit 1 ;;
esac
EOF
chmod +x "$TMP/fake-apply"
SPIKE_APPLY="$TMP/fake-apply"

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
grep -Fx "# spike-client-policy-sha256: $DIGEST" "$TMP/candidate.conf" >/dev/null
grep -Fx '[Module]' "$TMP/candidate.conf" >/dev/null
grep -Fx "Spike-LAN-Client-Policies-$DIGEST = .spike-client-policies/$DIGEST.sgmodule" "$TMP/candidate.conf" >/dev/null
MODULE="$TMP/.client-policy.current.sgmodule"
grep -Fx '#!spike-managed-client-policy=true' "$MODULE" >/dev/null
grep -Fx 'SRC-IP,192.0.2.8/32,Proxy' "$MODULE" >/dev/null

CLIENT_POLICY_VALUE='Proxy,Injected'
if prepare_run_profile "$SOURCE" "mock-user:mock-pass" none "$TMP/invalid-comma.conf" >/dev/null 2>&1; then
	echo 'client policy with a comma was accepted' >&2
	exit 1
fi

CLIENT_POLICY_VALUE="$(printf 'Proxy\nFINAL,DIRECT')"
if prepare_run_profile "$SOURCE" "mock-user:mock-pass" none "$TMP/invalid-newline.conf" >/dev/null 2>&1; then
	echo 'client policy with a newline was accepted' >&2
	exit 1
fi

GENERAL_OVERRIDE_FILE="$TMP/general-overrides"
: > "$GENERAL_OVERRIDE_FILE"
GENERAL_OVERRIDE_INVALID=0
append_general_override "$(printf 'loglevel = verbose\nhttp-listen = 0.0.0.0:1')"
if [ "$GENERAL_OVERRIDE_INVALID" -ne 1 ]; then
	echo 'general override with a newline was accepted' >&2
	exit 1
fi

echo 'client policy tests passed'
