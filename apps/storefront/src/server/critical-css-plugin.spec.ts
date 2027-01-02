// @vitest-environment node
/**
 * The critical CSS plugin's request flow, with Beasties' worker and the page helpers stood in for. This file sits beside
 * `critical-css.ts`, never in `plugins/`: Nitro registers every file in that folder as a plugin. It runs in Node, as the
 * plugin does: a timer there can be told not to keep the server running.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import criticalCss, {
	WORKER_NICENESS,
	WORKER_QUIET_MS,
	WARM_GAP_MS,
	WARM_HEADER,
	WARM_HOME_LIMIT_MS,
	WARM_QUIET_MS,
	WARM_RETRY_MS,
	WARM_START_MS,
	WARM_TRIES,
	workerNiceness,
} from './plugins/critical-css';

type Listener = (value: unknown) => void;
const fake = vi.hoisted(() => ({
	exists: true,
	max: 2,
	/** Shoppers' pages being drawn or waiting in this copy's page queue; null when the queue is switched off. */
	shoppers: null as number | null,
	/** The shared store's settings (null: this copy keeps its own answers), and the hooks the plugin gave it. */
	store: null as null | { token: string; baseUrl: string },
	shared: null as null | {
		hooks: {
			run: (key: string, input: string, visitor: boolean) => Promise<string>;
			answer: (key: string, answer: { css: string; shape: Set<string>; full: boolean }) => void;
			alone: (key: string, html: string, sample: { body: string; shape: Set<string> }, visitor: boolean) => void;
		};
		holder: string;
		misses: unknown[][];
	},
	workers: [] as Array<{
		source: string;
		options: { eval: boolean; workerData: Record<string, unknown> };
		listeners: Record<string, (value: unknown) => void>;
		posted: unknown[];
		unref: () => void;
		terminate: () => Promise<number>;
	}>,
}));

vi.mock('node:fs', async (original) => ({
	...(await original<typeof import('node:fs')>()),
	existsSync: () => fake.exists,
}));
vi.mock('node:worker_threads', () => ({
	Worker: class {
		listeners: Record<string, Listener> = {};
		posted: unknown[] = [];
		unref = vi.fn();
		terminate = vi.fn(async () => 0);
		constructor(
			public source: string,
			public options: { eval: boolean; workerData: Record<string, unknown> },
		) {
			fake.workers.push(this);
		}
		on(name: string, listener: Listener) {
			this.listeners[name] = listener;
		}
		postMessage(message: unknown) {
			this.posted.push(message);
		}
	},
}));
vi.mock('h3', () => ({
	getRequestHeader: (event: { request?: Record<string, string> }, name: string) => event.request?.[name],
	getRequestURL: (event: { path: string }) => new URL(event.path, 'https://shop.test'),
	getResponseStatus: (event: { status: number }) => event.status,
	setResponseHeader: (event: { headers: Record<string, string> }, name: string, value: string) => {
		event.headers[name] = value;
	},
}));
vi.mock('./critical-css-store', () => ({
	COPY_HOLDER: 'copy-1',
	CriticalCssStoreClient: class {
		constructor(public settings: unknown) {}
	},
	criticalCssStoreSettings: () => fake.store,
}));
vi.mock('./critical-css-shared', () => ({
	SharedAnswers: class {
		misses: unknown[][] = [];
		constructor(
			_store: unknown,
			public hooks: NonNullable<typeof fake.shared>['hooks'],
			public holder: string,
		) {
			fake.shared = this;
		}
		miss(...args: unknown[]) {
			this.misses.push(args);
		}
	},
}));
vi.mock('./page-queue', () => ({
	pageQueue: () =>
		fake.shoppers === null ? null : { counts: () => ({ drawing: fake.shoppers, waiting: 0, turnedAway: 0 }) },
}));
vi.mock('./critical-css', () => ({
	BEASTIES_OPTIONS: { pruneSource: false },
	get MAX_SAMPLES() {
		return fake.max;
	},
	stylesheetLinks: () => [{ href: '/a.css' }],
	criticalKey: (path: string) => (path === '/no-key' ? null : `key:${path}`),
	pageShape: (html: string) => new Set(html.match(/\bs\d\b/g) ?? []),
	covers: (answer: Set<string>, page: Set<string>) => [...page].every((part) => answer.has(part)),
	inlineCritical: (_html: string, css: string) => `<!doctype html>inlined:${css}`,
	sampleBody: (html: string) => html.slice(-2),
	samplesDocument: (_html: string, samples: string[]) => `doc:${samples.join('+')}`,
	addedStyles: (_input: string, output: string) => output,
	fontPreloads: () => new Set<string>(),
	preloadedFontsOnly: (css: string) => (css === 'empty' ? '' : css),
	warmPaths: (sitemap: string) =>
		sitemap.includes('<loc>')
			? { homes: ['/en/'], rest: sitemap.includes('part two') ? ['/en/product/b'] : ['/en/product/a'] }
			: { homes: [], rest: [] },
	warmSitemapFiles: (sitemap: string) =>
		sitemap.includes('index') ? ['/sitemap-part-1.xml', '/sitemap-part-2.xml'] : [],
}));

