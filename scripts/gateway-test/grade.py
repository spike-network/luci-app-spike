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


def materialize_dataset(dataset: dict, gw: str, upstream: str, client: str) -> dict:
    materialized = copy.deepcopy(dataset)
    replacements = {
        materialized["spike_host"]: gw,
        materialized["upstream_gateway"]: upstream,
        materialized["client_host"]: client,
    }

    def replace(value):
        if isinstance(value, dict):
            return {key: replace(item) for key, item in value.items()}
        if isinstance(value, list):
            return [replace(item) for item in value]
        if isinstance(value, str):
            for old, new in replacements.items():
                value = value.replace(old, new)
        return value

    return replace(materialized)


def is_transparent_capture_kind(kind: object) -> bool:
    return bool(kind) and str(kind).startswith(("tun-", "tproxy-"))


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
    started_ms: int | None = None,
    finished_ms: int | None = None,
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
            if started_ms is not None or finished_ms is not None:
                timestamp = item.get("started_unix_ms")
                if not isinstance(timestamp, int):
                    continue
                if started_ms is not None and timestamp < started_ms:
                    continue
                if finished_ms is not None and timestamp > finished_ms:
                    continue
            hits.append(item)
    return hits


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
        row = take(lambda r: r.get("id") == "ping" and r.get("target") == "1.1.1.1")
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
        # www.example.com a @gw appears twice (baseline + gateway). pick last for gateway phase.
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
            result["pass"] = kind in ("empty", "none") or not first or first == ""
            if first.startswith("198.") or is_public_ipv4(first):
                # IPv4 fake shown as AAAA would be unexpected; global AAAA is a leak
                if ":" in first:
                    result["pass"] = False
            result["reason"] = f"kind={kind} first={first}"
        else:
            result["reason"] = f"unhandled expect {expect}"
        return result

    if cid == "https_via_upstream_gw":
        rows = [r for r in probes if r.get("id") == "https" and r.get("host") == "example.com"]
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

    if cid in ("https_example_fakeip", "https_cloudflare_ip"):
        host = "www.example.com" if cid == "https_example_fakeip" else "1.1.1.1"
        probe_row = take(lambda r: r.get("id") == "https" and r.get("host") == host)
        hits = connection_hits(
            ctx["connections"], ctx.get("mac"), host, ctx["before_connection_ids"]
        )
        kinds = sorted({h.get("kind") for h in hits if h.get("kind")})
        oks = [h.get("ok") for h in hits]
        errors = [classify_error(h.get("error") or "") for h in hits if not h.get("ok")]
        started_delta = ctx["started_delta"]
        captured = bool(probe_row) and bool(hits) and any(
            is_transparent_capture_kind(kind) for kind in kinds
        )
        result["pass"] = captured
        result["probe"] = probe_row
        result["reason"] = (
            f"captured={captured} kinds={kinds} ok={oks[:3]} errors={errors[:3]} "
            f"started_delta={started_delta}"
        )
        result["outbound_ok"] = bool(oks) and all(oks)
        result["error_classes"] = sorted(set(errors))
        return result

    if case["type"] == "site" and expect == "captured_http_response":
        host = case.get("host") or ""
        rows = [
            row
            for row in probes
            if row.get("id") == "https" and row.get("host") == host
        ]
        row = rows[-1] if rows else None
        started_s = int((row or {}).get("started_unix_s") or 0)
        finished_s = int((row or {}).get("finished_unix_s") or started_s)
        window_start_ms = max(0, started_s - 5) * 1000 if started_s else None
        window_end_ms = (finished_s + 5) * 1000 if finished_s else None
        hits = connection_hits(
            ctx["connections"],
            ctx.get("mac"),
            host,
            ctx["before_connection_ids"],
            window_start_ms,
            window_end_ms,
        )
        kinds = sorted({hit.get("kind") for hit in hits if hit.get("kind")})
        code = str((row or {}).get("http_code") or "")
        captured = any(is_transparent_capture_kind(kind) for kind in kinds)
        http_response = len(code) == 3 and code.isdigit() and code != "000"
        result["probe"] = row
        result["pass"] = captured and http_response
        result["captured"] = captured
        result["http_response"] = http_response
        result["reason"] = (
            f"captured={captured} kinds={kinds} http={code or '000'} "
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
    args = parser.parse_args()
    out: Path = args.out

    dataset = materialize_dataset(
        load_json(out / "dataset.json"), args.gw, args.upstream, args.client
    )
    (out / "dataset.json").write_text(json.dumps(dataset, indent=2) + "\n")
    probes = load_jsonl(out / "probes.jsonl")
    metrics_before = load_json(out / "metrics_before.json")
    metrics_after = load_json(out / "metrics_after.json")
    connections_before = load_json(out / "connections_before.json")
    connections = load_json(out / "connections_after.json")
    ready_after = load_json(out / "ready_after.json")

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
            "ready": ready_after.get("status"),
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
            "Capture pass means a tun-* or tproxy-* flow from this client, not HTTP 200.",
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
