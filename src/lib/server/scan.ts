// The /scan page's server side: look a book up by ISBN (or, for a book
// printed before ISBNs, search by title) and add it to the Notion library,
// the same way `npm run add` does (scripts/add.mjs), from the Worker. The Notion token and the page's passphrase are Worker
// secrets (NOTION_TOKEN, SCAN_KEY), never in the code or the browser.
import { edition, olSearch } from '../../../scripts/lib/openlibrary.mjs';
import { isbn13 } from '../../../scripts/lib/isbn.mjs';
import { notionClient, text, titleOf, rich } from '../../../scripts/lib/notion-client.mjs';
import { locRecord, locSearch, sizeProps } from '../../../scripts/lib/sizes.mjs';
import { nameKey, shortPublisher } from '../../../scripts/lib/names.mjs';
import { DS, roomOf, whereOf } from '../../../scripts/lib/ids.mjs';

type Page = { id: string; url: string; properties: Record<string, any> };

export const notion = (token: string) =>
	notionClient(token) as { api: (method: string, url: string, body?: unknown) => Promise<any>; queryAll: (ds: string) => Promise<Page[]> };

const plain = text as (p: any) => string;
/** The id of the shelf a book is on (its first, and only, relation), or null. */
const shelfOf = (p: Page) => (p.properties['🗄️ Shelf']?.relation?.[0]?.id as string) ?? null;
/** The date a book was last seen, or null. */
const lastSeen = (p: Page) => (p.properties['Last seen']?.date?.start as string) ?? null;
// The page that already has this ISBN.
const withIsbn = (books: Page[], isbn: string) => books.find((p) => isbn13(plain(p.properties['ISBN-13'])) === isbn);
// A leading "The"/"A" and anything after a colon don't count when matching titles.
const titleKey = (t: string) => nameKey(t.replace(/^(the|a|an)\s+/i, '').split(/[:(]/)[0]);

// Everything Open Library knows about an ISBN, with the gaps filled from
// the Library of Congress. Any of it can be null: some books just aren't
// findable, and that's fine. Also returns both raw records, for sizes.
// The Library of Congress is slower, so it's only asked when there's a gap,
// or when the size is wanted (adding).
async function whatIsKnown(isbn: string, { sizes = false } = {}) {
	const ol = await edition(isbn);
	const gap = !ol?.title || !ol.publishers?.length || !ol.authors?.length;
	const loc = sizes || gap ? await locRecord(isbn) : null;
	return {
		ol,
		loc,
		book: {
			title: ol?.title ?? loc?.title ?? null,
			subtitle: ol?.subtitle ?? loc?.subtitle ?? null,
			authors: ol?.authors?.length ? ol.authors : loc?.author ? [loc.author] : [],
			publisher: ol?.publishers?.[0] ?? loc?.publisher ?? null,
			year: ol?.year ?? loc?.year ?? null,
			pages: ol?.pages ?? loc?.pages ?? null
		}
	};
}

// What the page shows before adding: what's known about the book, whether
// it's already in the library (by ISBN, or by a title that looks like the
// same book), and the Where options to choose from.
export async function lookup(token: string, input: string) {
	const isbn = isbn13(input);
	if (!isbn) return { error: 'That isn’t a valid ISBN: the check digit doesn’t work out. Check the number.' };
	const [ctx, known] = await Promise.all([context(notion(token)), whatIsKnown(isbn)]);
	const { where, formats, shelves } = ctx;
	const same = withIsbn(ctx.books, isbn);
	if (same) return { isbn, where, formats, shelves, have: pageInfo(same) };
	return { isbn, where, formats, shelves, book: known.book, twin: twinOf(ctx.books, known.book.title) };
}

export type Known = {
	title: string | null;
	subtitle: string | null;
	authors: string[];
	publisher: string | null;
	year: string | null;
	pages: number | null;
	heightCm?: number | null;
	widthCm?: number | null;
};

// The library's Where and Format options, its shelves (each with its room
// and the Where that room means),
// and the titles already in it.
async function context(n: ReturnType<typeof notion>) {
	const [books, schema, shelfPages, roomPages] = await Promise.all([
		n.queryAll(DS.books),
		n.api('GET', `data_sources/${DS.books}`),
		n.queryAll(DS.shelves),
		n.queryAll(DS.rooms)
	]);
	const roomNames = new Map(roomPages.map((p) => [p.id, titleOf(p)]));
	const options = (name: string): string[] => schema.properties?.[name]?.select?.options?.map((o: any) => o.name) ?? [];
	const shelves = shelfPages
		.map((p) => {
			const room = roomOf(p, roomNames) as string;
			return { id: p.id, name: titleOf(p), room, where: whereOf(room) as string, walked: (p.properties['Last walked']?.date?.start as string) ?? null };
		})
		.filter((s) => s.name)
		.sort((a, b) => a.room.localeCompare(b.room) || a.name.localeCompare(b.name, 'en', { numeric: true }));
	return { books, where: options('Where'), formats: options('Format'), shelves };
}

// Inventory progress: for each shelf, how many books Notion puts on it and
// how many of those have a Last seen date (the same test as the "Not seen
// yet" view in Notion). A shelf where "have" matches the books in your hands
// is done; one that's off is where to look. Books with no shelf are counted
// apart, since there's nowhere to look for them.
export async function shelfCounts(token: string) {
	const { books, shelves } = await context(notion(token));
	const tally = new Map<string | null, { total: number; seen: number }>();
	for (const p of books) {
		const id = shelfOf(p);
		const t = tally.get(id) ?? { total: 0, seen: 0 };
		t.total++;
		if (lastSeen(p)) t.seen++;
		tally.set(id, t);
	}
	const count = (id: string | null) => tally.get(id) ?? { total: 0, seen: 0 };
	return {
		shelves: shelves.map((s) => ({ ...s, ...count(s.id) })),
		unshelved: count(null),
		total: books.length,
		seen: books.filter(lastSeen).length
	};
}

// Walking a shelf: the whole library in one go, keyed by ISBN-13, so the
// phone can tell "already here" from "not in Notion" the instant a barcode
// is read, without a round trip per book. Books Notion holds without an
// ISBN can't be scanned and aren't in it.
export async function walkContext(token: string) {
	const { books, where, formats, shelves } = await context(notion(token));
	const have: Record<string, ReturnType<typeof pageInfo>> = {};
	for (const p of books) {
		const isbn = isbn13(plain(p.properties['ISBN-13']));
		if (isbn) have[isbn] = pageInfo(p);
	}
	return { where, formats, shelves, have };
}

// Finishing a shelf: Notion's own books for it, and which of them were seen
// today. Worked out from Notion rather than the phone's memory, so a reload
// halfway through a walk can't change the answer. What's left is the books
// Notion has here that you didn't scan: not on this shelf, or no barcode.
export async function shelfWalk(token: string, o: { shelf: string; today: string }) {
	const { books, shelves } = await context(notion(token));
	const s = shelves.find((x) => x.id === o.shelf);
	if (!s) return { error: 'That shelf isn’t in Notion.' };
	const on = books.filter((p) => shelfOf(p) === o.shelf);
	const missing = on
		.filter((p) => lastSeen(p) !== o.today)
		.map((p) => ({ ...pageInfo(p), hasIsbn: !!isbn13(plain(p.properties['ISBN-13'])) }));
	return { name: s.name, total: on.length, confirmed: on.length - missing.length, missing };
}

// The shelf's been walked: its Last walked date.
export async function walked(token: string, o: { shelf: string; today: string }) {
	await notion(token).api('PATCH', `pages/${o.shelf}`, { properties: { 'Last walked': { date: { start: o.today } } } });
	return { walked: o.today };
}

// A book Notion has on a shelf it isn't on: take it off, so Notion stops saying so.
export async function unshelve(token: string, o: { id: string }) {
	await notion(token).api('PATCH', `pages/${o.id}`, { properties: { '🗄️ Shelf': { relation: [] } } });
	return { unshelved: true };
}

// The page already here under a title that looks like the same book.
function twinOf(books: Page[], title: string | null) {
	if (!title) return null;
	const b = titleKey(title);
	const p = books.find((p) => {
		const a = titleKey(titleOf(p));
		return a.length > 3 && (a === b || (b.startsWith(a) && a.length > 12) || (a.startsWith(b) && b.length > 12));
	});
	return p ? pageInfo(p) : null;
}

// What /scan shows about a book already in Notion: enough to mark it seen.
function pageInfo(p: Page) {
	return {
		id: p.id,
		title: titleOf(p),
		url: p.url,
		shelf: shelfOf(p),
		seen: lastSeen(p)
	};
}

// Inventory: the book is on this shelf today. Stamps Last seen, and moves
// its Shelf and Where to what was picked. With an ISBN (a scanned barcode
// on a book Notion has under no ISBN or another one), puts that in ISBN-13
// too, but only if ISBN-13 is empty: it never overwrites a typed one.
export async function seen(token: string, o: { id: string; shelf?: string; where?: string; isbn?: string; today: string }) {
	const n = notion(token);
	const props: Record<string, any> = { 'Last seen': { date: { start: o.today } } };
	if (o.shelf) props['🗄️ Shelf'] = { relation: [{ id: o.shelf }] };
	if (o.where) props['Where'] = { select: { name: o.where } };
	let isbnSet = false;
	const isbn = o.isbn ? isbn13(o.isbn) : null;
	if (isbn) {
		const page = (await n.api('GET', `pages/${o.id}`)) as Page;
		if (!plain(page.properties['ISBN-13'])) {
			props['ISBN-13'] = rich(isbn);
			isbnSet = true;
		}
	}
	const page = (await n.api('PATCH', `pages/${o.id}`, { properties: props })) as Page;
	return { seen: { title: titleOf(page), url: page.url, isbnSet } };
}

// For a book with no ISBN: editions the Library of Congress has (each with
// its own publisher, year and size), then works Open Library has, each
// marked if a book with the same title is already in the library.
export async function search(token: string, words: string) {
	words = words.trim();
	if (words.length < 3) return { error: 'Type a few words of the title, and the author if you know it.' };
	const n = notion(token);
	const [ctx, loc, ol] = await Promise.all([context(n), locSearch(words), olSearch(words)]);
	const seen = new Set<string>();
	const results = [
		...loc.map((b: any) => ({ ...b, authors: b.author ? [b.author] : [], source: 'Library of Congress' })),
		...ol.map((b: any) => ({ ...b, source: 'Open Library' }))
	].filter((b) => {
		const key = `${titleKey(b.title)}|${b.year}|${nameKey(b.publisher ?? '', true)}`;
		return !seen.has(key) && seen.add(key);
	});
	return {
		where: ctx.where,
		formats: ctx.formats,
		shelves: ctx.shelves,
		results: results.map((b) => ({ ...b, twin: twinOf(ctx.books, b.title) }))
	};
}

// Make the Notion page for a book: authors and publisher matched to
// existing pages by name or made new; a missing publisher stays blank (for
// `npm run fill` later); a book with no title goes in as "ISBN …".
async function createBook(
	n: ReturnType<typeof notion>,
	b: Known,
	o: { isbn?: string; where?: string; shelf?: string; format?: string; today?: string; lcc?: string | null; sizes?: Record<string, any> }
) {
	const [people, publishers] = await Promise.all([n.queryAll(DS.people), n.queryAll(DS.publishers)]);
	async function findOrCreate(kind: 'people' | 'publishers', name: string, pages: Page[]) {
		const isPublisher = kind === 'publishers';
		const clean = isPublisher ? shortPublisher(name) : name.trim();
		const hit = pages.find((p) => nameKey(titleOf(p), isPublisher) === nameKey(clean, isPublisher));
		if (hit) return { id: hit.id, name: titleOf(hit), created: false };
		const page = await n.api('POST', 'pages', {
			parent: { type: 'data_source_id', data_source_id: DS[kind] },
			properties: { Name: { title: [{ text: { content: clean } }] } }
		});
		pages.push({ ...page, properties: { Name: { type: 'title', title: [{ plain_text: clean }] } } });
		return { id: page.id, name: clean, created: true };
	}
	const authors = [];
	for (const a of b.authors) authors.push(await findOrCreate('people', a, people));
	const publisher = b.publisher ? await findOrCreate('publishers', b.publisher, publishers) : null;
	const title = b.title ?? `ISBN ${o.isbn}`;
	const props: Record<string, any> = {
		Name: { title: [{ text: { content: title } }] },
		Publisher: { relation: publisher ? [{ id: publisher.id }] : [] },
		Author: { relation: authors.map((a) => ({ id: a.id })) },
		Format: { select: { name: o.format || 'Book' } },
		'Date Added': { date: { start: new Date().toISOString().slice(0, 10) } },
		...o.sizes
	};
	if (o.isbn) props['ISBN-13'] = rich(o.isbn);
	if (b.subtitle) props['Subtitle'] = rich(b.subtitle);
	if (b.year) props['Year'] = rich(b.year);
	if (o.lcc) props['LOC Call Number'] = rich(o.lcc);
	if (o.where) props['Where'] = { select: { name: o.where } };
	if (o.shelf) props['🗄️ Shelf'] = { relation: [{ id: o.shelf }] };
	// Walking a shelf: a book added from the shelf has been seen there today.
	if (o.today) props['Last seen'] = { date: { start: o.today } };
	const page = await n.api('POST', 'pages', {
		parent: { type: 'data_source_id', data_source_id: DS.books },
		properties: props
	});
	return {
		added: {
			title,
			url: page.url,
			authors: authors.map((a) => a.name + (a.created ? ' (new)' : '')),
			publisher: publisher ? publisher.name + (publisher.created ? ' (new)' : '') : null
		}
	};
}

// Add by ISBN, whatever is or isn't known about it.
export async function add(token: string, o: { isbn: string; where?: string; shelf?: string; format?: string; today?: string }) {
	const isbn = isbn13(o.isbn);
	if (!isbn) return { error: 'Not a valid ISBN.' };
	const n = notion(token);
	const [books, known] = await Promise.all([n.queryAll(DS.books), whatIsKnown(isbn, { sizes: true })]);
	const same = withIsbn(books, isbn);
	if (same) return { error: `Already in the library as “${titleOf(same)}”.`, url: same.url };
	const physical = o.format !== 'Film' && o.format !== 'Music';
	const sizes = physical
		? sizeProps({ ol: known.ol, loc: known.loc, empty: { height: true, width: true, thickness: true, pages: true } })
		: {};
	return createBook(n, known.book, { ...o, isbn, lcc: known.ol?.lcc, sizes });
}

// Add an edition picked from a title search (no ISBN).
export async function addFound(token: string, o: { book: Known; where?: string; shelf?: string; format?: string; today?: string }) {
	const b = o.book;
	if (!b?.title) return { error: 'Pick a book from the search first.' };
	const sizes: Record<string, any> = {};
	if (b.heightCm && b.heightCm >= 8 && b.heightCm <= 50) {
		sizes['Height (mm)'] = { number: Math.round(b.heightCm * 10) };
		if (b.widthCm) sizes['Width (mm)'] = { number: Math.round(b.widthCm * 10) };
		sizes['Size from'] = { select: { name: 'Library of Congress' } };
	}
	if (b.pages && b.pages < 5000) sizes['Pages'] = { number: b.pages };
	return createBook(notion(token), b, { where: o.where, shelf: o.shelf, format: o.format, today: o.today, sizes });
}
