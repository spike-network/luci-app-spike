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
MAX_HEADER_BYTES=65536
MAX_LOG_BYTES=262144
URL_HOST=""
URL_PORT=""
URL_AUTHORITY=""
DOWNLOAD_PART=""
DOWNLOAD_HEADERS=""
DOWNLOAD_UNCHANGED=0
DOWNLOAD_REDIRECTED=0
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

rotate_log() {
	local size
	[ -f "$LOG_FILE" ] && [ ! -L "$LOG_FILE" ] || return 0
	size="$(wc -c < "$LOG_FILE" 2>/dev/null | tr -d '[:space:]')" || return 0
	case "$size" in
	""|*[!0-9]*) return 0 ;;
	esac
	if [ "$size" -gt "$MAX_LOG_BYTES" ]; then
		mv -f "$LOG_FILE" "$LOG_FILE.1" 2>/dev/null || return 0
		chmod 0600 "$LOG_FILE.1" 2>/dev/null || true
	fi
}

log() {
	local log_dir
	logger -t spike "$*"
	log_dir="$(dirname "$LOG_FILE")"
	mkdir -p "$log_dir"
	chmod 0700 "$log_dir" 2>/dev/null || true
	rotate_log
	(umask 077; echo "$(date '+%Y-%m-%d %H:%M:%S') [subscription] $*" >> "$LOG_FILE")
}

is_public_ip() {
	local ip="$1"
	case "$ip" in
	*:*)
		awk -v ip="$ip" '
			function parse_hex(s,    i, c, v, pos) {
				if (length(s) < 1 || length(s) > 4 || s !~ /^[0-9a-f]+$/) return -1
				v = 0
				for (i = 1; i <= length(s); i++) {
					c = substr(s, i, 1)
					pos = index("0123456789abcdef", c) - 1
					v = v * 16 + pos
				}
				return v
			}
			function parse_ipv4_tail(s, out,    n, a, i) {
				n = split(s, a, ".")
				if (n != 4) return 0
				for (i = 1; i <= 4; i++) {
					if (a[i] !~ /^[0-9]+$/ || length(a[i]) > 3 || a[i] + 0 > 255) return 0
					if (length(a[i]) > 1 && substr(a[i], 1, 1) == "0") return 0
				}
				out[1] = a[1] * 256 + a[2]
				out[2] = a[3] * 256 + a[4]
				return 1
			}
			BEGIN {
				ip = tolower(ip)
				if (ip == "" || ip ~ /[^0-9a-f:.]/ || index(ip, ":::") > 0) exit 1
				dd = index(ip, "::")
				if (dd > 0) {
					left_str = substr(ip, 1, dd - 1)
					right_str = substr(ip, dd + 2)
					if (index(right_str, "::") > 0) exit 1
					if (left_str != "" && (left_str ~ /^:/ || left_str ~ /:$/)) exit 1
					if (right_str != "" && (right_str ~ /^:/ || right_str ~ /:$/)) exit 1
				} else {
					left_str = ip
					right_str = ""
					if (left_str ~ /^:/ || left_str ~ /:$/) exit 1
				}
				nl = (left_str == "") ? 0 : split(left_str, L, ":")
				nr = (right_str == "") ? 0 : split(right_str, R, ":")
				lcount = 0
				rcount = 0
				if (dd == 0) {
					if (nl > 0 && index(L[nl], ".") > 0) {
						if (!parse_ipv4_tail(L[nl], v4)) exit 1
						for (i = 1; i < nl; i++) {
							val = parse_hex(L[i])
							if (val < 0) exit 1
							lh[++lcount] = val
						}
						lh[++lcount] = v4[1]
						lh[++lcount] = v4[2]
					} else {
						for (i = 1; i <= nl; i++) {
							val = parse_hex(L[i])
							if (val < 0) exit 1
							lh[++lcount] = val
						}
					}
					if (lcount != 8) exit 1
					for (i = 1; i <= 8; i++) h[i] = lh[i]
				} else {
					for (i = 1; i <= nl; i++) {
						val = parse_hex(L[i])
						if (val < 0) exit 1
						lh[++lcount] = val
					}
					if (nr > 0 && index(R[nr], ".") > 0) {
						if (!parse_ipv4_tail(R[nr], v4)) exit 1
						for (i = 1; i < nr; i++) {
							val = parse_hex(R[i])
							if (val < 0) exit 1
							rh[++rcount] = val
						}
						rh[++rcount] = v4[1]
						rh[++rcount] = v4[2]
					} else {
						for (i = 1; i <= nr; i++) {
							val = parse_hex(R[i])
							if (val < 0) exit 1
							rh[++rcount] = val
						}
					}
					if (lcount + rcount > 7) exit 1
					for (i = 1; i <= lcount; i++) h[i] = lh[i]
					zeros = 8 - lcount - rcount
					for (i = 1; i <= zeros; i++) h[lcount + i] = 0
					for (i = 1; i <= rcount; i++) h[lcount + zeros + i] = rh[i]
				}
				# ::/128, ::1/128, ::/96 (IPv4-compatible)
				if (h[1] == 0 && h[2] == 0 && h[3] == 0 && h[4] == 0 && h[5] == 0 && h[6] == 0) exit 1
				# ::ffff:0:0/96 (IPv4-mapped)
				if (h[1] == 0 && h[2] == 0 && h[3] == 0 && h[4] == 0 && h[5] == 0 && h[6] == 65535) exit 1
				# ::ffff:0:0:0/96 (IPv4-translated)
				if (h[1] == 0 && h[2] == 0 && h[3] == 0 && h[4] == 0 && h[5] == 65535 && h[6] == 0) exit 1
				# 64:ff9b::/96 (NAT64 well-known)
				if (h[1] == 100 && h[2] == 65435 && h[3] == 0 && h[4] == 0 && h[5] == 0 && h[6] == 0) exit 1
				# 64:ff9b:1::/48 (NAT64 local-use)
				if (h[1] == 100 && h[2] == 65435 && h[3] == 1) exit 1
				# 100::/64 (Discard-Only)
				if (h[1] == 256 && h[2] == 0 && h[3] == 0 && h[4] == 0) exit 1
				# 2001::/32 (Teredo)
				if (h[1] == 8193 && h[2] == 0) exit 1
				# 2001:2::/48 (Benchmarking)
				if (h[1] == 8193 && h[2] == 2 && h[3] == 0) exit 1
				# 2001:10::/28 (ORCHID)
				if (h[1] == 8193 && h[2] >= 16 && h[2] <= 31) exit 1
				# 2001:20::/28 (ORCHIDv2)
				if (h[1] == 8193 && h[2] >= 32 && h[2] <= 47) exit 1
				# 2001:db8::/32 (Documentation)
				if (h[1] == 8193 && h[2] == 3512) exit 1
				# 2002::/16 (6to4)
				if (h[1] == 8194) exit 1
				# fc00::/7 (Unique Local)
				if (h[1] >= 64512 && h[1] <= 65023) exit 1
				# fe80::/10 (Link-Local)
				if (h[1] >= 65152 && h[1] <= 65215) exit 1
				# fec0::/10 (Deprecated Site-Local)
				if (h[1] >= 65216 && h[1] <= 65279) exit 1
				# ff00::/8 (Multicast)
				if (h[1] >= 65280) exit 1
				exit 0
			}
		'
		return $?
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
	case "$url" in
	*[[:cntrl:]]*|*[[:space:]]*|*'"'*|*'\'*|*"
