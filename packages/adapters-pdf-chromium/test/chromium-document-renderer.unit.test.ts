import { DocumentRenderError, type DocumentRenderRequest } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChromiumDocumentRenderer, type OtherWork } from '../src/chromium-document-renderer';
import { type ContainerMemory, containerMemory } from '../src/container-memory';

const { launch } = vi.hoisted(() => ({ launch: vi.fn() }));
vi.mock('playwright-core', () => ({ chromium: { launch } }));

/**
 * The thread that watches the memory, on this one's timers: it looks every 20 ms while a document is drawn, and ends the browser
 * by its process group. What the real one does is tested in memory-watch.test.ts, and with a real browser beside this file.
 */
const { watches } = vi.hoisted(() => ({
	watches: [] as Array<{
		groups: readonly number[];
		over: boolean;
		deaf: boolean;
		blind: boolean;
		look: () => void;
		stop: (why: Error) => void;
	}>,
}));
vi.mock('../src/memory-watch', () => ({
	MemoryWatch: class {
		over = false;
		/** The news that the browser was ended doesn't reach the main thread. */
		deaf = false;
		private held = 0;
		private looking: NodeJS.Timeout | undefined;
		private tell: () => void = () => undefined;
		/** The thread fails: from then on nobody watches. */
		stop: (why: Error) => void = () => undefined;
		readonly ended = new Promise<void>((resolve, reject) => {
			this.tell = resolve;
			this.stop = reject;
		});
		constructor(
			private readonly memory: ContainerMemory,
			readonly groups: readonly number[],
		) {
			watches.push(this);
			this.ended.catch(() => undefined);
		}
		drawing() {
			this.looking = setInterval(() => this.look(), 20);
			return () => clearInterval(this.looking);
		}
		/** One look, which the real thread takes whatever the main thread does. */
		look() {
			const held = this.memory.held();
			if (held <= this.memory.mark) return;
			clearInterval(this.looking);
			this.held = held;
			for (const group of this.groups) process.kill(-group, 'SIGKILL');
			if (!this.deaf) this.tell();
		}
		full = () => (this.held ? { memory: this.memory, held: this.held } : null);
		/** Ended because the memory's figures could not be read. */
		blind = false;
		hasEnded = () => this.blind || this.held > 0;
		end() {
			this.over = true;
		}
	},
}));

const origin = 'https://document.render.invalid';
const bytes = Buffer.from('%PDF-test');
const config = { timeoutMs: 5_000, idleCloseMs: 200, concurrency: 1, memory: null };
const request: DocumentRenderRequest = {
	html: '<p>Receipt</p>',
	kind: 'receipt',
	title: 'Receipt',
	author: 'Saha Textile',
	assets: [{ path: 'receipt style.css', contentType: 'text/css', data: Buffer.from('p{color:black}') }],
	page: { size: 'A4', landscape: false, marginMm: { top: 1, right: 2, bottom: 3, left: 4 } },
};

/** Work beside the documents, and what was held back and let on again, in order. */
const beside = (atWork: () => boolean, leavesNoRoom = () => false, said: string[] = []): OtherWork => ({
	atWork,
	leavesNoRoom,
	holdBack: (what) => {
		said.push(`hold back ${what}`);
		return () => void said.push(`let on ${what}`);
	},
});

const browserFixture = () => {
	const page = {
		pdf: vi.fn(async () => bytes),
		setDefaultTimeout: vi.fn(),
		goto: vi.fn(async () => undefined),
		evaluate: vi.fn(async (_asked: string) => 'loaded'),
		waitForTimeout: vi.fn(async (_ms: number) => undefined),
	};
	const context = {
		route: vi.fn(async (_pattern: string, _handle: unknown) => undefined),
		newPage: vi.fn(async () => page),
		close: vi.fn(async () => undefined),
	};
	const session = {
		send: vi.fn(async (_asked: string) => ({
			processInfo: [
				{ type: 'GPU', id: 41_003, cpuTime: 0 },
				{ type: 'browser', id: 41_001, cpuTime: 0 },
			],
		})),
		detach: vi.fn(async () => undefined),
	};
	const browser = {
		newBrowserCDPSession: vi.fn(async () => session),
		on: vi.fn((_event: string, _callback: () => void) => undefined),
		newContext: vi.fn(async () => context),
		close: vi.fn(async () => undefined),
	};
	launch.mockResolvedValue(browser);
	return { browser, context, page, session };
};

type AssetRequest = {
	request: () => { url: () => string };
	fulfill: (response: { status: number; contentType: string; body: string | Buffer }) => unknown;
	abort: (reason: string) => unknown;
};

function deferred<T>() {
	// The Promise executor sets both callbacks synchronously.
	let resolve!: (value: T) => void;
	let reject!: (reason: Error) => void;
	const promise = new Promise<T>((settle, refuse) => {
		resolve = settle;
		reject = refuse;
	});
	return { promise, resolve, reject };
}

beforeEach(() => {
	launch.mockReset();
	watches.length = 0;
});
afterEach(() => vi.useRealTimers());

