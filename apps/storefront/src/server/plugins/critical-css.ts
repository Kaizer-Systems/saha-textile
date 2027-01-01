import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Worker } from 'node:worker_threads';

import { type H3Event, getRequestHeader, getRequestURL, getResponseStatus, setResponseHeader } from 'h3';

import {
	BEASTIES_OPTIONS,
	MAX_SAMPLES,
	addedStyles,
	covers,
	criticalKey,
	fontPreloads,
	inlineCritical,
	pageShape,
	preloadedFontsOnly,
	sampleBody,
	samplesDocument,
	stylesheetLinks,
	warmPaths,
	warmSitemapFiles,
} from '../critical-css';
import { SharedAnswers } from '../critical-css-shared';
import { COPY_HOLDER, CriticalCssStoreClient, criticalCssStoreSettings } from '../critical-css-store';
import { pageQueue } from '../page-queue';

/** The worker ends after this long with nothing to work out, and with it the memory it holds; the next new page starts another. */
export const WORKER_QUIET_MS = 5 * 60_000;
/** At most this many answers are kept (page type × language × stylesheet set; a handful in practice). */
const MAX_ENTRIES = 32;

/** How long after a start the shop opens its own pages to work out its answers. */
export const WARM_START_MS = 1500;
/** Between tries while its sitemap is not answering yet (the API still starting). */
export const WARM_RETRY_MS = 5000;
/** Tries for the sitemap: two minutes in all. */
export const WARM_TRIES = 24;
/** Between the pages it opens, so its own rendering never crowds out a shopper's request. */
export const WARM_GAP_MS = 200;
/**
 * While a shopper's page is being drawn or waits for its turn, the warm-up looks again this often before it opens its
 * next page: it opens its pages in the copy's quiet moments only, so after a start (a release, a restart) a copy that
 * already has shoppers serves them first. Their own visits start the runs their pages need meanwhile.
 */
export const WARM_QUIET_MS = 250;
/** Home's answers come first; the longer lists wait for them at most this long. */
export const WARM_HOME_LIMIT_MS = 60_000;
/** Both colour modes: a dark page links one more stylesheet, so its answer is its own. */
const WARM_MODES = ['', 'st_theme=dark'] as const;
/**
 * Marks the shop's own warm-up requests, so a visitor's page is worked out before them. A visitor who sends it only
 * puts their own page behind the warm-up's.
 */
export const WARM_HEADER = 'x-st-warm-up';

/** Nitro's in-process request: the page goes through the shop's own handlers and this plugin's hook. */
type LocalFetch = (
	path: string,
	init?: { headers?: Record<string, string> },
) => Promise<{ status: number; text(): Promise<string> }>;

/**
 * One answer: its CSS, and the shapes and sample bodies it was worked out from. It lasts as long as the build: its key
 * holds the stylesheets' hashed names, and new content is handled by the shape check, not by time.
 */
interface Entry {
	css: string;
	shape: Set<string>;
	samples: string[];
	/** From the shared store: its samples live there, so a run of this copy's own never builds on it. */
	shared?: { full: boolean };
}

interface Work {
	input: string;
	shape: Set<string>;
	samples: string[];
	/** A visitor is waiting for it (not only the warm-up): it goes to the worker first. */
	visitor: boolean;
	/** A run for the shared store: its CSS goes back to it ('' when the worker failed), not into this copy's answers. */
	done?: (css: string) => void;
}

/** One page's sample: its body for the document Beasties reads, and its shape. */
interface Sample {
	body: string;
	shape: Set<string>;
}

/** Pages that came while their answer was being worked out, and the newest one's HTML for the document's head. */
interface Queue {
	html: string;
	samples: Sample[];
	visitor: boolean;
}

