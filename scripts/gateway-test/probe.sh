#!/bin/sh
# Client probes for the Spike TUN gateway. BusyBox ash compatible. No secrets.
# Prints one JSON object to stdout. Logs go to stderr.

set -u

json_escape() {
	printf '%s' "$1" | awk '
		BEGIN {
			bs = sprintf("%c", 92)
			dq = sprintf("%c", 34)
			tab = sprintf("%c", 9)
			cr = sprintf("%c", 13)
			first = 1
		}
		{
			out = ""
			n = length($0)
			for (i = 1; i <= n; i++) {
				c = substr($0, i, 1)
				if (c == bs) out = out bs bs
				else if (c == dq) out = out bs dq
				else if (c == tab) out = out bs "t"
				else if (c == cr) out = out bs "r"
				else out = out c
			}
			if (!first) printf "%s", bs "n"
			first = 0
			printf "%s", out
		}
	'
}

emit() {
	# emit KEY=value ... as a flat JSON object. Values are strings unless
	# the key ends with _n (number) or _b (bool) or _raw (already JSON).
	local out="{" first=1 key val
	for pair in "$@"; do
		key="${pair%%=*}"
		val="${pair#*=}"
		[ "$first" = 1 ] || out="$out,"
		first=0
		case "$key" in
		*_n)
			key="${key%_n}"
			out="$out\"$key\":${val:-0}"
			;;
		*_b)
			key="${key%_b}"
			out="$out\"$key\":$val"
			;;
		*_raw)
			key="${key%_raw}"
			out="$out\"$key\":$val"
			;;
		*)
			out="$out\"$key\":\"$(json_escape "$val")\""
			;;
		esac
	done
	printf '%s}\n' "$out"
}

is_fake_ip() {
	case "$1" in
	198.18.*|198.19.*) return 0 ;;
	esac
	return 1
}

is_public_ipv4() {
	case "$1" in
	""|198.18.*|198.19.*|10.*|127.*|192.168.*|172.1[6-9].*|172.2[0-9].*|172.3[0-1].*|169.254.*)
		return 1
		;;
	*.*.*.*)
		return 0
		;;
	esac
	return 1
}

