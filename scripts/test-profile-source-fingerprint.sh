#!/bin/sh

set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
APPLY="${SPIKE_APPLY_TEST_BIN:-$ROOT/spike/files/spike-apply}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM

mkdir -p \
	"$TMP/bin" \
	"$TMP/etc/profiles/includes" \
	"$TMP/etc/profiles/modules" \
	"$TMP/state/control" \
	"$TMP/state/modules" \
	"$TMP/cache" \
	"$TMP/runtime" \
	"$TMP/run"

cat > "$TMP/bin/uci" <<'EOF'
#!/bin/sh
case "$*" in
*-q\ get\ spike.main.profile) printf '%s\n' active.conf ;;
*) exit 1 ;;
esac
EOF
chmod +x "$TMP/bin/uci"

cat > "$TMP/etc/profiles/active.conf" <<'EOF'
#!include includes/rules.list
[General]
loglevel = notify
[Module]
Local = modules/local.sgmodule
Remote = https://example.test/remote.sgmodule
EOF
cat > "$TMP/etc/profiles/includes/rules.list" <<'EOF'
DOMAIN,example.test,DIRECT
EOF
cat > "$TMP/etc/profiles/modules/local.sgmodule" <<'EOF'
#!name=Local
[Rule]
DOMAIN,local.example,DIRECT
EOF
cat > "$TMP/state/modules/Remote.sgmodule" <<'EOF'
#!name=Remote
[Rule]
DOMAIN,remote.example,DIRECT
EOF
cat > "$TMP/etc/profiles/inactive.conf" <<'EOF'
[Rule]
FINAL,DIRECT
EOF

fingerprint() {
	PATH="$TMP/bin:$PATH" \
		SPIKE_CACHE="$TMP/cache" \
		SPIKE_RUNTIME="$TMP/runtime" \
		SPIKE_ETC="$TMP/etc" \
		SPIKE_STATE="$TMP/state/control" \
		SPIKE_STATE_ROOT="$TMP/state" \
		SPIKE_RUN="$TMP/run" \
		"$APPLY" source-fingerprint
}

initial="$(fingerprint)"
[ -n "$initial" ]

printf '%s\n' '# inactive edit' >> "$TMP/etc/profiles/inactive.conf"
[ "$(fingerprint)" = "$initial" ]

printf '%s\n' 'DOMAIN,included.example,DIRECT' >> "$TMP/etc/profiles/includes/rules.list"
after_include="$(fingerprint)"
[ "$after_include" != "$initial" ]

printf '%s\n' '# local module edit' >> "$TMP/etc/profiles/modules/local.sgmodule"
after_local_module="$(fingerprint)"
[ "$after_local_module" != "$after_include" ]

printf '%s\n' '# installed remote module edit' >> "$TMP/state/modules/Remote.sgmodule"
after_remote_module="$(fingerprint)"
[ "$after_remote_module" != "$after_local_module" ]

rm "$TMP/etc/profiles/includes/rules.list"
[ "$(fingerprint)" != "$after_remote_module" ]

if [ -n "${SPIKE_APPLY_TEST_BIN:-}" ]; then
	# Rust hashes in-process. Fail the Profile root lookup instead of injecting
	# an error into a digest subprocess that only the legacy coordinator calls.
	mv "$TMP/etc/profiles" "$TMP/etc/old-profiles"
	ln -s "$TMP/etc/missing-profiles" "$TMP/etc/profiles"
	if fingerprint >/dev/null 2>&1; then
		echo 'fingerprint succeeded without a Profile root' >&2
		exit 1
	fi
else
	mkdir -p "$TMP/failbin"
	cat > "$TMP/failbin/sha256sum" <<'EOF'
#!/bin/sh
if [ "$#" -eq 0 ] || [ "${1##*/}" = manifest.sorted ]; then
	exit 1
fi
exec "$REAL_SHA256SUM" "$@"
EOF
	chmod +x "$TMP/failbin/sha256sum"
	REAL_SHA256SUM="$(command -v sha256sum)"
	export REAL_SHA256SUM
	if PATH="$TMP/failbin:$PATH" fingerprint >/dev/null 2>&1; then
		echo 'fingerprint succeeded after the digest command failed' >&2
		exit 1
	fi
fi

printf 'profile source fingerprint tests passed\n'
