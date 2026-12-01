// One-off, 2026-11-30: make Edition, Volume and Version each mean one thing.
//   - series names ("Design Briefs", "Architecture Briefs", "White Papers")
//     move out of Edition into a new Series column
//   - the Design Briefs cover taglines leave Volume (into Subtitle where the
//     book had none, otherwise dropped: they repeat the title or the series)
//   - Works That Work: the issue's theme becomes its title, the way the
//     Dirty Furniture issues are named ("Works That Work 4: Extreme
//     Environments"), and the magazine's tagline its subtitle
//   - editions written one way: "Third", not "Third Edition" or "3"
//   - Version's two values move to Edition and Subtitle; the column goes
//
//   node --env-file=.env scripts/once/series-edition-volume.mjs [--apply]
import { api, DS, queryAll, rich, text, titleOf } from '../lib/notion.mjs';

const apply = process.argv.includes('--apply');
const SERIES = ['Design Briefs', 'Architecture Briefs', 'White Papers'];
const EDITION = { 'Third Edition': 'Third', 'Fourth Edition': 'Fourth', '1st': 'First', '2nd, revised and expanded (Design Briefs)': 'Second, revised and expanded' };
const THEME_FIX = { 'Extreme Enviornments': 'Extreme Environments', "Exploring Human Creativity in All It's Expressions": 'Exploring Human Creativity in All Its Expressions' };

const plan = [];
for (const b of await queryAll(DS.books)) {
	const P = b.properties;
	const title = titleOf(b), sub = text(P.Subtitle), vol = text(P.Volume), ed = text(P.Edition), ver = text(P.Version);
	const set = {};
	const say = [];
	const series = SERIES.find((s) => ed.includes(s));
	if (series) {
		set.Series = { select: { name: series } };
		say.push(`Series ← ${series}`);
		const rest = EDITION[ed] ?? '';
		set.Edition = rest ? rich(rest) : { rich_text: [] };
		say.push(rest ? `Edition ← ${rest}` : 'Edition cleared');
		if (sub === series) { set.Subtitle = { rich_text: [] }; say.push('Subtitle cleared'); }
		if (vol) {
			if (!sub && !title.includes(':') && !/edition/i.test(vol)) { set.Subtitle = rich(vol); say.push(`Subtitle ← ${vol}`); }
			else say.push(`Volume "${vol}" dropped`);
			set.Volume = { rich_text: [] };
		}
	} else if (EDITION[ed]) {
		set.Edition = rich(EDITION[ed]);
		say.push(`Edition ${ed} → ${EDITION[ed]}`);
	}
	if (title.startsWith('Works That Work:') && vol && P.Issue?.number) {
		const theme = THEME_FIX[vol] ?? vol;
		const name = `Works That Work ${P.Issue.number}: ${theme}`;
		set.Name = { title: [{ text: { content: name } }] };
		set.Subtitle = rich('A Magazine of Unexpected Creativity');
		set.Volume = { rich_text: [] };
		say.push(`title → ${name}`);
	}
	if (vol === 'Two') { set.Volume = rich('2'); say.push('Volume Two → 2'); }
	if (ver === '2.5' && !ed) { set.Edition = rich('Version 2.5'); say.push('Edition ← Version 2.5'); }
	if (ver === 'Winter 2012' && !sub) { set.Subtitle = rich('Winter 2012'); say.push('Subtitle ← Winter 2012'); }
	if (say.length) plan.push({ id: b.id, line: `${title.slice(0, 60)}: ${say.join('; ')}`, set });
}

for (const p of plan) console.log(`  ${apply ? '✓' : '·'} ${p.line}`);
if (apply) {
	await api('PATCH', `data_sources/${DS.books}`, { properties: { Series: { select: { options: SERIES.map((name) => ({ name })) } } } });
	for (const p of plan) await api('PATCH', `pages/${p.id}`, { properties: p.set });
	const left = (await queryAll(DS.books)).filter((b) => text(b.properties.Version)).length;
	if (left) console.log(`Version still has ${left} values; not deleted`);
	else { await api('PATCH', `data_sources/${DS.books}`, { properties: { Version: null } }); console.log('Version column deleted'); }
}
console.log(`${plan.length} books ${apply ? 'changed' : 'to change'}`);
