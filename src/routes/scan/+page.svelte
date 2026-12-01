<script lang="ts">
	// /scan: add a book to the library from a phone. Point the camera at the
	// barcode (or type the ISBN), see the book it found as the card the
	// library pulls off the shelf, pick where it lives, stamp it in. The
	// lookup and the add happen in the Worker (src/routes/api/scan), which
	// holds the Notion token; this page only ever holds the passphrase.
	import { onDestroy } from 'svelte';
	import BookCard from '#lib/BookCard.svelte';
	import type { Book } from '#lib/library.ts';

	type Book_ = { title: string | null; subtitle: string | null; authors: string[]; publisher: string | null; year: string | null; pages: number | null; heightCm?: number | null; widthCm?: number | null };
	/** A book already in Notion. */
	type Have = { id: string; title: string; url: string; shelf: string | null; seen: string | null };
	type Result = Book_ & { source: string; twin: Have | null };
	type ShelfOption = { id: string; name: string; room: string; where: string };
	type Found = {
		isbn?: string;
		/** picked from a title search: no ISBN */
		picked?: boolean;
		error?: string;
		where?: string[];
		formats?: string[];
		shelves?: ShelfOption[];
		have?: Have;
		book?: Book_;
		twin?: Have | null;
	};

	const KEY = 'library-scan-key', WHERE = 'library-scan-where', SHELF = 'library-scan-shelf';
	let key = $state(typeof localStorage === 'undefined' ? '' : (localStorage.getItem(KEY) ?? ''));
	let keyInput = $state('');
	let isbn = $state('');
	let status = $state('');
	let busy = $state(false);
	let adding = $state(false);
	let found = $state<Found | null>(null);
	let added = $state<{ title: string; url: string; authors: string[]; publisher: string | null } | null>(null);
	let where = $state(typeof localStorage === 'undefined' ? '' : (localStorage.getItem(WHERE) ?? ''));
	let format = $state('Book');
	let shelf = $state(typeof localStorage === 'undefined' ? '' : (localStorage.getItem(SHELF) ?? ''));
	// No ISBN: a title search, and the editions it found.
	let words = $state('');
	type Results = { where: string[]; formats: string[]; shelves: ShelfOption[]; results: Result[] };
	let results = $state<Results | null>(null);

	// ---- the camera ----
	let video = $state<HTMLVideoElement>();
	let stream: MediaStream | null = null;
	let scanning = $state(false);
	let timer: ReturnType<typeof setTimeout> | undefined;

	async function startCamera() {
		status = '';
		try {
			// iPhone Safari can't read barcodes by itself; this reads them in
			// WebAssembly, from a file on this site rather than a CDN.
			const [{ BarcodeDetector, setZXingModuleOverrides }, { default: wasmUrl }] = await Promise.all([
				import('barcode-detector/ponyfill'),
				import('zxing-wasm/reader/zxing_reader.wasm?url')
			]);
			setZXingModuleOverrides({ locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasmUrl : prefix + path) });
			const detector = new BarcodeDetector({ formats: ['ean_13'] });
			stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
			scanning = true;
			await Promise.resolve();
			if (!video) return;
			video.srcObject = stream;
			await video.play();
			const look = async () => {
				if (!scanning || !video) return;
				try {
					const codes = await detector.detect(video);
					const code = codes.map((c) => c.rawValue).find((v) => /^97[89]\d{10}$/.test(v));
					if (code) {
						stopCamera();
						isbn = code;
						navigator.vibrate?.(40);
						return lookup();
					}
				} catch {}
				timer = setTimeout(look, 250);
			};
			look();
		} catch (e) {
			stopCamera();
			status = 'The camera didn’t start. Allow camera access for this site, or type the ISBN.';
		}
	}
	function stopCamera() {
		scanning = false;
		clearTimeout(timer);
		stream?.getTracks().forEach((t) => t.stop());
		stream = null;
	}
	onDestroy(stopCamera);

	// ---- the lookup and the add ----
	async function call(method: 'GET' | 'POST', body?: object, query = `isbn=${encodeURIComponent(isbn)}`) {
		const res = await fetch(method === 'GET' ? `/api/scan?${query}` : '/api/scan', {
			method,
			headers: { 'x-scan-key': key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
			body: body ? JSON.stringify(body) : undefined
		});
		if (res.status === 401) {
			localStorage.removeItem(KEY);
			key = '';
			throw new Error('That passphrase didn’t work. Enter it again.');
		}
		if (!res.ok) throw new Error((await res.text()) || `Something went wrong (${res.status}).`);
		return res.json();
	}

	async function lookup() {
		if (!isbn.trim()) return;
		busy = true;
		found = added = results = null;
		status = 'Looking it up…';
		try {
			found = (await call('GET')) as Found;
			status = found?.error ?? '';
			keepChoices();
		} catch (e) {
			status = (e as Error).message;
		}
		busy = false;
	}

	// The last Where and Shelf carry over from book to book, as long as
	// they're still options in Notion.
	function keepChoices() {
		if (found?.where?.length && !found.where.includes(where)) where = '';
		if (found?.shelves && !found.shelves.some((s) => s.id === shelf)) shelf = '';
	}

	// Picking a shelf fills in where it lives, from the shelf's room. Where
	// can still be changed after.
	function shelfPicked() {
		const w = found?.shelves?.find((s) => s.id === shelf)?.where;
		if (w && found?.where?.includes(w)) where = w;
	}

	async function searchTitles() {
		if (!words.trim()) return;
		busy = true;
		found = added = results = null;
		status = 'Searching the Library of Congress and Open Library…';
		try {
			const r = (await call('GET', undefined, `q=${encodeURIComponent(words)}`)) as Results & { error?: string };
			status = r.error ?? (r.results?.length ? '' : 'Nothing found. Try fewer words, or the author’s last name.');
			if (!r.error) results = r;
		} catch (e) {
			status = (e as Error).message;
		}
		busy = false;
	}

	function pick(r: Result) {
		found = { picked: true, where: results?.where, formats: results?.formats, shelves: results?.shelves, book: r, twin: r.twin };
		keepChoices();
		results = null;
	}

	async function addIt() {
		if (!found?.isbn && !found?.picked) return;
		busy = adding = true;
		status = '';
		try {
			const body = found.picked ? { book: found.book, where, shelf, format } : { isbn: found.isbn, where, shelf, format };
			const r = (await call('POST', body)) as { error?: string; added: { title: string; url: string; authors: string[]; publisher: string | null } };
			if (r.error) status = r.error;
			else {
				added = r.added;
				localStorage.setItem(WHERE, where);
				localStorage.setItem(SHELF, shelf);
				found = null;
				status = `Added “${r.added.title}”.`;
				isbn = words = '';
			}
		} catch (e) {
			status = (e as Error).message;
		}
		busy = adding = false;
	}

	// Inventory: a book already here is on the picked shelf today. For a
	// twin (the same title under no ISBN or another), the scanned ISBN goes
	// on that page too, if its ISBN-13 is empty.
	async function markSeen(book: Have, withIsbn = false) {
		busy = adding = true;
		status = '';
		try {
			const today = new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, on this phone's clock
			const r = (await call('POST', { seen: book.id, shelf, where, today, isbn: withIsbn ? found?.isbn : undefined })) as {
				seen: { title: string; isbnSet: boolean };
			};
			localStorage.setItem(WHERE, where);
			localStorage.setItem(SHELF, shelf);
			const on = found?.shelves?.find((s) => s.id === shelf)?.name;
			status = `Seen: “${r.seen.title}”${on ? `, on ${on}` : ''}${r.seen.isbnSet ? ', with its ISBN' : ''}. Next one.`;
			found = null;
			isbn = '';
		} catch (e) {
			status = (e as Error).message;
		}
		busy = adding = false;
	}

	const shelfName = (id: string | null) => found?.shelves?.find((s) => s.id === id)?.name;
	const when = (d: string) => new Date(d + 'T12:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

	function saveKey(e: SubmitEvent) {
		e.preventDefault();
		key = keyInput.trim();
		localStorage.setItem(KEY, key);
		keyInput = '';
	}

	// Shelves grouped by the room they're in, for the picker.
	const rooms = (list: ShelfOption[]) => {
		const by = new Map<string, ShelfOption[]>();
		for (const s of list) by.set(s.room, [...(by.get(s.room) ?? []), s]);
		return [...by];
	};

	// The found book as the library's card, in a pale tint picked from its
	// ISBN or title. A book nobody's catalog knows goes in as "ISBN …".
	const TINTS = ['pink-1', 'goldenrod-1', 'cornflower-1', 'green-2', 'orange-1', 'violet-1'];
	const asBook = (f: Found): Book => {
		const id = f.isbn ?? f.book!.title ?? 'book';
		const hash = [...id].reduce((h, c) => h + c.charCodeAt(0), 0);
		return {
			id, slug: id, title: f.book!.title ?? `ISBN ${f.isbn}`, format: 'book', subtitle: f.book!.subtitle,
			authors: f.book!.authors, publishers: f.book!.publisher ? [f.book!.publisher] : [], tags: [],
			year: f.book!.year, isbn10: null, isbn13: f.isbn ?? null, where: null, notes: null, pages: f.book!.pages,
			height: 9, thickness: 1, measured: false, sized: 'guessed',
			tint: TINTS[hash % TINTS.length], face: 'work-sans', shelf: null, position: null
		};
	};
</script>

<svelte:head>
	<title>Add a book · Library</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<main class="mx-auto max-w-tablet px-6 pt-[clamp(1.5rem,5vw,4rem)] pb-24">
	<p class="m-0 text-sm"><a href="/">Library</a></p>
	<h1 class="mt-2 mb-6 text-[clamp(2.5rem,1rem+8vw,5rem)] leading-[0.95] tracking-[-0.02em]">Add a book</h1>

	{#if !key}
		<form class="flex flex-wrap items-end gap-x-4 gap-y-2" onsubmit={saveKey}>
			<label class="flex flex-[1_1_14rem] flex-col gap-1 text-sm">
				Passphrase
				<input type="password" bind:value={keyInput} autocomplete="current-password" required
					class="w-full border-2 border-text bg-bg px-2 py-2 text-base" />
			</label>
			<button class="border-2 border-text bg-bg px-4 py-2 text-base font-semibold hover:bg-text hover:text-bg">Unlock</button>
		</form>
		<p class="mt-3 text-sm">Only for adding books to Kristian’s library. This phone remembers it.</p>
	{:else}
		<!-- The ISBN on its own line, then the two ways to find the book side by
		     side, half and half. -->
		<form class="flex flex-col gap-3" onsubmit={(e) => (e.preventDefault(), lookup())}>
			<label class="flex flex-col gap-1 text-sm">
				ISBN
				<input bind:value={isbn} autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" placeholder="978…"
					class="w-full border-2 border-text bg-bg px-2 py-2 text-base tabular-nums" />
			</label>
			<p class="m-0 text-sm">Type it as printed. Books from before about 1974 have a 9-character SBN instead (like 460 01336 X): that works too.</p>
			<div class="grid grid-cols-2 gap-3">
				<button class="w-full border-2 border-text bg-bg px-2 py-2 text-base font-semibold hover:bg-text hover:text-bg" disabled={busy}>Look it up</button>
				{#if scanning}
					<button type="button" class="w-full border-2 border-text bg-text px-2 py-2 text-base font-semibold text-bg" onclick={stopCamera}>Stop the camera</button>
				{:else}
					<button type="button" class="w-full border-2 border-text bg-bg px-2 py-2 text-base font-semibold hover:bg-text hover:text-bg" onclick={startCamera} disabled={busy}>Scan the barcode</button>
				{/if}
			</div>
		</form>

		<!-- For a book printed before ISBNs (about 1970): search by title. -->
		<details class="mt-4" open={!!words}>
			<summary class="cursor-pointer py-2 text-sm">No ISBN? Search by title</summary>
			<form class="mt-2 flex flex-col gap-3" onsubmit={(e) => (e.preventDefault(), searchTitles())}>
				<label class="flex flex-col gap-1 text-sm">
					Title, and the author if you know it
					<input bind:value={words} autocomplete="off" placeholder="norse stories mabie"
						class="w-full border-2 border-text bg-bg px-2 py-2 text-base" />
				</label>
				<button class="w-full border-2 border-text bg-bg px-2 py-2 text-base font-semibold hover:bg-text hover:text-bg" disabled={busy}>Search</button>
			</form>
		</details>

		{#if scanning}
			<!-- svelte-ignore a11y_media_has_caption -->
			<video bind:this={video} playsinline muted class="mt-4 block aspect-[4/3] w-full border-2 border-text bg-text object-cover"></video>
			<p class="mt-2 text-sm">Hold the barcode on the back of the book in the middle of the frame.</p>
		{/if}

		<p class="mt-4 min-h-6 text-sm" aria-live="polite">{status}</p>

		{#if found?.have}
			<div class="mt-2">
				<p class="m-0">Already in the library: <a href={found.have.url}>{found.have.title}</a>.</p>
				<p class="mt-1 mb-0 text-sm">
					{shelfName(found.have.shelf) ? `Notion has it on ${shelfName(found.have.shelf)}.` : 'Notion has no shelf for it.'}
					{found.have.seen ? `Last seen ${when(found.have.seen)}.` : 'Not seen in an inventory yet.'}
				</p>
				{@render controls(found.have)}
			</div>
		{:else if (found?.isbn || found?.picked) && found.book}
			<div class="mt-8">
				<BookCard book={asBook(found)}>
					{#snippet top()}
						{#if !found?.book?.title}
							<p class="mt-0 mb-4 text-sm">Neither Open Library nor the Library of Congress knows this one. It goes in under its ISBN; fill in the rest in Notion when you can.</p>
						{/if}
					{/snippet}
					{#snippet bottom()}
						{@render controls(null)}
					{/snippet}
				</BookCard>
			</div>
		{/if}

		{#if results?.results.length}
			<p class="mt-2 mb-2 text-sm">Pick the edition you have:</p>
			<ul class="m-0 flex list-none flex-col p-0">
				{#each results.results as r, i (i)}
					<li class="border-t-2 border-text">
						<button type="button" class="block w-full px-1 py-3 text-left hover:bg-text hover:text-bg" onclick={() => pick(r)}>
							<span class="block font-semibold">{r.title}{r.subtitle ? `: ${r.subtitle}` : ''}</span>
							<span class="block text-sm">
								{[r.authors.join(', '), r.publisher, r.year, r.pages && `${r.pages} pages`, r.heightCm && `${r.heightCm} cm`].filter(Boolean).join(' · ')}
							</span>
							<span class="block text-sm">From the {r.source}{r.twin ? ` · maybe already here as “${r.twin.title}”` : ''}</span>
						</button>
					</li>
				{/each}
			</ul>
		{/if}

		{#if added}
			<p class="mt-6">
				<a href={added.url}>{added.title}</a> is in Notion: {added.authors.join(', ') || 'no author listed'}, {added.publisher ?? 'no publisher listed'}.
				It shows on the site after the next sync.
			</p>
		{/if}
	{/if}
</main>

<!-- Shelf, Where and Format, then the stamp: "Seen here" for a book
     already in Notion (`have`), "Add it" for a new one. -->
{#snippet controls(have: Have | null)}
	<div class="mt-6 flex flex-col gap-4 border-t-2 border-[var(--wjerk-black)] pt-4">
		{#if found?.twin && !have}
			<p class="m-0 text-sm">
				This might already be here as <a href={found.twin.url}>{found.twin.title}</a>{found.picked ? '' : ', under another ISBN or none'}.
			</p>
		{/if}
		<div class="flex flex-wrap gap-x-4 gap-y-3">
			<label class="flex flex-[1_1_9rem] flex-col gap-1 text-sm">
				Shelf
				<select bind:value={shelf} onchange={shelfPicked} class="w-full border-2 border-[var(--wjerk-black)] bg-[var(--wjerk-white)] px-2 py-2 text-base text-[var(--wjerk-black)]">
					<option value="">Not set</option>
					{#each rooms(found?.shelves ?? []) as [room, list] (room)}
						<optgroup label={room || 'No room set'}>
							{#each list as s (s.id)}<option value={s.id}>{s.name}</option>{/each}
						</optgroup>
					{/each}
				</select>
			</label>
			<label class="flex flex-[1_1_12rem] flex-col gap-1 text-sm">
				Where it lives
				<select bind:value={where} class="w-full border-2 border-[var(--wjerk-black)] bg-[var(--wjerk-white)] px-2 py-2 text-base text-[var(--wjerk-black)]">
					<option value="">Not set</option>
					{#each found?.where ?? [] as w (w)}<option value={w}>{w}</option>{/each}
				</select>
			</label>
			{#if !have}
			<label class="flex flex-[0_1_9rem] flex-col gap-1 text-sm">
				It’s a
				<select bind:value={format} class="w-full border-2 border-[var(--wjerk-black)] bg-[var(--wjerk-white)] px-2 py-2 text-base text-[var(--wjerk-black)]">
					{#each found?.formats?.length ? found.formats : ['Book'] as f (f)}<option value={f}>{f}</option>{/each}
				</select>
			</label>
			{/if}
		</div>
		{#if have}
			<button type="button" class="stamp-all self-start" onclick={() => markSeen(have)} aria-busy={adding} disabled={busy}>
				{adding ? 'Marking it…' : 'Seen here'}
			</button>
		{:else}
			<div class="flex flex-wrap gap-3">
				<button type="button" class="stamp-all" onclick={addIt} aria-busy={adding} disabled={busy}>
					{adding && !found?.twin ? 'Adding it…' : 'Add it to the library'}
				</button>
				{#if found?.twin && found.isbn && !found.picked}
					<button type="button" class="border-2 border-[var(--wjerk-black)] bg-[var(--wjerk-white)] px-4 py-2 text-base font-semibold text-[var(--wjerk-black)] hover:bg-[var(--wjerk-black)] hover:text-[var(--wjerk-white)]"
						onclick={() => markSeen(found!.twin!, true)} disabled={busy}>
						It’s that one: seen here, with this ISBN
					</button>
				{/if}
			</div>
		{/if}
		<p class="m-0 text-sm" role="status">
			{#if adding && !have}Finding its size and putting it in Notion. This takes a few seconds.{:else if status && found}{status}{/if}
		</p>
	</div>
{/snippet}

<style>
	/* While it's being added the stamp stays pressed: the colors swap, the
	   way every Wjerk control shows it's been pressed. */
	:global(.stamp-all[aria-busy='true']) {
		background: var(--wjerk-white);
		color: var(--wjerk-navy);
		cursor: progress;
	}
</style>
