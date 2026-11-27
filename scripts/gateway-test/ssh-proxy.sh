#!/bin/sh
# SSH helper for gateway tests (direct SSH or optional HTTP CONNECT proxy).
set -eu
PROXY="${SPIKE_PROXY:-}"
if [ -n "$PROXY" ]; then
	case "$PROXY" in
	-*|*[!A-Za-z0-9._:-]*)
		echo "error: SPIKE_PROXY must be an HTTP CONNECT host:port" >&2
		exit 2
		;;
	esac
	exec ssh -o BatchMode=yes -o ConnectTimeout=20 \
		-o "ProxyCommand=connect -H $PROXY %h %p" "$@"
fi
exec ssh -o BatchMode=yes -o ConnectTimeout=20 "$@"
