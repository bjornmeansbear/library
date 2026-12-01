# Library

Kristian Bjørnard's design library at https://library.wjerk.shop: every book
as a spine on one A–Z bookcase, drawn to scale, in kit tints and thirteen
open-source typefaces. Click a spine for its card.

SvelteKit + Tailwind + Wjerk `kit.css`, every page prerendered, served from a
Cloudflare Worker. The books live in Notion; the site is built from a
snapshot of them.

- **[COMMANDS.md](COMMANDS.md)**: how to run it. Adding books, publishing,
  walking the shelves, fixing the catalog, building the book.
- **[HOW-IT-WORKS.md](HOW-IT-WORKS.md)**: the big picture. How a book gets
  from the shelf to the site, and where to look when something breaks.

## In Notion

The books are in "📚 The Library of KB". The fields the site and scripts
use:

- **ISBN-13** (text): the ISBN of the copy you own. **Old ISBN** keeps
  what the retired number column held, where it wasn't a working ISBN;
  `npm run isbn-fixes` reads it for typos.
- **🗄️ Shelf** and **Where**: the shelf a book is on, and the place that
  shelf is in. Where follows from the shelf's room (`WHERE_OF_ROOM` in
  `scripts/lib/ids.mjs`).
- **Last seen**: the last day an inventory found it on its shelf.
- **Height / Width / Thickness (mm)** and **Pages**: from a catalog or
  calipers; **Size from** says which. The spine is drawn at this size;
  thickness left empty is estimated from Pages.
- **Format**: blank or Book, Film (drawn as a DVD case), Music (a CD case),
  Journal, Zine. Only books get Bookshop.org and Open Library links.
- **Series**: books from one series share a tint and a face on the shelf.
- **Personal Notes** shows on the book's card. **Personal Rating** and the
  email-notes link are never read.
- **Copies**: more than one of the same edition (empty means one). A
  different edition gets its own page.
- **🏷️ Tags** are public: the Tags database is shared with the rest of your
  Notion, so keep private tags off books. A tag's **Shelf intro** is for a
  curated shelf's introduction (not on the site yet).

Saved views: **🔎 Needs info** (missing ISBN-13, author, publisher or year),
**📏 To measure** (no catalog knows the height), **🛒 Check on Bookshop**,
and **🔍 Not seen yet** (no Last seen date: after an inventory, the missing
books).

## Bookshop.org

Links use affiliate ID 129137 (`src/lib/library.ts`); the card shows a
one-line disclosure.

Bookshop has no public API, and a direct ISBN link 404s whenever it doesn't
stock that exact edition, so stock is checked by hand. The **🛒 Check on
Bookshop** view lists the books not checked yet. Click **Check** (a
Bookshop search for the ISBN-13: the book or no results), then set **On
Bookshop**:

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
