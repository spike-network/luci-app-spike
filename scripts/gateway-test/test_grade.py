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
            "host": "1.1.1.1",
            "kind": "tun-tcp",
            "ok": True,
            "client": {"mac_address": "02:00:00:00:00:06"},
        }
        unrelated = {
            "id": 8,
            "host": "unrelated.example.test",
            "kind": "tun-tcp",
            "ok": True,
            "client": {"mac_address": "02:00:00:00:00:06"},
        }
        case = {
            "id": "https_cloudflare_ip",
            "type": "https",
            "layer": "capture",
            "expect": "captured",
        }
        probes = [{"id": "https", "host": "1.1.1.1", "http_code": "200"}]
        before = {"live": [], "recent": [matching]}
        after = {"live": [], "recent": [matching, unrelated]}
        self.assertFalse(grade_case(case, probes, self.context(before, after))["pass"])

        matching = {**matching, "id": 9}
        after["recent"].append(matching)
        self.assertTrue(grade_case(case, probes, self.context(before, after))["pass"])

        after["recent"][-1] = {**matching, "kind": "tproxy-tcp"}
        self.assertTrue(grade_case(case, probes, self.context(before, after))["pass"])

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

    def test_site_access_requires_http_and_a_matching_connection_in_window(self):
        case = {
            "id": "site_google",
            "phase": "gateway",
            "type": "site",
            "host": "www.google.com",
            "layer": "site_access",
            "expect": "captured_http_response",
        }
        probes = [
            {
                "id": "https",
                "host": "www.google.com",
                "http_code": "200",
                "started_unix_s": 100,
                "finished_unix_s": 102,
            }
        ]
        stale = {
            "id": 10,
            "host": "www.google.com",
            "kind": "tun-tcp",
            "ok": True,
            "started_unix_ms": 80_000,
            "client": {"mac_address": "02:00:00:00:00:06"},
        }
        current = {**stale, "id": 11, "started_unix_ms": 101_000}

        self.assertFalse(
            grade_case(
                case,
                probes,
                self.context(after={"live": [], "recent": [stale]}),
            )["pass"]
        )
        self.assertTrue(
            grade_case(
                case,
                probes,
                self.context(after={"live": [], "recent": [stale, current]}),
            )["pass"]
        )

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
            "spike_host": "10.0.0.2",
            "upstream_gateway": "10.0.0.1",
            "client_host": "10.0.0.6",
            "cases": [
                {"target": "10.0.0.1", "proxy": "http://10.0.0.2:6152"}
            ],
        }
        actual = materialize_dataset(
            dataset, "203.0.113.2", "203.0.113.1", "203.0.113.6"
        )
        self.assertEqual(actual["spike_host"], "203.0.113.2")
        self.assertEqual(actual["client_host"], "203.0.113.6")
        self.assertEqual(actual["cases"][0]["target"], "203.0.113.1")
        self.assertEqual(actual["cases"][0]["proxy"], "http://203.0.113.2:6152")


if __name__ == "__main__":
    unittest.main()