type Hook = (event: unknown, response: { body?: unknown }) => void;
const ARGV = process.argv[1];

type LocalFetch = (
	path: string,
	init?: { headers?: Record<string, string> },
) => Promise<{ status: number; text(): Promise<string> }>;

const boot = (localFetch?: LocalFetch) => {
	let hook: Hook | null = null;
	criticalCss({ hooks: { hook: (_name, fn) => (hook = fn as Hook) }, localFetch });
	return hook as Hook | null;
};
const visit = (hook: Hook, path: string, body: unknown = '<!doctype html> s1', over: Record<string, unknown> = {}) => {
	const event = { method: 'GET', status: 200, path, headers: {} as Record<string, string>, ...over };
	const response = { body };
	hook(event, response);
	return { header: event.headers['x-st-critical'], body: response.body };
};
const answer = (message: Record<string, unknown>, worker = fake.workers.at(-1)) =>
	worker?.listeners['message']?.(message);

beforeEach(() => {
	process.argv[1] = '/srv/shop/server/index.mjs';
	fake.exists = true;
	fake.max = 2;
	fake.workers.length = 0;
	fake.shoppers = null;
	fake.store = null;
	fake.shared = null;
	delete process.env['ST_CRITICAL_CSS'];
	delete process.env['ST_CRITICAL_CSS_WARM'];
});
afterEach(() => {
	process.argv[1] = ARGV as string;
	delete process.env['ST_CRITICAL_CSS'];
	delete process.env['ST_CRITICAL_CSS_WARM'];
	vi.useRealTimers();
});

/** A copy of the shop opening its own pages: each page goes through the plugin's hook, as Nitro's local request does. */
const shop = (sitemaps: Array<{ status: number; body: string } | 'down'>, pages: Record<string, number> = {}) => {
	const opened: Array<{ path: string; cookie?: string }> = [];
	const sent: Array<Record<string, string> | undefined> = [];
	let hook: Hook | null = null;
	const localFetch: LocalFetch = async (path, init) => {
		opened.push({ path, cookie: init?.headers?.['cookie'] });
		sent.push(init?.headers);
		if (path === '/sitemap.xml') {
			const next = sitemaps.shift() ?? { status: 503, body: '' };
			if (next === 'down') throw new Error('refused');
			return { status: next.status, text: async () => next.body };
		}
		if (path.startsWith('/sitemap-part-'))
			return { status: 200, text: async () => (path.includes('2') ? 'part two' : 'part one') };
		const status = pages[path] ?? 200;
		// A dark page links one more stylesheet, so its answer has a key of its own.
		if (status === 200)
			visit(hook as Hook, init?.headers?.['cookie'] ? `${path}dark` : path, undefined, {
				request: init?.headers,
			});
		return { status, text: async () => '<!doctype html> s1' };
	};
	hook = boot(localFetch);
	return { opened, sent, hook: () => hook as Hook };
};

