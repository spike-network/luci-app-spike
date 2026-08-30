#!/bin/sh
# Drive gateway tests from the development host.
# Client: root@10.0.0.6   Spike: root@10.0.0.2
# Never compiles on the routers. Does not print profile secrets.
set -eu

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
HERE="$ROOT/scripts/gateway-test"
SSH="$HERE/ssh-proxy.sh"
SPIKE="${SPIKE_SSH:-root@10.0.0.2}"
CLIENT="${CLIENT_SSH:-root@10.0.0.6}"
GW="${SPIKE_GW:-10.0.0.2}"
UPSTREAM="${UPSTREAM_GW:-10.0.0.1}"
CLIENT_HOST="${CLIENT_HOST:-${CLIENT##*@}}"
FAILSAFE="${FAILSAFE_SEC:-180}"
CAPTURE_MODE="${EXPECTED_CAPTURE_MODE:-tproxy}"
MIXED_PORT="${MIXED_PORT:-}"
export SPIKE_PROXY="${SPIKE_PROXY:-127.0.0.1:2080}"

case "$CAPTURE_MODE" in
tun|tproxy) ;;
*)
	echo "EXPECTED_CAPTURE_MODE must be tun or tproxy" >&2
	exit 2
	;;
esac

STAMP="$(date +%Y%m%dT%H%M%S)"
OUT="$HERE/results/$STAMP"
STATE_TOKEN="gateway-test-$STAMP-$$"
mkdir -p "$OUT"

log() { printf '%s %s\n' "$(date +%H:%M:%S)" "$*"; }

spike() { "$SSH" "$SPIKE" "$@"; }
client() { "$SSH" "$CLIENT" "$@"; }

if [ -z "$MIXED_PORT" ]; then
	MIXED_PORT="$(spike 'ubus call luci.spike status' | python3 -c '
import json, sys
listeners = json.load(sys.stdin).get("listeners", [])
address = next((item.get("address", "") for item in listeners if item.get("kind") == "mixed"), "")
print(address.rsplit(":", 1)[-1] if ":" in address else "")
')"
fi
case "$MIXED_PORT" in
""|*[!0-9]*)
	echo "could not discover a numeric mixed listener port" >&2
	exit 2
	;;
esac