describe('Chromium document renderer', () => {
	it('serves only the in-memory document and its named assets, with no browser scripting', async () => {
		const { browser, context, page } = browserFixture();
		const renderer = new ChromiumDocumentRenderer({
			...config,
			executablePath: '/chrome',
			channel: 'chrome',
			noSandbox: true,
		});
		await expect(renderer.renderPdf({ ...request, footerHtml: '<span>Tax invoice</span>' })).resolves.toEqual(
			new Uint8Array(bytes),
		);
		expect(launch).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				executablePath: '/chrome',
				channel: 'chrome',
				headless: true,
				args: expect.arrayContaining(['--no-sandbox']),
			}),
		);
		expect(browser.newContext).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				javaScriptEnabled: false,
				acceptDownloads: false,
				serviceWorkers: 'block',
			}),
		);
		expect(page.goto).toHaveBeenCalledExactlyOnceWith(`${origin}/`, {
			waitUntil: 'load',
			timeout: config.timeoutMs,
		});
		expect(page.pdf).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				format: 'A4',
				displayHeaderFooter: true,
				footerTemplate: '<span>Tax invoice</span>',
				margin: { top: '1mm', right: '2mm', bottom: '3mm', left: '4mm' },
			}),
		);
		const handle = context.route.mock.calls[0]?.[1] as (route: AssetRequest) => Promise<unknown>;
		const get = async (url: string) => {
			const route = { request: () => ({ url: () => url }), fulfill: vi.fn(), abort: vi.fn() };
			await handle(route);
			return route;
		};
		for (const path of ['/', '/index.html']) {
			const route = await get(`${origin}${path}`);
			expect(route.fulfill).toHaveBeenCalledExactlyOnceWith({
				status: 200,
				contentType: 'text/html; charset=utf-8',
				body: request.html,
			});
		}
		const asset = await get(`${origin}/receipt%20style.css`);
		expect(asset.fulfill).toHaveBeenCalledExactlyOnceWith({
			status: 200,
			contentType: 'text/css',
			body: Buffer.from('p{color:black}'),
		});
		for (const url of [`${origin}/missing.png`, 'https://cdn.example.test/logo.png']) {
			const route = await get(url);
			expect(route.abort).toHaveBeenCalledExactlyOnceWith('blockedbyclient');
			expect(route.fulfill).not.toHaveBeenCalled();
		}
		expect(context.close).toHaveBeenCalledTimes(1);
		await renderer.close();
		expect(browser.close).toHaveBeenCalledTimes(1);
	});

	it('queues renders at the concurrency limit, then closes the reused browser when idle', async () => {
		vi.useFakeTimers();
		const { browser, page } = browserFixture();
		const firstPdf = deferred<typeof bytes>();
		page.pdf.mockReturnValueOnce(firstPdf.promise);
		const renderer = new ChromiumDocumentRenderer(config);
		const first = renderer.renderPdf(request);
		const second = renderer.renderPdf(request);
		await vi.advanceTimersByTimeAsync(0);
		expect(browser.newContext).toHaveBeenCalledTimes(1);
		firstPdf.resolve(bytes);
		await Promise.all([first, second]);
		expect(browser.newContext).toHaveBeenCalledTimes(2);
		expect(launch).toHaveBeenCalledTimes(1);
		expect(page.pdf).toHaveBeenCalledWith(
			expect.objectContaining({ displayHeaderFooter: false, footerTemplate: '<span></span>' }),
		);
		await vi.advanceTimersByTimeAsync(config.idleCloseMs);
		expect(browser.close).toHaveBeenCalledTimes(1);
		await renderer.close();
	});

	it('retries a failed launch, restarts after a disconnect, and preserves a render error during cleanup', async () => {
		const { browser, context, page } = browserFixture();
		const renderer = new ChromiumDocumentRenderer(config);
		const launchError = new Error('browser could not launch');
		launch.mockRejectedValueOnce(launchError);
		await expect(renderer.renderPdf(request)).rejects.toBe(launchError);
		await renderer.renderPdf(request);
		browser.on.mock.calls[0]?.[1]();
		const renderError = new Error('print failed');
		page.pdf.mockRejectedValueOnce(renderError);
		context.close.mockRejectedValueOnce(new Error('context already stopped'));
		await expect(renderer.renderPdf(request)).rejects.toBe(renderError);
		expect(launch).toHaveBeenCalledTimes(3);
		browser.close.mockRejectedValueOnce(new Error('browser already stopped'));
		await expect(renderer.close()).resolves.toBeUndefined();
	});

	it('does not start the idle timer while another concurrent document is printing', async () => {
		vi.useFakeTimers();
		const { browser, page } = browserFixture();
		const secondPdf = deferred<typeof bytes>();
		page.pdf.mockResolvedValueOnce(bytes).mockReturnValueOnce(secondPdf.promise);
		const renderer = new ChromiumDocumentRenderer({ ...config, concurrency: 2 });
		const first = renderer.renderPdf(request);
		const second = renderer.renderPdf(request);
		await vi.advanceTimersByTimeAsync(config.idleCloseMs);
		await first;
		expect(browser.close).not.toHaveBeenCalled();
		secondPdf.resolve(bytes);
		await second;
		await vi.advanceTimersByTimeAsync(config.idleCloseMs);
		expect(browser.close).toHaveBeenCalledTimes(1);
	});

	it('draws a certain amount with one browser, and the next document gets a new one', async () => {
		const old = browserFixture();
		const renderer = new ChromiumDocumentRenderer({ ...config, idleCloseMs: 60_000 });
		const large = { ...request, html: '<i></i>'.repeat(15_000) };
		await renderer.renderPdf(large);
		await renderer.renderPdf(large);
		expect(launch).toHaveBeenCalledTimes(1);
		expect(old.browser.close).not.toHaveBeenCalled();
		const next = browserFixture();
		await renderer.renderPdf(request);
		await renderer.renderPdf(request);
		expect(old.browser.close).toHaveBeenCalledTimes(1);
		expect(launch).toHaveBeenCalledTimes(2);
		expect(next.browser.newContext).toHaveBeenCalledTimes(2);
		await renderer.close();
	});

	it('never takes a browser away from a document that is being drawn in it', async () => {
		const old = browserFixture();
		const renderer = new ChromiumDocumentRenderer({ ...config, idleCloseMs: 60_000, concurrency: 2 });
		const printed = deferred<typeof bytes>();
		old.page.pdf.mockReturnValueOnce(printed.promise);
		const long = renderer.renderPdf({ ...request, html: '<i></i>'.repeat(30_000) });
		await renderer.renderPdf(request);
		expect(old.browser.close).not.toHaveBeenCalled();
		printed.resolve(bytes);
		await expect(long).resolves.toEqual(new Uint8Array(bytes));
		browserFixture();
		await renderer.renderPdf(request);
		expect(old.browser.close).toHaveBeenCalledTimes(1);
		expect(launch).toHaveBeenCalledTimes(2);
		await renderer.close();
	});

	it('can close while the browser is starting, even if that launch fails', async () => {
		const { browser } = browserFixture();
		const pending = deferred<typeof browser>();
		launch.mockReturnValueOnce(pending.promise);
		const renderer = new ChromiumDocumentRenderer(config);
		const launchError = new Error('launch interrupted');
		const rendered = expect(renderer.renderPdf(request)).rejects.toBe(launchError);
		await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
		const closed = renderer.close();
		pending.reject(launchError);
		await Promise.all([rendered, closed]);
		expect(browser.close).not.toHaveBeenCalled();
		await renderer.close();
	});

	it.each([
		['Protocol error (Page.printToPDF): Printing failed', 'document_too_large'],
		['page.pdf: Target crashed', 'document_too_large'],
		['page.goto: Page crashed', 'document_too_large'],
		['browserContext.newPage: Target page, context or browser has been closed', 'document_too_large'],
	])(
		'names a document the server had no memory for (%s), and starts the next one with a new browser',
		async (said, fault) => {
			const { browser, page } = browserFixture();
			const renderer = new ChromiumDocumentRenderer(config);
			page.pdf.mockRejectedValueOnce(new Error(said));
			const refused = renderer.renderPdf(request);
			await expect(refused).rejects.toBeInstanceOf(DocumentRenderError);
			await expect(refused).rejects.toMatchObject({ fault, message: fault });
			expect(browser.close).toHaveBeenCalledTimes(1);
			await expect(renderer.renderPdf(request)).resolves.toEqual(new Uint8Array(bytes));
			expect(launch).toHaveBeenCalledTimes(2);
			await renderer.close();
		},
	);

	it('ends a print that never ends when its time is up, lets the browser go, and draws the one waiting after it', async () => {
		vi.useFakeTimers();
		const { browser, page } = browserFixture();
		page.pdf.mockReturnValueOnce(new Promise<never>(() => undefined));
		// A browser that is out of memory may not close in peace either.
		browser.close.mockRejectedValueOnce(new Error('no answer'));
		const renderer = new ChromiumDocumentRenderer(config);
		const stuck = renderer.renderPdf(request);
		const said = expect(stuck).rejects.toMatchObject({ name: 'DocumentRenderError', fault: 'document_too_slow' });
		const next = renderer.renderPdf(request);
		await vi.advanceTimersByTimeAsync(config.timeoutMs - 1);
		expect(browser.close).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		await said;
		await expect(next).resolves.toEqual(new Uint8Array(bytes));
		expect(launch).toHaveBeenCalledTimes(2);
		await renderer.close();
	});

	it('prints only once every font the text asks for has come', async () => {
		const { page } = browserFixture();
		// The first font has come and lacks a character, so the next layout asks for another one.
		page.evaluate.mockResolvedValueOnce('loading').mockResolvedValueOnce('loading');
		const renderer = new ChromiumDocumentRenderer(config);
		await expect(renderer.renderPdf(request)).resolves.toEqual(new Uint8Array(bytes));
		expect(page.evaluate).toHaveBeenCalledTimes(3);
		expect(page.evaluate).toHaveBeenCalledWith(expect.stringContaining('document.fonts.status'));
		expect(page.waitForTimeout).toHaveBeenCalledTimes(2);
		const [loaded] = page.goto.mock.invocationCallOrder;
		const [asked] = page.evaluate.mock.invocationCallOrder;
		const [printed] = page.pdf.mock.invocationCallOrder;
		expect(loaded).toBeLessThan(asked as number);
		expect(page.evaluate.mock.invocationCallOrder[2]).toBeLessThan(printed as number);
		await renderer.close();
	});

	it('never prints a page whose fonts do not come: it ends when the time of a document is up', async () => {
		vi.useFakeTimers();
		const { browser, page } = browserFixture();
		let open = true;
		browser.close.mockImplementation(async () => void (open = false));
		page.evaluate.mockImplementation(async () => {
			if (!open) throw new Error('page.evaluate: Target page, context or browser has been closed');
			return 'loading';
		});
		page.waitForTimeout.mockImplementation((ms) => new Promise((done) => setTimeout(() => done(undefined), ms)));
		const renderer = new ChromiumDocumentRenderer(config);
		const said = expect(renderer.renderPdf(request)).rejects.toMatchObject({ fault: 'document_too_slow' });
		await vi.advanceTimersByTimeAsync(config.timeoutMs);
		await said;
		const asked = page.evaluate.mock.calls.length;
		await vi.advanceTimersByTimeAsync(config.timeoutMs);
		expect(page.evaluate.mock.calls.length).toBeLessThanOrEqual(asked + 1);
		expect(page.pdf).not.toHaveBeenCalled();
		expect(browser.close).toHaveBeenCalledTimes(1);
	});

	it('calls a page that took too long to load too slow, and leaves what is no error as it came', async () => {
		const { browser, page } = browserFixture();
		const renderer = new ChromiumDocumentRenderer(config);
		page.goto.mockRejectedValueOnce(
			Object.assign(new Error('page.goto: Timeout 5000ms exceeded.'), { name: 'TimeoutError' }),
		);
		await expect(renderer.renderPdf(request)).rejects.toMatchObject({ fault: 'document_too_slow' });
		expect(browser.close).toHaveBeenCalledTimes(1);
		page.pdf.mockRejectedValueOnce('stopped');
		await expect(renderer.renderPdf(request)).rejects.toBe('stopped');
		expect(browser.close).toHaveBeenCalledTimes(1);
		await renderer.close();
	});

	describe('in a container that is nearly full', () => {
		const MB = 1024 * 1024;
		const memory = (held: () => number) => ({ folder: '', limit: 1024 * MB, mark: 800 * MB, held });
		const kill = vi.spyOn(process, 'kill');
		beforeEach(() => void kill.mockReset().mockReturnValue(true));
		afterAll(() => kill.mockRestore());

		it('ends the browser and all its parts at once, names the document too large, and draws the next one', async () => {
			vi.useFakeTimers();
			const { browser, page } = browserFixture();
			let held = 430 * MB;
			page.pdf.mockReturnValueOnce(new Promise<never>(() => undefined));
			const renderer = new ChromiumDocumentRenderer({ ...config, memory: memory(() => held) });
			const said = expect(renderer.renderPdf(request)).rejects.toMatchObject({
				fault: 'document_too_large',
				detail: '812 of 1024 MB held, the mark is 800 MB',
			});
			const next = renderer.renderPdf(request);
			await vi.advanceTimersByTimeAsync(1_000);
			held = 800 * MB;
			await vi.advanceTimersByTimeAsync(1_000);
			expect(kill).not.toHaveBeenCalled();
			held = 812 * MB;
			browser.close.mockImplementationOnce(async () => void (held = 250 * MB));
			await vi.advanceTimersByTimeAsync(100);
			await said;
			expect(kill).toHaveBeenCalledExactlyOnceWith(-41_001, 'SIGKILL');
			await expect(next).resolves.toEqual(new Uint8Array(bytes));
			expect(launch).toHaveBeenCalledTimes(2);
			// The new browser has a watch of its own, told its process group before anything is drawn.
			expect(watches).toMatchObject([
				{ groups: [41_001], over: true },
				{ groups: [41_001], over: false },
			]);
			// Each of them is ended once: the first by its watch, the second when it had been idle.
			expect(kill).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(5_000);
			expect(kill).toHaveBeenCalledTimes(2);
		});

		it('draws a document again that lacked room beside other work, once there is more room than it had taken', async () => {
			vi.useFakeTimers();
			const { page } = browserFixture();
			// The worker at rest, a photo being made beside it, and what the document takes of the rest.
			let photo = 0;
			let paper = 0;
			kill.mockImplementation(() => {
				paper = 0;
				return true;
			});
			page.pdf.mockReturnValueOnce(new Promise<never>(() => undefined));
			const renderer = new ChromiumDocumentRenderer({
				...config,
				timeoutMs: 10_000,
				memory: memory(() => (240 + photo + paper) * MB),
				others: beside(() => photo > 0),
			});
			const drawn = renderer.renderPdf(request);
			await vi.advanceTimersByTimeAsync(100);
			[photo, paper] = [430, 160];
			await vi.advanceTimersByTimeAsync(3_000);
			expect(kill).toHaveBeenCalledTimes(1);
			// 160 MB were not enough for it, and the photo leaves 130: it waits.
			expect(page.pdf).toHaveBeenCalledTimes(1);
			photo = 290;
			await vi.advanceTimersByTimeAsync(100);
			await expect(drawn).resolves.toEqual(new Uint8Array(bytes));
			expect(page.pdf).toHaveBeenCalledTimes(2);
			expect(kill).toHaveBeenCalledTimes(1);
			await renderer.close();
		});

		it('draws it again also when this thread was held up from the start until the other work was done', async () => {
			vi.useFakeTimers();
			const { page } = browserFixture();
			const printed = deferred<typeof bytes>();
			page.pdf.mockReturnValueOnce(printed.promise);
			let photo = true;
			let held = 430;
			const renderer = new ChromiumDocumentRenderer({
				...config,
				memory: memory(() => held * MB),
				others: beside(() => photo),
			});
			const drawn = renderer.renderPdf(request);
			// The document is being drawn, and no timer here has had its turn yet: the thread ends the browser meanwhile.
			await vi.advanceTimersByTimeAsync(0);
			expect(page.pdf).toHaveBeenCalledTimes(1);
			held = 850;
			watches[0]?.look();
			[photo, held] = [false, 250];
			printed.reject(new Error('page.pdf: Target page, context or browser has been closed'));
			await vi.advanceTimersByTimeAsync(1_000);
			await expect(drawn).resolves.toEqual(new Uint8Array(bytes));
			expect(page.pdf).toHaveBeenCalledTimes(2);
			await renderer.close();
		});

		it('names a document too large that finds too little room also when it is alone, whatever ran beside it before', async () => {
			vi.useFakeTimers();
			const { page } = browserFixture();
			let photo = true;
			let held = 240;
			kill.mockImplementation(() => {
				held = 240;
				return true;
			});
			page.pdf.mockImplementation(async () => {
				held = 820;
				return new Promise<never>(() => undefined);
			});
			const renderer = new ChromiumDocumentRenderer({
				...config,
				memory: memory(() => held * MB),
				others: beside(() => photo),
			});
			const said = expect(renderer.renderPdf(request)).rejects.toMatchObject({
				name: 'DocumentRenderError',
				fault: 'document_too_large',
			});
			await vi.advanceTimersByTimeAsync(1_000);
			// 580 MB were not enough and there would be 560 at most: it isn't tried until the other work is done.
			expect(page.pdf).toHaveBeenCalledTimes(1);
			photo = false;
			await vi.advanceTimersByTimeAsync(1_000);
			await said;
			expect(page.pdf).toHaveBeenCalledTimes(2);
		});

		it.each([
			['prints then', 700, null],
			['is too large then as well', 840, 'document_too_large'],
		])(
			'draws a document once more in a new browser when it had an old one to itself: %s',
			async (_what, anew, fault) => {
				vi.useFakeTimers();
				const { page } = browserFixture();
				// Node's own clean-up, which the worker is started with (`--expose-gc`), runs in between.
				const cleaned = vi.fn(() => expect(page.pdf).toHaveBeenCalledTimes(2));
				vi.stubGlobal('gc', cleaned);
				// What a browser keeps of the papers it has drawn is what this one lacks: 826 MB with it, less in a new browser.
				let held = 240;
				kill.mockImplementation(() => {
					held = 240;
					return true;
				});
				const renderer = new ChromiumDocumentRenderer({ ...config, memory: memory(() => held * MB) });
				await expect(renderer.renderPdf(request)).resolves.toEqual(new Uint8Array(bytes));
				page.pdf
					.mockImplementationOnce(async () => {
						held = 826;
						return new Promise<never>(() => undefined);
					})
					.mockImplementationOnce(async () => {
						held = anew;
						return fault ? new Promise<never>(() => undefined) : bytes;
					});
				const drawn = renderer.renderPdf(request);
				const said = fault
					? expect(drawn).rejects.toMatchObject({ fault })
					: expect(drawn).resolves.toEqual(new Uint8Array(bytes));
				await vi.advanceTimersByTimeAsync(1_000);
				await said;
				expect(launch).toHaveBeenCalledTimes(2);
				expect(page.pdf).toHaveBeenCalledTimes(3);
				expect(cleaned).toHaveBeenCalledTimes(1);
				vi.unstubAllGlobals();
				await renderer.close();
			},
		);

		it('waits for a photo that leaves it no room, also when that holds hardly any memory yet, and has its whole time then', async () => {
			vi.useFakeTimers();
			const { browser, page } = browserFixture();
			let photo = true;
			const said: string[] = [];
			const renderer = new ChromiumDocumentRenderer({
				...config,
				waitMs: 3_000,
				memory: memory(() => 240 * MB),
				others: beside(
					() => photo,
					() => photo,
					said,
				),
			});
			page.pdf.mockImplementationOnce(async () => {
				await new Promise((wait) => setTimeout(wait, config.timeoutMs - 200));
				return bytes;
			});
			const drawn = renderer.renderPdf(request);
			await vi.advanceTimersByTimeAsync(2_900);
			expect(browser.newContext).not.toHaveBeenCalled();
			expect(said).toEqual(['hold back large']);
			photo = false;
			await vi.advanceTimersByTimeAsync(config.timeoutMs);
			await expect(drawn).resolves.toEqual(new Uint8Array(bytes));
			expect(said).toEqual(['hold back large', 'let on large']);
			await renderer.close();
		});

		it.each([
			['the photo keeps the room to the end', 60_000, 0],
			['it could be drawn only at the end', 7_000, 1],
		])('says it took too long while the API still listens: %s', async (_what, over, begun) => {
			vi.useFakeTimers();
			const { browser, page } = browserFixture();
			const said: string[] = [];
			const from = performance.now();
			const photo = () => performance.now() - from < over;
			page.pdf.mockReturnValueOnce(new Promise<never>(() => undefined));
			const renderer = new ChromiumDocumentRenderer({
				...config,
				waitMs: 3_000,
				memory: memory(() => 240 * MB),
				others: beside(photo, photo, said),
			});
			const answer = expect(renderer.renderPdf(request)).rejects.toMatchObject({ fault: 'document_too_slow' });
			await vi.advanceTimersByTimeAsync(config.timeoutMs + 3_000 + 50);
			await answer;
			expect(browser.newContext).toHaveBeenCalledTimes(begun);
			expect(said).toEqual(['hold back large', 'let on large']);
		});

		it('waits for a large photo that is let in as the paper before it ends, also before the photo’s work has begun', async () => {
			vi.useFakeTimers();
			const { page } = browserFixture();
			// The photo waits for the first paper. It is let in at once then, and counts as at work only a moment later.
			let inTheRoom = false;
			let atWork = false;
			const renderer = new ChromiumDocumentRenderer({
				...config,
				waitMs: 3_000,
				memory: memory(() => 240 * MB),
				others: {
					atWork: () => atWork,
					leavesNoRoom: () => inTheRoom,
					holdBack: () => () => {
						if (page.pdf.mock.calls.length > 1) return;
						inTheRoom = true;
						setTimeout(() => (atWork = true), 5);
						setTimeout(() => (inTheRoom = atWork = false), 2_000);
					},
				},
			});
			const papers = [renderer.renderPdf(request), renderer.renderPdf(request)];
			await vi.advanceTimersByTimeAsync(1_900);
			expect(page.pdf).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(300);
			await expect(Promise.all(papers)).resolves.toHaveLength(2);
			expect(page.pdf).toHaveBeenCalledTimes(2);
			await renderer.close();
		});

		it('lets no photo begin from when it lacked room beside one until it is drawn', async () => {
			vi.useFakeTimers();
			const { page } = browserFixture();
			const said: string[] = [];
			let photo = true;
			let held = 240;
			kill.mockImplementation(() => {
				held = 240;
				return true;
			});
			page.pdf
				.mockImplementationOnce(async () => {
					held = 850;
					return new Promise<never>(() => undefined);
				})
				.mockImplementationOnce(async () => {
					said.push('drawn alone');
					return bytes;
				});
			const renderer = new ChromiumDocumentRenderer({
				...config,
				memory: memory(() => held * MB),
				others: beside(
					() => photo,
					() => false,
					said,
				),
			});
			const drawn = renderer.renderPdf(request);
			await vi.advanceTimersByTimeAsync(1_000);
			// What is held back already is let on only after all is: nothing begins in between.
			expect(said).toEqual(['hold back large', 'hold back all', 'let on large']);
			photo = false;
			await vi.advanceTimersByTimeAsync(100);
			await expect(drawn).resolves.toEqual(new Uint8Array(bytes));
			expect(said.slice(3)).toEqual(['drawn alone', 'let on all']);
			await renderer.close();
		});

		it('says it took too long, and never too large, when other work keeps the memory to the end', async () => {
			vi.useFakeTimers();
			const { browser, page } = browserFixture();
			const renderer = new ChromiumDocumentRenderer({
				...config,
				memory: memory(() => 700 * MB),
				others: beside(() => true),
			});
			const said = expect(renderer.renderPdf(request)).rejects.toMatchObject({
				fault: 'document_too_slow',
				detail: 'other work held the memory',
			});
			await vi.advanceTimersByTimeAsync(config.timeoutMs + 100);
			await said;
			expect(browser.newContext).not.toHaveBeenCalled();
			expect(page.pdf).not.toHaveBeenCalled();
		});

		it('refuses the document also when the browser never said which process it is', async () => {
			const { browser, page, session } = browserFixture();
			page.pdf.mockReturnValue(new Promise<never>(() => undefined));
			const renderer = new ChromiumDocumentRenderer({ ...config, memory: memory(() => 900 * MB) });
			session.send.mockRejectedValueOnce(new Error('no such method'));
			await expect(renderer.renderPdf(request)).rejects.toMatchObject({ fault: 'document_too_large' });
			expect(kill).not.toHaveBeenCalled();
			expect(browser.close).toHaveBeenCalledTimes(1);
		});

		it.each([
			['its time limit is due first', false],
			['the browser’s own end is heard first', true],
		])('calls a document too large, not too slow, when this thread was held up: %s', async (_what, says) => {
			vi.useFakeTimers();
			const { page } = browserFixture();
			const printed = deferred<typeof bytes>();
			page.pdf.mockReturnValueOnce(printed.promise);
			let held = 430;
			const renderer = new ChromiumDocumentRenderer({ ...config, memory: memory(() => held * MB) });
			const said = expect(renderer.renderPdf(request)).rejects.toMatchObject({
				fault: 'document_too_large',
				detail: '850 of 1024 MB held, the mark is 800 MB',
			});
			await vi.advanceTimersByTimeAsync(100);
			for (const watch of watches) watch.deaf = true;
			held = 850;
			await vi.advanceTimersByTimeAsync(100);
			expect(kill).toHaveBeenCalledTimes(1);
			if (says) printed.reject(new Error('page.pdf: Target page, context or browser has been closed'));
			await vi.advanceTimersByTimeAsync(says ? 0 : config.timeoutMs);
			await said;
		});

		it('starts a new browser when the last one was ended just as its document was done', async () => {
			vi.useFakeTimers();
			const { browser, page } = browserFixture();
			const printed = deferred<typeof bytes>();
			page.pdf.mockReturnValueOnce(printed.promise);
			let held = 430;
			const renderer = new ChromiumDocumentRenderer({ ...config, memory: memory(() => held * MB) });
			const first = renderer.renderPdf(request);
			await vi.advanceTimersByTimeAsync(100);
			for (const watch of watches) watch.deaf = true;
			held = 850;
			await vi.advanceTimersByTimeAsync(20);
			printed.resolve(bytes);
			await expect(first).resolves.toEqual(new Uint8Array(bytes));
			held = 250;
			await expect(renderer.renderPdf(request)).resolves.toEqual(new Uint8Array(bytes));
			expect(launch).toHaveBeenCalledTimes(2);
			expect(browser.close).toHaveBeenCalledTimes(1);
			expect(watches).toMatchObject([{ over: true }, { over: false }]);
			await renderer.close();
			expect(watches).toMatchObject([{ over: true }, { over: true }]);
		});

		it('forgets a browser when it has gone, and never the one that took its place', async () => {
			vi.useFakeTimers();
			const old = browserFixture();
			const printed = deferred<typeof bytes>();
			old.page.pdf.mockReturnValueOnce(printed.promise);
			let held = 430;
			const renderer = new ChromiumDocumentRenderer({ ...config, memory: memory(() => held * MB) });
			const first = renderer.renderPdf(request);
			await vi.advanceTimersByTimeAsync(100);
			for (const watch of watches) watch.deaf = true;
			held = 850;
			await vi.advanceTimersByTimeAsync(20);
			printed.resolve(bytes);
			await first;
			held = 250;
			const next = browserFixture();
			await renderer.renderPdf(request);
			// The main thread was held up: only now does it hear that the old browser has gone.
			old.browser.on.mock.calls[0]?.[1]();
			await renderer.renderPdf(request);
			expect(launch).toHaveBeenCalledTimes(2);
			await vi.advanceTimersByTimeAsync(config.idleCloseMs);
			expect(next.browser.close).toHaveBeenCalledTimes(1);
			await renderer.close();
		});

		it('gives two documents that find their browser ended one new browser together', async () => {
			vi.useFakeTimers();
			const old = browserFixture();
			const printed = deferred<typeof bytes>();
			old.page.pdf.mockReturnValueOnce(printed.promise);
			let held = 430;
			const renderer = new ChromiumDocumentRenderer({
				...config,
				concurrency: 2,
				memory: memory(() => held * MB),
			});
			const first = renderer.renderPdf(request);
			await vi.advanceTimersByTimeAsync(100);
			for (const watch of watches) watch.deaf = true;
			held = 850;
			await vi.advanceTimersByTimeAsync(20);
			printed.resolve(bytes);
			await first;
			held = 250;
			const next = browserFixture();
			await Promise.all([renderer.renderPdf(request), renderer.renderPdf(request)]);
			expect(launch).toHaveBeenCalledTimes(2);
			expect(next.browser.newContext).toHaveBeenCalledTimes(2);
			await renderer.close();
			expect(next.browser.close).toHaveBeenCalledTimes(1);
		});

		it('draws a document once more, with a new browser, when nobody watched the memory any longer', async () => {
			vi.useFakeTimers();
			const { browser, page } = browserFixture();
			page.pdf.mockReturnValueOnce(new Promise<never>(() => undefined));
			const renderer = new ChromiumDocumentRenderer({ ...config, memory: memory(() => 430 * MB) });
			const drawn = renderer.renderPdf(request);
			await vi.advanceTimersByTimeAsync(100);
			watches[0]?.stop(new Error('ERR_WORKER_OUT_OF_MEMORY'));
			await expect(drawn).resolves.toEqual(new Uint8Array(bytes));
			expect(browser.close).toHaveBeenCalledTimes(1);
			expect(watches).toMatchObject([{ over: true }, { over: false }]);
			await renderer.close();
		});

		it('says it can be asked for again when that happens twice, and the next document gets a new browser', async () => {
			vi.useFakeTimers();
			const { page } = browserFixture();
			const never = new Promise<never>(() => undefined);
			page.pdf.mockReturnValueOnce(never).mockReturnValueOnce(never);
			const renderer = new ChromiumDocumentRenderer({ ...config, memory: memory(() => 430 * MB) });
			const said = expect(renderer.renderPdf(request)).rejects.toMatchObject({
				fault: 'document_too_slow',
				detail: 'nobody watched the memory: no thread',
			});
			for (const at of [0, 1]) {
				await vi.advanceTimersByTimeAsync(100);
				watches[at]?.stop(new Error('no thread'));
			}
			await said;
			await expect(renderer.renderPdf(request)).resolves.toEqual(new Uint8Array(bytes));
			expect(launch).toHaveBeenCalledTimes(3);
			await renderer.close();
		});

		it('doesn’t call a document too large whose browser was ended because nothing could be read', async () => {
			vi.useFakeTimers();
			const { page } = browserFixture();
			const printed = deferred<typeof bytes>();
			page.pdf.mockReturnValueOnce(printed.promise);
			const renderer = new ChromiumDocumentRenderer({ ...config, memory: memory(() => 430 * MB) });
			const drawn = renderer.renderPdf(request);
			await vi.advanceTimersByTimeAsync(100);
			for (const watch of watches) watch.blind = true;
			printed.reject(new Error('page.pdf: Target page, context or browser has been closed'));
			await expect(drawn).resolves.toEqual(new Uint8Array(bytes));
			expect(launch).toHaveBeenCalledTimes(2);
			await renderer.close();
		});

		it('asks what else is at work only while the memory is watched', async () => {
			vi.useFakeTimers();
			const { page } = browserFixture();
			const printed = deferred<typeof bytes>();
			page.pdf.mockReturnValueOnce(printed.promise);
			const asked = vi.fn(() => true);
			const said: string[] = [];
			const renderer = new ChromiumDocumentRenderer({ ...config, others: beside(asked, asked, said) });
			const drawn = renderer.renderPdf(request);
			await vi.advanceTimersByTimeAsync(1_000);
			printed.resolve(bytes);
			await drawn;
			expect(asked).not.toHaveBeenCalled();
			expect(said).toEqual([]);
			await renderer.close();
		});

		it('ends a browser at once whose document took too long, and watches it until then: asked to close, it may not get to it', async () => {
			vi.useFakeTimers();
			const { browser, page } = browserFixture();
			page.pdf.mockReturnValueOnce(new Promise<never>(() => undefined));
			// Nearly full, but under the mark: every program crawls, and this browser never gets to closing by itself.
			let gone = false;
			const closed = deferred<undefined>();
			kill.mockImplementation((group, signal) => {
				expect([group, signal, watches[0]?.over]).toEqual([-41_001, 'SIGKILL', false]);
				gone = true;
				closed.resolve(undefined);
				return true;
			});
			browser.close.mockImplementationOnce(() => closed.promise);
			const renderer = new ChromiumDocumentRenderer({ ...config, memory: memory(() => 790 * MB) });
			const said = expect(renderer.renderPdf(request)).rejects.toMatchObject({ fault: 'document_too_slow' });
			const next = renderer.renderPdf(request);
			await vi.advanceTimersByTimeAsync(config.timeoutMs);
			expect(gone).toBe(true);
			await said;
			await expect(next).resolves.toEqual(new Uint8Array(bytes));
			expect(kill).toHaveBeenCalledTimes(1);
		});

		it('lets a browser go that has gone by itself meanwhile', async () => {
			vi.useFakeTimers();
			const { page } = browserFixture();
			page.pdf.mockRejectedValueOnce(new Error('page.pdf: Target page, context or browser has been closed'));
			kill.mockImplementation(() => {
				throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
			});
			const renderer = new ChromiumDocumentRenderer({ ...config, memory: memory(() => 430 * MB) });
			await expect(renderer.renderPdf(request)).rejects.toMatchObject({ fault: 'document_too_large' });
			await expect(renderer.renderPdf(request)).resolves.toEqual(new Uint8Array(bytes));
		});

		it('looks the memory up by itself when it isn’t given, and asks for no process where there is none', async () => {
			const { browser } = browserFixture();
			const { memory: _none, ...asShipped } = config;
			const renderer = new ChromiumDocumentRenderer(asShipped);
			await expect(renderer.renderPdf(request)).resolves.toEqual(new Uint8Array(bytes));
			// This computer may be a container itself, as CI's are.
			expect(browser.newBrowserCDPSession).toHaveBeenCalledTimes(containerMemory() ? 1 : 0);
			await renderer.close();
		});
	});
});
