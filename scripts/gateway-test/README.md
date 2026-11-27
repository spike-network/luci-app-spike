# Spike transparent gateway tests

Drive checks from the development host against explicitly configured hosts:

- Spike gateway: `SPIKE_SSH` (e.g. `root@gateway.example.test`, `SPIKE_GW=203.0.113.2`)
- Client: `CLIENT_SSH` (e.g. `root@client.example.test`, direct SSH by default or optional `SPIKE_PROXY=proxy.example.test:8080`)

The client default route is switched to `SPIKE_GW` for a few minutes. The test snapshots the original default routes and resolver content, restores them exactly, and grades the restoration. A token-scoped failsafe restores the same snapshot after 180s if the driver dies.

```bash
SPIKE_SSH=root@gateway.example.test \
CLIENT_SSH=root@client.example.test \
SPIKE_GW=203.0.113.2 \
UPSTREAM_GW=203.0.113.1 \
GATEWAY_PROBE_IP=198.51.100.1 \
GATEWAY_DNS_SERVER=198.51.100.53 \
GATEWAY_SITES=site-a.example.test,site-b.example.test \
scripts/gateway-test/run.sh
```

Outputs `scripts/gateway-test/results/<stamp>/report.json`.

Layers:

- `lan_bypass` — local LAN destinations (e.g. `203.0.113.0/24`) still work
- `dns_hijack` — DNS to the gateway returns `198.18.0.0/15` fake-IP
- `capture` — internet flows use the explicitly expected `tun-*` or `tproxy-*` mode
- `outbound` — optional HTTP success (depends on the live profile/nodes)
- `cleanup` — client routes and resolver match their pre-test state
- `site_access` — configured `GATEWAY_SITES` return HTTP 2xx/3xx through a newly captured transparent connection

Capture grading snapshots connection IDs immediately before and after every relevant probe, so stale entries, bounded-ring eviction, and cross-host clock skew do not affect attribution.

Topology inputs `SPIKE_SSH`, `CLIENT_SSH`, `SPIKE_GW`, and `UPSTREAM_GW` are required environment variables. Optional overrides include `CLIENT_HOST`, `SPIKE_PROXY` (HTTP CONNECT `host:port`; empty uses direct SSH), `GATEWAY_PROBE_IP`, `GATEWAY_DNS_SERVER`, `GATEWAY_PROBE_HOST`, `GATEWAY_DNS_NAME`, `GATEWAY_SITES`, `MIXED_PORT`, and `EXPECTED_CAPTURE_MODE` (`tun` or `tproxy`, default `tproxy`). The effective values are written into each result's `dataset.json`.

Run the offline parser and grader regression tests with:

```bash
scripts/gateway-test/test.sh
PYTHONDONTWRITEBYTECODE=1 python3 scripts/gateway-test/test_grade.py
PYTHONDONTWRITEBYTECODE=1 python3 scripts/gateway-test/test_soak_grade.py
```

## Continuous soak

`soak.sh` keeps the client on the transparent gateway for the full duration,
samples runtime/session-pool/process bounds each round, and can terminate the
core once to verify supervisor and gateway-guard recovery. Topology and public
probe sites are always explicit environment inputs:

```bash
SPIKE_SSH=root@gateway.example.test \
CLIENT_SSH=root@client.example.test \
SPIKE_GW=192.0.2.2 \
UPSTREAM_GW=192.0.2.1 \
SOAK_SITES=site-a.example.test,site-b.example.test \
SOAK_DURATION_SEC=21600 \
SOAK_CRASH_ROUND=5 \
scripts/gateway-test/soak.sh
```

The client route and resolver are saved before cutover, protected by a remote
failsafe, restored on every exit path, and graded before success. Evidence is
written under `scripts/gateway-test/results/soak-*`; `report.json` records round
failures, crash recovery time, RSS/FD growth and session-pool capacity checks.
