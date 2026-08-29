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

    def round(self, number, rss, fds, sessions=1):
        root = self.root / f"round-{number:05d}"
        root.mkdir()
        (root / "status").write_text("passed\n")
        (root / "process.json").write_text(json.dumps({
            "pid": 100 + number,
            "rss_kb": rss,
            "fds": fds,
            "start_ticks": 10,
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
        return root

    def test_passes_bounded_soak_with_crash_recovery(self):
        self.round(1, 1000, 8)
        crashed = self.round(2, 1100, 9)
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


if __name__ == "__main__":
    unittest.main()
