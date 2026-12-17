<script lang="ts">
	import './layout.css';
	import { page } from '$app/state';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();

	// One icon link set, chosen by route, so a page never carries two
	// rel="icon" links (browsers disagree about which wins). /scan is the
	// "A+" mark; everything else is the "L".
	const icon = $derived(page.url.pathname.startsWith('/scan') ? 'add' : 'library');
</script>

<svelte:head>
	<link rel="icon" href="/icons/{icon}.svg" type="image/svg+xml" />
	<link rel="icon" href="/icons/{icon}-32.png" type="image/png" sizes="32x32" />
	<link rel="apple-touch-icon" href="/icons/{icon}-180.png" />
	<!-- Add to Home Screen: a short name under the icon, and the scan page opens
	     full-screen like an app (no Safari bars around the camera). -->
	<meta name="apple-mobile-web-app-title" content={icon === 'add' ? 'Add a book' : 'Library'} />
	{#if icon === 'add'}<meta name="apple-mobile-web-app-capable" content="yes" />{/if}
</svelte:head>

{@render children()}
