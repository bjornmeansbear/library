// The Notion API for the library scripts: reads NOTION_TOKEN from .env (or
// the environment), then hands it to the shared client in notion-client.mjs,
// pacing writes to stay under Notion's ~3 requests a second.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const envFile = path.join(root, '.env');
if (!process.env.NOTION_TOKEN && fs.existsSync(envFile)) {
	const m = fs.readFileSync(envFile, 'utf8').match(/^\s*NOTION_TOKEN\s*=\s*"?([^"\n]+)"?/m);
	if (m) process.env.NOTION_TOKEN = m[1].trim();
}

export { DS } from './ids.mjs';
import { DS } from './ids.mjs';
import { notionClient } from './notion-client.mjs';
export { text, titleOf, rich } from './notion-client.mjs';
import { titleOf } from './notion-client.mjs';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const { api, queryAll } = notionClient(process.env.NOTION_TOKEN, { pace: 340 });

export { nameKey, shortPublisher } from './names.mjs';
import { nameKey, shortPublisher } from './names.mjs';

// Find a person or publisher page by name, or (when create is true) make one.
// Returns { id, name, created }.
export async function findOrCreate(kind, name, index, { create }) {
	const publisher = kind === 'publishers';
	const clean = publisher ? shortPublisher(name) : name.trim();
	const hit = index.get(nameKey(clean, publisher));
	if (hit) return { id: hit.id, name: hit.name, created: false };
	if (!create) return { id: null, name: clean, created: true };
	const page = await api('POST', 'pages', {
		parent: { type: 'data_source_id', data_source_id: DS[kind] },
		properties: { Name: { title: [{ text: { content: clean } }] } }
	});
	const entry = { id: page.id, name: clean };
	index.set(nameKey(clean, publisher), entry);
	return { ...entry, created: true };
}

export async function nameIndex(kind) {
	const publisher = kind === 'publishers';
	const index = new Map();
	for (const p of await queryAll(DS[kind])) {
		const name = titleOf(p);
		const k = nameKey(name, publisher);
		if (k && !index.has(k)) index.set(k, { id: p.id, name });
	}
	return index;
}
