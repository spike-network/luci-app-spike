#!/bin/sh
# Cross-compile Spike on this machine only. Never run this on OpenWrt.
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SPIKE_SRC="${SPIKE_SRC:-$HOME/Projects/spike}"
TARGET="${SPIKE_TARGET:-aarch64-unknown-linux-musl}"
OUT_DIR="$ROOT/spike/files/bin"
ZIG_REAL="${ZIG_REAL:-/opt/homebrew/bin/zig}"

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

if [ ! -x "$ZIG_REAL" ]; then
	echo "error: zig not found at $ZIG_REAL" >&2
	exit 1
fi

WRAP_DIR="$(mktemp -d)"
cleanup() { rm -rf "$WRAP_DIR"; }
trap cleanup EXIT

cat > "$WRAP_DIR/zig" <<EOF
#!/usr/bin/env python3
import os, sys
real = "$ZIG_REAL"
args = [a for a in sys.argv[1:] if "fix-cortex-a53-843419" not in a]
os.execv(real, [real, *args])
EOF
chmod +x "$WRAP_DIR/zig"

echo "cross-building $TARGET from $SPIKE_SRC"
(
	cd "$SPIKE_SRC"
	PATH="$WRAP_DIR:$PATH" cargo zigbuild --release --locked --target "$TARGET" --bin spike
)

BIN="$SPIKE_SRC/target/$TARGET/release/spike"
if [ ! -x "$BIN" ]; then
	echo "error: missing $BIN" >&2
	exit 1
fi

mkdir -p "$OUT_DIR"
cp "$BIN" "$OUT_DIR/spike"
chmod 0755 "$OUT_DIR/spike"
echo "wrote $OUT_DIR/spike"
file "$OUT_DIR/spike" 2>/dev/null || true
ls -lh "$OUT_DIR/spike"