parse_nslookup_addrs() {
	awk '
		BEGIN { answer=0 }
		tolower($0) ~ /^name:/ { answer=1; next }
		!answer { next }
		$1 == "Address:" {
			addr=$2
			sub(/#.*/, "", addr)
			print addr
			next
		}
		$1 == "Address" && $2 ~ /^[0-9]+:$/ {
			addr=$3
			sub(/#.*/, "", addr)
			print addr
			next
		}
		$1 == "Address" && $2 ~ /^[0-9a-fA-F.:]+(#.*)?$/ {
			addr=$2
			sub(/#.*/, "", addr)
			print addr
		}
	'
}

cmd_ident() {
	local ip mac gw dev
	gw="$(ip -4 route show default 2>/dev/null | awk '{print $3; exit}')"
	dev="$(ip -4 route show default 2>/dev/null | awk '{for (i=1;i<NF;i++) if ($i=="dev") {print $(i+1); exit}}')"
	ip="$(ip -4 addr show dev "$dev" 2>/dev/null | awk '/inet / {print $2; exit}')"
	mac="$(cat "/sys/class/net/$dev/address" 2>/dev/null || echo unknown)"
	emit id=ident ip="$ip" mac="$mac" interface="$dev" default_gw="$gw"
}

cmd_ping() {
	local target="${1:-}"
	local out rc ms
	out="$(ping -c 2 -W 2 "$target" 2>&1)" || true
	echo "$out" | grep -q "bytes from" && rc=ok || rc=fail
	ms="$(echo "$out" | awk -F/ '/round-trip|rtt/ {print $4; exit}')"
	emit id=ping target="$target" result="$rc" rtt_ms="${ms:-}"
}

cmd_dns() {
	local server="${1:-}" qname="${2:-}" qtype="${3:-a}"
	local out addrs first kind
	out="$(nslookup -type="$qtype" "$qname" "$server" 2>&1)" || true
	addrs="$(printf '%s\n' "$out" | parse_nslookup_addrs)"
	first="$(echo "$addrs" | awk 'NF{print; exit}')"
	kind=none
	if [ -n "$first" ]; then
		if is_fake_ip "$first"; then
			kind=fake_ip
		elif is_public_ipv4 "$first"; then
			kind=public_ip
		else
			kind=other
		fi
	elif echo "$out" | grep -qiE "can't find|NXDOMAIN|No answer|no address"; then
		kind=empty
	fi
	emit id=dns server="$server" qname="$qname" qtype="$qtype" kind="$kind" \
		first="$first" addrs="$(echo "$addrs" | tr '\n' ' ')"
}

cmd_https() {
	local host="${1:-}" ip="${2:-}" insecure="${3:-0}"
	[ "$ip" = "none" ] && ip=""
	local code time_total err started finished
	started="$(date +%s)"
	set -- -sS -o /dev/null --connect-timeout 8 --max-time 15 \
		-w 'SPIKEHTTP:%{http_code}:%{time_total}'
	[ "$insecure" = 1 ] && set -- "$@" -k
	if [ -n "$ip" ]; then
		set -- "$@" --resolve "$host:443:$ip" --resolve "$host:80:$ip"
	fi
	err="$(curl "$@" "https://$host/" 2>&1)" || true
	code="$(echo "$err" | sed -n 's/.*SPIKEHTTP:\([0-9]*\):.*/\1/p' | tail -n 1)"
	time_total="$(echo "$err" | sed -n 's/.*SPIKEHTTP:[0-9]*:\(.*\)/\1/p' | tail -n 1)"
	finished="$(date +%s)"
	emit id=https host="$host" ip="$ip" http_code="$code" time_s="$time_total" \
		started_unix_s_n="$started" finished_unix_s_n="$finished" \
		detail="$(echo "$err" | tr '\n' ' ' | cut -c1-240)"
}

cmd_https_proxy() {
	local host="${1:-}" proxy="${2:-}"
	local err code time_total
	err="$(curl -sS -o /dev/null --connect-timeout 8 --max-time 15 \
		-x "$proxy" -w 'SPIKEHTTP:%{http_code}:%{time_total}' "https://$host/" 2>&1)" || true
	code="$(echo "$err" | sed -n 's/.*SPIKEHTTP:\([0-9]*\):.*/\1/p' | tail -n 1)"
	time_total="$(echo "$err" | sed -n 's/.*SPIKEHTTP:[0-9]*:\(.*\)/\1/p' | tail -n 1)"
	emit id=https-proxy host="$host" proxy="$proxy" http_code="$code" time_s="$time_total" \
		detail="$(echo "$err" | tr '\n' ' ' | cut -c1-240)"
}

cmd_route_get() {
	local target="${1:-}"
	local line via
	line="$(ip route get "$target" 2>/dev/null | head -n 1)"
	via="$(echo "$line" | awk '{for (i=1;i<NF;i++) if ($i=="via") {print $(i+1); exit}}')"
	emit id=route-get target="$target" via="${via:-}" line="$line"
}

cmd_set_default() {
	local gw="${1:-}"
	local dev
	dev="$(ip -4 route get "$gw" 2>/dev/null | awk '{for (i=1;i<NF;i++) if ($i=="dev") {print $(i+1); exit}}')"
	if [ -z "$dev" ]; then
		emit id=set-default gw="$gw" result=fail detail="no route interface"
		return 1
	fi
	if ip -4 route replace default via "$gw" dev "$dev"; then
		emit id=set-default gw="$gw" interface="$dev" result=ok
	else
		emit id=set-default gw="$gw" interface="$dev" result=fail
		return 1
	fi
}

cmd_get_default() {
	local gw
	gw="$(ip -4 route show default 2>/dev/null | awk '{print $3; exit}')"
	emit id=get-default gw="${gw:-}"
}

cmd_set_resolv() {
	local server="${1:-}" resolv_conf
	resolv_conf="${SPIKE_GATEWAY_RESOLV_CONF:-/etc/resolv.conf}"
	if printf 'nameserver %s\n' "$server" > "$resolv_conf"; then
		emit id=set-resolv server="$server" result=ok
	else
		emit id=set-resolv server="$server" result=fail
		return 1
	fi
}

state_dir() {
	local token="${1:-}"
	case "$token" in
	""|*[!A-Za-z0-9._-]*) return 1 ;;
	esac
	printf '/tmp/spike-gw-state.%s\n' "$token"
}

cmd_save_state() {
	local token="${1:-}" dir resolv_conf
	resolv_conf="${SPIKE_GATEWAY_RESOLV_CONF:-/etc/resolv.conf}"
	dir="$(state_dir "$token")" || {
		emit id=save-state result=fail detail="invalid token"
		return 1
	}
	rm -rf "$dir"
	umask 077
	mkdir "$dir"
	if ! ip -4 route show default > "$dir/default.routes" || [ ! -s "$dir/default.routes" ]; then
		rm -rf "$dir"
		emit id=save-state token="$token" result=fail detail="no default route"
		return 1
	fi
	if ! cat "$resolv_conf" > "$dir/resolv.conf"; then
		rm -rf "$dir"
		emit id=save-state token="$token" result=fail detail="resolver backup failed"
		return 1
	fi
	emit id=save-state token="$token" result=ok \
		default_routes="$(tr '\n' ';' < "$dir/default.routes")"
}

cmd_restore_state() {
	local token="${1:-}" dir route route_ok resolv_ok resolv_conf
	route_ok=true
	resolv_ok=true
	resolv_conf="${SPIKE_GATEWAY_RESOLV_CONF:-/etc/resolv.conf}"
	dir="$(state_dir "$token")" || {
		emit id=restore-state result=fail detail="invalid token"
		return 1
	}
	if [ ! -s "$dir/default.routes" ] || [ ! -f "$dir/resolv.conf" ]; then
		emit id=restore-state token="$token" result=fail detail="saved state missing"
		return 1
	fi
	ip -4 route flush default 2>/dev/null || route_ok=false
	while IFS= read -r route; do
		[ -n "$route" ] || continue
		set -f
		# Kernel-generated route text is intentionally split back into iproute arguments.
		# shellcheck disable=SC2086
		set -- $route
		set +f
		ip -4 route add "$@" 2>/dev/null || route_ok=false
	done < "$dir/default.routes"
	cat "$dir/resolv.conf" > "$resolv_conf" 2>/dev/null || resolv_ok=false
	emit id=restore-state token="$token" route_restored_b="$route_ok" \
		resolver_restored_b="$resolv_ok"
	[ "$route_ok" = true ] && [ "$resolv_ok" = true ]
}

cmd_verify_state() {
	local token="${1:-}" dir current_routes current_routes_line current_resolv saved_routes saved_resolv
	local route_match resolv_match resolv_conf
	route_match=false
	resolv_match=false
	resolv_conf="${SPIKE_GATEWAY_RESOLV_CONF:-/etc/resolv.conf}"
	dir="$(state_dir "$token")" || {
		emit id=verify-state result=fail detail="invalid token"
		return 1
	}
	if [ ! -s "$dir/default.routes" ] || [ ! -f "$dir/resolv.conf" ]; then
		emit id=verify-state token="$token" result=fail detail="saved state missing"
		return 1
	fi
	current_routes="$(ip -4 route show default 2>/dev/null)"
	saved_routes="$(cat "$dir/default.routes")"
	current_resolv="$(cat "$resolv_conf" 2>/dev/null)"
	saved_resolv="$(cat "$dir/resolv.conf")"
	[ "$current_routes" = "$saved_routes" ] && route_match=true
	[ "$current_resolv" = "$saved_resolv" ] && resolv_match=true
	current_routes_line="$(printf '%s' "$current_routes" | tr '\n' ';')"
	emit id=verify-state token="$token" route_match_b="$route_match" \
		resolver_match_b="$resolv_match" current_routes="$current_routes_line"
	[ "$route_match" = true ] && [ "$resolv_match" = true ]
}

cmd_discard_state() {
	local token="${1:-}" dir
	dir="$(state_dir "$token")" || return 1
	rm -rf "$dir" "/tmp/spike-gw-failsafe.$token.pid" \
		"/tmp/spike-gw-failsafe.$token.log"
	emit id=discard-state token="$token" result=ok
}

cmd_failsafe_start() {
	local token="${1:-}" sec="${2:-180}" pid_file log_file
	state_dir "$token" >/dev/null || {
		emit id=failsafe-start result=fail detail="invalid token"
		return 1
	}
	case "$sec" in
	""|*[!0-9]*)
		emit id=failsafe-start token="$token" result=fail detail="invalid timeout"
		return 1
		;;
	esac
	pid_file="/tmp/spike-gw-failsafe.$token.pid"
	log_file="/tmp/spike-gw-failsafe.$token.log"
	rm -f "$pid_file"
	(
		sleep_pid=""
		trap 'if [ -n "$sleep_pid" ]; then kill "$sleep_pid" 2>/dev/null || true; fi; exit 0' TERM INT
		sleep "$sec" &
		sleep_pid=$!
		wait "$sleep_pid" || exit 0
		"$0" restore-state "$token" || true
		rm -f "$pid_file"
	) </dev/null >"$log_file" 2>&1 &
	echo $! > "$pid_file"
	emit id=failsafe-start token="$token" seconds_n="$sec" pid="$(cat "$pid_file")"
}

cmd_failsafe_stop() {
	local token="${1:-}" pid_file pid
	state_dir "$token" >/dev/null || return 1
	pid_file="/tmp/spike-gw-failsafe.$token.pid"
	if [ ! -f "$pid_file" ]; then
		emit id=failsafe-stop token="$token" result=not_running
		return 0
	fi
	pid="$(cat "$pid_file")"
	rm -f "$pid_file"
	case "$pid" in
	""|*[!0-9]*)
		emit id=failsafe-stop token="$token" result=invalid_pid
		return 1
		;;
	esac
	kill "$pid" 2>/dev/null || true
	emit id=failsafe-stop token="$token" result=ok
}

