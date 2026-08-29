# Spike transparent gateway tests

Drive checks from the development host against:

- Spike gateway: `root@10.0.0.2`
- Client: `root@10.0.0.6` (`ssh -o "ProxyCommand=connect -H 127.0.0.1:2080 %h %p"`)

The client default route is switched to `10.0.0.2` for a few minutes. The test snapshots the original default routes and resolver content, restores them exactly, and grades the restoration. A token-scoped failsafe restores the same snapshot after 180s if the driver dies.

```bash
scripts/gateway-test/run.sh
```

Outputs `scripts/gateway-test/results/<stamp>/report.json`.

Layers:

- `lan_bypass` — 10.0.0.0/24 still works
- `dns_hijack` — DNS to the gateway returns `198.18.0.0/15` fake-IP
- `capture` — internet flows use the explicitly expected `tun-*` or `tproxy-*` mode
- `outbound` — optional HTTP success (depends on the live profile/nodes)
- `cleanup` — client routes and resolver match their pre-test state
- `site_access` — Google, YouTube, Twitter, Facebook, and Wikipedia return HTTP 2xx/3xx through a newly captured transparent connection

Capture grading snapshots connection IDs immediately before and after every relevant probe, so stale entries, bounded-ring eviction, and cross-host clock skew do not affect attribution.

Topology defaults can be overridden with `SPIKE_SSH`, `CLIENT_SSH`, `SPIKE_GW`, `UPSTREAM_GW`, and `CLIENT_HOST`. Set `EXPECTED_CAPTURE_MODE=tun` or `EXPECTED_CAPTURE_MODE=tproxy` to assert the intended runtime mode; the default is `tproxy`. The effective values are written into each result's `dataset.json`.

Run the offline parser and grader regression tests with:

```bash
scripts/gateway-test/test.sh
PYTHONDONTWRITEBYTECODE=1 python3 scripts/gateway-test/test_grade.py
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
