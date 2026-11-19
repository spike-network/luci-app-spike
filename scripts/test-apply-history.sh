#!/bin/sh
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APPLY="${SPIKE_APPLY_TEST_BIN:?set SPIKE_APPLY_TEST_BIN to a local Rust spike-apply binary}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
if ! command -v jsonfilter >/dev/null 2>&1; then
	PATH="$ROOT/scripts/fixtures:$PATH"
	export PATH
fi

for id in 100-1 200-1 300-1; do
	mkdir -p "$TMP/run/operations/$id"
	cat > "$TMP/run/operations/$id/state.json" <<-EOF
	{"operation_id":"$id","action":"apply","phase":"committed","result":"succeeded","message":"active","action_taken":"reload","started_at":${id%-*},"updated_at":${id%-*}}
	EOF
done

SPIKE_RUN="$TMP/run" SPIKE_STATE="$TMP/state" SPIKE_ETC="$TMP/etc" \
	"$APPLY" history 2 > "$TMP/history.json"

python3 - "$TMP/history.json" <<'PY'
import json
import sys

data = json.load(open(sys.argv[1]))
assert data['ok'] is True
assert data['limit'] == 2
assert [item['operation_id'] for item in data['operations']] == ['300-1', '200-1']
PY

echo "apply history tests passed"
