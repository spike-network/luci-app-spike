#!/usr/bin/env python3
import argparse
import json
from pathlib import Path


def load(path):
    return json.loads(path.read_text())


def load_evidence(path, errors):
    try:
        return load(path)
    except (OSError, json.JSONDecodeError) as error:
        errors.append({"path": str(path.name), "error": type(error).__name__})
        return None


def grade(out, expected_crash, crash_injected, max_rss_growth_kb, max_fd_growth):
    rounds = sorted(path for path in out.glob("round-*") if path.is_dir())
    failures = []
    process = []
    pool_violations = []
    crash_results = []
    evidence_errors = []
    for round_dir in rounds:
        status = (round_dir / "status").read_text().strip() if (round_dir / "status").exists() else "missing"
        if status != "passed":
            failures.append(round_dir.name)
        if (round_dir / "process.json").exists():
            item = load_evidence(round_dir / "process.json", evidence_errors)
            if item is not None:
                process.append(item)
        if (round_dir / "crash-recovery.json").exists():
            item = load_evidence(round_dir / "crash-recovery.json", evidence_errors)
            if item is not None:
                crash_results.append(item)
        if (round_dir / "metrics.json").exists():
            metrics = load_evidence(round_dir / "metrics.json", evidence_errors)
            for pool in (metrics or {}).get("session_pools", []):
                key_limit = pool.get("max_keys", 0)
                session_limit = key_limit * pool.get("max_sessions_per_key", 0)
                if pool.get("keys", 0) > key_limit or pool.get("sessions", 0) > session_limit:
                    pool_violations.append({"round": round_dir.name, "pool": pool.get("name")})

    cleanup = load_evidence(out / "cleanup.json", evidence_errors) if (out / "cleanup.json").exists() else None
    cleanup = cleanup or {}
    cleanup_ok = cleanup.get("route_match") is True and cleanup.get("resolver_match") is True
    initial_rss = process[0]["rss_kb"] if process else 0
    final_rss = process[-1]["rss_kb"] if process else 0
    initial_fds = process[0]["fds"] if process else 0
    final_fds = process[-1]["fds"] if process else 0
    rss_growth = final_rss - initial_rss
    fd_growth = final_fds - initial_fds

    checks = {
        "rounds_present": bool(rounds),
        "all_rounds_passed": not failures,
        "client_state_restored": cleanup_ok,
        "session_pools_bounded": not pool_violations,
        "rss_growth_bounded": rss_growth <= max_rss_growth_kb,
        "fd_growth_bounded": fd_growth <= max_fd_growth,
        "crash_recovered": not expected_crash or (bool(crash_results) and bool(crash_injected)),
        "evidence_valid": not evidence_errors,
    }
    report = {
        "schema_version": 1,
        "ok": all(checks.values()),
        "checks": checks,
        "rounds": len(rounds),
        "failed_rounds": failures,
        "process": {
            "initial_rss_kb": initial_rss,
            "final_rss_kb": final_rss,
            "max_rss_kb": max((item["rss_kb"] for item in process), default=0),
            "rss_growth_kb": rss_growth,
            "initial_fds": initial_fds,
            "final_fds": final_fds,
            "max_fds": max((item["fds"] for item in process), default=0),
            "fd_growth": fd_growth,
            "process_starts": len({item["start_ticks"] for item in process}),
        },
        "crash_recoveries": crash_results,
        "pool_violations": pool_violations,
        "evidence_errors": evidence_errors,
    }
    (out / "report.json").write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
    return report


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--expected-crash", required=True, type=int, choices=(0, 1))
    parser.add_argument("--crash-injected", required=True, type=int, choices=(0, 1))
    parser.add_argument("--max-rss-growth-kb", required=True, type=int)
    parser.add_argument("--max-fd-growth", required=True, type=int)
    args = parser.parse_args()
    report = grade(
        args.out,
        bool(args.expected_crash),
        bool(args.crash_injected),
        args.max_rss_growth_kb,
        args.max_fd_growth,
    )
    print(json.dumps(report, indent=2, sort_keys=True))
    raise SystemExit(0 if report["ok"] else 1)


if __name__ == "__main__":
    main()
