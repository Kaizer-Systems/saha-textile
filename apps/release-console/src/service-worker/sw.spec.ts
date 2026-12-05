import { afterEach, describe, expect, it, vi } from 'vitest';

type Listener = (event: unknown) => void;
const ORIGIN = 'https://console.example.com';

/** A Cache Storage in memory: caches by name, answers by path. */
function cacheStorage(names: string[] = []) {
	const stores = new Map<string, Map<string, Response>>(names.map((n) => [n, new Map()]));
	const key = (r: RequestInfo | URL) =>
		new URL(typeof r === 'string' ? r : 'url' in r ? r.url : r.href, ORIGIN).pathname;
	const open = vi.fn(async (name: string) => {
		const store = stores.get(name) ?? new Map<string, Response>();
		stores.set(name, store);
		return {
			match: vi.fn(async (r: RequestInfo) => store.get(key(r))?.clone()),
			put: vi.fn(async (r: RequestInfo, answer: Response) => void store.set(key(r), answer)),
			addAll: vi.fn(async (paths: string[]) => {
				for (const p of paths) store.set(p, new Response(`file ${p}`));
			}),
		};
	});
	return {
		stores,
		storage: {
			open,
			keys: vi.fn(async () => [...stores.keys()]),
			delete: vi.fn(async (name: string) => stores.delete(name)),
		},
	};
}

async function load(names: string[] = []) {
	const listeners: Record<string, Listener> = {};
	const { stores, storage } = cacheStorage(names);
	const scope = {
		location: { origin: ORIGIN },
		caches: storage,
		clients: { claim: vi.fn(async () => undefined) },
		skipWaiting: vi.fn(async () => undefined),
		addEventListener: (type: string, listener: Listener) => (listeners[type] = listener),
	};
	vi.stubGlobal('self', scope);
	vi.stubGlobal('__RC_BUILD__', 'abc123def456');
	vi.resetModules();
	const sw = await import('./sw');
	return { sw, listeners, scope, stores };
}

/** An answer as fetch gives one: whole and from this address, or of another kind. */
function answer(body: string, type: ResponseType = 'basic', status = 200): Response {
	const r = new Response(body);
	Object.defineProperties(r, {
		type: { value: type },
		status: { value: status },
		ok: { value: status >= 200 && status < 300 },
	});
	return r;
}
const request = (path: string, mode: RequestMode = 'cors', method = 'GET') =>
	({ url: new URL(path, ORIGIN).href, mode, method }) as Request;

