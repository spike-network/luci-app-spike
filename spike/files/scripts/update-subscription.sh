#!/bin/sh
# Download a subscription URL from UCI into /etc/spike/profiles/.

set -eu

SECTION="${1:-}"
CONF="spike"
PROFILE_DIR="${PROFILE_DIR:-/etc/spike/profiles}"
LOG_FILE="${LOG_FILE:-/var/log/spike/spike.log}"
SPIKE_CTL="${SPIKE_CTL:-/usr/libexec/spike-ctl}"
SPIKE_APPLY="${SPIKE_APPLY:-/usr/libexec/spike-apply}"
SUBSCRIPTION_STATE_ROOT="${SUBSCRIPTION_STATE_ROOT:-/var/lib/spike/subscriptions}"
MAX_PROFILE_BYTES=2097152
URL_HOST=""
URL_PORT=""
URL_AUTHORITY=""
DOWNLOAD_HEADERS=""
DOWNLOAD_UNCHANGED=0
STATE_DIR=""
READ_STATE_DIR=""
STAGE="${SPIKE_SUBSCRIPTION_STAGE:-}"
UPDATE_RESULT="failed"
UPDATE_ERROR="download_failed"

configuration_uci() {
	if [ -n "${SPIKE_CANDIDATE_UCI:-}" ]; then
		local descriptors=/proc/self/fd
		[ "$#" -eq 3 ] && [ "$1" = -q ] && [ "$2" = get ] || return 1
		case "$3" in spike.*) ;; *) return 1 ;; esac
		[ -f "$SPIKE_CANDIDATE_UCI" ] && [ ! -L "$SPIKE_CANDIDATE_UCI" ] || return 1
		[ -d "$descriptors" ] || descriptors=/dev/fd
		uci -q get "$descriptors/3.${3#spike.}" 3< "$SPIKE_CANDIDATE_UCI"
	else
		uci "$@"
	fi
}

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
	local url="$1" output="$2" redirects=0 addresses ip resolve code location part headers downloaded etag modified
	part="$output.part"
	headers="$output.headers"
	while [ "$redirects" -le 3 ]; do
		parse_https_url "$url" || return 1
		addresses="$(resolve_public_ips "$URL_HOST")" || return 1
		set -- curl --silent --show-error \
			--connect-timeout 15 --max-time 60 --max-filesize "$MAX_PROFILE_BYTES" \
			--proto '=https' --proto-redir '=https' --max-redirs 0 \
			--dump-header "$headers" --output "$part" --write-out '%{http_code}'
		if [ "$redirects" -eq 0 ] && [ -n "$STATE_DIR" ] && [ -s "$dest" ]; then
			etag="$(read_cached_value etag)" || return 1
			modified="$(read_cached_value last_modified)" || return 1
			[ -z "$etag" ] || set -- "$@" --header "If-None-Match: $etag"
			[ -z "$modified" ] || set -- "$@" --header "If-Modified-Since: $modified"
		fi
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
			mv "$part" "$output" || return 1
			DOWNLOAD_HEADERS="$headers"
			return 0
			;;
		304)
			rm -f "$part"
			DOWNLOAD_HEADERS="$headers"
			DOWNLOAD_UNCHANGED=1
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

safe_header_value() {
	tr -d '\r\n' | cut -c 1-256
}

header_value() {
	local name="$1"
	[ -f "$DOWNLOAD_HEADERS" ] || return 0
	awk -v wanted="$name" '
		tolower($1) == wanted ":" {
			sub(/^[^:]*:[[:space:]]*/, "")
			value = $0
		}
		END { print value }
	' "$DOWNLOAD_HEADERS" | safe_header_value
}

write_state_value() (
	local name="$1" value="$2" tmp
	tmp="$STATE_DIR/.$name.$$"
	umask 077
	trap 'rm -f "$tmp"' EXIT
	printf '%s\n' "$value" > "$tmp" || return 1
	chmod 0600 "$tmp" || return 1
	[ ! -d "$STATE_DIR/$name" ] || return 1
	mv "$tmp" "$STATE_DIR/$name" || return 1
)

read_cached_value() {
	local path="$READ_STATE_DIR/$1"
	if [ -e "$path" ] || [ -L "$path" ]; then
		[ -f "$path" ] && [ ! -L "$path" ] || return 1
		cat "$path" || return 1
	fi
}

record_update_state() {
	[ -n "$STATE_DIR" ] || return 0
	write_state_value last_attempt "$(date +%s)" || return 1
	write_state_value last_error "$UPDATE_ERROR" || return 1
	write_state_value last_result "$UPDATE_RESULT" || return 1
}

