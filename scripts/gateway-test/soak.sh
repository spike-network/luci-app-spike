#!/bin/sh
# Continuous transparent-gateway soak from the development host.
# Required topology and public probe targets are supplied through environment.
set -eu

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
HERE="$ROOT/scripts/gateway-test"
SSH="$HERE/ssh-proxy.sh"

require_env() {
	eval "value=\${$1:-}"
	[ -n "$value" ] || {
		echo "$1 is required" >&2
		exit 2
	}
}

require_uint() {
	case "$2" in
	''|*[!0-9]*) echo "$1 must be an unsigned integer" >&2; exit 2 ;;
	esac
}

for name in SPIKE_SSH CLIENT_SSH SPIKE_GW UPSTREAM_GW SOAK_SITES; do
	require_env "$name"
done

SPIKE="$SPIKE_SSH"
CLIENT="$CLIENT_SSH"
GW="$SPIKE_GW"
UPSTREAM="$UPSTREAM_GW"
DURATION="${SOAK_DURATION_SEC:-21600}"
INTERVAL="${SOAK_INTERVAL_SEC:-60}"
CRASH_ROUND="${SOAK_CRASH_ROUND:-0}"
MAX_CONSECUTIVE="${SOAK_MAX_CONSECUTIVE_FAILURES:-3}"
MAX_RSS_GROWTH_KB="${SOAK_MAX_RSS_GROWTH_KB:-131072}"
MAX_FD_GROWTH="${SOAK_MAX_FD_GROWTH:-64}"
DNS_NAME="${SOAK_DNS_NAME:-www.example.test}"
export SPIKE_PROXY="${SPIKE_PROXY:-}"

require_uint SOAK_DURATION_SEC "$DURATION"
require_uint SOAK_INTERVAL_SEC "$INTERVAL"
require_uint SOAK_CRASH_ROUND "$CRASH_ROUND"
require_uint SOAK_MAX_CONSECUTIVE_FAILURES "$MAX_CONSECUTIVE"
require_uint SOAK_MAX_RSS_GROWTH_KB "$MAX_RSS_GROWTH_KB"
require_uint SOAK_MAX_FD_GROWTH "$MAX_FD_GROWTH"
[ "$DURATION" -gt 0 ] && [ "$INTERVAL" -gt 0 ] && [ "$MAX_CONSECUTIVE" -gt 0 ] || {
	echo "duration, interval and failure limit must be positive" >&2
	exit 2
}
FAILSAFE="$((DURATION + 900))"

STAMP="$(date +%Y%m%dT%H%M%S)"
OUT="${SOAK_OUTPUT_DIR:-$HERE/results/soak-$STAMP}"
STATE_TOKEN="gateway-soak-$STAMP-$$"
mkdir -p "$OUT"

log() { printf '%s %s\n' "$(date +%H:%M:%S)" "$*"; }
spike() { "$SSH" "$SPIKE" "$@"; }
client() { "$SSH" "$CLIENT" "$@"; }

