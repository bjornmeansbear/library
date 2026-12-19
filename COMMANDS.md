# Commands

How to run the library: each job as numbered steps, with what you'll see
and what to do next. Written for anyone at home in a terminal but new to
this repo: an assistant, a colleague, Kristian on a tired day.

Run everything from `~/Code/library` unless a step says otherwise.

## Quick reference

| To | Run | Section |
|---|---|---|
| Put Notion's changes on the site | `npm run sync`, then commit and push | [Publish](#publish) |
| Add a book | library.wjerk.shop/scan, or `npm run add -- 978…` | [Add books](#add-books) |
| Check the shelves against Notion | library.wjerk.shop/scan, **Seen here** | [Inventory](#inventory-walk-the-shelves) |
| Fill in authors, publishers, years | `npm run fill` | [Details](#authors-publishers-years-subtitles) |
| Fill in page counts and sizes | `npm run sizes` | [Sizes](#page-counts-and-sizes) |
| Fill in Where from the shelf | `npm run where` | [Where](#where-from-the-shelf) |
| Add subject tags | `npm run tags` | [Tags](#subject-tags) |
| Find typos | `npm run typos` | [Typos](#find-typos) |
| Find missing ISBNs | `npm run isbn-fixes` | [ISBNs](#find-missing-isbns) |
| Make the fixes in `fixes.txt` | `npm run fix` | [Apply fixes](#apply-fixestxt) |
| Build the book | `cd book && bjook build` | [The book](#a-library-the-book) |

**Every script that changes Notion runs twice.** First plain: it prints a
plan and changes nothing. Read the plan. Then again with `--apply`, which
makes the changes.

## How it fits together

- **Notion holds the books.** Every change to a book (title, author, ISBN,
  shelf) happens there, by hand or by a script below.
- **This repo turns Notion into library.wjerk.shop.** `npm run sync` copies
  Notion into one file, `src/lib/data/library.json`. The site reads only
  that file.
- **Pushing to GitHub publishes.** Cloudflare rebuilds the site on every
  push to `main`, in a minute or two.
- **A nightly sync** (about 3–4 a.m.) syncs and pushes by itself. If
  nothing's urgent, change Notion and wait for morning.
- **The book**, *A Library*, is built from the same file, in `book/`.

## Setup (once per computer)

1. Node 24 or newer: `node --version`. Then `npm install`.
2. Make a `.env` file in `~/Code/library` with one line:
   `NOTION_TOKEN="secret_…"`. Ask Kristian for the token. Never commit
   `.env` (git already ignores it).
3. For the book only:
   ```
   brew install pipx pandoc poppler
   pipx install weasyprint && pipx inject weasyprint pypdf
   alias bjook=~/Code/bjook/bjook        # put this in ~/.zshrc to keep it
   ```
4. For the bjornpaedia links only: Python 3, and the `~/Code/sentence-a-day`
   and `~/Code/bjornpaedia` repos next to this one.

---

## Publish

Puts whatever changed in Notion on the site. Every other job ends here.
After several jobs in a row, publish once at the end.

1. `npm run sync`
   - **You'll see**, after a minute or so:
     `Notion: N books, N shelves, sized: {…} → src/lib/data/library.json`
   - **A red error**: read its last line. It usually names the book or
     field. Fix that book in Notion and run it again.
2. `git status`
   - **You'll see** `src/lib/data/library.json` changed, and maybe files in
     `data/` (lookup caches: commit them too).
   - **Nothing changed**: the site already has everything. Stop.
3. `git add -A && git commit -m "Data: new books" && git push`
4. Two minutes later, open library.wjerk.shop and look for the change.

## Add books

**From the phone:** library.wjerk.shop/scan. Scan the barcode, pick the
shelf (that fills in Where), and add. It goes straight into Notion. For a
book with no barcode, search by title on the same page.

**From the laptop**, by ISBN (a USB barcode scanner types the number):

1. `npm run add -- 9780262019842` (several ISBNs at once are fine; add
   `--where "GD Office"` to set where they live; add `--dry-run` to check
   first).
   - **You'll see** `+ 978… added “Title” …` and a Notion link for each.
   - **`? … looks like it's already here as “…”`**: a book with that title
     exists under another ISBN. It's usually the same book. Put the new
     ISBN in that page's ISBN-13 field in Notion instead. If it really is a
     different book, add `--force`.
   - **A book nobody knows** goes in as "ISBN 978…". Add `--title "…"` (and
     `--publisher "…"`), or rename it in Notion.
2. [Publish](#publish).

## Inventory: walk the shelves

Checks Notion against what's actually on the shelves. Do one shelf at a
time, on the phone, at library.wjerk.shop/scan.

1. Pick the shelf you're standing at. It stays picked from book to book.
2. Scan each book.
   - **"Already in the library"**: it shows the shelf Notion has and when it
     was last seen. Tap **Seen here**. That stamps today's date in *Last
     seen* and moves its Shelf and Where to this shelf.
   - **"This might already be here as …"**: Notion has the book under no ISBN
     or another one. If it's the same book, tap **It's that one: seen here,
     with this ISBN**. That marks it seen and fills in its ISBN-13 if it was
     empty.
   - **A book Notion doesn't have**: **Add it to the library**.
3. When the walk is done, the books Notion has but nobody has seen are the
   missing ones: the **🔍 Not seen yet** view in Notion lists them, by
   Where. (For a second walk later, filter Last seen to before the day it
   started.)

---

## Clean up the catalog

After a batch of new books, run these in order. Each fills only empty
fields; none overwrites what's typed. Wrong values go through
[Find typos](#find-typos) and [Apply fixes.txt](#apply-fixestxt).

### Authors, publishers, years, subtitles

1. `npm run fill`
   - **You'll see** `plan: N books (…)`. It writes `plans/FILL-PLAN.md`.
2. Read `plans/FILL-PLAN.md`. A name marked "(new)" makes a new author or
   publisher page: check its spelling, and that it isn't a variant of one
   that exists. To skip a change, delete it from `plans/fill-plan.json`.
3. `npm run fill -- --apply`
   - **You'll see** `Wrote details to N books in Notion.`

### Page counts and sizes

These draw the spines.

1. `npm run sizes`
   - **You'll see** a line per book (`○ Title · 224 pp, 9.0 in…`), then
     `Would write N books: …`.
2. `npm run sizes -- --apply`
   - **You'll see** the same lines with `✓`.

A tape measure beats both catalogs: type the size into Height or Thickness
in Notion and set "Size from" to Measured.

### Where, from the shelf

Every shelf is in a room, and every room means a Where (Office (BR319) is
GD Office; bedrooms, Kitchen and Living Room are Home). /scan fills it in;
this catches books shelved by hand in Notion.

1. `npm run where`
   - **You'll see** `· Title → GD Office (GT2S1)` for each book with a shelf
     but no Where, then `N books to fill in.`
   - **"These disagree with their shelf"**: the Where says one place, the
     shelf another. The script leaves these alone. Fix whichever is wrong in
     Notion.
   - **"These shelves' rooms have no Where"**: a new room. Add it to
     `WHERE_OF_ROOM` in `scripts/lib/ids.mjs`.
2. `npm run where -- --apply`
   - **You'll see** the same lines with `✓`.

### Subject tags

Tags like Typography or Architecture, from the call number, Open Library's
subjects and the title. It only adds tags.

1. `npm run tags`
   - **You'll see** `N sure, N maybe → plans/TAG-PLAN.md` and a count per tag.
2. Read `plans/TAG-PLAN.md`. The maybes are numbered.
3. `npm run tags -- --apply` adds the sure ones. Add `--maybe 3,7,12` for
   the maybes you want, or `--maybe all`.
   - **You'll see** `Tagged N books.`

### Find typos

Notion was typed by hand. This finds likely typos and writes nothing.

1. `npm run sync` first, so it reads the latest. Then `npm run typos`.
   - **You'll see** `N to check.` and lines like
     `title: Enviornment → Environment   # maybe; in How to See…`
   - **"maybe" lines are guesses.** Names and foreign words ("Natur",
     "Futura") show up too.
   - **`Nothing looks wrong.`** You're done.
2. Copy the real typos into `fixes.txt`. Where it prints `→ ?`, write the
   right text in place of the `?`.
3. A word that's right where it is: add `ok: Natur in Natur und Bauen` to
   `fixes.txt` (the word, then the start of the book's title). That stops
   it being listed for that book only.

It can't catch a misspelled name on someone's only book ("Alvia Toffler"):
there's nothing to compare it with. Catch those by reading.

### Find missing ISBNs

Every book should have an ISBN-13. Films, music and journals don't need one.

1. `npm run isbn-fixes` (a few minutes: it asks Open Library about each book)
   - **You'll see** a counter, then
     `found N, check N, not found N, no ISBN needed N → plans/ISBN-FIXES.md`.
2. Read `plans/ISBN-FIXES.md`. Each title links to its Notion page.
   - **Found**: sure matches, already written as `isbn:` lines. Paste them
     into `fixes.txt`.
   - **Check the copyright page**: someone has to hold the book. Only the
     copy says which edition it is. Write each one you find as an `isbn:`
     line.
   - **Not on Open Library**: check the copyright page too. Books from
     before about 1970 often have no ISBN; leave those empty.

### Apply fixes.txt

`fixes.txt` is the list of corrections. The notes at its top explain the
kinds of line: `person:`, `publisher:`, `title:`, `isbn:` and `ok:`.

1. `npm run fix`
   - **You'll see** each change with the books it touches, e.g.
     `· person: "Steve King" → "Steve Krug" (Don't Make Me Think…)`, then
     `N changes to make, N already done.`
   - **Read the books listed.** If a name catches a book by a different
     person with the same name, don't apply: fix that one by hand in Notion.
   - **`? no person named …`**: the name in the file doesn't match Notion
     exactly. Copy it from Notion.
2. `npm run fix -- --apply`
   - **You'll see** the same lines with `✓`.
   - When the right spelling already has its own page, the books move to it
     and the misspelled page goes to Notion's trash (restorable for 30 days).
3. [Publish](#publish).

Leave applied lines in `fixes.txt` as a record. Running it again reports
them "already done".

---

## Link books with bjornpaedia

Each book card on the site can say "My notes on bjornpaedia", and each book
or author page on bjornpaedia.wjerk.shop gets a "Library" row pointing back.
One script makes both. Run it after new books arrive here or new book or
author pages go up there.

1. `cd ~/Code/sentence-a-day && python3 sad2021tw/scripts/library-links.py --dry-run`
   - **You'll see** `linked Title` for each new link, `isbn Title ← 978…`
     where a wiki page gets the library's ISBN, and `by title …` for matches
     with no ISBN on either side. Check those by eye.
2. Run it again without `--dry-run`.
   - **You'll see** `done: N book tiddlers and N people linked …`.
3. `bash publish.sh` (still in `~/Code/sentence-a-day`). It builds, shows
   what changed, and asks `Commit and push bjornpaedia? [y/N]`: type `y`.
4. If step 1 listed pages that weren't on bjornpaedia yet, run step 2 once
   more. The library links only to published pages.
5. `git add -A && git commit -m "Library links" && git push`
6. `cd ~/Code/library`, then [Publish](#publish).

## A Library, the book

The book lives in `book/`. Its words are `essay.md`, `colophon.md`,
`cover.md` and `running.txt`; its settings are `book.toml`.

### Build it

1. `npm run sync`, for the latest books.
2. `cd book && bjook build`
   - **You'll see** `N pages: N books on N shelves, N in the second ink …`
     and a list of files, all in `book/build/`.
   - **`[shelf] second_spines: no book with the slug …`**: a green-spine
     book was renamed or removed. See [Green spines](#green-spines).
3. Open `book/build/a-library.pdf` and look it over.

| File in `book/build/` | For |
|---|---|
| `a-library.pdf` | the book page by page, green as it'll print |
| `a-library-spreads.pdf` | the same as spreads, to read on screen or share |
| `a-library-french-fold-black.pdf` | riso master, black drum: one leaf a sheet, French fold |
| `a-library-french-fold-green.pdf` | riso master, green drum, same sheets |
| `a-library-cover-riso.pdf` | the cover master (gold ink on black paper) |
| `a-library-cover-look.pdf` | how the cover will look |

`bjook watch` rebuilds as you edit and shows the spreads in the browser.
`bjook build --snap "what changed"` keeps a dated copy of a proof.

### Green spines

Books the essay names print with a green block under the spine. They're
listed by slug under `second_spines` in `book/book.toml`.

1. Find the slug, with a word from the title in place of `gerstner`:
   `grep -o '"slug": "[^"]*gerstner[^"]*"' src/lib/data/library.json`
   - **You'll see** `"slug": "karl-gerstner"`.
2. Add it to `second_spines`, in quotes, followed by a comma.
3. Build. The summary counts the green spines.

A slug comes from the Notion title. Rename a book and its slug changes:
the build stops, names it, and the list needs the new one.

### Put it on bjornmeansbook.com

1. `cd book && bjook site --out ~/Code/bjornmeansbook`
2. `cd ~/Code/bjornmeansbook && git add a-library index.html bjook.css && git commit -m "Update A Library" && git push`
   (only those files: anything else changed there belongs to another book).

---

## The /scan page's secrets

Set once, and again only when the Notion token or the scan passphrase
changes:

    npx wrangler secret put NOTION_TOKEN
    npx wrangler secret put SCAN_KEY

## When something goes wrong

| You see | It means | Do |
|---|---|---|
| `NOTION_TOKEN is not set` | no `.env`, or it's in the wrong folder | [Setup](#setup-once-per-computer), step 2 |
| `Only N books, down from N. Nothing written.` | the sync read far fewer books than the site has: a Notion hiccup, or many books deleted | run it again; if the books really were deleted, `npm run sync -- --force` |
| `Notion 401` | the token is wrong or was revoked | get a new one from Kristian |
| `Notion 429` that won't go away | Notion's rate limit | wait a minute, run it again |
| `pandoc isn't installed` | the book's setup isn't done | [Setup](#setup-once-per-computer), step 3 |
| `bjook: command not found` | no alias | `alias bjook=~/Code/bjook/bjook` |
| the site didn't change after a push | Cloudflare is still building, or the build failed | wait two minutes, then look for a red ✗ on the latest commit on GitHub |
| a book is missing from the site | not synced yet, or its Notion page has no title (the sync skips those) | give it a title, then [Publish](#publish) |
