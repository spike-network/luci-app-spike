#!/usr/bin/env python3
"""Grade Spike TUN gateway probes. Does not print node credentials or URLs."""

from __future__ import annotations

import argparse
import copy
import json
import re
from pathlib import Path

FAKE_PREFIXES = ("198.18.", "198.19.")


def load_json(path: Path):
    return json.loads(path.read_text())


def load_jsonl(path: Path) -> list[dict]:
    rows = []
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line:
            continue
        rows.append(json.loads(line))
    return rows


def is_fake(ip: str) -> bool:
    return bool(ip) and ip.startswith(FAKE_PREFIXES)


def is_public_ipv4(ip: str) -> bool:
    if not ip or is_fake(ip):
        return False
    if re.match(
        r"^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)", ip
    ):
        return False
    return bool(re.match(r"^\d+\.\d+\.\d+\.\d+$", ip))


def metric(doc: dict, *keys, default=0):
    cur = doc
    for key in keys:
        if not isinstance(cur, dict) or key not in cur:
            return default
        cur = cur[key]
    return cur


def classify_error(err: str) -> str:
    if not err:
        return ""
    low = err.lower()
    if "rejected by policy reject" in low:
        return "policy_reject"
    if "timeout" in low or "timed out" in low:
        return "timeout"
    if "connection refused" in low:
        return "refused"
    return "other"


def materialize_dataset(
    dataset: dict,
    gw: str,
    upstream: str,
    client: str,
    capture_mode: str | None = None,
    mixed_port: int | None = None,
    probe_ip: str | None = None,
    dns_server: str | None = None,
    sites: list[str] | None = None,
    probe_host: str | None = None,
    dns_name: str | None = None,
) -> dict:
    materialized = copy.deepcopy(dataset)
    original_mixed_port = materialized.get("mixed_port")
    ip_replacements = {
        materialized["spike_host"]: gw,
        materialized["upstream_gateway"]: upstream,
        materialized["client_host"]: client,
    }
    if probe_ip and materialized.get("probe_ip"):
        ip_replacements[materialized["probe_ip"]] = probe_ip
    if dns_server and materialized.get("external_dns_server"):
        ip_replacements[materialized["external_dns_server"]] = dns_server
    ip_replacements = {k: v for k, v in ip_replacements.items() if k}

    port_replacements = {}
    if mixed_port is not None and original_mixed_port is not None:
        port_replacements[f":{original_mixed_port}"] = f":{mixed_port}"

    all_replacements = {**ip_replacements, **port_replacements}
    branches = []
    for key in sorted(all_replacements, key=len, reverse=True):
        if key in port_replacements:
            branches.append(re.escape(key) + r"(?![0-9])")
        else:
            branches.append(r"(?<![0-9.])" + re.escape(key) + r"(?![0-9.])")
    pattern = re.compile("|".join(branches)) if branches else None

    def replace(value):
        if isinstance(value, dict):
            return {key: replace(item) for key, item in value.items()}
        if isinstance(value, list):
            return [replace(item) for item in value]
        if isinstance(value, str) and pattern is not None:
            return pattern.sub(lambda match: all_replacements[match.group(0)], value)
        return value

    materialized = replace(materialized)
    if mixed_port is not None:
        materialized["mixed_port"] = mixed_port
    if capture_mode is not None:
        materialized["expected_capture_mode"] = capture_mode
    if sites:
        site_cases = [
            {
                "id": f"site_{index}",
                "phase": "gateway",
                "type": "site",
                "host": host,
                "layer": "site_access",
                "expect": "captured_http_success",
            }
            for index, host in enumerate(sites, start=1)
        ]
        new_cases = []
        inserted = False
        for case in materialized.get("cases", []):
            if case.get("type") == "site":
                if not inserted:
                    new_cases.extend(site_cases)
                    inserted = True
                continue
            new_cases.append(case)
        if not inserted:
            new_cases.extend(site_cases)
        materialized["cases"] = new_cases
    if dns_name:
        for case in materialized.get("cases", []):
            if case.get("qname") == "www.example.test":
                case["qname"] = dns_name
            if case.get("id") == "https_example_fakeip":
                case["host"] = dns_name
    if probe_host:
        for case in materialized.get("cases", []):
            if case.get("id") in ("https_via_upstream_gw", "explicit_mixed_port"):
                case["host"] = probe_host
    return materialized


def is_transparent_capture_kind(kind: object, expected_mode: str) -> bool:
    return bool(kind) and str(kind).startswith(f"{expected_mode}-")


