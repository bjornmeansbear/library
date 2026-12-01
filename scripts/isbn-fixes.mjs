// Finds an ISBN-13 for every book that has none, and writes plans/ISBN-FIXES.md:
// what it's sure of (as `isbn:` lines to paste into fixes.txt), what needs
// the book in hand, and what doesn't need an ISBN at all. Changes nothing.
//
//   npm run isbn-fixes
//
// For each book without an ISBN-13 it asks Open Library for the work's
// editions, then tries two ways to be sure which one is yours:
//   - a typo in Old ISBN (what the retired number column held): one digit wrong, missing, extra or two
//     swapped, a lost leading 0 or X, a "978" typed as "970" — repaired only
//     when the result is one of this work's real ISBNs
//   - your edition: the one edition whose publisher and year match what
//     Notion already says
// Anything else is a list of editions to check against the copyright page.
import fs from 'node:fs';
import { DS, queryAll, text, titleOf } from './lib/notion.mjs';

const UA = { 'User-Agent': 'library-site-build (static site generator)' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ol(path) {
	for (let attempt = 0; attempt < 3; attempt++) {
		try {
			const r = await fetch(`https://openlibrary.org${path}`, { headers: UA });
			await sleep(350);
			if (r.ok) return await r.json();
			if (r.status === 404) return null;
		} catch { await sleep(1000); }
	}
	return null;
}

const valid13 = (s) => /^97[89]\d{10}$/.test(s) && [...s].reduce((t, d, i) => t + d * (i % 2 ? 3 : 1), 0) % 10 === 0;
const valid10 = (s) => /^\d{9}[\dX]$/.test(s) && [...s].reduce((t, d, i) => t + (d === 'X' ? 10 : +d) * (10 - i), 0) % 11 === 0;
const to13 = (s) => { const c = '978' + s.slice(0, 9); return c + (10 - ([...c].reduce((t, d, i) => t + d * (i % 2 ? 3 : 1), 0) % 10)) % 10; };
const as13 = (s) => (valid13(s) ? s : valid10(s) ? to13(s) : null);

// Every ISBN-13 one slip away from what was typed.
function repairs(typed) {
	const out = new Set();
	const tries = new Set([typed, typed.replace(/^970/, '978'), typed.replace(/^978/, '')]);
	for (const t of [...tries]) for (let n = 1; n <= 3 && t.length + n <= 10; n++) tries.add('0'.repeat(n) + t); // lost leading zeros
	for (const t of tries) {
		const add = (s) => { const i = as13(s); if (i) out.add(i); };
		add(t); add(t + 'X');
		for (let i = 0; i <= t.length; i++) {
			for (const d of '0123456789') { add(t.slice(0, i) + d + t.slice(i)); if (i < t.length) add(t.slice(0, i) + d + t.slice(i + 1)); }
			if (i < t.length) add(t.slice(0, i) + t.slice(i + 1));
			if (i < t.length - 1) add(t.slice(0, i) + t[i + 1] + t[i] + t.slice(i + 2));
		}
	}
	return out;
}

const squash = (s) => (s ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z]/g, '').replace(/^the/, '');
const samePublisher = (a, b) => { const [x, y] = [squash(a), squash(b)]; return x.length > 2 && y.length > 2 && (x.includes(y.slice(0, 6)) || y.includes(x.slice(0, 6))); };

const people = new Map((await queryAll(DS.people)).map((p) => [p.id, titleOf(p)]));
const pubs = new Map((await queryAll(DS.publishers)).map((p) => [p.id, titleOf(p)]));
const all = await queryAll(DS.books);
const todo = all
	.filter((p) => !text(p.properties['ISBN-13']))
	.map((p) => ({
		title: titleOf(p),
		url: p.url,
		format: p.properties.Format?.select?.name ?? '',
		old: text(p.properties['Old ISBN']).replace(/[^\dX]/gi, '').toUpperCase(),
		authors: (p.properties.Author?.relation ?? []).map((r) => people.get(r.id)).filter(Boolean),
		publisher: (p.properties.Publisher?.relation ?? []).map((r) => pubs.get(r.id)).filter(Boolean)[0] ?? '',
		year: text(p.properties.Year).replace(/^0$/, '')
	}))
	.sort((a, b) => a.title.localeCompare(b.title));

// Films carry a barcode, music a catalog number, a journal an ISSN.
const NO_ISBN = (b) => ['Film', 'Music', 'Journal'].includes(b.format);

