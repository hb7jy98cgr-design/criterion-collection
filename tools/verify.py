#!/usr/bin/env python3
"""Safety check run after every monthly update (and any time you like).

    python3 tools/verify.py                      # structural checks only
    python3 tools/verify.py --baseline OLD.json  # + prove the update only ADDED entries
    python3 tools/verify.py --git                # same, comparing against the last commit (git HEAD)

--baseline/--git: every entry in the old catalog must still exist, in the same order, identical
except for fields that were empty before and are filled in now. Anything else is an error.
Exit code is non-zero on any problem, so a bad update is caught before it's published.
"""
import json, os, subprocess, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REQUIRED = ["id", "title", "url"]
errors = []


def err(msg):
    errors.append(msg)


def load(path):
    with open(path) as f:
        return json.load(f)


def main():
    catalog = load(os.path.join(ROOT, "catalog.json"))
    coll = load(os.path.join(ROOT, "collection.json"))

    ids = [c.get("id") for c in catalog]
    for c in catalog:
        for k in REQUIRED:
            if not c.get(k):
                err(f"catalog entry missing {k}: {c.get('title')!r}")
    if len(set(ids)) != len(ids):
        err("duplicate ids in catalog: " + ", ".join(sorted({i for i in ids if ids.count(i) > 1})))

    idset = set(ids)
    for key in ("owned", "owned4K", "wishlist"):
        lst = coll.get(key, [])
        if lst != sorted(set(lst)):
            err(f"collection.{key} is not sorted/unique")
        for i in lst:
            if i not in idset:
                err(f"collection.{key} refers to an id that is not in the catalog: {i}")
    for i in coll.get("notes", {}):
        if i not in idset:
            err(f"collection.notes refers to an unknown id: {i}")
    for i in coll.get("owned4K", []):
        if i not in set(coll.get("owned", [])):
            err(f"owned4K but not owned: {i}")

    baseline = None
    if "--baseline" in sys.argv:
        baseline = load(sys.argv[sys.argv.index("--baseline") + 1])
    elif "--git" in sys.argv:
        out = subprocess.run(["git", "show", "HEAD:catalog.json"], cwd=ROOT, capture_output=True, text=True)
        if out.returncode:
            err("could not read catalog.json from git HEAD: " + out.stderr.strip())
        else:
            baseline = json.loads(out.stdout)

    added = 0
    if baseline is not None:
        if len(catalog) < len(baseline):
            err(f"catalog shrank: {len(baseline)} -> {len(catalog)}")
        for i, old in enumerate(baseline):
            if i >= len(catalog):
                break
            new = catalog[i]
            if new["id"] != old["id"]:
                err(f"entry #{i} changed from {old['id']} ({old['title']}) to {new['id']} ({new['title']}): reordered or replaced")
                continue
            for k, v in old.items():
                if new.get(k) != v and not (v in ("", False, None)):
                    err(f"{old['title']}: field {k!r} changed {v!r} -> {new.get(k)!r}")
        added = len(catalog) - len(baseline)

    if errors:
        print("VERIFY FAILED")
        for e in errors:
            print("  -", e)
        sys.exit(1)
    msg = f"OK: {len(catalog)} catalog entries, {len(coll['owned'])} owned, {len(coll['owned4K'])} on 4K, {len(coll['wishlist'])} wishlisted"
    if baseline is not None:
        msg += f"; {added} added since baseline, all existing entries intact"
    print(msg)


if __name__ == "__main__":
    main()
