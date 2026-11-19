#!/bin/sh

set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
APPLY="${SPIKE_APPLY_TEST_BIN:-$ROOT/spike/files/spike-apply}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM

mkdir -p "$TMP/bin" "$TMP/etc" "$TMP/runtime" "$TMP/state"
touch "$TMP/etc/config"

cat >"$TMP/bin/uci" <<'EOF'
#!/bin/sh
case "$*" in
*spike.main.gateway_enabled) echo 1 ;;
*spike.main.capture) echo none ;;
*spike.main.compat_strict) echo 0 ;;
*) exit 1 ;;
esac
EOF

cat >"$TMP/bin/pidof" <<'EOF'
#!/bin/sh
[ -n "${FAKE_PIDOF_OUTPUT:-}" ] || exit 1
printf '%s\n' "$FAKE_PIDOF_OUTPUT"
EOF

cat >"$TMP/spike-init" <<'EOF'
#!/bin/sh
[ "$1" = render_candidate ] || exit 1
cat >"$2" <<'PROFILE'
[General]
mixed-port = 0
[Rule]
FINAL,DIRECT
PROFILE
EOF

cat >"$TMP/spike-ctl" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$FAKE_CTL_LOG"
printf '%s\n' '{"ok":true}'
EOF

chmod +x "$TMP/bin/uci" "$TMP/bin/pidof" "$TMP/spike-init" "$TMP/spike-ctl"

run_preflight() {
	PATH="$TMP/bin:$PATH" \
	SPIKE_CTL="$TMP/spike-ctl" \
	SPIKE_INIT="$TMP/spike-init" \
	SPIKE_CONFIG="$TMP/etc/config" \
	SPIKE_ETC="$TMP/etc" \
	SPIKE_STATE="$TMP/state" \
	SPIKE_PROC="$TMP/proc" \
	SPIKE_RUN="$TMP/runtime" \
	FAKE_CTL_LOG="$TMP/ctl.log" \
	FAKE_PIDOF_OUTPUT="${1:-}" \
	"$APPLY" preflight >/dev/null
}

: >"$TMP/ctl.log"
run_preflight 4321
grep -F -- 'doctor ' "$TMP/ctl.log" | grep -F -- '--allow-listener-owner-pid 4321' >/dev/null

: >"$TMP/ctl.log"
run_preflight ''
if grep -F -- '--allow-listener-owner-pid' "$TMP/ctl.log" >/dev/null; then
	echo "inactive runtime unexpectedly allowed occupied listeners" >&2
	exit 1
fi

: >"$TMP/ctl.log"
run_preflight '4321 4322'
if grep -F -- '--allow-listener-owner-pid' "$TMP/ctl.log" >/dev/null; then
	echo "ambiguous runtime ownership unexpectedly allowed occupied listeners" >&2
	exit 1
fi

if [ -n "${SPIKE_APPLY_TEST_BIN:-}" ]; then
	mkdir -p "$TMP/proc/4321" "$TMP/proc/4322"
	ln -s /bin/busybox "$TMP/proc/4321/exe"
	ln -s '/usr/bin/spike (deleted)' "$TMP/proc/4322/exe"
	: >"$TMP/ctl.log"
	run_preflight '4321 4322'
	grep -F -- 'doctor ' "$TMP/ctl.log" | grep -F -- '--allow-listener-owner-pid 4322' >/dev/null
	: >"$TMP/ctl.log"
	run_preflight '4321 4323'
	grep -F -- 'doctor ' "$TMP/ctl.log" | grep -F -- '--allow-listener-owner-pid 4323' >/dev/null
	: >"$TMP/ctl.log"
	run_preflight 4321
	if grep -F -- '--allow-listener-owner-pid' "$TMP/ctl.log" >/dev/null; then
		echo 'init script process counted as the listener owner' >&2
		exit 1
	fi
fi

printf 'preflight listener owner tests passed\n'
