#!/bin/sh
# Download a subscription URL from UCI into /etc/spike/profiles/.

set -eu

SECTION="${1:-}"
CONF="spike"
PROFILE_DIR="/etc/spike/profiles"
LOG_FILE="/var/log/spike/spike.log"
SPIKE_CTL="/usr/libexec/spike-ctl"
SPIKE_APPLY="/usr/libexec/spike-apply"
MAX_PROFILE_BYTES=2097152
URL_HOST=""
URL_PORT=""
URL_AUTHORITY=""

log() {
	logger -t spike "$*"
	mkdir -p "$(dirname "$LOG_FILE")"
	echo "$(date '+%Y-%m-%d %H:%M:%S') [subscription] $*" >> "$LOG_FILE"
}

is_public_ip() {
	local ip lower
	ip="$1"
	case "$ip" in
	*:*)
		lower="$(printf '%s' "$ip" | tr 'A-F' 'a-f')"
		case "$lower" in
		::|::1|::ffff:*|fc*|fd*|fe8*|fe9*|fea*|feb*|ff*|2001:db8:*) return 1 ;;
		esac
		return 0
		;;
	esac
	awk -v ip="$ip" '
		BEGIN {
			n = split(ip, a, ".")
			if (n != 4) exit 1
			for (i = 1; i <= 4; i++) {
				if (a[i] !~ /^[0-9]+$/ || a[i] < 0 || a[i] > 255) exit 1
			}
			if (a[1] == 0 || a[1] == 10 || a[1] == 127 || a[1] >= 224) exit 1
			if (a[1] == 100 && a[2] >= 64 && a[2] <= 127) exit 1
			if (a[1] == 169 && a[2] == 254) exit 1
			if (a[1] == 172 && a[2] >= 16 && a[2] <= 31) exit 1
			if (a[1] == 192 && (a[2] == 168 || (a[2] == 0 && (a[3] == 0 || a[3] == 2)))) exit 1
			if (a[1] == 198 && (a[2] == 18 || a[2] == 19 || (a[2] == 51 && a[3] == 100))) exit 1
			if (a[1] == 203 && a[2] == 0 && a[3] == 113) exit 1
			exit 0
		}
	'
}

parse_https_url() {
	local url="$1" rest authority host port lower
	case "$url" in https://*) ;; *) return 1 ;; esac
	if printf '%s' "$url" | grep -q '[[:cntrl:]]'; then return 1; fi
	rest="${url#https://}"
	authority="${rest%%[/?#]*}"
	case "$authority" in ""|*@*|\[*|*\]) return 1 ;; esac
	case "$authority" in
	*:*)
		host="${authority%%:*}"
		port="${authority#*:}"
		case "$port" in ""|*[!0-9]*|*:*) return 1 ;; esac
		[ "$port" -ge 1 ] && [ "$port" -le 65535 ] || return 1
		;;
	*) host="$authority"; port=443 ;;
	esac
	case "$host" in ""|.*|*.|*[!A-Za-z0-9.-]*) return 1 ;; esac
	case "$host" in *[!0-9.]*) ;; *) return 1 ;; esac
	lower="$(printf '%s' "$host" | tr 'A-Z' 'a-z')"
	case "$lower" in localhost|*.localhost|*.local|*.internal|*.home.arpa) return 1 ;; esac
	URL_HOST="$lower"
	URL_PORT="$port"
	URL_AUTHORITY="$authority"
}

resolve_public_ips() {
	local host="$1" addresses ip count
	addresses="$(nslookup "$host" 2>/dev/null | awk '
		/^Name:/ { named = 1; next }
		named == 1 && /^Address:/ { print $2; named = 0 }
	')"
	[ -n "$addresses" ] || return 1
	for ip in $addresses; do
		is_public_ip "$ip" || return 1
	done
	count=0
	for ip in $addresses; do
		case "$ip" in *:*) continue ;; esac
		printf '%s\n' "$ip"
		count=$((count + 1))
		[ "$count" -ge 8 ] && return 0
	done
	for ip in $addresses; do
		case "$ip" in *:*) ;; *) continue ;; esac
		printf '%s\n' "$ip"
		count=$((count + 1))
		[ "$count" -ge 8 ] && return 0
	done
	return 0
}