shell_quote() {
	printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

probe() {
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
	if ! probe restore-state "$STATE_TOKEN" >"$OUT/restore.json" 2>"$OUT/restore.err" \
		|| ! probe verify-state "$STATE_TOKEN" >"$OUT/cleanup.json" 2>"$OUT/cleanup.err"; then
		log "client restore verification failed; failsafe remains armed"
		return 1
	fi
	probe failsafe-stop "$STATE_TOKEN" >/dev/null 2>&1 || return 1
	probe discard-state "$STATE_TOKEN" >/dev/null 2>&1 || true
	state_saved=0
}

on_exit() {
	rc=$?
	trap - EXIT INT TERM
	restore_client || rc=1
	exit "$rc"
}
trap on_exit EXIT INT TERM

"$SSH" "$CLIENT" 'cat > /tmp/spike-gw-probe.sh && chmod 0755 /tmp/spike-gw-probe.sh' < "$HERE/probe.sh"
probe save-state "$STATE_TOKEN" >"$OUT/saved-state.json"
state_saved=1
probe failsafe-start "$STATE_TOKEN" "$FAILSAFE" >"$OUT/failsafe.json"
probe set-default "$GW" >"$OUT/set-default.json"
probe set-resolv "$GW" >"$OUT/set-resolv.json"

start_epoch="$(date +%s)"
deadline="$((start_epoch + DURATION))"
round=0
consecutive_failures=0
crash_injected=0

capture_process() {
	spike 'set -e
pid=""
for p in /proc/[0-9]*; do
	[ -L "$p/exe" ] || continue
	exe=$(readlink "$p/exe" 2>/dev/null) || continue
	case "$exe" in
	"/usr/bin/spike"|"/usr/bin/spike (deleted)")
		pid="${p#/proc/}"
		break
		;;
	esac
done
[ -n "$pid" ] && [ -d "/proc/$pid/fd" ] || exit 1
rss=$(awk '\''$1 == "VmRSS:" {print $2}'\'' "/proc/$pid/status")
fds=$(find "/proc/$pid/fd" -mindepth 1 -maxdepth 1 2>/dev/null | wc -l | awk '\''{print $1}'\'')
start=$(awk '\''{sub(/^.*\) /, ""); print $20}'\'' "/proc/$pid/stat")
[ -n "$rss" ] && [ -n "$fds" ] && [ -n "$start" ] || exit 1
case "$pid:$rss:$fds:$start" in
*[!0-9:]*) exit 1 ;;
esac
printf '\''{"pid":%s,"rss_kb":%s,"fds":%s,"start_ticks":%s}\n'\'' "$pid" "$rss" "$fds" "$start"'
}

capture_runtime() {
	round_dir="$1"
	spike 'ubus call luci.spike ready' >"$round_dir/ready.json" || return 1
	spike 'ubus call luci.spike metrics' >"$round_dir/metrics.json" || return 1
	capture_process >"$round_dir/process.json" || return 1
	spike 'test -f /run/spike/gateway-guard.ready && echo '\''{"guard_ready":true}'\''' \
		>"$round_dir/guard.json" || return 1
	python3 - "$round_dir" <<'PY'
import json, pathlib, sys
root = pathlib.Path(sys.argv[1])
ready = json.loads((root / "ready.json").read_text())
if ready.get("status") not in {"ready", "degraded"}:
    raise SystemExit("runtime is not ready")
metrics = json.loads((root / "metrics.json").read_text())
for pool in metrics.get("session_pools", []):
    if pool.get("keys", 0) > pool.get("max_keys", 0):
        raise SystemExit(f"session pool key capacity exceeded: {pool.get('name')}")
    capacity = pool.get("max_keys", 0) * pool.get("max_sessions_per_key", 0)
    if pool.get("sessions", 0) > capacity:
        raise SystemExit(f"session pool session capacity exceeded: {pool.get('name')}")
PY
}

record_probe() {
	round_dir="$1"
	name="$2"
	shift 2
	probe "$@" >"$round_dir/$name.json" 2>"$round_dir/$name.err"
}

verify_round_probes() {
	round_dir="$1"
	site_count="$2"
	python3 - "$round_dir" "$site_count" <<'PY'
import json, pathlib, sys
root = pathlib.Path(sys.argv[1])
site_count = int(sys.argv[2])
ping = json.loads((root / "ping-upstream.json").read_text())
if ping.get("result") != "ok":
    raise SystemExit(f"upstream ping failed: {ping.get('result')}")
dns = json.loads((root / "dns-gateway.json").read_text())
if dns.get("kind") != "fake_ip":
    raise SystemExit(f"gateway dns failed: {dns.get('kind')}")
if site_count <= 0:
    raise SystemExit("no soak sites configured")
for idx in range(1, site_count + 1):
    site = json.loads((root / f"site-{idx}.json").read_text())
    code = str(site.get("http_code") or "")
    if not (code.startswith("2") or code.startswith("3")):
        raise SystemExit(f"site-{idx} probe failed: http_code={code}")
PY
}

