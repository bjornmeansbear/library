// Fill in Where from each book's shelf: a shelf is in a room, and a room
// means a Where (the map is WHERE_OF_ROOM in scripts/lib/ids.mjs).
//
//   npm run where                 print what would change
//   npm run where -- --apply      change it, then `npm run sync`
//
// Only an empty Where is filled. A Where that disagrees with its shelf is
// listed, never changed: the book may have moved, or the shelf may be wrong.
import { api, DS, queryAll, titleOf } from './lib/notion.mjs';
import { roomOf, whereOf } from './lib/ids.mjs';

const apply = process.argv.includes('--apply');
const roomNames = new Map((await queryAll(DS.rooms)).map((p) => [p.id, titleOf(p)]));
const shelves = new Map((await queryAll(DS.shelves)).map((p) => {
	const room = roomOf(p, roomNames);
	return [p.id, { name: titleOf(p), room, where: whereOf(room) }];
}));

let filled = 0;
const differ = [], unknown = new Set();
for (const b of await queryAll(DS.books)) {
	const shelf = (b.properties['🗄️ Shelf']?.relation ?? []).map((r) => shelves.get(r.id)).filter(Boolean)[0];
	if (!shelf) continue;
	if (!shelf.where) { unknown.add(`${shelf.name} (${shelf.room || 'no room'})`); continue; }
	const now = b.properties.Where?.select?.name ?? '';
	if (now === shelf.where) continue;
	if (now) { differ.push(`  ${titleOf(b)}: Where says ${now}, its shelf ${shelf.name} is in ${shelf.where}`); continue; }
	console.log(`  ${apply ? '✓' : '·'} ${titleOf(b)} → ${shelf.where} (${shelf.name})`);
	if (apply) await api('PATCH', `pages/${b.id}`, { properties: { Where: { select: { name: shelf.where } } } });
	filled++;
}
if (differ.length) console.log(`\nThese disagree with their shelf; fix whichever is wrong in Notion:\n${differ.join('\n')}`);
if (unknown.size) console.log(`\nThese shelves' rooms have no Where in WHERE_OF_ROOM (scripts/lib/ids.mjs): ${[...unknown].join(', ')}`);
console.log(`\n${filled} ${filled === 1 ? 'book' : 'books'} ${apply ? 'filled in. Now `npm run sync`.' : 'to fill in.' + (filled ? ' Run `npm run where -- --apply` to do it.' : '')}`);