describe('critical CSS plugin', () => {
	it('stays out when there is no server entry, no public folder, or it is switched off', () => {
		process.argv[1] = '';
		expect(boot()).toBeNull();
		process.argv[1] = '/srv/shop/server/index.mjs';
		fake.exists = false;
		expect(boot()).toBeNull();
		fake.exists = true;
		process.env['ST_CRITICAL_CSS'] = 'off';
		expect(boot()).toBeNull();
	});

	it('passes non-GET requests, non-text bodies, non-200 answers, non-HTML and pages without a key untouched', () => {
		const hook = boot() as Hook;
		expect(visit(hook, '/a', undefined, { method: 'POST' }).header).toBeUndefined();
		expect(visit(hook, '/a', { json: true }).header).toBeUndefined();
		expect(visit(hook, '/a', '<!doctype html>', { status: 404 }).header).toBeUndefined();
		expect(visit(hook, '/a', '{"not":"html"}').header).toBeUndefined();
		expect(visit(hook, '/no-key').header).toBeUndefined();
		expect(fake.workers).toHaveLength(0);
	});

	it('runs the worker at the lowest priority on Linux only, where each thread has its own', () => {
		expect(workerNiceness('linux')).toBe(WORKER_NICENESS);
		expect(WORKER_NICENESS).toBe(19);
		expect(workerNiceness('darwin')).toBeNull();
		expect(workerNiceness()).toBe(process.platform === 'linux' ? 19 : null);
	});

	it('works a new page out in one worker, then inlines the answer for pages it covers', () => {
		const hook = boot() as Hook;
		expect(visit(hook, '/saree', '<html> s1').header).toBe('pending');
		const [worker] = fake.workers;
		expect(worker?.options).toMatchObject({
			eval: true,
			workerData: {
				publicDir: '/srv/shop/public',
				options: { pruneSource: false },
				niceness: workerNiceness(),
			},
		});
		// The worker lowers its own thread's priority first, when it is given one.
		expect(worker?.source).toContain(
			"if (workerData.niceness !== null) {\n\ttry {\n\t\trequire('node:os').setPriority(workerData.niceness);",
		);
		expect(worker?.unref).toHaveBeenCalled();
		expect(worker?.posted).toEqual([{ key: 'key:/saree', html: 'doc:s1' }]);

		// A second visit while it works sends nothing new.
		expect(visit(hook, '/saree').header).toBe('pending');
		expect(worker?.posted).toHaveLength(1);

		answer({ key: 'key:/saree', html: 'css-one' });
		const inlined = visit(hook, '/saree');
		expect(inlined).toEqual({ header: 'inlined', body: '<!doctype html>inlined:css-one' });
		expect(fake.workers).toHaveLength(1);
	});

	it('adds a page with something new to the samples, until it holds the most it may', () => {
		const hook = boot() as Hook;
		visit(hook, '/p', '<!doctype html> s1');
		answer({ key: 'key:/p', html: 'css-one' });
		expect(visit(hook, '/p', '<!doctype html> s2').header).toBe('pending');
		expect(fake.workers[0]?.posted.at(-1)).toEqual({ key: 'key:/p', html: 'doc:s1+s2' });
		answer({ key: 'key:/p', html: 'css-two' });
		expect(visit(hook, '/p', '<!doctype html> s1 s2').header).toBe('inlined');
		expect(visit(hook, '/p', '<!doctype html> s3').header).toBe('uncovered');
	});

	it('keeps nothing from a failed answer, an empty one or one it never asked for', () => {
		const hook = boot() as Hook;
		visit(hook, '/a');
		answer({ key: 'key:/a', error: 'Beasties failed' });
		expect(visit(hook, '/a').header).toBe('pending');
		answer({ key: 'key:/a', html: 'empty' });
		expect(visit(hook, '/a').header).toBe('pending');
		answer({ key: 'key:/unknown', html: 'css' });
		expect(visit(hook, '/unknown').header).toBe('pending');
	});

	it('keeps at most 32 answers, dropping the oldest', () => {
		const hook = boot() as Hook;
		for (let n = 0; n <= 32; n++) {
			visit(hook, `/page-${n}`);
			answer({ key: `key:/page-${n}`, html: `css-${n}` });
		}
		expect(visit(hook, '/page-32').header).toBe('inlined');
		expect(visit(hook, '/page-0').header).toBe('pending');
	});

	it('warms its own pages after a start, in both colour modes, Home first and its answers before the rest', async () => {
		vi.useFakeTimers();
		const { opened } = shop(['down', { status: 503, body: '' }, { status: 200, body: '<loc>x</loc>' }]);
		expect(opened).toEqual([]);
		await vi.advanceTimersByTimeAsync(WARM_START_MS);
		// The API is still starting: the sitemap is refused, then unavailable, then there.
		expect(opened.map((page) => page.path)).toEqual(['/sitemap.xml']);
		await vi.advanceTimersByTimeAsync(WARM_RETRY_MS * 2);
		expect(opened.slice(3)).toEqual([{ path: '/en/', cookie: undefined }]);
		// A moment later the dark Home; then the rest waits for Home's two answers.
		await vi.advanceTimersByTimeAsync(WARM_GAP_MS * 3);
		expect(opened.slice(3)).toEqual([
			{ path: '/en/', cookie: undefined },
			{ path: '/en/', cookie: 'st_theme=dark' },
		]);
		answer({ key: 'key:/en/', html: 'css-home' });
		await vi.advanceTimersByTimeAsync(1000);
		expect(opened).toHaveLength(5);
		answer({ key: 'key:/en/dark', html: 'css-home-dark' });
		await vi.advanceTimersByTimeAsync(250 + WARM_GAP_MS * 2);
		expect(opened.slice(5)).toEqual([
			{ path: '/en/product/a', cookie: undefined },
			{ path: '/en/product/a', cookie: 'st_theme=dark' },
		]);
	});

	it('reads the files of a long sitemap before it chooses its pages', async () => {
		vi.useFakeTimers();
		const { opened } = shop([{ status: 200, body: 'index <loc>x</loc>' }]);
		await vi.advanceTimersByTimeAsync(WARM_START_MS + WARM_GAP_MS * 2);
		expect(opened.slice(0, 4).map((page) => page.path)).toEqual([
			'/sitemap.xml',
			'/sitemap-part-1.xml',
			'/sitemap-part-2.xml',
			'/en/',
		]);
		await vi.advanceTimersByTimeAsync(WARM_HOME_LIMIT_MS);
		expect(opened.at(-1)?.path).toBe('/en/product/b');
	});

	it('opens its pages only while no shopper’s page is being drawn or waiting', async () => {
		vi.useFakeTimers();
		fake.shoppers = 1;
		const { opened } = shop([{ status: 200, body: '<loc>x</loc>' }]);
		await vi.advanceTimersByTimeAsync(WARM_START_MS + WARM_QUIET_MS * 8);
		// The sitemap is read; Home waits for a quiet moment.
		expect(opened.map((page) => page.path)).toEqual(['/sitemap.xml']);
		fake.shoppers = 0;
		await vi.advanceTimersByTimeAsync(WARM_QUIET_MS);
		expect(opened.map((page) => page.path)).toEqual(['/sitemap.xml', '/en/']);
	});

	it('goes on with the rest when Home’s answers take longer than a minute', async () => {
		vi.useFakeTimers();
		const { opened } = shop([{ status: 200, body: '<loc>x</loc>' }]);
		await vi.advanceTimersByTimeAsync(WARM_START_MS + WARM_GAP_MS * 2);
		expect(opened).toHaveLength(3);
		await vi.advanceTimersByTimeAsync(WARM_HOME_LIMIT_MS);
		expect(opened.at(-1)?.path).toBe('/en/product/a');
	});

	it('moves past a page that fails, and gives up quietly when the sitemap never comes', async () => {
		vi.useFakeTimers();
		const said = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		const failing = shop([{ status: 200, body: '<loc>x</loc>' }], { '/en/': 500, '/en/product/a': 500 });
		await vi.advanceTimersByTimeAsync(WARM_START_MS + WARM_GAP_MS * 4);
		expect(failing.opened.map((page) => page.path)).toEqual([
			'/sitemap.xml',
			'/en/',
			'/en/',
			'/en/product/a',
			'/en/product/a',
		]);
		const silent = shop([]);
		await vi.advanceTimersByTimeAsync(WARM_START_MS + WARM_RETRY_MS * WARM_TRIES);
		expect(silent.opened).toHaveLength(WARM_TRIES);
		expect(silent.opened.every((page) => page.path === '/sitemap.xml')).toBe(true);
		// Only the copy that never got its sitemap says so in the server's log.
		expect(said.mock.calls).toEqual([
			['critical CSS: no sitemap after two minutes; pages are worked out on their first visits instead'],
		]);
		said.mockRestore();
	});

	it('warms nothing when switched off, or where the server cannot open its own pages', async () => {
		vi.useFakeTimers();
		process.env['ST_CRITICAL_CSS_WARM'] = 'off';
		const off = shop([{ status: 200, body: '<loc>x</loc>' }]);
		expect(boot()).not.toBeNull();
		await vi.advanceTimersByTimeAsync(WARM_START_MS + WARM_RETRY_MS);
		expect(off.opened).toEqual([]);
	});

	it('folds the new pages that came while an answer was worked out into one next run', () => {
		const hook = boot() as Hook;
		expect(visit(hook, '/p', '<!doctype html> s1').header).toBe('pending');
		// While it runs: a new page waits; the same page again, or a page the run already holds, adds nothing.
		expect(visit(hook, '/p', '<!doctype html> s2').header).toBe('pending');
		visit(hook, '/p', '<!doctype html> s2');
		visit(hook, '/p', '<!doctype html> s1');
		expect(fake.workers[0]?.posted).toEqual([{ key: 'key:/p', html: 'doc:s1' }]);
		answer({ key: 'key:/p', html: 'css-one' });
		expect(fake.workers[0]?.posted.at(-1)).toEqual({ key: 'key:/p', html: 'doc:s1+s2' });
		answer({ key: 'key:/p', html: 'css-two' });
		expect(visit(hook, '/p', '<!doctype html> s1 s2').header).toBe('inlined');
	});

	it('stops folding at the most an answer may hold, and runs nothing when the waiting pages add nothing', () => {
		const hook = boot() as Hook;
		visit(hook, '/p', '<!doctype html> s1');
		visit(hook, '/p', '<!doctype html> s2');
		visit(hook, '/p', '<!doctype html> s3');
		answer({ key: 'key:/p', html: 'css-one' });
		// Two at most (MAX_SAMPLES in this test): s3 is left out.
		expect(fake.workers[0]?.posted.at(-1)).toEqual({ key: 'key:/p', html: 'doc:s1+s2' });
		visit(hook, '/p', '<!doctype html> s4');
		answer({ key: 'key:/p', html: 'css-two' });
		// The answer is full, so s4 starts no run of its own.
		expect(fake.workers[0]?.posted).toHaveLength(2);
		expect(visit(hook, '/p', '<!doctype html> s4').header).toBe('uncovered');
	});

	it('leaves out a waiting page that the pages before it in the same run already hold', () => {
		fake.max = 3;
		const hook = boot() as Hook;
		visit(hook, '/p', '<!doctype html> s1');
		visit(hook, '/p', '<!doctype html> s2');
		// Neither the run (s1) nor the waiting s2 holds both, so it waits too; once s2 joins, the run holds it.
		visit(hook, '/p', '<!doctype html> s1 s2');
		answer({ key: 'key:/p', html: 'css-one' });
		expect(fake.workers[0]?.posted.at(-1)).toEqual({ key: 'key:/p', html: 'doc:s1+s2' });
	});

	it('still runs the waiting pages after a failed run, and forgets them when the worker fails', () => {
		const hook = boot() as Hook;
		visit(hook, '/p', '<!doctype html> s1');
		visit(hook, '/p', '<!doctype html> s2');
		answer({ key: 'key:/p', error: 'Beasties failed' });
		expect(fake.workers[0]?.posted.at(-1)).toEqual({ key: 'key:/p', html: 'doc:s2' });
		visit(hook, '/p', '<!doctype html> s3');
		fake.workers[0]?.listeners['error']?.(new Error('crashed'));
		// A new worker starts with a new visit; nothing from before is posted to it.
		visit(hook, '/q', '<!doctype html> s1');
		expect(fake.workers[1]?.posted).toEqual([{ key: 'key:/q', html: 'doc:s1' }]);
	});

	it('marks its own warm-up requests, so a visitor’s page goes first', async () => {
		vi.useFakeTimers();
		const { sent } = shop([{ status: 200, body: '<loc>x</loc>' }]);
		await vi.advanceTimersByTimeAsync(WARM_START_MS + WARM_GAP_MS * 2);
		expect(sent).toEqual([
			{ [WARM_HEADER]: '1' },
			{ [WARM_HEADER]: '1' },
			{ cookie: 'st_theme=dark', [WARM_HEADER]: '1' },
		]);
	});

	it('hands the worker one run at a time, a visitor’s before the warm-up’s', () => {
		const hook = boot() as Hook;
		const warm = { request: { [WARM_HEADER]: '1' } };
		visit(hook, '/w1', '<!doctype html> s1', warm);
		visit(hook, '/w2', '<!doctype html> s1', warm);
		expect(visit(hook, '/v', '<!doctype html> s1').header).toBe('pending');
		const worker = fake.workers[0];
		expect(worker?.posted).toEqual([{ key: 'key:/w1', html: 'doc:s1' }]);
		answer({ key: 'key:/w1', html: 'css-w1' });
		expect(worker?.posted.at(-1)).toEqual({ key: 'key:/v', html: 'doc:s1' });
		answer({ key: 'key:/v', html: 'css-v' });
		expect(worker?.posted.at(-1)).toEqual({ key: 'key:/w2', html: 'doc:s1' });
		answer({ key: 'key:/w2', html: 'css-w2' });
		expect(worker?.posted).toHaveLength(3);
		expect(visit(hook, '/v').header).toBe('inlined');
	});

	it('moves a planned warm-up run ahead when a visitor asks for a page it holds', () => {
		const hook = boot() as Hook;
		const warm = { request: { [WARM_HEADER]: '1' } };
		visit(hook, '/w1', '<!doctype html> s1', warm);
		visit(hook, '/w2', '<!doctype html> s1', warm);
		visit(hook, '/w3', '<!doctype html> s1', warm);
		// A visitor's Home, already planned by the warm-up: it moves ahead, and a second visit keeps it there.
		expect(visit(hook, '/w3').header).toBe('pending');
		visit(hook, '/w3');
		answer({ key: 'key:/w1', html: 'css-w1' });
		expect(fake.workers[0]?.posted.map((run) => (run as { key: string }).key)).toEqual(['key:/w1', 'key:/w3']);
	});

	it('gives the next run of waiting pages a visitor’s place when a visitor waits for one of them', () => {
		fake.max = 3;
		const hook = boot() as Hook;
		const warm = { request: { [WARM_HEADER]: '1' } };
		visit(hook, '/p', '<!doctype html> s1', warm);
		visit(hook, '/q', '<!doctype html> s1', warm);
		// While /p runs: a warm-up page with something new waits; a visitor's page that it holds marks the wait as a
		// visitor's, and a visitor's page with more joins it.
		visit(hook, '/p', '<!doctype html> s2', warm);
		visit(hook, '/p', '<!doctype html> s2');
		visit(hook, '/p', '<!doctype html> s3');
		answer({ key: 'key:/p', html: 'css-one' });
		// The waiting pages' run goes before the warm-up's /q, planned earlier.
		expect(fake.workers[0]?.posted.at(-1)).toEqual({ key: 'key:/p', html: 'doc:s1+s2+s3' });
	});

	it('keeps a run of waiting warm-up pages behind what was planned before it', () => {
		const hook = boot() as Hook;
		const warm = { request: { [WARM_HEADER]: '1' } };
		visit(hook, '/p', '<!doctype html> s1', warm);
		visit(hook, '/q', '<!doctype html> s1', warm);
		visit(hook, '/p', '<!doctype html> s2', warm);
		answer({ key: 'key:/p', html: 'css-one' });
		expect(fake.workers[0]?.posted.at(-1)).toEqual({ key: 'key:/q', html: 'doc:s1' });
		answer({ key: 'key:/q', html: 'css-q' });
		expect(fake.workers[0]?.posted.at(-1)).toEqual({ key: 'key:/p', html: 'doc:s1+s2' });
	});

	it('starts a fresh worker after one fails, forgetting the work in flight', () => {
		const hook = boot() as Hook;
		visit(hook, '/a');
		fake.workers[0]?.listeners['error']?.(new Error('crashed'));
		expect(visit(hook, '/a').header).toBe('pending');
		expect(fake.workers).toHaveLength(2);
		expect(fake.workers[1]?.posted).toEqual([{ key: 'key:/a', html: 'doc:s1' }]);
	});

	it('ends the worker after five minutes with nothing to work out, and starts another for the next new page', () => {
		vi.useFakeTimers();
		const hook = boot() as Hook;
		visit(hook, '/a');
		// A run takes as long as it takes: the worker isn't ended while it has one.
		vi.advanceTimersByTime(2 * WORKER_QUIET_MS);
		answer({ key: 'key:/a', html: 'css-a' });
		vi.advanceTimersByTime(WORKER_QUIET_MS - 1);
		// A new page in the last moment: the five minutes begin again after it.
		visit(hook, '/b');
		answer({ key: 'key:/b', html: 'css-b' });
		vi.advanceTimersByTime(WORKER_QUIET_MS - 1);
		expect(fake.workers[0]?.terminate).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(fake.workers[0]?.terminate).toHaveBeenCalledTimes(1);
		// The answers stay, and a page with something new gets a worker of its own.
		expect(visit(hook, '/a')).toEqual({ header: 'inlined', body: '<!doctype html>inlined:css-a' });
		visit(hook, '/c');
		expect(fake.workers).toHaveLength(2);
		expect(fake.workers[1]?.posted).toEqual([{ key: 'key:/c', html: 'doc:s1' }]);
		// One that failed on its own meanwhile needs no ending.
		answer({ key: 'key:/c', html: 'css-c' });
		fake.workers[1]?.listeners['error']?.(new Error('crashed'));
		vi.advanceTimersByTime(WORKER_QUIET_MS);
		expect(fake.workers[1]?.terminate).not.toHaveBeenCalled();
	});
});

