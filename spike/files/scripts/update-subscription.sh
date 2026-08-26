#!/bin/sh
# Download a subscription URL from UCI into /etc/spike/profiles/.

set -eu

SECTION="${1:-}"
CONF="spike"
PROFILE_DIR="/etc/spike/profiles"
LOG_FILE="/var/log/spike/spike.log"

log() {
	logger -t spike "$*"
	mkdir -p "$(dirname "$LOG_FILE")"
	echo "$(date '+%Y-%m-%d %H:%M:%S') [subscription] $*" >> "$LOG_FILE"
}

if [ -z "$SECTION" ]; then
	echo "usage: update-subscription.sh <uci-section>" >&2
	exit 2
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
https://*|http://*) ;;
*)
	log "subscription $SECTION rejected: url must be http(s)"
	exit 1
	;;
esac

safe_name="$(printf '%s' "$name" | tr -c 'A-Za-z0-9._-' '_' )"
[ -n "$safe_name" ] || safe_name="$SECTION"
dest="$PROFILE_DIR/${safe_name}.conf"
tmp="$dest.tmp.$$"

mkdir -p "$PROFILE_DIR"
if ! curl -fsSL --max-time 60 --proto-redir =https "$url" -o "$tmp"; then
	rm -f "$tmp"
	log "subscription $SECTION download failed"
	exit 1
fi

if [ ! -s "$tmp" ]; then
	rm -f "$tmp"
	log "subscription $SECTION downloaded an empty file"
	exit 1
fi

mv "$tmp" "$dest"
chmod 0640 "$dest"
log "subscription $SECTION saved as $(basename "$dest")"

if [ "$(uci -q get "$CONF.main.enabled" || echo 0)" = 1 ]; then
	/etc/init.d/spike reload_profile >/dev/null 2>&1 || true
fi
