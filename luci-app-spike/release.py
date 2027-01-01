"""Stamp an SDK/upload tree or build the versioned, LuCI-only update bundle."""
import argparse
import datetime
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile


APP = Path(__file__).resolve().parent
BASE = (APP / "VERSION").read_text().strip()
NUMBER = r"(?:0|[1-9][0-9]*)"
if not re.fullmatch(rf"{NUMBER}\.{NUMBER}\.{NUMBER}", BASE):
    raise SystemExit("Invalid LuCI base version")
TAG = re.compile(rf"v{re.escape(BASE)}(?:-beta\.{NUMBER})?")
ZONE = datetime.timezone(datetime.timedelta(hours=8))
RESOURCE = re.compile(
    r"(?:design-tokens|spike)\.css|tools/spike(?:_[a-z0-9_]+)?\.js|view/spike/[a-z0-9_]+\.js"
)
MENU = "usr/share/luci/menu.d/luci-app-spike.json"
FILES = (
    "usr/share/rpcd/ucode/luci.spike",
    "usr/share/rpcd/acl.d/luci-app-spike.json",
    "usr/share/ucitrack/luci-app-spike.json",
)


def git(*args):
    return subprocess.check_output(["git", *args], cwd=APP, text=True,
                                   stderr=subprocess.DEVNULL).strip()


def development(commit, instant):
    return f"{BASE}-{instant.astimezone(ZONE):%Y%m%d%H%M%S}-{commit[:8]}"


def checkout():
    # Ignore any enclosing SDK's git repository when packaging a source copy.
    git("ls-files", "--error-unmatch", "VERSION", "release.py")
    if git("status", "--porcelain", "--", "."):
        raise ValueError("LuCI package has uncommitted changes")
    return git("rev-parse", "HEAD")


def local_version():
    try:
        commit = checkout()
        tags = git("tag", "--sort=-version:refname", "--points-at", commit).splitlines()
        dev = re.compile(rf"v{re.escape(BASE)}-[0-9]{{14}}-{commit[:8]}")
        candidates = [tag for tag in tags if TAG.fullmatch(tag) or dev.fullmatch(tag)]
        if candidates:
            ref = os.environ.get("GITHUB_REF_NAME")
            if ref in candidates:
                return ref[1:]
            return BASE if f"v{BASE}" in candidates else candidates[0][1:]
        timestamp = int(git("show", "-s", "--format=%ct", commit))
        return development(commit, datetime.datetime.fromtimestamp(timestamp, ZONE))
    except (OSError, ValueError, subprocess.CalledProcessError):
        return f"{BASE}-local"


def resources():
    root = APP / "htdocs/luci-static/resources"
    required = {"tools/spike.js", "view/spike/entry.js", "view/spike/core.js", "spike.css", "design-tokens.css"}
    for path in sorted(root.rglob("*")):
        if path.is_symlink():
            raise ValueError(f"Unexpected link: {path}")
        if path.is_dir() or path.name.startswith("."):
            continue
        name = path.relative_to(root).as_posix()
        if not RESOURCE.fullmatch(name):
            raise ValueError(f"Unexpected LuCI resource: {name}")
        required.discard(name)
        yield name, source(path)
    if required:
        raise ValueError(f"Missing LuCI resources: {sorted(required)}")


def menu(assets):
    # LuCI's default browser cache key only changes on system package updates.
    digest = hashlib.sha256()
    for name, data in assets.items():
        digest.update(name.encode() + b"\0" + hashlib.sha256(data).digest())
    revision = digest.hexdigest()[:16]
    nodes = json.loads(source(APP / "root" / MENU))
    for node in nodes.values():
        action = node.get("action", {})
        if action.get("type") == "view":
            view = action["path"]
            if view == "spike/entry" or f"view/{view}.js" not in assets:
                raise ValueError(f"Invalid Spike view: {view}")
            action.update(path="spike/entry", spike_view=view, spike_revision=revision)
    return json.dumps(nodes, indent="\t") + "\n"


def files(version):
    yield "usr/share/spike/luci-version", f"{version}\n".encode()
    for name in FILES:
        data = source(APP / "root" / name)
        if name.endswith(".json"):
            json.loads(data)
        yield name, data
    assets = dict(resources())
    yield MENU, menu(assets).encode()
    for name, data in assets.items():
        yield f"www/luci-static/resources/{name}", data
    with tempfile.TemporaryDirectory() as work:
        lmo = Path(work) / "spike.zh-cn.lmo"
        subprocess.run([os.environ.get("PO2LMO", "po2lmo"), APP / "po/zh_Hans/spike.po", lmo], check=True)
        yield f"usr/lib/lua/luci/i18n/{lmo.name}", source(lmo, Path(work).resolve())


def source(path, root=APP):
    if not path.is_file() or path.is_symlink() or root not in path.resolve().parents:
        raise ValueError(f"Expected a regular file: {path}")
    data = path.read_bytes()
    if not data:
        raise ValueError(f"Empty asset: {path}")
    return data


def package(output, tag):
    commit = checkout()
    if tag is not None:
        if not TAG.fullmatch(tag) or git("rev-parse", f"refs/tags/{tag}^{{commit}}") != commit:
            raise ValueError("Release tag must match VERSION and the checked-out commit")
        version = tag[1:]
    else:
        version = development(commit, datetime.datetime.now(ZONE))
        tag = f"v{version}"

    prefix = f"luci-app-spike-{tag}-all"
    output.mkdir()
    archive = output / f"{prefix}.tar.gz"
    with archive.open("xb") as raw, gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0) as stream:
        with tarfile.open(fileobj=stream, mode="w", format=tarfile.USTAR_FORMAT) as bundle:
            for name, data in files(version):
                header = tarfile.TarInfo(f"{prefix}/{name}")
                header.size = len(data)
                bundle.addfile(header, io.BytesIO(data))

    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    manifest = {
        "schema_version": 1, "tag": tag, "version": version, "commit": commit,
        "artifacts": [{"target": "luci-all", "filename": archive.name, "sha256": digest}],
    }
    (output / "RELEASE-MANIFEST.json").write_text(json.dumps(manifest, indent=2) + "\n")
    (output / "SHA256SUMS").write_text(f"{digest}  {archive.name}\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("version", help="version for an SDK or upload build")
    commands.add_parser("menu", help="render the menu with the current assets' cache key")
    build = commands.add_parser("package", help="create a new release directory")
    build.add_argument("output", type=Path)
    channel = build.add_mutually_exclusive_group(required=True)
    channel.add_argument("--tag", help="checked-out stable or beta tag")
    channel.add_argument("--dev", action="store_true", help="generate a development release")
    args = parser.parse_args()
    if args.command == "version":
        print(local_version())
    elif args.command == "menu":
        print(menu(dict(resources())), end="")
    else:
        package(args.output, args.tag)


if __name__ == "__main__":
    main()