describe('with answers shared by every copy (F-SHARED-CSS)', () => {
	const sharedBoot = () => {
		fake.store = { token: 'shop-key', baseUrl: 'http://api:4000' };
		const hook = boot() as Hook;
		return { hook, shared: fake.shared as NonNullable<typeof fake.shared> };
	};

	it('keeps each copy to its own answers without the key', () => {
		boot();
		expect(fake.shared).toBeNull();
	});

	it('asks the store about a page its answer does not cover, as this copy', () => {
		const { hook, shared } = sharedBoot();
		expect(shared.holder).toBe('copy-1');
		expect(visit(hook, '/p', '<!doctype html> s1').header).toBe('pending');
		expect(shared.misses).toEqual([['key:/p', '<!doctype html> s1', { body: 's1', shape: new Set(['s1']) }, true]]);
		expect(fake.workers).toHaveLength(0);
	});

	it('inlines a shared answer for the pages it covers, and keeps the stylesheets of others once it is full', () => {
		const { hook, shared } = sharedBoot();
		shared.hooks.answer('key:/p', { css: 'css-shared', shape: new Set(['s1']), full: false });
		expect(visit(hook, '/p', '<!doctype html> s1')).toEqual({
			header: 'inlined',
			body: '<!doctype html>inlined:css-shared',
		});
		expect(visit(hook, '/p', '<!doctype html> s2').header).toBe('pending');
		shared.hooks.answer('key:/p', { css: 'css-shared', shape: new Set(['s1']), full: true });
		expect(visit(hook, '/p', '<!doctype html> s2').header).toBe('uncovered');
		// It keeps no more answers than its limit.
		for (let index = 0; index < 40; index += 1) {
			shared.hooks.answer(`key:/k${index}`, { css: 'c', shape: new Set(), full: false });
		}
		expect(visit(hook, '/p', '<!doctype html> s1').header).toBe('pending');
	});

	it('works a shared run out in its worker, apart from its own runs, and hands the CSS back', async () => {
		const { shared } = sharedBoot();
		const css = shared.hooks.run('key:/p', 'doc:s1+s2', false);
		const [worker] = fake.workers;
		expect(worker?.posted).toEqual([{ key: 'shared|key:/p', html: 'doc:s1+s2' }]);
		answer({ key: 'shared|key:/p', html: 'css-run' });
		await expect(css).resolves.toBe('css-run');
		// A failed run hands back nothing, and so does a worker that stops.
		const failed = shared.hooks.run('key:/p', 'doc:s3', true);
		answer({ key: 'shared|key:/p', error: 'Beasties failed' });
		await expect(failed).resolves.toBe('');
		const lost = shared.hooks.run('key:/q', 'doc:s4', true);
		worker?.listeners['error']?.(new Error('crashed'));
		await expect(lost).resolves.toBe('');
	});

	it('works a page out on its own when the store does not answer, never building on a shared answer', () => {
		const { hook, shared } = sharedBoot();
		shared.hooks.answer('key:/p', { css: 'css-shared', shape: new Set(['s1']), full: false });
		shared.hooks.alone('key:/p', '<!doctype html> s2', { body: 's2', shape: new Set(['s2']) }, true);
		expect(fake.workers[0]?.posted).toEqual([{ key: 'key:/p', html: 'doc:s2' }]);
		// A page that comes while that run works waits for the next one, as without a store.
		shared.hooks.alone('key:/p', '<!doctype html> s3', { body: 's3', shape: new Set(['s3']) }, false);
		answer({ key: 'key:/p', html: 'css-own' });
		expect(fake.workers[0]?.posted.at(-1)).toEqual({ key: 'key:/p', html: 'doc:s2+s3' });
		expect(visit(hook, '/p', '<!doctype html> s2').header).toBe('inlined');
	});
});
