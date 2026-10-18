#!/bin/sh

set -eu

ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM

mkdir -p "$TMP/bin" "$TMP/runtime"
printf '#!/bin/sh\nexit 0\n' >"$TMP/bin/spike"
printf 'runtime_client_supported() { return 0; }\n' >"$TMP/runtime-context"
chmod +x "$TMP/bin/spike"

extra_command() {
	:
}

# shellcheck disable=SC1090
. "$ROOT/spike/files/spike.init"
PROG="$TMP/bin/spike"
RUNTIME_DIR="$TMP/runtime"
STOPPING_FILE="$RUNTIME_DIR/service-stopping"
SPIKE_RUNTIME_CONTEXT="$TMP/runtime-context"
STARTUP_CONFIG_SOURCE=desired
PROCD="$TMP/procd.log"

prepare_dirs() { :; }
load_startup_config() { return 0; }
profile_path() { printf '%s\n' "$TMP/profile.conf"; }
prepare_startup_profile() { printf '%s\n' "$TMP/effective.conf"; }
runtime_context_publish() { printf '1\n'; }
sync_subscription_cron() { :; }
log() { :; }
config_list_foreach() { :; }
config_get_bool() { eval "$1=0"; }
config_get() {
	case "$3" in
	proxy_auth) eval "$1=\$FAKE_PROXY_AUTH" ;;
	*) eval "$1=\${4:-}" ;;
	esac
}
procd_open_instance() { printf 'open %s\n' "$*" >>"$PROCD"; }
procd_close_instance() { printf 'close\n' >>"$PROCD"; }
procd_set_param() { printf 'set %s\n' "$*" >>"$PROCD"; }
procd_append_param() { printf 'append %s\n' "$*" >>"$PROCD"; }
touch "$TMP/profile.conf"

FAKE_PROXY_AUTH='mock-user:mock-pass'
start_service
grep -Fx 'set env SPIKE_PROXY_AUTH=mock-user:mock-pass' "$PROCD" >/dev/null
if grep -F -e 'mock-pass' "$PROCD" | grep -v '^set env ' >/dev/null; then
	echo 'proxy credentials reached the command line' >&2
	exit 1
fi
if grep -F -e '--proxy-auth' "$PROCD" >/dev/null; then
	echo 'start_service still passes --proxy-auth' >&2
	exit 1
fi

: >"$PROCD"
FAKE_PROXY_AUTH=''
start_service
if grep -F 'SPIKE_PROXY_AUTH' "$PROCD" >/dev/null; then
	echo 'empty proxy_auth still exported credentials' >&2
	exit 1
fi

echo 'init proxy auth tests passed'
