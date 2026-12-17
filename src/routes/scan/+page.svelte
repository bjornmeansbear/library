<script lang="ts">
	// /scan: add a book to the library from a phone. Point the camera at the
	// barcode (or type the ISBN), see the book it found as the card the
	// library pulls off the shelf, pick where it lives, stamp it in. The
	// lookup and the add happen in the Worker (src/routes/api/scan), which
	// holds the Notion token; this page only ever holds the passphrase.
	import { onDestroy, onMount } from 'svelte';
	import BookCard from '#lib/BookCard.svelte';
	import { shelves as siteShelves } from '#lib/library.ts';
	import type { Book } from '#lib/library.ts';

	type Book_ = { title: string | null; subtitle: string | null; authors: string[]; publisher: string | null; year: string | null; pages: number | null; heightCm?: number | null; widthCm?: number | null };
	/** A book already in Notion. */
	type Have = { id: string; title: string; url: string; shelf: string | null; seen: string | null };
	type Result = Book_ & { source: string; twin: Have | null };
	type ShelfOption = { id: string; name: string; room: string; where: string; walked?: string | null };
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

	// ---- walking a shelf ----
	// Stand at a shelf, pick it, and scan its books one after another. The page
	// holds the whole library (every ISBN Notion has), so each scan is answered
	// at once: a book Notion has on this shelf is stamped "seen" without a tap;
	// one Notion has on another shelf asks "move it here?"; one Notion doesn't
	// have stops you to add it. The strip is the shelf as it's scanned.
	type Entry = { id?: string; title: string; kind: 'match' | 'moved' | 'new'; from?: string; failed?: boolean };
	type Walk = { where: string[]; formats: string[]; shelves: ShelfOption[]; have: Record<string, Have> };
	let mode = $state<'add' | 'walk'>('add');
	let walk = $state.raw<Walk | null>(null);
	let log = $state<Entry[]>([]);
	let pending = $state<{ have: Have; isbn: string } | null>(null);
	// While a book waits for a decision, the camera keeps running but reads nothing.
	let hold = false;
	// Barcodes already dealt with this walk: the same book in view for a
	// second isn't scanned twice.
	const handled = new Set<string>();
	const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, on this phone's clock

	async function setMode(m: 'add' | 'walk') {
		mode = m;
		status = '';
		found = added = results = pending = null;
		hold = false;
		if (m === 'walk' && !walk) {
			busy = true;
			status = 'Loading the library…';
			try {
				walk = (await call('GET', undefined, 'walk=1')) as Walk;
				status = '';
				if (!walk.shelves.some((s) => s.id === shelf)) shelf = '';
				shelfPicked();
			} catch (e) {
				status = (e as Error).message;
			}
			busy = false;
		}
	}

	// Choosing another shelf starts a fresh walk. Nothing is lost: every book
	// already scanned was written to Notion as it went.
	function walkShelfPicked() {
		shelfPicked();
		localStorage.setItem(SHELF, shelf);
		log = [];
		handled.clear();
		pending = found = null;
		hold = false;
		status = '';
	}

	async function walkScan(code: string) {
		if (!walk || handled.has(code)) return;
		handled.add(code);
		navigator.vibrate?.(40);
		const have = walk.have[code];
		if (!have) {
			// Not in Notion: look it up (this is the slow one) and stop for it.
			hold = true;
			isbn = code;
			await lookup();
			if (!found?.book && !found?.have) hold = false;
		} else if (have.shelf && have.shelf !== shelf) {
			pending = { have, isbn: code };
			hold = true;
		} else {
			record(have, 'match');
		}
	}

	// Write "seen on this shelf today" to Notion in the background, so the
	// camera never waits on it. A failure marks the spine; Retry in the list.
	function record(have: Have, kind: Entry['kind'], from?: string) {
		log.push({ id: have.id, title: have.title, kind, from });
		stamp(log[log.length - 1]);
	}
	async function stamp(e: Entry) {
		if (!e.id) return;
		try {
			await call('POST', { seen: e.id, shelf, where, today: today() });
			e.failed = false;
		} catch (err) {
			e.failed = true;
			status = (err as Error).message;
		}
	}
	function moveHere() {
		if (!pending) return;
		record(pending.have, 'moved', walk?.shelves.find((s) => s.id === pending!.have.shelf)?.name);
		pending = null;
		hold = false;
	}
	function leaveIt() {
		pending = null;
		hold = false;
	}
	// Not adding the book in front of you: back to the camera.
	function skipIt() {
		found = null;
		status = '';
		hold = false;
	}

	// ---- finishing a shelf ----
	// Worked out from Notion (Last seen = today, on this shelf), so it's the
	// same after a reload. What it lists is what Notion expects here and you
	// didn't scan; each is either here after all, or not on this shelf.
	type Missing = Have & { hasIsbn: boolean; resolved?: 'here' | 'off' };
	type Finish = { name: string; total: number; confirmed: number; missing: Missing[]; walked?: string };
	let finish = $state<Finish | null>(null);

	async function finishShelf() {
		if (!shelf) return;
		busy = true;
		status = 'Checking the shelf against Notion…';
		try {
			const r = (await call('GET', undefined, `shelf=${encodeURIComponent(shelf)}&today=${today()}`)) as Finish & { error?: string };
			if (r.error) status = r.error;
			else {
				finish = r;
				status = '';
				hold = true;
			}
		} catch (e) {
			status = (e as Error).message;
		}
		busy = false;
	}
	function closeFinish() {
		finish = null;
		hold = false;
	}
	async function hereAfterAll(m: Missing) {
		try {
			await call('POST', { seen: m.id, shelf, where, today: today() });
			m.resolved = 'here';
			finish!.confirmed++;
		} catch (e) {
			status = (e as Error).message;
		}
	}
	async function notHere(m: Missing) {
		try {
			await call('POST', { unshelve: m.id });
			m.resolved = 'off';
			finish!.total--;
		} catch (e) {
			status = (e as Error).message;
		}
	}
	async function markWalked() {
		busy = true;
		try {
			const r = (await call('POST', { walked: shelf, today: today() })) as { walked: string };
			finish!.walked = r.walked;
			if (walk) walk = { ...walk, shelves: walk.shelves.map((s) => (s.id === shelf ? { ...s, walked: r.walked } : s)) };
		} catch (e) {
			status = (e as Error).message;
		}
		busy = false;
	}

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
				// Walking a shelf reads nothing until a shelf is picked, or while a
				// book waits for a decision; adding one book stops after the first.
				if (!hold && (mode === 'add' || (shelf && walk))) {
					try {
						const codes = await detector.detect(video);
						const code = codes.map((c) => c.rawValue).find((v) => /^97[89]\d{10}$/.test(v));
						if (code) {
							if (mode === 'walk') await walkScan(code);
							else {
								stopCamera();
								isbn = code;
								navigator.vibrate?.(40);
								return lookup();
							}
						}
					} catch {}
				}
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
	// Start the camera by itself only when this phone has already said yes;
	// asking for the camera the moment a page opens is rude.
	onMount(async () => {
		if (!key) return;
		try {
			const p = await navigator.permissions?.query({ name: 'camera' as PermissionName });
			if (p?.state === 'granted') startCamera();
		} catch {}
	});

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
		const w = shelfList.find((s) => s.id === shelf)?.where;
		if (w && whereOptions.includes(w)) where = w;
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
			// Walking a shelf, a book added from it has been seen there today.
			const seenToday = mode === 'walk' ? { today: today() } : {};
			const body = found.picked ? { book: found.book, where, shelf, format, ...seenToday } : { isbn: found.isbn, where, shelf, format, ...seenToday };
			const r = (await call('POST', body)) as { error?: string; added: { title: string; url: string; authors: string[]; publisher: string | null } };
			if (r.error) status = r.error;
			else {
				added = r.added;
				localStorage.setItem(WHERE, where);
				localStorage.setItem(SHELF, shelf);
				if (mode === 'walk') {
					log.push({ title: r.added.title, kind: 'new' });
					hold = false;
				}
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
			const r = (await call('POST', { seen: book.id, shelf, where, today: today(), isbn: withIsbn ? found?.isbn : undefined })) as {
				seen: { title: string; isbnSet: boolean };
			};
			localStorage.setItem(WHERE, where);
			localStorage.setItem(SHELF, shelf);
			const on = shelfList.find((s) => s.id === shelf)?.name;
			status = `Seen: “${r.seen.title}”${on ? `, on ${on}` : ''}${r.seen.isbnSet ? ', with its ISBN' : ''}. Next one.`;
			if (mode === 'walk') {
				const from = book.shelf && book.shelf !== shelf ? shelfList.find((s) => s.id === book.shelf)?.name : undefined;
				log.push({ title: r.seen.title, kind: book.shelf && book.shelf !== shelf ? 'moved' : 'match', from });
				hold = false;
			}
			found = null;
			isbn = '';
		} catch (e) {
			status = (e as Error).message;
		}
		busy = adding = false;
	}

	// ---- inventory progress: books seen / books Notion has, per shelf ----
	type Counts = { shelves: (ShelfOption & { total: number; seen: number })[]; unshelved: { total: number; seen: number }; total: number; seen: number };
	let counts = $state<Counts | null>(null);
	let countsBusy = $state(false);
	let countsError = $state('');
	async function loadCounts() {
		countsBusy = true;
		countsError = '';
		try {
			counts = (await call('GET', undefined, 'counts=1')) as Counts;
		} catch (e) {
			countsError = (e as Error).message;
		}
		countsBusy = false;
	}

	// ---- the shelf strip under the camera ----
	// The shelf the book is going on, drawn from the site's own data: each book's
	// width is its real thickness, its color the spine's tint. Notion's shelf ids
	// have dashes, the site data's don't. A shelf with no books on the site yet
	// (or none picked) shows an empty board.
	const undash = (id: string) => id.replaceAll('-', '');
	const siteShelf = $derived(shelf ? siteShelves.find((s) => s.id === undash(shelf)) : undefined);
	// Notion's shelves and Where options, from whichever answer the page has.
	const shelfList = $derived(found?.shelves ?? results?.shelves ?? walk?.shelves ?? []);
	const whereOptions = $derived(found?.where ?? results?.where ?? walk?.where ?? []);
	const shelfInfo = $derived(
		shelfList.find((s) => s.id === shelf) ?? (siteShelf ? { name: siteShelf.name, room: siteShelf.room ?? '' } : null)
	);
	// The walk so far, as numbers.
	const tally = $derived({
		match: log.filter((e) => e.kind === 'match').length,
		moved: log.filter((e) => e.kind === 'moved').length,
		new: log.filter((e) => e.kind === 'new').length
	});
	const stripBooks = $derived(siteShelf?.books ?? []);
	const incoming = $derived(!!found && !found.have && !!(found.isbn || found.picked));

	const shelfName = (id: string | null) => shelfList.find((s) => s.id === id)?.name;
	const when = (d: string) => new Date(d + 'T12:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

	function saveKey(e: SubmitEvent) {
		e.preventDefault();
		key = keyInput.trim();
		localStorage.setItem(KEY, key);
		keyInput = '';
	}

	// Shelves grouped by the room they're in, for the picker.
	const rooms = <T extends ShelfOption>(list: T[]) => {
		const by = new Map<string, T[]>();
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
	<h1 class="mt-2 mb-4 text-[clamp(2rem,1rem+5vw,3.5rem)] leading-[0.95] tracking-[-0.02em]">{mode === 'walk' ? 'Walk a shelf' : 'Add a book'}</h1>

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
		<!-- The camera is the page. An ink bar says which shelf the book is going
		     on; the panel is the camera (tap to start); under it the shelf as a
		     strip of real spines, with the new book as a dashed one at the end.
		     Typing an ISBN and searching by title are the backups, below. -->
		<div class="mb-4 flex border-2 border-text" role="group" aria-label="What to do">
			<button type="button" class="mode" aria-pressed={mode === 'add'} onclick={() => setMode('add')}>Add a book</button>
			<button type="button" class="mode border-l-2 border-text" aria-pressed={mode === 'walk'} onclick={() => setMode('walk')}>Walk a shelf</button>
		</div>

		{#if mode === 'walk'}
			<label class="mb-4 flex flex-col gap-1 text-sm">
				Which shelf are you standing at?
				<select bind:value={shelf} onchange={walkShelfPicked} disabled={!walk}
					class="w-full border-2 border-text bg-bg px-2 py-2 text-base text-text">
					<option value="">{walk ? 'Pick a shelf' : 'Loading the shelves…'}</option>
					{#each rooms(walk?.shelves ?? []) as [room, list] (room)}
						<optgroup label={room || 'No room set'}>
							{#each list as s (s.id)}<option value={s.id}>{s.name}{s.walked ? ` · walked ${when(s.walked)}` : ''}</option>{/each}
						</optgroup>
					{/each}
				</select>
			</label>
		{/if}

		<section aria-label="Scan a barcode" class="border-2 border-text">
			<p class="m-0 flex items-baseline justify-between gap-3 bg-text px-3 py-2 text-sm text-bg">
				{#if mode === 'walk'}
					<span>{shelfInfo ? shelfInfo.name : 'No shelf yet'}{shelfInfo?.room ? ` · ${shelfInfo.room}` : ''}</span>
					<span class="tabular-nums">{log.length} scanned</span>
				{:else}
					{#if shelfInfo}
						<span>Going on <b class="font-semibold">{shelfInfo.name}</b>{shelfInfo.room ? ` · ${shelfInfo.room}` : ''}</span>
					{:else}
						<span>You pick the shelf after you scan</span>
					{/if}
					<span class="tabular-nums">{stripBooks.length ? `${stripBooks.length} books` : ''}</span>
				{/if}
			</p>
			<div class="relative aspect-[4/3] w-full bg-[var(--brown-9)]">
				{#if scanning}
					<!-- svelte-ignore a11y_media_has_caption -->
					<video bind:this={video} playsinline muted class="absolute inset-0 h-full w-full object-cover"></video>
				{/if}
				<span class="corner tl" aria-hidden="true"></span><span class="corner tr" aria-hidden="true"></span>
				<span class="corner bl" aria-hidden="true"></span><span class="corner br" aria-hidden="true"></span>
				{#if scanning}
					<span class="absolute inset-x-[10%] top-1/2 h-0.5 bg-[var(--pink-3)]" aria-hidden="true"></span>
					<button type="button" class="absolute bottom-3 left-1/2 -translate-x-1/2 border-2 border-[var(--brown-0)] bg-[var(--brown-9)] px-4 py-2 text-sm font-semibold text-[var(--brown-0)] hover:bg-[var(--brown-0)] hover:text-[var(--brown-9)]" onclick={stopCamera}>
						Stop the camera
					</button>
				{:else}
					<button type="button" class="absolute inset-0 flex w-full items-center justify-center text-lg font-semibold text-[var(--brown-0)] hover:bg-[var(--brown-8)]" onclick={startCamera} disabled={busy}>
						<span class="border-2 border-[var(--brown-0)] px-5 py-3">{mode === 'walk' && !shelf ? 'Pick a shelf first' : 'Scan a barcode'}</span>
					</button>
				{/if}
			</div>
			<div class="shelf-strip" aria-hidden="true">
				{#if mode === 'walk'}
					{#each log as e, i (i)}
						<span class="strip-spine walk-{e.kind}" class:failed={e.failed} style="flex: 1 1 0; max-width: 1.25rem"></span>
					{/each}
				{:else}
					{#each stripBooks as b (b.id)}
						<span class="strip-spine" style="flex: {b.thickness} 1 0; --tint: var(--{b.tint})"></span>
					{/each}
					{#if incoming}<span class="strip-spine new" style="flex: 0.8 1 0"></span>{/if}
				{/if}
			</div>
			<div class="strip-board" aria-hidden="true"></div>
		</section>
		<p class="mt-2 mb-0 text-sm">
			{#if mode === 'walk'}
				{scanning ? 'Start at the left end and take each book in turn. Books Notion has go in by themselves; the camera stops only for one that’s new or on another shelf.' : 'Pick the shelf, start the camera, then hold each barcode in the frame.'}
			{:else}
				{scanning ? 'Hold the barcode on the back of the book in the middle of the frame.' : 'Allow the camera when your phone asks.'}
			{/if}
		</p>

		{#if mode === 'walk' && log.length}
			<!-- The tally says what this shelf turned up; the list names the
			     books that need you (the matches are just a count). -->
			<p class="mt-3 mb-1 text-sm tabular-nums" aria-live="polite">
				<span class="key key-match" aria-hidden="true"></span>{tally.match} already here ·
				<span class="key key-moved" aria-hidden="true"></span>{tally.moved} moved here ·
				<span class="key key-new" aria-hidden="true"></span>{tally.new} new
			</p>
			{#if log.some((e) => e.kind !== 'match' || e.failed)}
				<ul class="m-0 mb-2 list-none p-0 text-sm">
					{#each log as e, i (i)}
						{#if e.kind !== 'match' || e.failed}
							<li class="flex flex-wrap items-baseline gap-x-2 border-t border-text py-1">
								<b class="font-semibold">{e.failed ? 'Didn’t save' : e.kind === 'new' ? 'New' : 'Moved here'}</b>
								<span>{e.title}{e.from ? `, from ${e.from}` : ''}</span>
								{#if e.failed}<button type="button" class="underline" onclick={() => stamp(e)}>Try again</button>{/if}
							</li>
						{/if}
					{/each}
				</ul>
			{/if}
		{/if}

		{#if pending}
			<!-- A book Notion has on another shelf. The camera waits. -->
			<div class="mt-4 border-2 border-text p-3" role="alert">
				<p class="m-0"><a href={pending.have.url}>{pending.have.title}</a></p>
				<p class="mt-1 mb-3 text-sm">Notion has it on {shelfName(pending.have.shelf) ?? 'another shelf'}. Is it on {shelfInfo?.name} now?</p>
				<div class="flex flex-wrap gap-3">
					<button type="button" class="stamp-all" onclick={moveHere}>Move it here</button>
					<button type="button" class="border-2 border-text bg-bg px-4 py-2 text-base font-semibold hover:bg-text hover:text-bg" onclick={leaveIt}>Leave it</button>
				</div>
			</div>
		{/if}

		{#if mode === 'walk' && shelf && walk && !finish}
			<button type="button" class="mt-4 border-2 border-text bg-bg px-4 py-2 text-base font-semibold hover:bg-text hover:text-bg" onclick={finishShelf} disabled={busy}>
				Finish this shelf
			</button>
		{/if}

		{#if finish}
			<!-- The close of a walk: what Notion has here, what you saw, and what
			     it expected that you didn't scan. -->
			<section class="mt-4 border-2 border-text p-3" aria-label="Shelf summary">
				<p class="m-0 font-semibold tabular-nums">{finish.name}: {finish.confirmed} of {finish.total} seen today</p>
				{#if finish.missing.some((m) => !m.resolved)}
					<p class="mt-1 mb-2 text-sm">Notion has these on {finish.name} and you didn’t scan them. Is each one here?</p>
				{:else if !finish.walked}
					<p class="mt-1 mb-2 text-sm">Every book Notion has here is accounted for.</p>
				{/if}
				<ul class="m-0 mb-3 list-none p-0 text-sm">
					{#each finish.missing as m (m.id)}
						<li class="border-t border-text py-2">
							<a href={m.url}>{m.title}</a>{m.hasIsbn ? '' : ' · no ISBN, so no barcode to scan'}
							{#if m.resolved}
								<span class="block">{m.resolved === 'here' ? 'Marked seen here.' : 'Taken off this shelf. Notion has no shelf for it now.'}</span>
							{:else}
								<span class="mt-1 flex flex-wrap gap-2">
									<button type="button" class="border-2 border-text bg-bg px-3 py-1 font-semibold hover:bg-text hover:text-bg" onclick={() => hereAfterAll(m)}>It’s here</button>
									<button type="button" class="border-2 border-text bg-bg px-3 py-1 font-semibold hover:bg-text hover:text-bg" onclick={() => notHere(m)}>Not on this shelf</button>
								</span>
							{/if}
						</li>
					{/each}
				</ul>
				{#if finish.walked}
					<p class="mt-0 mb-3 text-sm">Walked {when(finish.walked)}. Notion has the date.</p>
					<button type="button" class="border-2 border-text bg-bg px-4 py-2 text-base font-semibold hover:bg-text hover:text-bg" onclick={closeFinish}>Back to scanning</button>
				{:else}
					<div class="flex flex-wrap gap-3">
						<button type="button" class="stamp-all" onclick={markWalked} aria-busy={busy} disabled={busy}>Mark {finish.name} walked</button>
						<button type="button" class="border-2 border-text bg-bg px-4 py-2 text-base font-semibold hover:bg-text hover:text-bg" onclick={closeFinish}>Keep scanning</button>
					</div>
				{/if}
			</section>
		{/if}

		<!-- The backups. Each opens under its own heading. -->
		<details class="mt-3 border-t-2 border-text" open={!!isbn}>
			<summary class="cursor-pointer py-2 text-sm">Type an ISBN</summary>
			<form class="flex flex-col gap-3 pb-2" onsubmit={(e) => (e.preventDefault(), lookup())}>
				<label class="flex flex-col gap-1 text-sm">
					ISBN
					<input bind:value={isbn} autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" placeholder="978…"
						class="w-full border-2 border-text bg-bg px-2 py-2 text-base tabular-nums" />
				</label>
				<p class="m-0 text-sm">Type it as printed. Books from before about 1974 have a 9-character SBN instead (like 460 01336 X): that works too.</p>
				<button class="w-full border-2 border-text bg-bg px-2 py-2 text-base font-semibold hover:bg-text hover:text-bg" disabled={busy}>Look it up</button>
			</form>
		</details>
		<!-- For a book printed before ISBNs (about 1970): search by title. -->
		<details class="border-t-2 border-text" open={!!words}>
			<summary class="cursor-pointer py-2 text-sm">No ISBN? Search by title</summary>
			<form class="flex flex-col gap-3 pb-2" onsubmit={(e) => (e.preventDefault(), searchTitles())}>
				<label class="flex flex-col gap-1 text-sm">
					Title, and the author if you know it
					<input bind:value={words} autocomplete="off" placeholder="norse stories mabie"
						class="w-full border-2 border-text bg-bg px-2 py-2 text-base" />
				</label>
				<button class="w-full border-2 border-text bg-bg px-2 py-2 text-base font-semibold hover:bg-text hover:text-bg" disabled={busy}>Search</button>
			</form>
		</details>
		<div class="border-t-2 border-text"></div>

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

		<!-- Shelf check: is each shelf's count in Notion what's on the shelf?
		     Opening it loads the numbers; "Refresh" after some stamping. -->
		<details class="mt-10 border-t-2 border-text pt-2" ontoggle={(e) => e.currentTarget.open && !counts && loadCounts()}>
			<summary class="cursor-pointer py-2 text-sm">Shelf check: seen so far, shelf by shelf</summary>
			{#if countsError}
				<p class="mt-2 text-sm" role="alert">{countsError}</p>
			{/if}
			{#if counts}
				<p class="mt-2 mb-3 text-sm" aria-live="polite">
					{counts.seen} of {counts.total} books seen. Count the books on a shelf and compare it to “in Notion”: if they match, the shelf is done.
				</p>
				{#each rooms(counts.shelves.filter((s) => s.total > 0)) as [room, list] (room)}
					<table class="mb-6 w-full border-collapse text-left text-sm tabular-nums">
						<caption class="pb-1 text-left font-semibold">{room}</caption>
						<thead>
							<tr class="border-b-2 border-text">
								<th scope="col" class="py-1 pr-2 font-normal">Shelf</th>
								<th scope="col" class="py-1 pr-2 text-right font-normal">In Notion</th>
								<th scope="col" class="py-1 pr-2 text-right font-normal">Seen</th>
									<th scope="col" class="py-1 text-right font-normal">Walked</th>
							</tr>
						</thead>
						<tbody>
							{#each list as s (s.id)}
								<tr class="border-b border-text">
									<th scope="row" class="py-1 pr-2 font-normal">{s.name}</th>
									<td class="py-1 pr-2 text-right">{s.total}</td>
									<td class="py-1 pr-2 text-right">{s.seen}{s.total > 0 && s.seen === s.total ? ' ✓' : ''}</td>
										<td class="py-1 text-right">{s.walked ? when(s.walked) : ''}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				{/each}
				{#if counts.shelves.some((s) => s.total === 0)}
					<p class="mt-0 mb-3 text-sm">Nothing in Notion yet on: {counts.shelves.filter((s) => s.total === 0).map((s) => s.name).join(', ')}. If books are on any of these, they aren’t in the library yet.</p>
				{/if}
				{#if counts.unshelved.total}
					<p class="mt-0 mb-3 text-sm">{counts.unshelved.total} books have no shelf in Notion ({counts.unshelved.seen} seen). They’re easiest to find by scanning them onto a shelf.</p>
				{/if}
				<button type="button" class="border-2 border-text bg-bg px-4 py-2 text-base font-semibold hover:bg-text hover:text-bg" onclick={loadCounts} aria-busy={countsBusy} disabled={countsBusy}>
					{countsBusy ? 'Counting…' : 'Refresh'}
				</button>
			{:else if countsBusy}
				<p class="mt-2 text-sm" role="status">Counting the shelves…</p>
			{/if}
		</details>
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
			{#if mode === 'add'}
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
			{/if}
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
					{adding && !found?.twin ? 'Adding it…' : mode === 'walk' ? `Add it to ${shelfInfo?.name ?? 'the shelf'}` : 'Add it to the library'}
				</button>
				{#if mode === 'walk'}
					<button type="button" class="border-2 border-[var(--wjerk-black)] bg-[var(--wjerk-white)] px-4 py-2 text-base font-semibold text-[var(--wjerk-black)] hover:bg-[var(--wjerk-black)] hover:text-[var(--wjerk-white)]" onclick={skipIt} disabled={busy}>Skip it</button>
				{/if}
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
	/* The camera panel's corner brackets, in the kit's dark-mode pink
	   (8.80:1 on brown-9). They stay when the video plays, as the frame. */
	.corner {
		position: absolute;
		width: 1.75rem;
		height: 1.75rem;
		border: 4px solid var(--pink-3);
		pointer-events: none;
	}
	.corner.tl { left: 8%; top: 10%; border-right: 0; border-bottom: 0; }
	.corner.tr { right: 8%; top: 10%; border-left: 0; border-bottom: 0; }
	.corner.bl { left: 8%; bottom: 10%; border-right: 0; border-top: 0; }
	.corner.br { right: 8%; bottom: 10%; border-left: 0; border-top: 0; }

	/* The shelf strip: the shelf's books as spines at their real thickness,
	   filling the width; the board under it is the library's own. */
	.shelf-strip { display: flex; align-items: flex-end; height: 2.75rem; padding: 0 0.25rem; background: var(--color-bg); border-top: 2px solid var(--color-text); }
	.strip-spine { height: 100%; min-width: 4px; background: var(--tint); border: 1px solid var(--wjerk-black); border-bottom: 0; margin-right: -1px; }
	.strip-spine.new { background: var(--color-bg); border: 2px dashed var(--pink-5); margin-left: 6px; }
	/* Walking a shelf: a book that matches is a short quiet spine; the two
	   that need attention are full height, moved in ink and new in the accent,
	   so a shelf with nothing to fix looks calm and one with news doesn't. */
	.strip-spine.walk-match { height: 55%; background: var(--color-bg); }
	.strip-spine.walk-moved { background: var(--color-text); }
	.strip-spine.walk-new { background: var(--color-accent); }
	.strip-spine.failed { border-style: dashed; }
	.key { display: inline-block; width: 0.6rem; height: 0.9rem; margin-right: 0.3rem; border: 1px solid var(--color-text); vertical-align: -0.1rem; }
	.key-match { background: var(--color-bg); height: 0.55rem; }
	.key-moved { background: var(--color-text); }
	.key-new { background: var(--color-accent); }
	/* The Add / Walk switch: the chosen half is inked. */
	.mode { flex: 1 1 0; padding: 0.5rem 0.75rem; font-size: 1rem; font-weight: 600; background: var(--color-bg); color: var(--color-text); }
	.mode[aria-pressed='true'] { background: var(--color-text); color: var(--color-bg); }
	.mode:hover { background: var(--color-text); color: var(--color-bg); }
	.strip-board {
		height: 0.75rem;
		background: light-dark(var(--wjerk-brown), var(--brown-5));
		border-top: 0.25rem solid light-dark(var(--brown-5), var(--brown-3));
	}
	/* While it's being added the stamp stays pressed: the colors swap, the
	   way every Wjerk control shows it's been pressed. */
	:global(.stamp-all[aria-busy='true']) {
		background: var(--wjerk-white);
		color: var(--wjerk-navy);
		cursor: progress;
	}
</style>