record_response_metadata() {
	local value userinfo key number
	UPDATE_ERROR="state_write_failed"
	value="$(header_value etag)"
	if [ -n "$value" ]; then
		write_state_value etag "$value" || return 1
	elif [ "$DOWNLOAD_UNCHANGED" -eq 0 ]; then
		write_state_value etag '' || return 1
	else
		value="$(read_cached_value etag)" || return 1
		write_state_value etag "$value" || return 1
	fi
	value="$(header_value last-modified)"
	if [ -n "$value" ]; then
		write_state_value last_modified "$value" || return 1
	elif [ "$DOWNLOAD_UNCHANGED" -eq 0 ]; then
		write_state_value last_modified '' || return 1
	else
		value="$(read_cached_value last_modified)" || return 1
		write_state_value last_modified "$value" || return 1
	fi
	userinfo="$(header_value subscription-userinfo)"
	for key in upload download total expire; do
		number="$(printf '%s' "$userinfo" | tr ';' '\n' | awk -F= -v wanted="$key" '
			{ gsub(/^[[:space:]]+|[[:space:]]+$/, "", $1); gsub(/^[[:space:]]+|[[:space:]]+$/, "", $2) }
			tolower($1) == wanted && $2 ~ /^[0-9]+$/ { print $2; exit }
		')"
		if [ -z "$number" ]; then number="$(read_cached_value "$key")" || return 1; fi
		write_state_value "$key" "$number" || return 1
	done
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

# Only the lifecycle worker may accept these staged files. Validation still uses
# a temporary Profile beside its real destination, preserving relative includes.
[ -n "$STAGE" ] && [ -d "$STAGE" ] && [ ! -L "$STAGE" ] || exit 1
STATE_DIR="$STAGE/state"
READ_STATE_DIR="$SUBSCRIPTION_STATE_ROOT/$SECTION"
umask 077
mkdir -m 0700 "$STATE_DIR"

enabled="$(configuration_uci -q get "$CONF.$SECTION.enabled" || echo 0)"
url="$(configuration_uci -q get "$CONF.$SECTION.url" || true)"
name="$(configuration_uci -q get "$CONF.$SECTION.name" || echo "$SECTION")"

case "$enabled" in
1|on|true|yes) ;;
*)
	write_state_value last_result disabled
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
	local code=$?
	trap - EXIT
	rm -f "$tmp" "$tmp.part" "$tmp.headers" || code=1
	if [ "$code" -ne 0 ]; then
		UPDATE_RESULT="failed"
		[ -n "$UPDATE_ERROR" ] || UPDATE_ERROR="state_write_failed"
	fi
	record_update_state || code=1
	exit "$code"
}
trap cleanup EXIT
trap 'UPDATE_ERROR=interrupted; exit 130' INT
trap 'UPDATE_ERROR=interrupted; exit 143' TERM
trap 'UPDATE_ERROR=interrupted; exit 129' HUP

mkdir -p "$PROFILE_DIR"
if ! download_https "$url" "$tmp"; then
	log "subscription $SECTION download failed"
	exit 1
fi

if [ "$DOWNLOAD_UNCHANGED" -eq 1 ]; then
	# A 304 carries no Profile. Do not acknowledge it without a usable local body.
	if [ ! -s "$dest" ] || ! "$SPIKE_CTL" check -f "$dest" >/dev/null 2>&1; then
		UPDATE_ERROR="validation_failed"
		log "subscription $SECTION rejected: unchanged response has no valid local profile"
		exit 1
	fi
	record_response_metadata
	UPDATE_RESULT="unchanged"
	UPDATE_ERROR=""
	log "subscription $SECTION is unchanged"
	exit 0
fi

if [ ! -s "$tmp" ]; then
	rm -f "$tmp"
	log "subscription $SECTION downloaded an empty file"
	exit 1
fi

if ! "$SPIKE_CTL" check -f "$tmp" >/dev/null 2>&1; then
	rm -f "$tmp"
	UPDATE_ERROR="validation_failed"
	log "subscription $SECTION rejected: profile validation failed"
	exit 1
fi

if [ -f "$dest" ] && cmp -s "$tmp" "$dest"; then
	record_response_metadata
	UPDATE_RESULT="unchanged"
	UPDATE_ERROR=""
	rm -f "$tmp"
	log "subscription $SECTION content is unchanged"
	exit 0
fi

mv "$tmp" "$STAGE/profile.conf"
chmod 0600 "$STAGE/profile.conf"
record_response_metadata
UPDATE_RESULT="updated"
UPDATE_ERROR=""
log "subscription $SECTION staged for runtime application"
