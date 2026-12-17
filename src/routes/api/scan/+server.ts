// GET  /api/scan?isbn=…   the book for an ISBN, and whether it's already here
// GET  /api/scan?q=…      no ISBN: editions matching a title (and author)
// GET  /api/scan?counts=1 inventory progress: books and books seen, per shelf
// GET  /api/scan?walk=1   everything /scan needs to walk a shelf: shelves, options, every ISBN in Notion
// POST /api/scan          { isbn, where, format }: add it, whatever is or isn't known
// POST /api/scan          { book, where, format }: add an edition picked from a search
// POST /api/scan          { seen, shelf, where, isbn?, today }: inventory, a book already here is on this shelf
// All need the passphrase (the Worker secret SCAN_KEY) in the x-scan-key header.
import { json, error } from '@sveltejs/kit';
import { env as workerEnv } from 'cloudflare:workers';
import { lookup, add, search, addFound, seen, shelfCounts, walkContext } from '#lib/server/scan.ts';
import type { RequestHandler } from './$types';

// The Worker's own variables (its secrets), straight from the runtime.
const env = workerEnv as unknown as { NOTION_TOKEN?: string; SCAN_KEY?: string };

export const prerender = false;

function secrets(request: Request) {
	if (!env.NOTION_TOKEN || !env.SCAN_KEY) error(503, 'The scan page isn’t set up: NOTION_TOKEN and SCAN_KEY are missing.');
	const given = request.headers.get('x-scan-key') ?? '';
	// Compare without stopping at the first different character.
	const a = new TextEncoder().encode(given), b = new TextEncoder().encode(env.SCAN_KEY);
	let diff = a.length ^ b.length;
	for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
	if (diff) error(401, 'Wrong passphrase.');
	return env.NOTION_TOKEN;
}

export const GET: RequestHandler = async ({ url, request }) => {
	const token = secrets(request);
	if (url.searchParams.has('counts')) return json(await shelfCounts(token));
	if (url.searchParams.has('walk')) return json(await walkContext(token));
	const q = url.searchParams.get('q');
	return json(q != null ? await search(token, q) : await lookup(token, url.searchParams.get('isbn') ?? ''));
};

export const POST: RequestHandler = async ({ request }) => {
	const token = secrets(request);
	const body = (await request.json()) as any;
	if (body.seen) return json(await seen(token, { ...body, id: body.seen }));
	return json(body.book ? await addFound(token, body) : await add(token, body));
};