shell_quote() {
	printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

probe() {
	local command arg
	command=/tmp/spike-gw-probe.sh
	for arg in "$@"; do
		command="$command $(shell_quote "$arg")"
	done
	"$SSH" "$CLIENT" "$command"
}

state_saved=0
restore_client() {
	[ "$state_saved" = 1 ] || return 0
	log "restore saved client network state"
	if ! probe restore-state "$STATE_TOKEN" >/dev/null 2>&1 \
		|| ! probe verify-state "$STATE_TOKEN" >/dev/null 2>&1; then
		log "client restore verification failed; leaving failsafe armed"
		return 1
	fi
	if ! probe failsafe-stop "$STATE_TOKEN" >/dev/null 2>&1; then
		log "client restored but failsafe stop failed; leaving saved state intact"
		return 1
	fi
	probe discard-state "$STATE_TOKEN" >/dev/null 2>&1 || true
	state_saved=0
}

handle_signal() {
	trap - INT TERM
	restore_client || true
	exit 130
}

log "install probe on $CLIENT"
# Dropbear has no SFTP; stream the script over ssh exec.
"$SSH" "$CLIENT" 'cat > /tmp/spike-gw-probe.sh && chmod 0755 /tmp/spike-gw-probe.sh' < "$HERE/probe.sh"

: > "$OUT/probes.jsonl"

add() {
	printf '%s\n' "$1" | tee -a "$OUT/probes.jsonl" >/dev/null
	log "probe $1"
}

must_probe() {
	local output rc
	if output="$(probe "$@")"; then
		add "$output"
		return 0
	else
		rc=$?
		[ -z "$output" ] || add "$output"
		return "$rc"
	fi
}

snapshot_connections() {
	local case_id="$1" phase="$2"
	spike 'ubus call luci.spike connections' > "$OUT/connections_${case_id}_${phase}.json"
}

capture_https() {
	local case_id="$1"
	shift
	snapshot_connections "$case_id" before
	must_probe https "$@"
	snapshot_connections "$case_id" after
}

must_probe save-state "$STATE_TOKEN"
state_saved=1
trap restore_client EXIT
trap handle_signal INT TERM

log "snapshot spike before"
spike 'ubus call luci.spike ready' > "$OUT/ready_before.json"
spike 'ubus call luci.spike metrics' > "$OUT/metrics_before.json"
spike 'ubus call luci.spike running' > "$OUT/running.json"
spike 'ubus call luci.spike connections' > "$OUT/connections_before.json"

log "phase baseline (default via $UPSTREAM)"
must_probe ident
must_probe ping "$GW"
must_probe ping "$UPSTREAM"
must_probe dns "$UPSTREAM" www.example.com a
must_probe dns "$GW" www.example.com a
must_probe https example.com
must_probe route-get 1.1.1.1

log "phase gateway (default via $GW, failsafe ${FAILSAFE}s)"
must_probe failsafe-start "$STATE_TOKEN" "$FAILSAFE"
must_probe set-default "$GW"
must_probe set-resolv "$GW"
must_probe route-get 1.1.1.1
must_probe ping "$UPSTREAM"
must_probe dns 8.8.8.8 www.example.com a
must_probe dns "$GW" www.example.com aaaa

# Fake-IP for example.com, then HTTPS to that address (SNI/Host preserved).
dns_line="$(probe dns "$GW" www.example.com a)"
add "$dns_line"
fake_ip="$(printf '%s\n' "$dns_line" | python3 -c 'import sys,json; print(json.loads(sys.stdin.read()).get("first",""))')"
if [ -n "$fake_ip" ]; then
	capture_https https_example_fakeip www.example.com "$fake_ip"
else
	snapshot_connections https_example_fakeip before
	add '{"id":"https","host":"www.example.com","http_code":"000","detail":"no fake-ip from spike dns"}'
	snapshot_connections https_example_fakeip after
fi
capture_https https_cloudflare_ip 1.1.1.1 none 1
for spec in \
	site_google:www.google.com \
	site_youtube:www.youtube.com \
	site_twitter:twitter.com \
	site_facebook:www.facebook.com \
	site_wikipedia:www.wikipedia.org; do
	case_id="${spec%%:*}"
	site="${spec#*:}"
	capture_https "$case_id" "$site"
done
must_probe ping 1.1.1.1
must_probe https-proxy example.com "http://$GW:$MIXED_PORT"

log "snapshot spike after"
spike 'ubus call luci.spike metrics' > "$OUT/metrics_after.json"
spike 'ubus call luci.spike connections' > "$OUT/connections_after.json"
spike 'ubus call luci.spike ready' > "$OUT/ready_after.json"

must_probe restore-state "$STATE_TOKEN"
must_probe verify-state "$STATE_TOKEN"
must_probe failsafe-stop "$STATE_TOKEN"
must_probe discard-state "$STATE_TOKEN"
state_saved=0
trap - EXIT INT TERM
must_probe get-default
must_probe route-get 1.1.1.1

cp "$HERE/dataset.json" "$OUT/dataset.json"
grade_rc=0
python3 "$HERE/grade.py" --out "$OUT" --gw "$GW" --upstream "$UPSTREAM" \
	--client "$CLIENT_HOST" --capture-mode "$CAPTURE_MODE" \
	--mixed-port "$MIXED_PORT" || grade_rc=$?
log "results in $OUT"
python3 -m json.tool "$OUT/report.json" | head -n 80
echo "full report: $OUT/report.json"

[ "$grade_rc" -eq 0 ] || exit "$grade_rc"
