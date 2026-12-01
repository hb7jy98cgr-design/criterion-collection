#!/usr/bin/env python3
"""Append new Criterion releases to catalog.json WITHOUT touching anything else.

Usage:
    python3 tools/add_releases.py new_releases.json            # dry run, prints what would change
    python3 tools/add_releases.py new_releases.json --write    # actually append

new_releases.json is a list of objects with at least: title, url.
Optional: spine, director, country, year, image, releaseDate (YYYY-MM-DD), available4K (bool).

Rules (these are what protect your collection):
  * existing catalog entries are never modified or reordered, only appended to
  * collection.json (your ownership data) is never read or written here
  * a release whose Criterion id is already in the catalog is skipped, unless you
    pass --fill, which may only fill in EMPTY fields (e.g. a spine number that was
    unknown when the title was announced). It never overwrites a non-empty value.
"""
import json, re, sys, os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CATALOG = os.path.join(ROOT, "catalog.json")
FIELDS = ["id", "spine", "title", "director", "country", "year", "url", "image", "releaseDate", "available4K"]


def criterion_id(url):
    m = re.match(r"https://www\.criterion\.com/(films|boxsets)/(\d+)(?:-|$)", url or "")
    if not m:
        sys.exit(f"Not a criterion.com film/boxset URL: {url!r}")
    return f"{m.group(1)}/{m.group(2)}"


def write_catalog(rows):
    with open(CATALOG, "w") as f:
        f.write("[\n" + ",\n".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) for r in rows) + "\n]\n")


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    write = "--write" in sys.argv
    fill = "--fill" in sys.argv
    if len(args) != 1:
        sys.exit(__doc__)
    incoming = json.load(open(args[0]))
    rows = json.load(open(CATALOG))
    by_id = {r["id"]: r for r in rows}
    added, filled, skipped = [], [], []

    for n in incoming:
        if not n.get("title"):
            sys.exit(f"Missing title: {n}")
        rid = criterion_id(n.get("url"))
        new = {k: n.get(k, "") for k in FIELDS}
        new["id"] = rid
        new["available4K"] = bool(n.get("available4K", False))
        for k in FIELDS:
            if k != "available4K" and not isinstance(new[k], str):
                new[k] = str(new[k])
        if rid in by_id:
            old = by_id[rid]
            changes = {k: new[k] for k in ["spine", "director", "country", "year", "image", "releaseDate"]
                       if fill and not old.get(k) and new[k]}
            if fill and new["available4K"] and not old.get("available4K"):
                changes["available4K"] = True
            if changes:
                old.update(changes)
                filled.append((old["title"], changes))
            else:
                skipped.append(old["title"])
            continue
        rows.append(new)
        by_id[rid] = new
        added.append(new)

    print(f"{len(added)} new, {len(filled)} filled-in, {len(skipped)} already present")
    for a in added:
        print(f"  + {a['spine'] or '-':>5}  {a['title']}  [{a['id']}]  {a['releaseDate']}")
    for t, c in filled:
        print(f"  ~ {t}: {c}")
    for t in skipped:
        print(f"  = {t} (already in catalog, untouched)")
    if write:
        write_catalog(rows)
        print("catalog.json updated. Now run: python3 tools/verify.py --baseline <old catalog>")
    else:
        print("(dry run - nothing written; add --write)")


if __name__ == "__main__":
    main()
