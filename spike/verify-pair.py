#!/usr/bin/env python3
"""Check a trusted host-built pair before the SDK installs either executable."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import subprocess
import tempfile

MACHINES = {
    "x86_64-unknown-linux-musl": "Advanced Micro Devices X86-64",
    "aarch64-unknown-linux-musl": "AArch64",
}


def require(condition, message):
    if not condition:
        raise SystemExit("error: " + message)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path)
    parser.add_argument("target", choices=MACHINES)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--core-sha256")
    parser.add_argument("--apply-sha256")
    args = parser.parse_args()
    directory = args.directory.resolve()
    hashes = {"spike": args.core_sha256, "spike-apply": args.apply_sha256}
    pinned = any(hashes.values())
    arch = args.target.split("-")[0]
    runner = [] if platform.system() == "Linux" and platform.machine() == arch else ["qemu-" + arch]
    for name, digest in hashes.items():
        path = directory / name
        require(path.is_file() and not path.is_symlink() and os.access(path, os.X_OK), f"invalid {name}")
        if pinned:
            require(digest and re.fullmatch("[0-9a-f]{64}", digest), f"missing or invalid {name} digest")
            require(hashlib.sha256(path.read_bytes()).hexdigest() == digest, f"{name} checksum mismatch")
        headers = subprocess.check_output(
            ["readelf", "-h", "-l", "-d", path], text=True, env={**os.environ, "LC_ALL": "C"}
        )
        require(re.search(r"Machine:\s+" + re.escape(MACHINES[args.target]) + r"\s*$", headers, re.M),
                f"{name} has the wrong machine type for {args.target}")
        require("INTERP" not in headers and "(NEEDED)" not in headers, f"{name} must be static")

    with tempfile.TemporaryDirectory(prefix="spike-pair-") as tmp:
        root = Path(tmp).resolve()

        def run(name, *arguments):
            return subprocess.check_output(
                [*runner, directory / name, *arguments], cwd=root, text=True, timeout=45,
                env={"HOME": str(root), "PATH": os.environ["PATH"], "LC_ALL": "C",
                     "SPIKE_LUCI_ROOT": str(root), "SPIKE_RUN": str(root / "run"),
                     "SPIKE_BINARY": str(root / "missing"), "SPIKE_ETC": str(root / "etc")},
            )

        if pinned:
            require(re.fullmatch("[0-9a-f]{40}", args.revision), "invalid pinned source revision")
            version = run("spike", "--version").strip()
            require(version.endswith(f"({args.revision[:8]})"), "engine version differs from pinned source")
        api = json.loads(run("spike", "api-info"))
        require(api.get("ok") is True and api.get("minimum_supported_api_version", 2) <= 1 <= api.get("api_version", 0),
                "engine does not support control API v1")
        for feature in ("local_client_config", "runtime_precondition", "client_policy_read_lease"):
            require(api.get("features", {}).get(feature) == 1, f"engine lacks {feature}")
        source, converted = root / "draft.conf", root / "converted.conf"
        source.write_text("rules:\n  - MATCH,DIRECT\n", encoding="utf8")
        run("spike-apply", "profile-text", source, converted)
        require(converted.is_file() and "[Rule]\nFINAL,DIRECT" in converted.read_text(encoding="utf8"),
                "coordinator lacks YAML profile-text support")
        status = json.loads(run("spike-apply", "update-status"))
        require(status.get("ok") is True and all(
            isinstance(status.get(product), dict) and "prepared" in status[product]
            for product in ("core", "luci")
        ), "coordinator lacks staged Core and LuCI updates")
        require(isinstance(status.get("apply"), dict) and "prepared" in status["apply"],
                "coordinator lacks staged self-updates")
        info = json.loads(run("spike-apply", "coordinator-info"))
        require(info.get("ok") is True and info.get("coordinator_api") == 1
                and info.get("version") and status["apply"].get("installed") == info["version"],
                "coordinator lacks update protocol v1")
        if pinned:
            require(run("spike-apply", "--version").strip() == "spike-apply " + version.removeprefix("spike "),
                    "coordinator and engine build identities differ")
        report = json.loads(run("spike", "--cache-dir", root / "cache", "--state-dir", root / "state",
                                "--runtime-dir", root / "run", "check", "-f", converted, "--compat"))
        require(report.get("parsed") is True and isinstance(report.get("validation_warnings"), list),
                "engine lacks structured profile validation")


if __name__ == "__main__":
    try:
        main()
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        raise SystemExit(f"error: unable to verify the Spike pair: {error}") from error
