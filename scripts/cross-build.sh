#!/bin/sh
# Cross-compile Spike on this machine only. Never run this on OpenWrt.
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SPIKE_SRC="${SPIKE_SRC:-$ROOT/../spike-core}"
TARGET="${SPIKE_TARGET:-aarch64-unknown-linux-musl}"
OUT_DIR="${SPIKE_OUT_DIR:-$ROOT/spike/files/bin}"
ZIG_REAL="${ZIG_REAL:-$(command -v zig 2>/dev/null || printf '/opt/homebrew/bin/zig')}"

if [ -f /etc/openwrt_release ]; then
	echo "error: refuse to compile on OpenWrt; cross-build on the development host" >&2
	exit 1
fi

if [ ! -f "$SPIKE_SRC/Cargo.toml" ]; then
	echo "error: Spike source not found at $SPIKE_SRC (set SPIKE_SRC)" >&2
	exit 1
fi

if ! command -v cargo >/dev/null 2>&1; then
	echo "error: cargo is required on the development host" >&2
	exit 1
fi

if ! command -v cargo-zigbuild >/dev/null 2>&1; then
	echo "error: cargo-zigbuild is required (cargo install cargo-zigbuild)" >&2
	exit 1
fi

if ! command -v python3 >/dev/null 2>&1; then
	echo "error: python3 is required on the development host" >&2
	exit 1
fi

if [ ! -x "$ZIG_REAL" ]; then
	echo "error: zig not found at $ZIG_REAL" >&2
	exit 1
fi

WRAP_DIR="$(mktemp -d)"
cleanup() { rm -rf "$WRAP_DIR"; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

cat > "$WRAP_DIR/zig" <<'EOF'
#!/usr/bin/env python3
import os, sys
real = os.environ["ZIG_REAL"]
args = [a for a in sys.argv[1:] if "fix-cortex-a53-843419" not in a]
os.execv(real, [real, *args])
EOF
chmod +x "$WRAP_DIR/zig"

echo "cross-building $TARGET from $SPIKE_SRC"
(
	cd "$SPIKE_SRC"
	ZIG_REAL="$ZIG_REAL" PATH="$WRAP_DIR:$PATH" cargo zigbuild --release --locked --target "$TARGET" \
		-p spike-app -p spike-apply --bin spike --bin spike-apply
)

TARGET_DIR="${CARGO_TARGET_DIR:-target}"
case "$TARGET_DIR" in
	/*) ;;
	*) TARGET_DIR="$SPIKE_SRC/$TARGET_DIR" ;;
esac
BUILD="$TARGET_DIR/$TARGET/release"
for binary in spike spike-apply; do
	if [ ! -x "$BUILD/$binary" ]; then
		echo "error: missing $BUILD/$binary" >&2
		exit 1
	fi
done

mkdir -p "$OUT_DIR"
for binary in spike spike-apply; do
	cp "$BUILD/$binary" "$OUT_DIR/$binary"
	chmod 0755 "$OUT_DIR/$binary"
	echo "wrote $OUT_DIR/$binary"
	file "$OUT_DIR/$binary" 2>/dev/null || true
done