/** Runs a fetch event and gives what the worker answered (undefined when it let the browser fetch). */
async function fetchEvent(listeners: Record<string, Listener>, r: Request): Promise<Response | undefined> {
	let answered: Promise<Response> | undefined;
	listeners['fetch']?.({ request: r, respondWith: (a: Promise<Response>) => (answered = a) });
	return answered;
}
async function lifecycle(listeners: Record<string, Listener>, type: 'install' | 'activate'): Promise<void> {
	let work: Promise<unknown> = Promise.resolve();
	listeners[type]?.({ waitUntil: (w: Promise<unknown>) => (work = w) });
	await work;
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('which requests the service worker answers', () => {
	it('keeps its hands off data, other addresses and anything but GET; answers pages and shell files', async () => {
		const { sw } = await load();
		const route = (path: string, mode?: RequestMode, method?: string) =>
			sw.routeOf(request(path, mode, method), ORIGIN);
		expect(route('/api')).toBeNull();
		expect(route('/api/agents/stream')).toBeNull();
		expect(route('/api/projects', 'navigate')).toBeNull();
		expect(route('/assets/index-1a2b3c4d.js', 'cors', 'POST')).toBeNull();
		expect(sw.routeOf(request('https://api.iconify.design/tabler/rocket.svg'), ORIGIN)).toBeNull();
		expect(sw.routeOf({ ...request('/'), url: 'https://elsewhere.example.com/' }, ORIGIN)).toBeNull();
		expect(route('/p/saha-textile/overview', 'navigate')).toBe('page');
		expect(route('/assets/index-1a2b3c4d.js')).toBe('file');
		expect(route('/fonts/chakra-petch-normal-600-latin.woff2')).toBe('file');
		expect(route('/icons/icon-192.png')).toBe('file');
		expect(route('/manifest.json')).toBe('file');
		expect(route('/sw.js')).toBeNull();
		expect(route('/src/main.ts')).toBeNull();
		expect(route('/assets/')).toBeNull();
		expect(sw.SHELL).toBe('release-console-shell-abc123def456');
	});
});

describe('installing and taking over', () => {
	it('keeps the page and every file it names, then takes over at once', async () => {
		const page =
			'<script src="/assets/index-AAAA1111.js"></script><link href="/assets/index-BBBB2222.css">' +
			'<link rel="manifest" href="/manifest.json"><link rel="icon" href="/icons/icon-192.png">' +
			'<script src="/assets/index-AAAA1111.js"></script><a href="https://elsewhere.example.com/x.js">';
		const fetch = vi.fn(async () => answer(page));
		vi.stubGlobal('fetch', fetch);
		const { listeners, scope, stores } = await load();
		await lifecycle(listeners, 'install');
		expect(fetch).toHaveBeenCalledWith('/', { cache: 'no-store' });
		const kept = stores.get('release-console-shell-abc123def456');
		expect([...(kept?.keys() ?? [])].sort()).toEqual([
			'/',
			'/assets/index-AAAA1111.js',
			'/assets/index-BBBB2222.css',
			'/icons/icon-192.png',
			'/manifest.json',
		]);
		expect(scope.skipWaiting).toHaveBeenCalled();
	});

	it('installs even when the page cannot be read or kept (a sign-in redirect, no network)', async () => {
		const { listeners, scope, stores } = await load();
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => answer('', 'opaqueredirect', 0)),
		);
		await lifecycle(listeners, 'install');
		expect(stores.get('release-console-shell-abc123def456')?.size).toBe(0);
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Promise.reject(new TypeError('offline'))),
		);
		await lifecycle(listeners, 'install');
		expect(scope.skipWaiting).toHaveBeenCalledTimes(2);
	});

	it('drops older builds’ shells, never another cache, and takes the open pages', async () => {
		const { listeners, scope, stores } = await load([
			'release-console-shell-000000000000',
			'release-console-shell-abc123def456',
			'push-keys',
		]);
		await lifecycle(listeners, 'activate');
		expect([...stores.keys()].sort()).toEqual(['push-keys', 'release-console-shell-abc123def456']);
		expect(scope.clients.claim).toHaveBeenCalled();
	});
});

describe('answering', () => {
	it('lets the browser fetch what is not the shell', async () => {
		const { listeners } = await load();
		expect(await fetchEvent(listeners, request('/api/projects'))).toBeUndefined();
	});

	it('takes the page from the network and keeps it; the kept page only when the network fails', async () => {
		const { listeners, stores } = await load();
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => answer('fresh page')),
		);
		const first = await fetchEvent(listeners, request('/p/x/overview', 'navigate'));
		expect(await first?.text()).toBe('fresh page');
		expect(stores.get('release-console-shell-abc123def456')?.has('/')).toBe(true);
		// A sign-in redirect passes through untouched and is never kept.
		const redirect = answer('', 'opaqueredirect', 0);
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => redirect),
		);
		expect(await fetchEvent(listeners, request('/console/projects', 'navigate'))).toBe(redirect);
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Promise.reject(new TypeError('offline'))),
		);
		const offline = await fetchEvent(listeners, request('/console/audit', 'navigate'));
		expect(await offline?.text()).toBe('fresh page');
	});

	it('fails as the network failed when no page was kept yet', async () => {
		const { listeners } = await load();
		const failure = new TypeError('offline');
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Promise.reject(failure)),
		);
		await expect(fetchEvent(listeners, request('/', 'navigate'))).rejects.toBe(failure);
	});

	it('answers a shell file from this build’s cache, else from the network, keeping only whole answers', async () => {
		const { listeners, stores } = await load();
		const fetch = vi.fn(async () => answer('font bytes'));
		vi.stubGlobal('fetch', fetch);
		const font = request('/fonts/a.woff2');
		expect(await (await fetchEvent(listeners, font))?.text()).toBe('font bytes');
		expect(await (await fetchEvent(listeners, font))?.text()).toBe('font bytes');
		expect(fetch).toHaveBeenCalledTimes(1);
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => answer('missing', 'basic', 404)),
		);
		expect((await fetchEvent(listeners, request('/icons/gone.png')))?.status).toBe(404);
		expect(stores.get('release-console-shell-abc123def456')?.has('/icons/gone.png')).toBe(false);
	});
});