/**
 * The worker that runs Beasties, off the request path: it reads the stylesheets from the shop's public folder and
 * answers with the CSS a page's elements need. One worker, one page at a time, so a burst of new pages after a
 * release costs one core, never the requests being served.
 *
 * It runs at the lowest CPU priority (`WORKER_NICENESS`), so it only uses the time the page draws leave over. On a
 * server a copy shares its cores with the other copies, the API and the database, and a worker at full priority took
 * half of them for minutes after every start and after every crowd that brought new page shapes, which kept every page
 * slow long after the crowd had gone (load-test finding L-07). Linux gives each thread its own priority, so this lowers
 * the worker's thread only; elsewhere (a Mac running the shop) it would lower the whole process, so it is left alone.
 */
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
if (workerData.niceness !== null) {
	try {
		require('node:os').setPriority(workerData.niceness);
	} catch {
		// A server that refuses it keeps the worker at its usual priority; the CSS is the same.
	}
}
const { createRequire } = require('node:module');
const load = createRequire(workerData.base);
const mod = load('beasties');
const Beasties = mod.default ?? mod;
const beasties = new Beasties({ ...workerData.options, path: workerData.publicDir, publicPath: '/' });
parentPort.on('message', async ({ key, html }) => {
	try {
		parentPort.postMessage({ key, html: await beasties.process(html) });
	} catch (error) {
		parentPort.postMessage({ key, error: String(error) });
	}
});
`;

/** The worker thread's niceness on Linux: the lowest priority there is. */
export const WORKER_NICENESS = 19;

/** The niceness the worker sets for its own thread, or null where a thread has no priority of its own. */
export function workerNiceness(platform: string = process.platform): number | null {
	return platform === 'linux' ? WORKER_NICENESS : null;
}

/** The shop's public folder next to the built server (`dist/analog/public`), or null when it cannot be found. */
function publicDir(): string | null {
	const entry = process.argv[1];
	if (!entry) return null;
	const candidate = join(dirname(entry), '..', 'public');
	return existsSync(candidate) ? candidate : null;
}

interface NitroAppLike {
	hooks: { hook(name: 'beforeResponse', fn: (event: H3Event, response: { body?: unknown }) => void): void };
	localFetch?: LocalFetch;
}

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * Critical CSS for server-drawn pages (see `../critical-css.ts`). A page with no answer yet is sent as drawn and its
 * critical CSS is worked out in the worker; later visits get it inlined, with the full stylesheets loading without
 * blocking the first paint. Pages that take no part, and every non-HTML answer, pass untouched.
 *
 * Pages with something new that arrive while their type's answer is being worked out wait, and all of them join the
 * next run at once, so a burst of new pages costs two or three runs, not one per page: each run reads every sample,
 * and one run per page made the work grow with the square of the samples (2 Dec 2026: over 13 minutes of a full core).
 *
 * The worker gets one run at a time, and a run a visitor waits for goes before the warm-up's. The warm-up keeps the
 * worker busy for minutes after a start (a saree page's run with 16 samples takes about 35 s), and a visitor's Home
 * waited behind every run already handed over (5 Dec 2026: Home pending over a minute after a start in CI). Now it
 * waits for the one run in progress at most.
 *
 * The answers live in this copy's memory, so each copy works out its own right after it starts (a release, a restart,
 * a crash): it opens its own Home, category pages and saree pages in each language and both colour modes, in process,
 * a moment apart. Real visitors then get the first-screen styles from the first visit (2 Dec 2026: the first visitor
 * after a restart, on a very slow line, waited 13.9 s for a first paint instead of 1.4 s). A release step could only
 * reach one of the two copies Nginx shares requests between.
 */
export default function criticalCss(nitroApp: NitroAppLike): void {
	const folder = publicDir();
	if (!folder || process.env['ST_CRITICAL_CSS'] === 'off') return;
	// The shared store's settings are read at start, so a wrong address stops the start.
	const storeSettings = criticalCssStoreSettings();
	const cache = new Map<string, Entry>();
	const pending = new Map<string, Work>();
	const waiting = new Map<string, Queue>();
	/** Runs planned but not yet with the worker, in the order they came. */
	const order: Array<{ key: string; job: Work }> = [];
	/** The worker has a run now. */
	let busy = false;
	let worker: Worker | null = null;
	/** Ends a worker that has had no run for a while. */
	let quiet: NodeJS.Timeout | undefined;

	/** Plans a run. Only called for a key with no run planned or in progress (the page waits otherwise). */
	const work = (key: string, job: Work) => {
		pending.set(key, job);
		order.push({ key, job });
		next();
	};

	/** Hands the worker its next run once it is free: the first one a visitor waits for, else the oldest. */
	const next = () => {
		if (busy) return;
		clearTimeout(quiet);
		if (order.length === 0) {
			quiet = setTimeout(() => {
				void worker?.terminate();
				worker = null;
			}, WORKER_QUIET_MS).unref();
			return;
		}
		const first = order.findIndex((run) => run.job.visitor);
		const [run] = order.splice(Math.max(first, 0), 1) as [{ key: string; job: Work }];
		busy = true;
		worker ??= (() => {
			const started = new Worker(WORKER_SOURCE, {
				eval: true,
				workerData: {
					base: import.meta.url,
					publicDir: folder,
					options: BEASTIES_OPTIONS,
					niceness: workerNiceness(),
				},
			});
			started.unref();
			started.on('message', (answer: { key: string; html?: string; error?: string }) => {
				busy = false;
				const job = pending.get(answer.key);
				pending.delete(answer.key);
				const css =
					answer.html && job
						? preloadedFontsOnly(addedStyles(job.input, answer.html), fontPreloads(job.input))
						: '';
				if (job?.done) {
					job.done(css);
					next();
					return;
				}
				if (job && css) {
					cache.set(answer.key, { css, shape: job.shape, samples: job.samples });
					while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
				}
				// The pages that came meanwhile join the next run, all at once.
				const queued = waiting.get(answer.key);
				waiting.delete(answer.key);
				if (queued) start(answer.key, queued.html, cache.get(answer.key), queued.samples, queued.visitor);
				next();
			});
			started.on('error', () => {
				worker = null;
				busy = false;
				// A shared run waiting for this worker learns it failed, so its key may ask the store again later.
				for (const job of pending.values()) job.done?.('');
				order.length = 0;
				pending.clear();
				waiting.clear();
			});
			return started;
		})();
		worker.postMessage({ key: run.key, html: run.job.input });
	};

	/** A run from an answer's samples (none yet: from nothing) and new pages, up to `MAX_SAMPLES` of them in all. */
	const start = (key: string, html: string, base: Entry | undefined, extra: readonly Sample[], visitor: boolean) => {
		const samples = [...(base?.samples ?? [])];
		const shape = new Set(base?.shape ?? []);
		for (const sample of extra) {
			if (samples.length >= MAX_SAMPLES) break;
			if (covers(shape, sample.shape)) continue;
			samples.push(sample.body);
			for (const part of sample.shape) shape.add(part);
		}
		if (samples.length === (base?.samples.length ?? 0)) return;
		work(key, { input: samplesDocument(html, samples), shape, samples, visitor });
	};

	/** This copy's own way, without the store: a run from its own samples, or the next run for a page that waits. */
	const alone = (key: string, html: string, sample: Sample, visitor: boolean) => {
		const entry = cache.get(key);
		const running = pending.get(key);
		if (!running) {
			start(key, html, entry?.shared ? undefined : entry, [sample], visitor);
			return;
		}
		// Its answer is being worked out: the page waits for the next run, unless that run (moved ahead for a
		// visitor) or another waiting page already holds everything on it.
		if (covers(running.shape, sample.shape)) {
			running.visitor ||= visitor;
			return;
		}
		const queued = waiting.get(key) ?? { html, samples: [], visitor: false };
		queued.visitor ||= visitor;
		waiting.set(key, queued);
		if (queued.samples.some((other) => covers(other.shape, sample.shape))) return;
		queued.html = html;
		queued.samples.push(sample);
	};

	/** The answers every copy shares through the API, when this copy has the key for it (F-SHARED-CSS). */
	const shared = storeSettings
		? new SharedAnswers(
				new CriticalCssStoreClient(storeSettings),
				{
					// A key of its own in the worker's list, so it never meets this copy's run for the same page type; one
					// shared run per page type at a time, as the store asks one at a time.
					run: (key, input, visitor) =>
						new Promise<string>((done) =>
							work(`shared|${key}`, { input, shape: new Set(), samples: [], visitor, done }),
						),
					answer: (key, answer) => {
						cache.set(key, {
							css: answer.css,
							shape: answer.shape,
							samples: [],
							shared: { full: answer.full },
						});
						while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
					},
					alone,
				},
				COPY_HOLDER,
			)
		: null;

	nitroApp.hooks.hook('beforeResponse', (event, response) => {
		if (event.method !== 'GET' || typeof response.body !== 'string') return;
		// Only real pages: a not-found or gone page must never become a sample of its type's answer.
		if (getResponseStatus(event) !== 200) return;
		const html = response.body;
		if (!html.startsWith('<!') && !html.startsWith('<html')) return;
		const links = stylesheetLinks(html);
		const key = criticalKey(getRequestURL(event).pathname, links, html);
		if (!key) return;
		const entry = cache.get(key);
		const shape = pageShape(html);
		if (entry && covers(entry.shape, shape)) {
			response.body = inlineCritical(html, entry.css, links);
			setResponseHeader(event, 'x-st-critical', 'inlined');
			return;
		}
		// Something on this page is new to the answer: it keeps its blocking stylesheets, and its shape joins the
		// samples, until the answer holds MAX_SAMPLES shapes.
		if ((entry?.samples.length ?? 0) >= MAX_SAMPLES || entry?.shared?.full) {
			setResponseHeader(event, 'x-st-critical', 'uncovered');
			return;
		}
		setResponseHeader(event, 'x-st-critical', 'pending');
		const visitor = !getRequestHeader(event, WARM_HEADER);
		const sample = { body: sampleBody(html), shape };
		if (shared) shared.miss(key, html, sample, visitor);
		else alone(key, html, sample, visitor);
	});

	const localFetch = nitroApp.localFetch;
	if (!localFetch || process.env['ST_CRITICAL_CSS_WARM'] === 'off') return;
	const open = (path: string, headers: Record<string, string> = {}) =>
		localFetch(path, { headers: { ...headers, [WARM_HEADER]: '1' } })
			.then(async (answer) => (answer.status === 200 ? answer.text() : ''))
			.catch(() => '');
	const warm = async () => {
		let sitemap = '';
		for (let tries = 0; tries < WARM_TRIES && !sitemap.includes('<loc>'); tries += 1) {
			if (tries) await pause(WARM_RETRY_MS);
			sitemap = await open('/sitemap.xml');
		}
		// A long catalogue's sitemap names its files; the pages are in those.
		let listed = sitemap;
		for (const file of warmSitemapFiles(sitemap)) listed += await open(file);
		const { homes, rest } = warmPaths(listed);
		if (homes.length + rest.length === 0) {
			console.warn(
				'critical CSS: no sitemap after two minutes; pages are worked out on their first visits instead',
			);
			return;
		}
		const shoppersServed = () => {
			const counts = pageQueue()?.counts();
			return !!counts && counts.drawing + counts.waiting > 0;
		};
		const openAll = async (paths: readonly string[]) => {
			for (const path of paths) {
				for (const cookie of WARM_MODES) {
					while (shoppersServed()) await pause(WARM_QUIET_MS);
					await open(path, cookie ? { cookie } : {});
					await pause(WARM_GAP_MS);
				}
			}
		};
		// Most visits start at Home: its answers are worked out first, before the longer lists queue behind them.
		await openAll(homes);
		const until = Date.now() + WARM_HOME_LIMIT_MS;
		while ((pending.size > 0 || waiting.size > 0) && Date.now() < until) await pause(250);
		await openAll(rest);
	};
	setTimeout(() => void warm(), WARM_START_MS);
}
