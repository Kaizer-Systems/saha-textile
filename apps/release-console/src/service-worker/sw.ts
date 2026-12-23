/**
 * The Release Console's service worker (Servers Anywhere brief C4, D3, P12), built to `/sw.js` (vite.config.ts) as
 * one plain script.
 *
 * It makes the console an installable app and keeps its shell: the page, its built scripts and styles, its fonts,
 * icons and manifest, so an installed console opens even while the network is away (and then says it cannot reach
 * its API). It keeps no data: nothing under `/api` passes through it (no answers, no sign-in, no live streams), nor
 * anything from another address. The page always comes from the network first, so a sign-in redirect (Cloudflare
 * Access on a server) reaches the browser untouched; the kept page is only for when the network fails.
 *
 * Push alerts (brief D5) live in their own file, imported here so they ship in this one script:
 */
import './push';

/** The build's fingerprint, set at build time: each build keeps its shell in a cache of its own. */
declare const __RC_BUILD__: string;

/** Only what this worker uses of its scope (the DOM library has no worker types). */
interface WorkerEvent {
	waitUntil(work: Promise<unknown>): void;
}
interface FetchEvent {
	request: Request;
	respondWith(answer: Promise<Response>): void;
}
interface WorkerScope {
	location: { origin: string };
	caches: CacheStorage;
	clients: { claim(): Promise<void> };
	skipWaiting(): Promise<void>;
	addEventListener(type: 'install' | 'activate', listener: (event: WorkerEvent) => void): void;
	addEventListener(type: 'fetch', listener: (event: FetchEvent) => void): void;
}
declare const self: WorkerScope;

const PREFIX = 'release-console-shell-';
export const SHELL = `${PREFIX}${__RC_BUILD__}`;
/** The page is the same app at every address (the app's own router answers), so it is kept once, as `/`. */
const PAGE = '/';
/** The shell's own files: built files (their names change with their content), fonts, icons and the manifest. */
const FILE = /^\/(assets|fonts|icons)\/[^?#]+$|^\/manifest\.json$/;
/** The files the page names (its scripts, styles and icons), kept when the worker is installed. */
const NAMED = /(?:src|href)="(\/(?:assets|fonts|icons)\/[^"]+|\/manifest\.json)"/g;

/** What the worker does with a request: the page, a shell file, or nothing (the browser fetches it as usual). */
export function routeOf(request: Pick<Request, 'method' | 'mode' | 'url'>, origin: string): 'page' | 'file' | null {
	const url = new URL(request.url);
	if (request.method !== 'GET' || url.origin !== origin) return null;
	if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return null;
	if (request.mode === 'navigate') return 'page';
	return FILE.test(url.pathname) ? 'file' : null;
}

/** An answer worth keeping: a whole one from this address (never a redirect, an error or another site's). */
function keepable(answer: Response): boolean {
	return answer.ok && answer.type === 'basic';
}

/** The page from the network (kept for later); the kept page only when the network fails. */
async function page(request: Request): Promise<Response> {
	try {
		const answer = await fetch(request);
		if (keepable(answer)) await (await self.caches.open(SHELL)).put(PAGE, answer.clone());
		return answer;
	} catch (failure) {
		const kept = await (await self.caches.open(SHELL)).match(PAGE);
		if (kept) return kept;
		throw failure;
	}
}

/** A shell file from this build's cache, else from the network (then kept). */
async function file(request: Request): Promise<Response> {
	const cache = await self.caches.open(SHELL);
	const kept = await cache.match(request);
	if (kept) return kept;
	const answer = await fetch(request);
	if (keepable(answer)) await cache.put(request, answer.clone());
	return answer;
}

/** Keeps the page and every file it names, so the installed app opens offline from its first start. */
export async function keepShell(): Promise<void> {
	const cache = await self.caches.open(SHELL);
	const answer = await fetch(PAGE, { cache: 'no-store' });
	if (!keepable(answer)) return;
	const html = await answer.clone().text();
	await cache.put(PAGE, answer);
	const named = [...new Set([...html.matchAll(NAMED)].map((m) => m[1] as string))];
	await cache.addAll(named);
}

/** Drops the shells of older builds. */
export async function dropOldShells(): Promise<void> {
	const names = await self.caches.keys();
	await Promise.all(names.filter((n) => n.startsWith(PREFIX) && n !== SHELL).map((n) => self.caches.delete(n)));
}

// Taking over at once is safe: pages always come from the network, and each build's files keep their own names.
self.addEventListener('install', (event) =>
	event.waitUntil(
		keepShell()
			.catch(() => undefined)
			.then(() => self.skipWaiting()),
	),
);
self.addEventListener('activate', (event) => event.waitUntil(dropOldShells().then(() => self.clients.claim())));
self.addEventListener('fetch', (event) => {
	const route = routeOf(event.request, self.location.origin);
	if (route === 'page') event.respondWith(page(event.request));
	else if (route === 'file') event.respondWith(file(event.request));
});
