// @ts-nocheck: a Node script, shared with the /scan Worker; not type-checked
// Open Library lookups by ISBN: the edition (title, subtitle, publisher,
// year, pages, size, Library of Congress call number) and its authors.
// Free, no key; we identify ourselves and keep to about 3 requests a second.
const UA = { 'User-Agent': 'library-site-build (static site generator)' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function get(path) {
	for (let attempt = 0; attempt < 3; attempt++) {
		try {
			const res = await fetch(`https://openlibrary.org${path}`, { headers: UA, redirect: 'follow' });
			await sleep(350);
			if (res.status === 404) return null;
			if (res.ok) return await res.json();
		} catch {
			await sleep(1000);
		}
	}
	return null;
}

const authorNames = new Map();
async function authorName(key) {
	if (!authorNames.has(key)) authorNames.set(key, (await get(`${key}.json`))?.name ?? null);
	return authorNames.get(key);
}

// Everything Notion has a field for, or null when Open Library doesn't
// know the ISBN.
export async function edition(isbn) {
	const e = await get(`/isbn/${isbn}.json`);
	if (!e) return null;
	let authorKeys = (e.authors ?? []).map((a) => a.key);
	if (!authorKeys.length && e.works?.[0]?.key) {
		const work = await get(`${e.works[0].key}.json`);
		authorKeys = (work?.authors ?? []).map((a) => a.author?.key).filter(Boolean);
	}
	const authors = [];
	for (const k of authorKeys.slice(0, 6)) {
		const n = await authorName(k);
		if (n) authors.push(n);
	}
	const year = String(e.publish_date ?? '').match(/\b(1[5-9]\d\d|20\d\d)\b/)?.[1] ?? null;
	return {
		key: e.key,
		title: e.title ?? null,
		subtitle: e.subtitle ?? null,
		authors,
		publishers: e.publishers ?? [],
		year,
		pages: e.number_of_pages ?? null,
		dimensions: e.physical_dimensions ?? null,
		lcc: e.lc_classifications?.[0] ?? null
	};
}

export { isbn13 } from './isbn.mjs';

// Open Library's subject headings for an ISBN: the edition's and its work's,
// which is where most of them live. [] when it doesn't know the book.
export async function subjects(isbn) {
	const e = await get(`/isbn/${isbn}.json`);
	if (!e) return [];
	const w = e.works?.[0]?.key ? await get(`${e.works[0].key}.json`) : null;
	return [...new Set([...(e.subjects ?? []), ...(w?.subjects ?? [])].map((s) => (typeof s === 'string' ? s : s?.name ?? '')).filter(Boolean))];
}
// Open Library works matching some words, for books with no ISBN: each with
// its first year, a publisher and a typical page count (a work can have many
// editions; the Library of Congress search is the one with exact editions).
export async function olSearch(words, max = 5) {
	const fields = 'title,subtitle,author_name,publisher,first_publish_year,number_of_pages_median';
	const r = await get(`/search.json?q=${encodeURIComponent(words)}&fields=${fields}&limit=${max}`);
	return (r?.docs ?? []).map((d) => ({
		title: d.title ?? null,
		subtitle: d.subtitle ?? null,
		authors: (d.author_name ?? []).slice(0, 3),
		publisher: d.publisher?.[0] ?? null,
		year: d.first_publish_year ? String(d.first_publish_year) : null,
		pages: d.number_of_pages_median ?? null
	}));
}
