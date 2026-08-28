#!/bin/sh
# SSH via local HTTP CONNECT proxy. Dropbear has no SFTP.
PROXY="${SPIKE_PROXY:-127.0.0.1:2080}"
exec ssh -o BatchMode=yes -o ConnectTimeout=20 -o StrictHostKeyChecking=no \
	-o UserKnownHostsFile=/dev/null \
	-o "ProxyCommand=connect -H $PROXY %h %p" "$@"
