# Spike TUN gateway tests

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
- `capture` — internet flows show up as `tun-*` or `tproxy-*` on Spike
- `outbound` — optional HTTP success (depends on the live profile/nodes)
- `cleanup` — client routes and resolver match their pre-test state
- `site_access` — Google, YouTube, Twitter, Facebook, and Wikipedia return an HTTP response through a newly captured transparent connection

Capture grading compares connection IDs before and after the probes, so stale entries in Spike's recent-connection ring do not count.

Topology defaults can be overridden with `SPIKE_SSH`, `CLIENT_SSH`, `SPIKE_GW`, `UPSTREAM_GW`, and `CLIENT_HOST`. The effective values are written into each result's `dataset.json`.

Run the offline parser and grader regression tests with:

```bash
scripts/gateway-test/test.sh
PYTHONDONTWRITEBYTECODE=1 python3 scripts/gateway-test/test_grade.py
```
