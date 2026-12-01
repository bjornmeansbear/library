# Library

Every "just run it" command is in [COMMANDS.md](COMMANDS.md).

Kristian Bjørnard's design library at https://library.wjerk.shop: every book
as a spine on one A–Z bookcase, drawn to scale, in kit tints and thirteen
open-source typefaces. Click a spine for its card.

SvelteKit + Tailwind + Wjerk `kit.css`, every page prerendered, served from a
Cloudflare Worker. New here, or back after a while? Start with
[HOW-IT-WORKS.md](HOW-IT-WORKS.md): the six steps from Notion to the live site.

## Update the books

The books live in Notion ("📚 The Library of KB"). The site is built from a
snapshot of it, `src/lib/data/library.json`, which is kept in git.

    node scripts/data.mjs      # Notion → library.json (needs NOTION_TOKEN in .env)
    npm run build              # check it builds
    git commit -am "Update books" && git push

`data.mjs` also looks up page counts and sizes on Open Library by ISBN,
cached in `data/openlibrary.json`. Without a token it builds from the small
seed in `data/seed/`.

A GitHub Action (`.github/workflows/notion-sync.yml`) does the same every
night at about 3–4 a.m. Eastern and commits only when Notion changed; run it
by hand from the Actions tab. It needs the `NOTION_TOKEN` repository secret.

## Add books

    npm run add -- 9780262019842 0195019199          # ISBN-10 or -13, typed or scanned
    npm run add -- 9780262019842 --where "GD Office"  # set Where
    npm run add -- … --dry-run                       # show, change nothing

Looks each one up on Open Library and creates the Notion page, reusing
existing author and publisher pages. It won't add a book that's already
there, by ISBN or by a matching title (then it points at the existing page);
`--force` overrides. A book needs a publisher: from Open Library, or
`--publisher "…"`. When Open Library doesn't know the book, add `--title "…"`.

## Fill in what's missing

    npm run fill                 # writes plans/FILL-PLAN.md: what it would add
    npm run fill -- --apply      # writes exactly that plan to Notion

Fills only empty Subtitle, Year, Author, Publisher and LOC Call Number
fields from Open Library, by ISBN-13; never changes what you typed. To leave
a change out, delete it from `plans/fill-plan.json` before applying.

## Sizes and page counts

    npm run sizes                # show what it would fill
    npm run sizes -- --apply     # fill it

Fills empty Pages, Height, Width and Thickness from Open Library and the
Library of Congress catalog (heights in whole cm, rounded up), and says
where each height came from in **Size from**. `npm run add` does the same
for a new book. Calipers beat any catalog: type over the number and set
Size from to Measured. Thickness left empty is estimated from Pages.

## Shelf tags

    npm run tags                 # writes plans/TAG-PLAN.md: suggested tags
    npm run tags -- --apply [--maybe m3,m7 | --maybe all]

Suggests your existing shelf tags (Sustainabilitist, Typography, …) from
call numbers, Open Library subjects and titles. Sure ones and maybes are
listed separately; nothing is written until you apply. Any tag on a book is
public: the Tags database is shared with the rest of your Notion, so keep
private tags off books. A tag's **Shelf intro** field is for a curated
shelf's introduction (not shown on the site yet); the tag page's own text is
never read.

In Notion, the **🔎 Needs info** view lists books missing an ISBN-13,
author, publisher or year; **📏 To measure** lists books you own that no
catalog knows the height of, A–Z like the shelves.

## In Notion

- **ISBN-13** (text) is the ISBN the site uses. The old number **ISBN**
  column is only a fallback.
- **Height / Width / Thickness (mm)** and **Pages**: from a catalog or
  your calipers; **Size from** says which. The spine is drawn at this size.
- **Format**: blank or Book, Film (drawn as a DVD case), Music (a CD case),
  Journal, Zine.
  Only books get Bookshop.org and Open Library links.
- **Personal Notes** shows on the book's card.
- **Copies**: more than one of the same edition (empty means one). One
  page per edition; a different edition gets its own page.

`node scripts/isbn-fixes.mjs` writes `plans/ISBN-FIXES.md` (not in git): every
book whose ISBN needs fixing, with Open Library's suggestion.

## Bookshop.org

Links use affiliate ID 129137 (`src/lib/library.ts`); the card shows a
one-line disclosure.

Bookshop has no public API, and a direct ISBN link 404s whenever it doesn't
stock that exact edition, so stock is checked by hand. In Notion, the
🛒 **Check on Bookshop** view lists the books not checked yet. Click
**Check** (a Bookshop search for the ISBN-13: the book or no results), then
set **On Bookshop**:

| In Notion | The card shows |
|---|---|
| **Bookshop ISBN** filled in | "Buy at Bookshop.org", straight to that edition |
| On Bookshop = Yes | "Buy at Bookshop.org", straight to the ISBN-13 |
| On Bookshop = No | no Bookshop link |
| not checked yet | "Find it at Bookshop.org", the ISBN search |

When Bookshop doesn't sell your edition but sells another, put that
edition's ISBN in **Bookshop ISBN**; ISBN-13 stays the copy you own.

## Design notes

Shelves, spines, tints and faces are in `src/routes/layout.css`, with the
reasoning in comments. Findings that matter beyond this site are in
`~/Code/color-system-and-guidelines/NOTES.md` (2026-11-26).

## License

The catalog is open data: the site serves `src/lib/data/library.json` at
`/library.json` (`src/routes/library.json/+server.ts`), linked from the footer.

Code: Apache 2.0 (`LICENSE`). Text and design: CC BY-SA 4.0. The books
themselves, their titles, cover details and everything else about them,
belong to their authors and publishers.

## Adding books from a phone: /scan

`library.wjerk.shop/scan` is a private page for adding a book from the
shelf: scan the barcode with the phone's camera (or type the ISBN), check
the book it found, pick Where (and Format), and press the stamp. A book
printed before ISBNs (about 1970) is found by title instead: "No ISBN?
Search by title" searches the Library of Congress (exact editions, with
publisher, year, pages and height) and Open Library, and you pick the
edition you have. It does
what `npm run add` does, from the Worker (`src/lib/server/scan.ts`, using
the same Open Library, Library of Congress and name-matching code in
`scripts/lib/`). New books show on the site after the next sync.

It needs two Worker secrets, set once (each command asks for the value):

    npx wrangler secret put NOTION_TOKEN   # the same token as in .env
    npx wrangler secret put SCAN_KEY       # a passphrase for the page

The phone remembers the passphrase after the first time. The barcode reader
(zxing-wasm, for iPhone Safari, which can't read barcodes by itself) is
served from this site, not a CDN.