const rows = [];
for (const [n, b] of todo.entries()) {
	process.stdout.write(`\r${n + 1}/${todo.length} `);
	if (NO_ISBN(b)) { rows.push({ ...b, verdict: 'none-needed' }); continue; }
	if (as13(b.old)) { rows.push({ ...b, verdict: 'sure', isbn: as13(b.old), why: 'Old ISBN has it' }); continue; }

	// The title before its colon, unless that's too short to mean anything
	// ("365: AIGA Year in Design 28" would find a book called "365 Days").
	const short = b.title.replace(/\s*[:|].*$/, '');
	const q = new URLSearchParams({ title: short.replace(/[^A-Za-z]/g, '').length < 5 ? b.title.replace(/[:|,/]/g, ' ') : short, fields: 'key,title', limit: '3' });
	if (b.authors[0]) q.set('author', b.authors[0].split(' ').pop());
	const docs = (await ol(`/search.json?${q}`))?.docs ?? [];
	const editions = [];
	for (const d of docs.slice(0, 2)) {
		for (const e of (await ol(`${d.key}/editions.json?limit=200`))?.entries ?? []) {
			const isbns = new Set([...(e.isbn_13 ?? []), ...(e.isbn_10 ?? [])].map((i) => as13(i.replace(/[^\dX]/g, ''))).filter(Boolean));
			for (const isbn of isbns) editions.push({ isbn, publisher: (e.publishers ?? []).join(', '), year: (e.publish_date ?? '').match(/\d{4}/)?.[0] ?? '' });
		}
	}
	const work = docs[0] ? `https://openlibrary.org${docs[0].key}` : null;
	const known = new Set(editions.map((e) => e.isbn));

	const fixed = b.old.length > 5 ? [...repairs(b.old)].filter((i) => known.has(i)) : [];
	if (fixed.length === 1) {
		// A repair that lands on another publisher's edition means Notion
		// disagrees with itself: someone has to look at the book.
		const theirs = editions.filter((e) => e.isbn === fixed[0]);
		if (!b.publisher || theirs.some((e) => samePublisher(e.publisher, b.publisher))) { rows.push({ ...b, verdict: 'sure', isbn: fixed[0], why: `typo in the old ${b.old}`, work }); continue; }
		rows.push({ ...b, verdict: 'choose', options: [fixed[0]], count: known.size, work, note: `the old ${b.old} is one slip from ${fixed[0]}, a ${theirs[0]?.publisher || 'different'} edition, but Notion says ${b.publisher}` });
		continue;
	}

	const mine = new Set(editions.filter((e) => samePublisher(e.publisher, b.publisher) && (!b.year || e.year === b.year)).map((e) => e.isbn));
	// Before about 1970 a first printing has no ISBN; a later one might.
	if (mine.size === 1 && b.publisher && +b.year >= 1970) {
		const isbn = [...mine][0];
		rows.push({ ...b, verdict: 'sure', isbn, why: `the only ${b.publisher} edition of ${b.year}`, work });
		continue;
	}
	const near = mine.size ? [...mine] : [...known];
	rows.push({ ...b, verdict: known.size ? 'choose' : 'not-found', options: near.slice(0, 4), count: known.size, work });
}
process.stdout.write('\r');

const link = (b) => `[${b.title}](${b.url})`;
const who = (b) => [b.authors.join(', '), b.publisher, b.year].filter(Boolean).join(' · ');
const sure = rows.filter((r) => r.verdict === 'sure');
const choose = rows.filter((r) => r.verdict === 'choose');
const missing = rows.filter((r) => r.verdict === 'not-found');
const none = rows.filter((r) => r.verdict === 'none-needed');
const titles = all.map(titleOf);
const lineFor = (r) => `isbn: ${titles.filter((t) => t === r.title).length > 1 ? '# same title twice, set by hand: ' : ''}${r.title} → ${r.isbn}`;

const md = `# ISBN fix list

Generated ${new Date().toISOString().slice(0, 10)} by \`npm run isbn-fixes\`: every book with an empty **ISBN-13**. Each title links to its Notion page.

## 1. Found (${sure.length})

Either a typo in Old ISBN (what the retired number column held), repaired to one of the book's real ISBNs, or the only edition from the publisher and year Notion already has. Glance at the list; to write them all, paste these lines into \`fixes.txt\` and run \`npm run fix\`, then \`npm run fix -- --apply\`:

\`\`\`
${sure.map(lineFor).join('\n')}
\`\`\`

| Book | ISBN-13 | Why |
|---|---|---|
${sure.map((r) => `| ${link(r)}<br>${who(r)} | ${r.isbn} | ${r.why} |`).join('\n')}

## 2. Check the copyright page (${choose.length})

Open Library knows the book, but not which edition is on your shelf. Look at the copyright page or the barcode on the back, then add an \`isbn:\` line to \`fixes.txt\` (or type it into ISBN-13). The candidates are the editions closest to what Notion says.

| | Book | Old column | Candidates |
|---|---|---|---|
${choose.map((r) => `| ☐ | ${link(r)}<br>${who(r)} | ${r.old || '–'} | ${r.options.join('<br>')}${r.note ? `<br>(${r.note})` : ''}${r.count > r.options.length ? `<br>[all ${r.count}](${r.work})` : ''} |`).join('\n')}

## 3. Not on Open Library (${missing.length})

Check the copyright page. Books from before about 1970 often have no ISBN at all: then leave ISBN-13 empty.

| | Book | Old column |
|---|---|---|
${missing.map((r) => `| ☐ | ${link(r)}<br>${who(r)} | ${r.old || '–'} |`).join('\n')}

## 4. No ISBN needed (${none.length})

Films, music and journals. Nothing to do.

${none.map((r) => `- ${link(r)} (${r.format})`).join('\n')}
`;
const plans = new URL('../plans/', import.meta.url);
fs.mkdirSync(plans, { recursive: true });
fs.writeFileSync(new URL('ISBN-FIXES.md', plans), md);
fs.writeFileSync(new URL('isbn-fixes.json', plans), JSON.stringify(rows, null, '\t') + '\n');
console.log(`found ${sure.length}, check ${choose.length}, not found ${missing.length}, no ISBN needed ${none.length} → plans/ISBN-FIXES.md`);