download_https() {
	local url="$1" output="$2" redirects=0 addresses ip resolve code location part headers downloaded
	part="$output.part"
	headers="$output.headers"
	while [ "$redirects" -le 3 ]; do
		parse_https_url "$url" || return 1
		addresses="$(resolve_public_ips "$URL_HOST")" || return 1
		set -- curl --silent --show-error \
			--connect-timeout 15 --max-time 60 --max-filesize "$MAX_PROFILE_BYTES" \
			--proto '=https' --proto-redir '=https' --max-redirs 0 \
			--dump-header "$headers" --output "$part" --write-out '%{http_code}'
		downloaded=0
		for ip in $addresses; do
			rm -f "$part" "$headers"
			case "$ip" in *:*) resolve="$URL_HOST:$URL_PORT:[$ip]" ;; *) resolve="$URL_HOST:$URL_PORT:$ip" ;; esac
			if code="$("$@" --resolve "$resolve" "$url")"; then
				downloaded=1
				break
			fi
		done
		if [ "$downloaded" -ne 1 ]; then
			rm -f "$part" "$headers"
			return 1
		fi
		case "$code" in
		200)
			mv "$part" "$output"
			rm -f "$headers"
			return 0
			;;
		301|302|303|307|308)
			[ "$redirects" -lt 3 ] || return 1
			location="$(awk 'tolower($1) == "location:" { sub(/^[^:]*:[[:space:]]*/, ""); print }' "$headers" | tail -n 1 | tr -d '\r')"
			case "$location" in
			https://*) url="$location" ;;
			/*) url="https://$URL_AUTHORITY$location" ;;
			*) return 1 ;;
			esac
			redirects=$((redirects + 1))
			;;
		*) return 1 ;;
		esac
	done
	return 1
}

if [ -z "$SECTION" ]; then
	echo "usage: update-subscription.sh <uci-section>" >&2
	exit 2
fi

case "$SECTION" in
*[!A-Za-z0-9_]*|"")
	echo "invalid subscription section" >&2
	exit 2
	;;
esac

if [ "${SPIKE_APPLY_MANAGED:-0}" != 1 ]; then
	exec "$SPIKE_APPLY" submit subscription "$SECTION"
fi

enabled="$(uci -q get "$CONF.$SECTION.enabled" || echo 0)"
url="$(uci -q get "$CONF.$SECTION.url" || true)"
name="$(uci -q get "$CONF.$SECTION.name" || echo "$SECTION")"

case "$enabled" in
1|on|true|yes) ;;
*)
	log "subscription $SECTION disabled"
	exit 0
	;;
esac

if [ -z "$url" ]; then
	log "subscription $SECTION has no url"
	exit 1
fi

case "$url" in
https://*) ;;
*)
	log "subscription $SECTION rejected: url must use https"
	exit 1
	;;
esac

safe_name="$(printf '%s' "$name" | tr -c 'A-Za-z0-9._-' '_' )"
[ -n "$safe_name" ] || safe_name="$SECTION"
dest="$PROFILE_DIR/${safe_name}.conf"
tmp="$dest.tmp.$$"

cleanup() {
	rm -f "$tmp" "$tmp.part" "$tmp.headers"
}
trap cleanup EXIT INT TERM HUP

mkdir -p "$PROFILE_DIR"
if ! download_https "$url" "$tmp"; then
	log "subscription $SECTION download failed"
	exit 1
fi

if [ ! -s "$tmp" ]; then
	rm -f "$tmp"
	log "subscription $SECTION downloaded an empty file"
	exit 1
fi

if ! "$SPIKE_CTL" check -f "$tmp" >/dev/null 2>&1; then
	rm -f "$tmp"
	log "subscription $SECTION rejected: profile validation failed"
	exit 1
fi

mv "$tmp" "$dest"
chmod 0640 "$dest"
trap - EXIT INT TERM HUP
log "subscription $SECTION saved as $(basename "$dest")"
