// @ts-nocheck: shared by the Node scripts and the /scan Worker
// The Notion API, for both the scripts (scripts/lib/notion.mjs, which reads
// the token from .env) and the /scan Worker (which has it as a secret). No
// Node APIs here, so it runs in the Worker too. Retries on rate limits and
// Notion's own hiccups; `pace` waits after each write, to stay under
// Notion's ~3 requests a second in long runs.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function notionClient(token, { pace = 0 } = {}) {
	async function api(method, url, body) {
		if (!token) throw new Error('NOTION_TOKEN is not set (put it in .env)');
		for (let attempt = 0; ; attempt++) {
			const res = await fetch(`https://api.notion.com/v1/${url}`, {
				method,
				headers: {
					Authorization: `Bearer ${token}`,
					'Notion-Version': '2025-09-03',
					'Content-Type': 'application/json'
				},
				body: body && JSON.stringify(body)
			});
			if ((res.status === 429 || res.status >= 500) && attempt < 6) {
				await sleep(Number(res.headers.get('retry-after') ?? 1.5) * 1000);
				continue;
			}
			if (!res.ok) throw new Error(`Notion ${res.status} on ${method} ${url}: ${(await res.text()).slice(0, 300)}`);
			if (pace && (method === 'PATCH' || (method === 'POST' && url === 'pages'))) await sleep(pace);
			return res.json();
		}
	}
	async function queryAll(dataSource) {
		const out = [];
		let cursor;
		do {
			const r = await api('POST', `data_sources/${dataSource}/query`, { page_size: 100, start_cursor: cursor });
			out.push(...r.results);
			cursor = r.has_more ? r.next_cursor : undefined;
		} while (cursor);
		return out;
	}
	return { api, queryAll };
}

// Reading and writing property values.
export const text = (p) => (p?.title ?? p?.rich_text ?? []).map((t) => t.plain_text).join('').trim();
export const titleOf = (page) => text(Object.values(page.properties).find((p) => p.type === 'title'));
export const rich = (s) => ({ rich_text: [{ text: { content: s } }] });
