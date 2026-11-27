import json
import tempfile
import unittest
from pathlib import Path

from grade_soak import grade


class SoakGradeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        (self.root / "cleanup.json").write_text(json.dumps({
            "route_match": True,
            "resolver_match": True,
        }))

    def tearDown(self):
        self.temp.cleanup()

    def round(
        self,
        number,
        rss,
        fds,
        sessions=1,
        start_ticks=10,
        ping_result="ok",
        dns_kind="fake_ip",
        site_code="200",
    ):
        root = self.root / f"round-{number:05d}"
        root.mkdir()
        (root / "status").write_text("passed\n")
        (root / "process.json").write_text(json.dumps({
            "pid": 100 + number,
            "rss_kb": rss,
            "fds": fds,
            "start_ticks": start_ticks,
        }))
        (root / "metrics.json").write_text(json.dumps({
            "session_pools": [{
                "name": "mock-pool",
                "keys": 1,
                "max_keys": 2,
                "sessions": sessions,
                "max_sessions_per_key": 1,
            }]
        }))
        (root / "ping-upstream.json").write_text(json.dumps({
            "id": "ping",
            "target": "203.0.113.1",
            "result": ping_result,
        }))
        (root / "dns-gateway.json").write_text(json.dumps({
            "id": "dns",
            "server": "203.0.113.2",
            "qname": "www.example.test",
            "kind": dns_kind,
            "first": "198.18.0.1" if dns_kind == "fake_ip" else "",
        }))
        (root / "site-1.json").write_text(json.dumps({
            "id": "https",
            "host": "site-a.example.test",
            "http_code": site_code,
        }))
        return root

    def test_passes_bounded_soak_with_crash_recovery(self):
        self.round(1, 1000, 8, start_ticks=10)
        crashed = self.round(2, 1100, 9, start_ticks=20)
        (crashed / "crash-recovery.json").write_text(json.dumps({
            "before_pid": 101,
            "after_pid": 102,
            "recovery_seconds": 2,
        }))
        report = grade(self.root, True, True, 1024, 4)
        self.assertTrue(report["ok"])
        self.assertEqual(report["rounds"], 2)

    def test_rejects_capacity_and_resource_growth(self):
        self.round(1, 1000, 8)
        failed = self.round(2, 5000, 20, sessions=3)
        (failed / "crash-recovery.json").write_text("")
        report = grade(self.root, True, True, 1024, 4)
        self.assertFalse(report["ok"])
        self.assertFalse(report["checks"]["session_pools_bounded"])
        self.assertFalse(report["checks"]["rss_growth_bounded"])
        self.assertFalse(report["checks"]["fd_growth_bounded"])
        self.assertFalse(report["checks"]["evidence_valid"])
        self.assertEqual(len(report["evidence_errors"]), 1)

    def test_rejects_failed_ping_dns_and_https_probes(self):
        self.round(1, 1000, 8, ping_result="fail")
        self.round(2, 1000, 8, dns_kind="none")
        self.round(3, 1000, 8, site_code="000")
        report = grade(self.root, False, False, 1024, 4)
        self.assertFalse(report["ok"])
        self.assertFalse(report["checks"]["all_rounds_passed"])
        self.assertEqual(
            report["failed_rounds"],
            ["round-00001", "round-00002", "round-00003"],
        )

    def test_records_missing_process_keys_as_evidence_error(self):
        r1 = self.round(1, 1000, 8)
        (r1 / "process.json").write_text(json.dumps({"pid": 101, "rss_kb": 1000}))
        report = grade(self.root, False, False, 1024, 4)
        self.assertFalse(report["ok"])
        self.assertFalse(report["checks"]["evidence_valid"])
        self.assertTrue(
            any("MissingKeys" in err["error"] for err in report["evidence_errors"])
        )

    def test_detects_pre_crash_rss_and_fd_growth_across_restart(self):
        self.round(1, 1000, 8, start_ticks=10)
        self.round(2, 4000, 20, start_ticks=10)
        crashed = self.round(3, 1050, 9, start_ticks=20)
        (crashed / "crash-recovery.json").write_text(json.dumps({
            "before_pid": 102,
            "after_pid": 103,
            "recovery_seconds": 2,
        }))
        self.round(4, 1100, 10, start_ticks=20)
        report = grade(self.root, True, True, 1024, 4)
        self.assertFalse(report["ok"])
        self.assertEqual(report["process"]["rss_growth_kb"], 3000)
        self.assertEqual(report["process"]["fd_growth"], 12)
        self.assertFalse(report["checks"]["rss_growth_bounded"])
        self.assertFalse(report["checks"]["fd_growth_bounded"])


if __name__ == "__main__":
    unittest.main()