usage() {
	echo "usage: $0 ident|ping|dns|https|https-proxy|route-get|set-default|get-default|set-resolv|save-state|restore-state|verify-state|discard-state|failsafe-start|failsafe-stop ..." >&2
	exit 2
}

if [ "${SPIKE_GATEWAY_TEST_LIB:-0}" = 1 ]; then
	return 0 2>/dev/null || exit 0
fi

cmd="${1:-}"
[ -n "$cmd" ] || usage
shift

case "$cmd" in
ident) cmd_ident ;;
ping) cmd_ping "${1:-}" ;;
dns) cmd_dns "${1:-}" "${2:-}" "${3:-a}" ;;
https) cmd_https "${1:-}" "${2:-}" "${3:-0}" ;;
https-proxy) cmd_https_proxy "${1:-}" "${2:-}" ;;
route-get) cmd_route_get "${1:-}" ;;
set-default) cmd_set_default "${1:-}" ;;
get-default) cmd_get_default ;;
set-resolv) cmd_set_resolv "${1:-}" ;;
save-state) cmd_save_state "${1:-}" ;;
restore-state) cmd_restore_state "${1:-}" ;;
verify-state) cmd_verify_state "${1:-}" ;;
discard-state) cmd_discard_state "${1:-}" ;;
failsafe-start) cmd_failsafe_start "${1:-}" "${2:-180}" ;;
failsafe-stop) cmd_failsafe_stop "${1:-}" ;;
*) usage ;;
esac