"*) return 1 ;;
	esac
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

exec_curl_with_url() {
	local target_url="$1" fd_dir="${SPIKE_API_FD_DIRECTORY:-/proc/self/fd}"
	shift
	[ -d "$fd_dir" ] || fd_dir="/dev/fd"
	exec 3<<EOF
url = "$target_url"
EOF
	exec "$@" --config "$fd_dir/3" 2>/dev/null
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

matches_committed_body() {
	local digest
	[ -n "$1" ] && [ -f "$dest" ] && [ ! -L "$dest" ] && [ -s "$dest" ] || return 1
	digest="$(sha256sum < "$dest")" || return 1
	[ "${digest%% *}" = "$1" ]
}

download_https() {
	local conditional=0 url="$1" output="$2" redirects=0 addresses ip resolve code location part headers downloaded etag modified header_bytes body_bytes
	umask 077
	if [ -n "$STAGE" ]; then
		part="$STAGE/.download.$$.part"
		headers="$STAGE/.download.$$.headers"
	else
		part="$output.part"
		headers="$output.headers"
	fi
	DOWNLOAD_PART="$part"
	DOWNLOAD_HEADERS="$headers"
	while [ "$redirects" -le 3 ]; do
		parse_https_url "$url" || return 1
		addresses="$(resolve_public_ips "$URL_HOST")" || return 1
		set -- curl --silent --globoff --noproxy '*' \
			--connect-timeout 15 --max-time 60 --max-filesize "$MAX_PROFILE_BYTES" \
			--proto '=https' --proto-redir '=https' --max-redirs 0 \
			--dump-header "$headers" --output "$part" --write-out '%{http_code}'
		# The worker supplies a digest only for the frozen section, URL and target.
		if [ "$redirects" -eq 0 ] && matches_committed_body "${SPIKE_SUBSCRIPTION_SHA256:-}"; then
			etag="$(read_cached_value etag)" || return 1
			modified="$(read_cached_value last_modified)" || return 1
			[ -z "$etag$modified" ] || conditional=1
			[ -z "$etag" ] || set -- "$@" --header "If-None-Match: $etag"
			[ -z "$modified" ] || set -- "$@" --header "If-Modified-Since: $modified"
		fi
		downloaded=0
		for ip in $addresses; do
			rm -f "$part" "$headers"
			case "$ip" in *:*) resolve="$URL_HOST:$URL_PORT:[$ip]" ;; *) resolve="$URL_HOST:$URL_PORT:$ip" ;; esac
			if code="$(exec_curl_with_url "$url" "$@" --resolve "$resolve")"; then
				downloaded=1
				break
			fi
		done
		if [ "$downloaded" -ne 1 ]; then
			rm -f "$part" "$headers"
			return 1
		fi
		if [ -f "$headers" ]; then
			[ ! -L "$headers" ] || { rm -f "$part" "$headers"; return 1; }
			header_bytes="$(wc -c < "$headers" | tr -d '[:space:]')" || { rm -f "$part" "$headers"; return 1; }
			[ "$header_bytes" -le "$MAX_HEADER_BYTES" ] || { rm -f "$part" "$headers"; return 1; }
		fi
		case "$code" in
		200)
			[ -f "$part" ] && [ ! -L "$part" ] || { rm -f "$part" "$headers"; return 1; }
			body_bytes="$(wc -c < "$part" | tr -d '[:space:]')" || { rm -f "$part" "$headers"; return 1; }
			[ "$body_bytes" -le "$MAX_PROFILE_BYTES" ] || { rm -f "$part" "$headers"; return 1; }
			chmod 0600 "$part" || return 1
			mv "$part" "$output" || return 1
			chmod 0600 "$output" || return 1
			DOWNLOAD_HEADERS="$headers"
			return 0
			;;
		304)
			[ "$conditional" -eq 1 ] && [ "$redirects" -eq 0 ] || return 1
			rm -f "$part"
			DOWNLOAD_HEADERS="$headers"
			DOWNLOAD_UNCHANGED=1
			return 0
			;;
		301|302|303|307|308)
			[ "$redirects" -lt 3 ] || return 1
			location="$(awk 'tolower($1) == "location:" { sub(/^[^:]*:[[:space:]]*/, ""); sub(/[[:space:]]+$/, ""); print }' "$headers" | tail -n 1)"
			case "$location" in
			//*) return 1 ;;
			https://*) url="$location" ;;
			/*) url="https://$URL_AUTHORITY$location" ;;
			*) return 1 ;;
			esac
			DOWNLOAD_REDIRECTED=1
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
	[ "$DOWNLOAD_REDIRECTED" -eq 0 ] || value=""
	if [ -n "$value" ]; then
		write_state_value etag "$value" || return 1
	elif [ "$DOWNLOAD_UNCHANGED" -eq 0 ]; then
		write_state_value etag '' || return 1
	else
		value="$(read_cached_value etag)" || return 1
		write_state_value etag "$value" || return 1
	fi
	value="$(header_value last-modified)"
	[ "$DOWNLOAD_REDIRECTED" -eq 0 ] || value=""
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

tmp=""
cleanup() {
	local code=$?
	trap - EXIT
	[ -z "${tmp:-}" ] || rm -f "$tmp" || code=1
	[ -z "${DOWNLOAD_PART:-}" ] || rm -f "$DOWNLOAD_PART" || code=1
	[ -z "${DOWNLOAD_HEADERS:-}" ] || rm -f "$DOWNLOAD_HEADERS" || code=1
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

if [ -z "$url" ]; then
	UPDATE_ERROR="invalid_url"
	log "subscription $SECTION has no url"
	exit 1
fi

case "$url" in
https://*) ;;
*)
	UPDATE_ERROR="invalid_url"
	log "subscription $SECTION rejected: url must use https"
	exit 1
	;;
esac

safe_name="$(printf '%s' "$name" | LC_ALL=C tr -c 'A-Za-z0-9._-' '_' )"
[ -n "$safe_name" ] || safe_name="$SECTION"
dest="$PROFILE_DIR/${safe_name}.conf"
tmp="$dest.tmp.$$"

mkdir -p "$PROFILE_DIR"
if ! download_https "$url" "$tmp"; then
	log "subscription $SECTION download failed"
	exit 1
fi

if [ "$DOWNLOAD_UNCHANGED" -eq 1 ]; then
	# A 304 carries no Profile. Do not acknowledge it without a usable local body.
	if ! matches_committed_body "$SPIKE_SUBSCRIPTION_SHA256" || ! "$SPIKE_CTL" check -f "$dest" >/dev/null 2>&1; then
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
	mv "$tmp" "$STAGE/identical.conf"
	log "subscription $SECTION content is unchanged"
	exit 0
fi

mv "$tmp" "$STAGE/profile.conf"
chmod 0600 "$STAGE/profile.conf"
record_response_metadata
UPDATE_RESULT="updated"
UPDATE_ERROR=""
log "subscription $SECTION staged for runtime application"
