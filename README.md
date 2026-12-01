# 🎬 Salim's Criterion Collection

One page for everyone: https://hb7jy98cgr-design.github.io/criterion-collection/
(`view.html` just redirects there, so old links keep working.)

## How it works

| File | What it is | Who changes it |
|---|---|---|
| `catalog.json` | Every Criterion release (title, cover, URL, release date). **No ownership info.** | The monthly update (append-only) |
| `collection.json` | What you own, what's on 4K, wishlist, notes, manual purchases. | The page itself, in owner mode |
| `index.html`, `app.js`, `style.css` | The page. | Rarely |

Every title is identified by its Criterion id (`films/165`, `boxsets/155`), taken from its criterion.com URL,
never by its position in the list. Re-sorting or inserting rows can't attach your data to the wrong film.

## Editing from any device (owner mode)

Tap **🔒 Owner** on the page and paste a GitHub fine-grained token (Contents: Read and write, this repo only).
Do it once per device. After that every tick, star, 4K tag or note is committed to `collection.json`,
so the phone, the laptop and your friends all read the same file. Friends see changes after GitHub Pages
rebuilds (about a minute). If you're offline or the save fails, edits are kept on the device and retried.

## Monthly update

1. Put the new releases in a JSON file (`title` and `url` required; `spine`, `director`, `country`, `year`, `image`, `releaseDate`, `available4K` optional).
2. `git pull` first (the page commits to `collection.json` on its own).
3. `python3 tools/add_releases.py new.json` shows what would be added (dry run), then rerun with `--write`.
   Add `--fill` to fill in *empty* fields of titles already listed (e.g. a spine number announced later).
4. `python3 tools/verify.py --git` checks that every existing entry is untouched and that `collection.json` points at real titles.

`collection.json` is never touched by the update.