inject_crash() {
	round_dir="$1"
	spike 'set -e
find_spike_pid() {
	for p in /proc/[0-9]*; do
		[ -L "$p/exe" ] || continue
		exe=$(readlink "$p/exe" 2>/dev/null) || continue
		case "$exe" in
		"/usr/bin/spike"|"/usr/bin/spike (deleted)")
			printf "%s\n" "${p#/proc/}"
			return 0
			;;
		esac
	done
	return 1
}
before=$(find_spike_pid)
[ -n "$before" ]
kill -9 "$before"
started=$(date +%s)
i=0
while [ "$i" -lt 90 ]; do
	if ubus call luci.spike ready 2>/dev/null | grep -Eq '\''"status"[[:space:]]*:[[:space:]]*"(ready|degraded)"'\'' && [ -f /run/spike/gateway-guard.ready ]; then
		after=$(find_spike_pid || true)
		if [ -n "$after" ] && [ "$after" != "$before" ]; then
			printf '\''{"before_pid":%s,"after_pid":%s,"recovery_seconds":%s}\n'\'' "$before" "$after" "$(( $(date +%s) - started ))"
			exit 0
		fi
	fi
	i=$((i+1))
	sleep 1
done
exit 1' >"$round_dir/crash-recovery.json"
}

log "gateway soak started duration=${DURATION}s interval=${INTERVAL}s"
while [ "$(date +%s)" -lt "$deadline" ]; do
	round=$((round + 1))
	round_dir="$OUT/round-$(printf '%05d' "$round")"
	mkdir -p "$round_dir"
	round_ok=1

	if [ "$CRASH_ROUND" -gt 0 ] && [ "$round" -eq "$CRASH_ROUND" ]; then
		if inject_crash "$round_dir"; then
			crash_injected=1
		else
			round_ok=0
		fi
	fi
	if ! capture_runtime "$round_dir"; then round_ok=0; fi
	if ! record_probe "$round_dir" ping-upstream ping "$UPSTREAM"; then round_ok=0; fi
	if ! record_probe "$round_dir" dns-gateway dns "$GW" "$DNS_NAME" a; then round_ok=0; fi

	old_ifs=$IFS
	IFS=','
	set -f
	# shellcheck disable=SC2086
	set -- $SOAK_SITES
	set +f
	IFS=$old_ifs
	index=0
	for site in "$@"; do
		[ -n "$site" ] || continue
		index=$((index + 1))
		if ! record_probe "$round_dir" "site-$index" https "$site"; then round_ok=0; fi
	done
	if ! verify_round_probes "$round_dir" "$index"; then round_ok=0; fi
	spike 'ubus call luci.spike connections' >"$round_dir/connections.json" || round_ok=0

	if [ "$round_ok" -eq 1 ]; then
		echo passed >"$round_dir/status"
		consecutive_failures=0
	else
		echo failed >"$round_dir/status"
		consecutive_failures=$((consecutive_failures + 1))
	fi
	log "round=$round status=$(cat "$round_dir/status") consecutive_failures=$consecutive_failures"
	if [ "$consecutive_failures" -ge "$MAX_CONSECUTIVE" ]; then
		log "failure limit reached"
		break
	fi

	now="$(date +%s)"
	remaining="$((deadline - now))"
	if [ "$remaining" -gt 0 ]; then
		[ "$remaining" -lt "$INTERVAL" ] && sleep_for="$remaining" || sleep_for="$INTERVAL"
		sleep "$sleep_for"
	fi
done

restore_client
trap - EXIT INT TERM
python3 "$HERE/grade_soak.py" --out "$OUT" \
	--expected-crash "$([ "$CRASH_ROUND" -gt 0 ] && echo 1 || echo 0)" \
	--crash-injected "$crash_injected" \
	--max-rss-growth-kb "$MAX_RSS_GROWTH_KB" \
	--max-fd-growth "$MAX_FD_GROWTH"
log "soak report: $OUT/report.json"
