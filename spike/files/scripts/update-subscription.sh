#!/bin/sh
# Download a subscription URL from UCI into /etc/spike/profiles/.

set -eu

SECTION="${1:-}"
CONF="spike"
PROFILE_DIR="/etc/spike/profiles"
LOG_FILE="/var/log/spike/spike.log"
SPIKE_CTL="/usr/libexec/spike-ctl"
SPIKE_APPLY="/usr/libexec/spike-apply"

log() {
	logger -t spike "$*"
	mkdir -p "$(dirname "$LOG_FILE")"
	echo "$(date '+%Y-%m-%d %H:%M:%S') [subscription] $*" >> "$LOG_FILE"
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

mkdir -p "$PROFILE_DIR"
if ! curl -fsSL --max-time 60 --proto =https --proto-redir =https "$url" -o "$tmp"; then
	rm -f "$tmp"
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
log "subscription $SECTION saved as $(basename "$dest")"
