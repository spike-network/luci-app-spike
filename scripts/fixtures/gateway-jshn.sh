#!/bin/sh
# Read-only jshn adapter for the effective gateway object on development hosts.
json_load() {
	local fields
	fields="$(python3 - "$1" <<'PY_FIELDS'
import json, shlex, sys
data = json.loads(sys.argv[1])
def field(key, value):
    kind = {bool: "boolean", str: "string", list: "array"}.get(type(value), "invalid")
    print("fixture_kind_" + key + "=" + kind)
    if kind == "array":
        print("fixture_keys_" + key + "=" + shlex.quote(" ".join(str(i + 1) for i in range(len(value)))))
        for i, item in enumerate(value):
            field(key + "_" + str(i + 1), item)
    elif kind in ("boolean", "string"):
        print("fixture_value_" + key + "=" + shlex.quote(str(int(value)) if kind == "boolean" else value))
for name in ("forwarding_enabled", "ipv6_forwarding_enabled", "capture_ipv6_enabled", "interfaces", "client_cidrs"):
    if name in data:
        field(name, data[name])
PY_FIELDS
	)" || return 1
	eval "$fields"
	fixture_path=""
}
json_select() {
	if [ "$1" = .. ]; then fixture_path=""; else fixture_path="$1"; fi
}
json_get_keys() {
	eval "$1=\"\${fixture_keys_$fixture_path}\""
}
json_get_type() {
	eval "$1=\"\${fixture_kind_${fixture_path:+${fixture_path}_}$2:-}\""
	eval "[ -n \"\${$1}\" ]"
}
json_get_var() {
	eval "$1=\"\${fixture_value_${fixture_path:+${fixture_path}_}$2}\""
}