def connection_ids(conns: dict) -> set[str]:
    return {
        str(item["id"])
        for bucket in ("live", "recent")
        for item in conns.get(bucket) or []
        if item.get("id") is not None
    }


def connection_hits(
    conns: dict,
    mac: str | None,
    host: str | None,
    before_ids: set[str],
) -> list[dict]:
    hits = []
    seen = set()
    mac_n = (mac or "").lower()
    host_n = (host or "").lower()
    for bucket in ("live", "recent"):
        for item in conns.get(bucket) or []:
            connection_id = item.get("id")
            if connection_id is None or str(connection_id) in before_ids:
                continue
            if str(connection_id) in seen:
                continue
            seen.add(str(connection_id))
            client = item.get("client") or {}
            cmac = str(client.get("mac_address") or "").lower()
            if mac_n and cmac != mac_n:
                continue
            if host_n and str(item.get("host") or "").lower() != host_n:
                continue
            hits.append(item)
    return hits


def case_connection_view(ctx: dict, case_id: str) -> tuple[dict, set[str]]:
    snapshot = (ctx.get("case_connections") or {}).get(case_id)
    if snapshot:
        return snapshot["after"], connection_ids(snapshot["before"])
    return ctx["connections"], ctx["before_connection_ids"]


def grade_case(case: dict, probes: list[dict], ctx: dict) -> dict:
    cid = case["id"]
    expect = case.get("expect")
    layer = case.get("layer")
    result = {
        "id": cid,
        "layer": layer,
        "expect": expect,
        "pass": False,
        "reason": "",
        "probe": None,
    }
    if case.get("optional"):
        result["optional"] = True

    def take(pred):
        for row in probes:
            if pred(row):
                return row
        return None

    if cid == "ident":
        row = take(lambda r: r.get("id") == "ident")
        result["probe"] = row
        ip = (row or {}).get("ip") or ""
        client_ip = ip.split("/", 1)[0]
        expected_client = ctx.get("client") or ""
        ok = client_ip == expected_client
        result["pass"] = ok
        result["reason"] = f"client ip {ip}, expected {expected_client}"
        return result

    if case["type"] == "ping" and expect == "ok":
        rows = [
            row
            for row in probes
            if row.get("id") == "ping" and row.get("target") == case.get("target")
        ]
        row = rows[-1] if case.get("phase") == "gateway" and rows else (rows[0] if rows else None)
        result["probe"] = row
        result["pass"] = (row or {}).get("result") == "ok"
        result["reason"] = (row or {}).get("result") or "missing"
        return result

    if cid == "icmp_internet":
        target = case.get("target") or "198.51.100.1"
        row = take(lambda r: r.get("id") == "ping" and r.get("target") == target)
        result["probe"] = row
        result["pass"] = (row or {}).get("result") == "ok"
        result["reason"] = f"optional icmp={(row or {}).get('result')}"
        result["observed"] = (row or {}).get("result")
        return result

    if case["type"] == "dns":
        qtype = case.get("qtype", "a")
        row = take(
            lambda r: r.get("id") == "dns"
            and r.get("server") == case.get("server")
            and r.get("qname") == case.get("qname")
            and r.get("qtype", "a") == qtype
        )
        # www.example.test a @gw appears twice (baseline + gateway). pick last for gateway phase.
        matches = [
            r
            for r in probes
            if r.get("id") == "dns"
            and r.get("server") == case.get("server")
            and r.get("qname") == case.get("qname")
            and r.get("qtype", "a") == qtype
        ]
        if case.get("phase") == "gateway" and matches:
            row = matches[-1]
        elif matches:
            row = matches[0]
        result["probe"] = {
            k: (row or {}).get(k) for k in ("kind", "first", "server", "qname", "qtype")
        }
        kind = (row or {}).get("kind")
        first = (row or {}).get("first") or ""
        if expect == "fake_ip":
            result["pass"] = kind == "fake_ip" or is_fake(first)
            result["reason"] = f"kind={kind} first={first}"
        elif expect == "public_ip":
            result["pass"] = kind == "public_ip" or is_public_ipv4(first)
            result["reason"] = f"kind={kind} first={first}"
        elif expect == "empty_or_no_aaaa":
            result["pass"] = kind in ("empty", "none") and not first
            result["reason"] = f"kind={kind} first={first}"
        else:
            result["reason"] = f"unhandled expect {expect}"
        return result

    if cid == "https_via_upstream_gw":
        host = case.get("host") or "example.test"
        rows = [r for r in probes if r.get("id") == "https" and r.get("host") == host]
        row = rows[0] if rows else None
        result["probe"] = row
        code = str((row or {}).get("http_code") or "")
        result["pass"] = code.startswith("2") or code.startswith("3")
        result["reason"] = f"http {code}"
        return result

    if case["type"] == "route-get":
        rows = [
            r
            for r in probes
            if r.get("id") == "route-get" and r.get("target") == case.get("target")
        ]
        if expect == "via_upstream":
            row = next((r for r in rows if r.get("via") == ctx["upstream"]), rows[0] if rows else None)
        elif expect == "via_spike":
            row = next((r for r in rows if r.get("via") == ctx["gw"]), None)
        else:
            row = rows[-1] if rows else None
        via = (row or {}).get("via") or ""
        result["probe"] = row
        if expect == "via_upstream":
            result["pass"] = via == ctx["upstream"]
        elif expect == "via_spike":
            result["pass"] = via == ctx["gw"]
        result["reason"] = f"via {via}"
        return result

    if cid in ("https_example_fakeip", "https_raw_ip"):
        host = case.get("host") or (
            "www.example.test" if cid == "https_example_fakeip" else "198.51.100.1"
        )
        probe_row = take(lambda r: r.get("id") == "https" and r.get("host") == host)
        connections, before_ids = case_connection_view(ctx, cid)
        hits = connection_hits(
            connections, ctx.get("mac"), host, before_ids
        )
        kinds = sorted({h.get("kind") for h in hits if h.get("kind")})
        oks = [h.get("ok") for h in hits]
        errors = [classify_error(h.get("error") or "") for h in hits if not h.get("ok")]
        started_delta = ctx["started_delta"]
        captured = bool(probe_row) and bool(hits) and any(
            is_transparent_capture_kind(kind, ctx["capture_mode"]) for kind in kinds
        )
        result["pass"] = captured
        result["probe"] = probe_row
        result["reason"] = (
            f"captured={captured} expected={ctx['capture_mode']} kinds={kinds} "
            f"ok={oks[:3]} errors={errors[:3]} "
            f"started_delta={started_delta}"
        )
        result["outbound_ok"] = bool(oks) and all(oks)
        result["error_classes"] = sorted(set(errors))
        return result

    if case["type"] == "site" and expect == "captured_http_success":
        host = case.get("host") or ""
        rows = [
            row
            for row in probes
            if row.get("id") == "https" and row.get("host") == host
        ]
        row = rows[-1] if rows else None
        connections, before_ids = case_connection_view(ctx, cid)
        hits = connection_hits(
            connections,
            ctx.get("mac"),
            host,
            before_ids,
        )
        kinds = sorted({hit.get("kind") for hit in hits if hit.get("kind")})
        code = str((row or {}).get("http_code") or "")
        captured = any(
            is_transparent_capture_kind(kind, ctx["capture_mode"]) for kind in kinds
        )
        http_response = code.startswith("2") or code.startswith("3")
        result["probe"] = row
        result["pass"] = captured and http_response
        result["captured"] = captured
        result["http_response"] = http_response
        result["reason"] = (
            f"captured={captured} expected={ctx['capture_mode']} kinds={kinds} "
            f"http={code or '000'} "
            f"matching_connections={len(hits)}"
        )
        return result

    if cid == "explicit_mixed_port":
        row = take(lambda r: r.get("id") == "https-proxy")
        result["probe"] = row
        code = str((row or {}).get("http_code") or "")
        result["pass"] = code.startswith("2") or code.startswith("3")
        result["reason"] = f"optional http {code}"
        return result

    if case["type"] == "state-verify" and expect == "restored":
        rows = [r for r in probes if r.get("id") == "verify-state"]
        row = rows[-1] if rows else None
        result["probe"] = row
        route_match = (row or {}).get("route_match") is True
        resolver_match = (row or {}).get("resolver_match") is True
        result["pass"] = route_match and resolver_match
        result["reason"] = f"route_match={route_match} resolver_match={resolver_match}"
        return result

    result["reason"] = "no grader"
    return result


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--gw", required=True)
    parser.add_argument("--upstream", required=True)
    parser.add_argument("--client", required=True)
    parser.add_argument("--capture-mode", choices=("tun", "tproxy"))
    parser.add_argument("--mixed-port", type=int)
    parser.add_argument("--probe-ip")
    parser.add_argument("--dns-server")
    parser.add_argument("--probe-host")
    parser.add_argument("--dns-name")
    parser.add_argument("--sites")
    args = parser.parse_args()
    out: Path = args.out

    source_dataset = load_json(out / "dataset.json")
    capture_mode = args.capture_mode or source_dataset.get("expected_capture_mode", "tproxy")
    sites = (
        [item.strip() for item in args.sites.split(",") if item.strip()]
        if args.sites
        else None
    )
    dataset = materialize_dataset(
        source_dataset,
        args.gw,
        args.upstream,
        args.client,
        capture_mode,
        args.mixed_port,
        probe_ip=args.probe_ip,
        dns_server=args.dns_server,
        sites=sites,
        probe_host=args.probe_host,
        dns_name=args.dns_name,
    )
    (out / "dataset.json").write_text(json.dumps(dataset, indent=2) + "\n")
    probes = load_jsonl(out / "probes.jsonl")
    metrics_before = load_json(out / "metrics_before.json")
    metrics_after = load_json(out / "metrics_after.json")
    connections_before = load_json(out / "connections_before.json")
    connections = load_json(out / "connections_after.json")
    ready_after = load_json(out / "ready_after.json")
    running = load_json(out / "running.json")

    case_connections = {}
    for case in dataset["cases"]:
        before_path = out / f"connections_{case['id']}_before.json"
        after_path = out / f"connections_{case['id']}_after.json"
        if before_path.exists() and after_path.exists():
            case_connections[case["id"]] = {
                "before": load_json(before_path),
                "after": load_json(after_path),
            }

    ident = next((p for p in probes if p.get("id") == "ident"), {})
    mac = ident.get("mac")
    started_delta = int(metric(metrics_after, "connections", "started_total")) - int(
        metric(metrics_before, "connections", "started_total")
    )
    failed_delta = int(metric(metrics_after, "connections", "failed_total")) - int(
        metric(metrics_before, "connections", "failed_total")
    )
    ok_delta = int(metric(metrics_after, "connections", "succeeded_total")) - int(
        metric(metrics_before, "connections", "succeeded_total")
    )

    ctx = {
        "gw": dataset["spike_host"],
        "upstream": dataset["upstream_gateway"],
        "client": dataset["client_host"],
        "mac": mac,
        "connections": connections,
        "before_connection_ids": connection_ids(connections_before),
        "started_delta": started_delta,
        "capture_mode": capture_mode,
        "case_connections": case_connections,
    }

    results = [grade_case(case, probes, ctx) for case in dataset["cases"]]
    required = [r for r in results if not r.get("optional")]
    passed = sum(1 for r in required if r["pass"])
    failed = [r["id"] for r in required if not r["pass"]]

    capture = [r for r in results if r.get("layer") == "capture"]
    hijack = [r for r in results if r.get("layer") == "dns_hijack"]
    lan = [r for r in results if r.get("layer") == "lan_bypass"]
    cleanup = [r for r in results if r.get("layer") == "cleanup"]
    site_access = [r for r in results if r.get("layer") == "site_access"]

    report = {
        "ok": not failed,
        "passed": passed,
        "required": len(required),
        "failed_ids": failed,
        "client": {"ip": ident.get("ip"), "mac": mac, "default_gw": ident.get("default_gw")},
        "spike": {
            "running": running.get("running"),
            "ready": ready_after.get("status"),
            "expected_capture_mode": capture_mode,
            "capture": next(
                (
                    c.get("reason")
                    for c in ready_after.get("checks") or []
                    if c.get("name") == "capture"
                ),
                None,
            ),
            "started_delta": started_delta,
            "failed_delta": failed_delta,
            "succeeded_delta": ok_delta,
        },
        "layers": {
            "lan_bypass": all(r["pass"] for r in lan if not r.get("optional")),
            "dns_hijack": all(r["pass"] for r in hijack if not r.get("optional")),
            "capture": all(r["pass"] for r in capture if not r.get("optional")),
            "cleanup": all(r["pass"] for r in cleanup if not r.get("optional")),
            "site_access": all(
                r["pass"] for r in site_access if not r.get("optional")
            ),
        },
        "cases": results,
        "notes": [
            f"Capture pass requires a new {capture_mode}-* flow from this client.",
            "policy_reject on a transparent flow is profile/node selection, not a gateway miss.",
        ],
    }
    (out / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    latest = out.parent / "latest.json"
    latest.write_text(json.dumps(report, indent=2) + "\n")
    print(f"gateway-test {passed}/{len(required)} required passed; failed={failed}")
    print(
        "layers "
        f"lan_bypass={report['layers']['lan_bypass']} "
        f"dns_hijack={report['layers']['dns_hijack']} "
        f"capture={report['layers']['capture']} "
        f"cleanup={report['layers']['cleanup']} "
        f"site_access={report['layers']['site_access']}"
    )
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
