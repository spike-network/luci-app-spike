#!/usr/bin/env python3
from __future__ import annotations

import unittest

from grade import connection_ids, grade_case, materialize_dataset


class GatewayGradeTests(unittest.TestCase):
    def context(self, before=None, after=None):
        before = before or {"live": [], "recent": []}
        return {
            "gw": "203.0.113.2",
            "upstream": "203.0.113.1",
            "client": "203.0.113.6",
            "mac": "02:00:00:00:00:06",
            "connections": after or {"live": [], "recent": []},
            "before_connection_ids": connection_ids(before),
            "started_delta": 1,
            "capture_mode": "tproxy",
            "case_connections": {},
        }

    def test_ident_uses_the_effective_client_address(self):
        case = {
            "id": "ident",
            "type": "ident",
            "layer": "lan_bypass",
            "expect": "client_on_lan",
        }
        probes = [{"id": "ident", "ip": "203.0.113.6/24"}]
        self.assertTrue(grade_case(case, probes, self.context())["pass"])

    def test_capture_requires_a_new_matching_connection(self):
        matching = {
            "id": 7,
            "host": "198.51.100.1",
            "kind": "tproxy-tcp",
            "ok": True,
            "client": {"mac_address": "02:00:00:00:00:06"},
        }
        unrelated = {
            "id": 8,
            "host": "unrelated.example.test",
            "kind": "tproxy-tcp",
            "ok": True,
            "client": {"mac_address": "02:00:00:00:00:06"},
        }
        case = {
            "id": "https_raw_ip",
            "type": "https",
            "host": "198.51.100.1",
            "layer": "capture",
            "expect": "captured",
        }
        probes = [{"id": "https", "host": "198.51.100.1", "http_code": "200"}]
        before = {"live": [], "recent": [matching]}
        after = {"live": [], "recent": [matching, unrelated]}
        self.assertFalse(grade_case(case, probes, self.context(before, after))["pass"])

        matching = {**matching, "id": 9}
        after["recent"].append(matching)
        self.assertTrue(grade_case(case, probes, self.context(before, after))["pass"])

        after["recent"][-1] = {**matching, "kind": "tun-tcp"}
        self.assertFalse(grade_case(case, probes, self.context(before, after))["pass"])

    def test_gateway_ping_uses_the_post_switch_sample(self):
        case = {
            "id": "lan_ping_after_switch",
            "phase": "gateway",
            "type": "ping",
            "target": "203.0.113.1",
            "layer": "lan_bypass",
            "expect": "ok",
        }
        probes = [
            {"id": "ping", "target": "203.0.113.1", "result": "ok"},
            {"id": "ping", "target": "203.0.113.1", "result": "fail"},
        ]
        self.assertFalse(grade_case(case, probes, self.context())["pass"])

    def test_site_access_requires_success_and_a_per_probe_connection(self):
        case = {
            "id": "site_1",
            "phase": "gateway",
            "type": "site",
            "host": "site-a.example.test",
            "layer": "site_access",
            "expect": "captured_http_success",
        }
        probes = [
            {
                "id": "https",
                "host": "site-a.example.test",
                "http_code": "200",
            }
        ]
        stale = {
            "id": 10,
            "host": "site-a.example.test",
            "kind": "tproxy-tcp",
            "ok": True,
            "client": {"mac_address": "02:00:00:00:00:06"},
        }
        current = {**stale, "id": 11}

        ctx = self.context()
        ctx["case_connections"] = {
            "site_1": {
                "before": {"live": [], "recent": [stale]},
                "after": {"live": [], "recent": [stale]},
            }
        }
        self.assertFalse(
            grade_case(case, probes, ctx)["pass"]
        )

        ctx["case_connections"]["site_1"]["after"]["recent"].append(current)
        self.assertTrue(
            grade_case(case, probes, ctx)["pass"]
        )

        probes[0]["http_code"] = "403"
        self.assertFalse(grade_case(case, probes, ctx)["pass"])

    def test_optional_case_keeps_its_observed_failure(self):
        case = {
            "id": "explicit_mixed_port",
            "type": "https-proxy",
            "layer": "outbound",
            "expect": "optional",
            "optional": True,
        }
        result = grade_case(
            case,
            [{"id": "https-proxy", "http_code": "000"}],
            self.context(),
        )
        self.assertTrue(result["optional"])
        self.assertFalse(result["pass"])

    def test_topology_overrides_are_materialized_recursively(self):
        dataset = {
            "spike_host": "192.0.2.2",
            "upstream_gateway": "192.0.2.1",
            "client_host": "192.0.2.6",
            "cases": [
                {"target": "192.0.2.1", "proxy": "http://192.0.2.2:6152"}
            ],
        }
        actual = materialize_dataset(
            dataset, "203.0.113.2", "203.0.113.1", "203.0.113.6"
        )
        self.assertEqual(actual["spike_host"], "203.0.113.2")
        self.assertEqual(actual["client_host"], "203.0.113.6")
        self.assertEqual(actual["cases"][0]["target"], "203.0.113.1")
        self.assertEqual(actual["cases"][0]["proxy"], "http://203.0.113.2:6152")

    def test_topology_materialization_handles_swapped_and_overlapping_addresses(self):
        dataset = {
            "spike_host": "203.0.113.2",
            "upstream_gateway": "203.0.113.1",
            "client_host": "203.0.113.6",
            "cases": [
                {"target": "203.0.113.1", "proxy": "http://203.0.113.2:6152"},
                {"target": "203.0.113.2", "note": "peer 203.0.113.10 client 203.0.113.6"},
            ],
        }
        actual = materialize_dataset(
            dataset, "203.0.113.1", "203.0.113.2", "203.0.113.10"
        )
        self.assertEqual(actual["spike_host"], "203.0.113.1")
        self.assertEqual(actual["upstream_gateway"], "203.0.113.2")
        self.assertEqual(actual["client_host"], "203.0.113.10")
        self.assertEqual(actual["cases"][0]["target"], "203.0.113.2")
        self.assertEqual(actual["cases"][0]["proxy"], "http://203.0.113.1:6152")
        self.assertEqual(actual["cases"][1]["target"], "203.0.113.1")
        self.assertEqual(
            actual["cases"][1]["note"],
            "peer 203.0.113.10 client 203.0.113.10",
        )

    def test_topology_materialization_sets_expected_capture_mode(self):
        dataset = {
            "spike_host": "192.0.2.2",
            "upstream_gateway": "192.0.2.1",
            "client_host": "192.0.2.6",
            "expected_capture_mode": "tun",
            "cases": [],
        }
        actual = materialize_dataset(
            dataset, "203.0.113.2", "203.0.113.1", "203.0.113.6", "tproxy"
        )
        self.assertEqual(actual["expected_capture_mode"], "tproxy")

    def test_topology_materialization_sets_mixed_port(self):
        dataset = {
            "spike_host": "192.0.2.2",
            "upstream_gateway": "192.0.2.1",
            "client_host": "192.0.2.6",
            "mixed_port": 6152,
            "cases": [{"proxy": "http://192.0.2.2:6152"}],
        }
        actual = materialize_dataset(
            dataset,
            "203.0.113.2",
            "203.0.113.1",
            "203.0.113.6",
            mixed_port=2080,
        )
        self.assertEqual(actual["mixed_port"], 2080)
        self.assertEqual(actual["cases"][0]["proxy"], "http://203.0.113.2:2080")


if __name__ == "__main__":
    unittest.main()
