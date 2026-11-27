#!/usr/bin/env python3
"""Extract LuCI strings and reject stale templates or untranslated messages."""
import argparse
import ast
import json
import re
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PACKAGE = ROOT / "luci-app-spike"
POT = PACKAGE / "po/templates/spike.pot"
PO = PACKAGE / "po/zh_Hans/spike.po"
BRACE_RE = re.compile(r"\{[a-z0-9_]+\}")


def catalog(text):
    entries = {}
    entry = {"msgid": "", "msgstr": "", "msgctxt": ""}
    field = None
    for line in (text + "\n\n").splitlines():
        if not line.strip():
            if entry["msgid"]:
                key = (entry["msgctxt"], entry["msgid"]) if entry["msgctxt"] else entry["msgid"]
                if key in entries:
                    raise ValueError("Duplicate translation: " + entry["msgid"])
                entries[key] = entry["msgstr"]
            entry = {"msgid": "", "msgstr": "", "msgctxt": ""}
            field = None
        elif line.startswith("#"):
            field = None
        elif line.startswith(("msgid_plural ", "msgstr[")):
            raise ValueError("Unsupported PO directive: " + line.split(" ", 1)[0])
        elif line.startswith(("msgid ", "msgstr ", "msgctxt ")):
            field, value = line.split(" ", 1)
            entry[field] = ast.literal_eval(value)
        elif line.startswith('"') and field:
            entry[field] += ast.literal_eval(line)
        else:
            field = None
    return entries


def extract():
    files = sorted(str(p.relative_to(ROOT)) for p in (PACKAGE / "htdocs").rglob("*.js"))
    menu = json.loads((PACKAGE / "root/usr/share/luci/menu.d/luci-app-spike.json").read_text())
    titles = sorted({node["title"] for node in menu.values() if "title" in node})
    acl = json.loads((PACKAGE / "root/usr/share/rpcd/acl.d/luci-app-spike.json").read_text())
    titles += sorted({node["description"] for node in acl.values() if "description" in node})
    source = "\n".join("_(%s);" % json.dumps(title) for title in titles)
    output = subprocess.check_output([
        "xgettext", "--language=JavaScript", "--from-code=UTF-8", "--keyword=_:1", "--keyword=_:1,2c",
        "--no-location", "--no-wrap", "--sort-output", "-o", "-",
        *files, "-",
    ], input=source, text=True, cwd=ROOT)
    return 'msgid ""\nmsgstr ""\n"Content-Type: text/plain; charset=UTF-8\\n"\n\n' + output.split("\n\n", 1)[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--update", action="store_true", help="regenerate POT and merge PO without fuzzy guesses")
    args = parser.parse_args()
    extracted = extract()
    if args.update:
        POT.write_text(extracted)
        subprocess.run(["msgmerge", "--update", "--backup=none", "--no-fuzzy-matching", "--no-wrap", "--sort-output", str(PO), str(POT)], check=True)
        subprocess.run(["msgattrib", "--no-obsolete", "--no-wrap", "--sort-output", "-o", str(PO), str(PO)], check=True)
        return
    if POT.read_text() != extracted:
        raise SystemExit("Stale POT: run python3 scripts/i18n.py --update")
    po_text = PO.read_text()
    if any(line.startswith("#~") for line in po_text.splitlines()):
        raise SystemExit("Obsolete translations (#~) must be pruned: run python3 scripts/i18n.py --update")
    if any("fuzzy" in [flag.strip() for flag in line[2:].split(",")] for line in po_text.splitlines() if line.startswith("#,")):
        raise SystemExit("Fuzzy translations must be reviewed before use")
    source_entries = catalog(extracted)
    translations = catalog(po_text)
    missing = [key for key in source_entries if not translations.get(key)]
    if missing:
        raise SystemExit("Missing Chinese translations (%d):\n%s" % (len(missing), "\n".join(map(str, missing))))
    extra = [key for key in translations if key not in source_entries]
    if extra:
        raise SystemExit("Extra Chinese translations absent from POT (%d):\n%s" % (len(extra), "\n".join(map(str, extra))))
    brace_errors = []
    for key, msgstr in translations.items():
        msgid = key[1] if isinstance(key, tuple) else key
        src_braces = sorted(BRACE_RE.findall(msgid))
        dst_braces = sorted(BRACE_RE.findall(msgstr))
        if src_braces != dst_braces:
            brace_errors.append("%r: expected %r, got %r" % (key, src_braces, dst_braces))
    if brace_errors:
        raise SystemExit("Brace placeholder mismatch (%d):\n%s" % (len(brace_errors), "\n".join(brace_errors)))
    with tempfile.TemporaryDirectory(prefix="spike-i18n-") as directory:
        subprocess.run(["msgfmt", "--check", "--check-format", "-o", str(Path(directory) / "spike.mo"), str(PO)], check=True)
    print("i18n: %d source messages translated" % len(source_entries))


if __name__ == "__main__":
    main()
