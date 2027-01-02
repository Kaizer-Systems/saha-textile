import {
	DRAWN_IN_ONE_GO,
	type DocumentAsker,
	type DocumentPages,
	DocumentRenderError,
	type DocumentRenderRequest,
	type DocumentRendererPort,
	type LongPaper,
	elementsIn,
	isLongPaper,
	longPaper,
	workOf,
} from '@saha-textile/core-domain';
import { type Browser, type LaunchOptions, type Page, chromium } from 'playwright-core';

import { type ContainerMemory, FOR_A_SHORT_PAPER, MORE_THAN_BEFORE, containerMemory, inMb } from './container-memory';
import { joinedPdf, printedPart } from './joined-pdf';
import { type Full, MemoryWatch } from './memory-watch';
import { LOOK_EVERY_MS } from './memory-watch-thread';
import { PaperParts, numberPages } from './paper-parts';

/**
 * Business documents as PDF through headless Chromium (owner decision 2026-11-17).
 *
 * The browser shapes text with HarfBuzz, so Bengali conjuncts come out right, and honours CSS
 * `@page` rules (size, margins, page counters). It never reaches the network: the document and
 * its files are served from memory under a private origin and every other request is refused,
 * so a value that slipped past escaping still cannot fetch, call home or read a local file.
 */
export interface ChromiumRendererConfig {
	/** A Chromium/Chrome binary; empty uses Playwright's own (`chromium-headless-shell` in the image). */
	executablePath?: string;
	/** A browser channel such as `chrome` (local development uses the installed Chrome). */
	channel?: string;
	/** Longest a single document may take to be drawn, in milliseconds. */
	timeoutMs: number;
	/** How much longer it may take in all when it waits for other work, in milliseconds; not at all when it is left out. */
	waitMs?: number;
	/** The browser closes after this long without work, so it holds no memory between bursts. */
	idleCloseMs: number;
	/** Documents rendered at the same time; the rest wait their turn. */
	concurrency: number;
	/**
	 * Chromium's own sandbox needs kernel features most containers do not give. Inside the image it
	 * is switched off; what keeps rendering safe there is that documents are our own escaped HTML,
	 * scripts are off and the network is closed. Locally the sandbox stays on.
	 */
	noSandbox?: boolean;
	/** The memory of the container it runs in; looked up when it is left out, null where there is none. */
	memory?: ContainerMemory | null;
	/** What this program does beside documents in the same memory (photos being made); nothing when it is left out. */
	others?: OtherWork;
}

/** Work that shares the memory with documents: each waits for the other where both together don't fit. */
export interface OtherWork {
	/** Whether any is being done now. */
	atWork: () => boolean;
	/** Whether some that is being done takes so much that not even a short document fits beside it. */
	leavesNoRoom: () => boolean;
	/**
	 * From now on none begins that a short document doesn't fit beside, or none at all: for a document that lacked room beside it
	 * once. Until what it gives back is called.
	 */
	holdBack: (what: 'large' | 'all') => () => void;
}

/** A paper, or a part of a longer one or of a file with several; a part has no tags for screen readers. */
type Drawing = Omit<DocumentRenderRequest, 'more'> & { part?: true };

/** What is drawn in one turn: a page, or a few short papers of one file, one after another in the same tab. */
type Turn = Omit<Drawing, 'html' | 'footerHtml'> & { papers: readonly DocumentPages[] };

/** Short papers of one file that are drawn in one turn: opening a tab for each takes as long as drawing it. */
const PAPERS_IN_A_TURN = 10;

/** A part that ran short is halved, but not below this: a page or two full of rows, no more than a short paper has. */
const LEAST_IN_A_PART = 500;

/**
 * What one browser draws, as `workOf` counts it, before the next document gets a new one. Something of every document is kept
 * for as long as its browser lives, in this program as well: in a worker of 1 GB, 480 papers later, it held 456 MB, and 316 MB
 * once that browser was gone. With 140 MB less room the programs' own files are dropped and read again without end.
 */
const A_BROWSERS_WORK = 30_000;

const tooLarge = (error: unknown): boolean =>
	error instanceof DocumentRenderError && error.fault === 'document_too_large';

/** The private origin documents load from; nothing is ever served from it outside this process. */
const ORIGIN = 'https://document.render.invalid';

/** What Playwright says when the part of the browser that lays the page out is gone: the kernel ends it when memory runs out. */
const STOPPED = /Printing failed|crashed|has been closed|Target closed/i;

/**
 * Asked inside the page: lays its text out, which is what makes the browser fetch a font, and says whether any is still on
 * its way ("loading" or "loaded").
 */
const FONTS = 'document.documentElement.offsetHeight, document.fonts.status';
/** Between two such questions, in milliseconds. */
const FONTS_AGAIN_MS = 20;

/**
 * Waits until every font the page's text asks for has come. The browser calls a page loaded before that, and text whose font
 * is still on its way prints as nothing: a short export came out with its lines but no words (27 Dec 2026). A font that lacks
 * a character makes the browser ask for the next one only then, so the page is laid out anew before each question. The
 * document's own time limit ends the wait: the page is closed, and the question fails.
 */
async function fontsArrived(page: Page): Promise<void> {
	while ((await page.evaluate<string>(FONTS)) !== 'loaded') await page.waitForTimeout(FONTS_AGAIN_MS);
}

/** How long a browser that was ended at once takes to give its memory back; 130 ms at most, measured in the same runs. */
const GIVEN_BACK_MS = 250;

const after = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The browser's own process: Playwright starts it as the head of a process group, and all its parts are in that group. */
async function groupsOf(browser: Browser): Promise<number[]> {
	const session = await browser.newBrowserCDPSession();
	const { processInfo } = await session.send('SystemInfo.getProcessInfo');
	await session.detach();
	return processInfo.filter(({ type }) => type === 'browser').map(({ id }) => id);
}

/** The container was about to be full while a document was drawn. */
class MemoryFull extends DocumentRenderError {
	constructor(
		readonly full: Full,
		/**
		 * Whether other work took memory while it was drawn, or its browser had drawn others before, of which it keeps some: then its
		 * length may not be the reason.
		 */
		readonly mayFit: boolean,
	) {
		const { memory, held } = full;
		super(
			'document_too_large',
			`${inMb(held)} of ${inMb(memory.limit)} MB held, the mark is ${inMb(memory.mark)} MB`,
		);
	}
}

/** Nobody watched the memory any more while a document was drawn: the thread that does it failed. */
class Unwatched extends DocumentRenderError {
	constructor(why: unknown) {
		super('document_too_slow', `nobody watched the memory: ${why instanceof Error ? why.message : String(why)}`);
	}
}

/** A browser, and the thread that ends it before the container is full; none where there is no limit. */
interface Opened {
	browser: Browser;
	/** Its process group, where its memory is watched. */
	groups: readonly number[];
	watch: MemoryWatch | null;
	/** How many documents it was given, and how much work they are. */
	given: number;
	work: number;
	/** The next document gets a new browser. */
	forget: () => void;
}

/**
 * Lets a browser go, and ends it at once where its memory is watched. In a container that is nearly full every program crawls:
 * asked to close, a browser whose document had run out of time never got to it, and went on growing when nobody watched it any more.
 */
async function letGo({ browser, groups, watch, forget }: Opened): Promise<void> {
	forget();
	if (!watch?.hasEnded()) {
		for (const group of groups) {
			try {
				process.kill(-group, 'SIGKILL');
			} catch {
				// It has gone by itself meanwhile.
			}
		}
	}
	watch?.end();
	await browser.close().catch(() => undefined);
}

/** A fault that has a name, or the error as it came. */
const named = (error: unknown): unknown => {
	if (!(error instanceof Error)) return error;
	if (error.name === 'TimeoutError') return new DocumentRenderError('document_too_slow');
	return STOPPED.test(error.message) ? new DocumentRenderError('document_too_large') : error;
};

/**
 * Before each turn of a file that takes several: node keeps what is done with, such as the part it has just joined, until it runs
 * short itself, and the browser needs that room for the next part.
 */
const clearAway = (): void => globalThis.gc?.();

/** How one file that takes several turns gets on, for whoever waits for it. */
interface Progress {
	/** Until when the turn that has just come may draw. */
	until: () => number;
	/** The turn in hand has drawn so much. */
	drew: (work: number) => void;
	/** Before each turn: throws when nobody waits for the file any more, or when it is plain that it can't be done in time. */
	goOn: () => void;
}

/** `all` is all there is to draw, as `workOf` counts it. */
function progressOf(gone: DocumentAsker['gone'], ms: number, all: number): Progress {
	const since = performance.now();
	/** When the turn in hand came, and how long the turns before it took. */
	let turn = since;
	let drawing = 0;
	let done = 0;
	return {
		until() {
			turn = performance.now();
			return since + ms;
		},
		drew(work) {
			done += work;
			drawing += performance.now() - turn;
		},
		goOn() {
			if (gone?.aborted) throw new DocumentRenderError('document_too_slow', 'nobody waits for it any more');
			// The first moments say little: they hold the browser's own start.
			if (drawing < ms / 10) return;
			// What it waited for others is over; what is to come takes as long as what is done.
			const inAll = performance.now() - since + (drawing * (all - done)) / done;
			if (inAll > ms * 1.5)
				throw new DocumentRenderError(
					'document_too_large',
					`${Math.floor((done / all) * 100)} % drawn: all of it would take ${Math.round(inAll / 1000)} s`,
				);
		},
	};
}

export class ChromiumDocumentRenderer implements DocumentRendererPort {
	private opened: Promise<Opened> | null = null;
	private idleTimer: NodeJS.Timeout | null = null;
	private running = 0;
	private readonly waiting: Array<{ part: boolean; go: () => void }> = [];

	private readonly memory: ContainerMemory | null;
	/** Asked only where the memory has a limit. */
	private readonly others: OtherWork | undefined;

	constructor(private readonly config: ChromiumRendererConfig) {
		this.memory = config.memory === undefined ? containerMemory() : config.memory;
		this.others = this.memory ? config.others : undefined;
	}

	private launchOptions(): LaunchOptions {
		return {
			headless: true,
			...(this.config.executablePath ? { executablePath: this.config.executablePath } : {}),
			...(this.config.channel ? { channel: this.config.channel } : {}),
			args: [
				'--disable-dev-shm-usage',
				'--disable-extensions',
				'--disable-background-networking',
				'--no-first-run',
				...(this.config.noSandbox ? ['--no-sandbox'] : []),
			],
		};
	}

	/**
	 * Starts a browser. It is forgotten as soon as it has gone, so that a crashed one is replaced on the next document instead of
	 * failing every one after it. News of an end can come late, when the next browser has taken its place: that one stays.
	 */
	private start(): Promise<Opened> {
		const forget = () => {
			if (this.opened === opening) this.opened = null;
		};
		const opening: Promise<Opened> = this.launch(forget);
		opening.catch(forget);
		return opening;
	}

	private async launch(forget: () => void): Promise<Opened> {
		const browser = await chromium.launch(this.launchOptions());
		const groups = this.memory ? await groupsOf(browser).catch(() => []) : [];
		const watch = this.memory && new MemoryWatch(this.memory, groups);
		browser.on('disconnected', () => {
			watch?.end();
			forget();
		});
		return { browser, groups, watch, given: 0, work: 0, forget };
	}

	private async open(): Promise<Opened> {
		if (this.idleTimer) {
			clearTimeout(this.idleTimer);
			this.idleTimer = null;
		}
		for (;;) {
			const opened = await (this.opened ??= this.start());
			// `running` counts the document that asks: with one more, another may be in this browser.
			const goesOn = opened.work < A_BROWSERS_WORK || this.running > 1;
			if (goesOn && !opened.watch?.hasEnded()) return opened;
			// It has drawn enough, or it was ended just as its last document was done.
			await letGo(opened);
			clearAway();
		}
	}

	/** Waits for a turn. A part of a long paper lets every other document go first: none waits for longer than one part takes. */
	private async slot(part = false): Promise<void> {
		if (this.running < Math.max(1, this.config.concurrency)) {
			this.running += 1;
			return;
		}
		await new Promise<void>((go) => {
			const behind = part ? -1 : this.waiting.findIndex((one) => one.part);
			this.waiting.splice(behind < 0 ? this.waiting.length : behind, 0, { part, go });
		});
		this.running += 1;
	}

	private release(): void {
		this.running -= 1;
		const next = this.waiting.shift();
		if (next) {
			next.go();
			return;
		}
		if (this.running === 0) {
			this.idleTimer = setTimeout(() => void this.close(), this.config.idleCloseMs);
			this.idleTimer.unref();
		}
	}

	async renderPdf(request: DocumentRenderRequest, asker: DocumentAsker = {}): Promise<Uint8Array> {
		const { more = [], ...first } = request;
		const mostMs = this.config.timeoutMs + (this.config.waitMs ?? 0);
		const all = [first, ...more].reduce((work, { html }) => work + workOf(html), 0);
		const progress = progressOf(asker.gone, asker.waitsMs ?? mostMs, all);
		return more.length
			? this.several(first, more, progress)
			: this.one(first, progress, () => performance.now() + mostMs);
	}

	/** Draws one paper: in one go, or in parts. */
	private async one(request: Drawing, progress: Progress, limit: () => number): Promise<Uint8Array> {
		const paper = longPaper(request.html);
		if (paper && isLongPaper(request.html)) return this.inParts(request, paper, DRAWN_IN_ONE_GO, progress);
		try {
			const pdf = await this.whole(request, limit);
			progress.drew(workOf(request.html));
			return pdf;
		} catch (error) {
			// There was less room than there usually is.
			if (paper && tooLarge(error)) return this.inParts(request, paper, elementsIn(request.html) / 2, progress);
			throw error;
		}
	}

	/** Draws the papers of one file, each by itself, and joins them. Others are drawn between two turns. */
	private async several(
		{ html, footerHtml, ...page }: Drawing,
		more: readonly DocumentPages[],
		progress: Progress,
	): Promise<Uint8Array> {
		const papers = [{ html, footerHtml }, ...more];
		const joined = await joinedPdf(page.title);
		let together = PAPERS_IN_A_TURN;
		for (let at = 0; at < papers.length;) {
			progress.goOn();
			clearAway();
			const turn: DocumentPages[] = [];
			let work = 0;
			for (const paper of papers.slice(at, at + together)) {
				const its = workOf(paper.html);
				if (turn.length && work + its > DRAWN_IN_ONE_GO) break;
				turn.push(paper);
				work += its;
			}
			const [paper, second] = turn as [DocumentPages, ...DocumentPages[]];
			let pdfs: Uint8Array[];
			if (second) {
				try {
					pdfs = await this.drawn({ ...page, papers: turn, part: true }, progress.until);
				} catch (error) {
					if (!tooLarge(error)) throw error;
					together = 1;
					continue;
				}
				progress.drew(work);
			} else pdfs = [await this.one({ ...page, ...paper, part: true }, progress, progress.until)];
			for (const pdf of pdfs) {
				const part = await printedPart(pdf);
				await joined.add(part, 0, part.pages);
			}
			at += turn.length;
		}
		return joined.save();
	}

	/**
	 * Draws a paper too long for one go in parts, one after another, and joins them. Each part waits for its turn like any
	 * document, so others are drawn between two parts. The parts are only in this program's memory, and gone with it.
	 */
	private async inParts(
		request: Drawing,
		paper: LongPaper,
		elements: number,
		progress: Progress,
	): Promise<Uint8Array> {
		const { footerHtml, ...page } = request;
		const parts = new PaperParts(paper);
		const joined = await joinedPdf();
		for (let from = 0; from < parts.pieces;) {
			progress.goOn();
			clearAway();
			const to = parts.reach(from, elements);
			let pdf: Uint8Array;
			try {
				pdf = await this.whole({ ...page, html: parts.page(from, to), part: true }, progress.until);
			} catch (error) {
				elements /= 2;
				if (tooLarge(error) && elements >= LEAST_IN_A_PART) continue;
				throw error;
			}
			const part = await printedPart(pdf);
			const cut = parts.cut(from, to, part.pages, part.places);
			if (!cut) throw new DocumentRenderError('document_too_large', `no page is full after ${to - from} pieces`);
			await joined.add(part, cut.first, cut.last);
			progress.drew(parts.elements(from, cut.next));
			from = cut.next;
		}
		if (footerHtml || paper.numbered) {
			const numbers = {
				...page,
				html: numberPages(paper.numbersHead, joined.sizes()),
				...(footerHtml ? { footerHtml } : {}),
				part: true as const,
			};
			await joined.over(await this.whole(numbers, progress.until));
		}
		return joined.save();
	}

	/** Draws a page as one PDF. `limit` says until when, once its turn has come. */
	private async whole(request: Drawing, limit: () => number): Promise<Uint8Array> {
		const [pdf] = await this.drawn({ ...request, papers: [request] }, limit);
		return pdf as Uint8Array;
	}

	/** Draws each paper of a turn as a PDF of its own. */
	private async drawn(request: Turn, limit: () => number): Promise<Uint8Array[]> {
		const { timeoutMs } = this.config;
		await this.slot(request.part);
		// While a document waits or is drawn, no other work begins that it doesn't fit beside; between two documents it may.
		let letOn = this.others?.holdBack('large');
		try {
			const answerBy = limit();
			let room = FOR_A_SHORT_PAPER;
			let unwatched = 0;
			for (;;) {
				await this.roomFor(room, answerBy);
				try {
					return await this.drawOnce(request, Math.min(answerBy, performance.now() + timeoutMs));
				} catch (error) {
					if (error instanceof Unwatched && ++unwatched === 1) continue;
					// Too large by itself: it had a new browser and all the room there is, so drawn again it would come as far as now.
					if (!(error instanceof MemoryFull && error.mayFit)) throw error;
					// Photo after photo would never leave it the room it needs: none begins until it is done.
					const before = letOn;
					letOn = this.others?.holdBack('all');
					before?.();
					await after(GIVEN_BACK_MS);
					room = error.full.held - error.full.memory.held() + MORE_THAN_BEFORE;
					// Node keeps what is done with, such as the PDFs before this one, until it runs short itself.
					globalThis.gc?.();
				}
			}
		} finally {
			letOn?.();
			this.release();
		}
	}

	/**
	 * Waits, while this program does other work, until a document that takes this much memory fits beside it. Once nothing else
	 * is at work, there will be no more room than now.
	 */
	private async roomFor(bytes: number, until: number): Promise<void> {
		const { memory, others } = this;
		// A photo takes its memory little by little: a large one is waited for from when it is let in, before it is at work.
		while (
			memory &&
			others &&
			(others.leavesNoRoom() || (others.atWork() && memory.held() + bytes > memory.mark))
		) {
			if (performance.now() >= until)
				throw new DocumentRenderError('document_too_slow', 'other work held the memory');
			await after(LOOK_EVERY_MS);
		}
	}

	private async drawOnce(request: Turn, until: number): Promise<Uint8Array[]> {
		const opened = await this.open();
		const before = opened.given++;
		opened.work += request.papers.reduce((work, { html }) => work + workOf(html), 0);
		try {
			return await this.within(until, this.draw(opened.browser, request), opened.watch, before > 0);
		} catch (caught) {
			const error = named(caught);
			// What is left of a document too large still holds the memory the next one needs: the browser goes first.
			if (error instanceof DocumentRenderError) await letGo(opened);
			throw error;
		}
	}

	/**
	 * Printing has no limit of its own in the browser. Two end it: the time a document may take, and the memory of the container,
	 * before it is full (`MemoryWatch`).
	 */
	private async within(
		until: number,
		drawing: Promise<Uint8Array[]>,
		watch: MemoryWatch | null,
		usedBefore: boolean,
	): Promise<Uint8Array[]> {
		const others = () => this.others?.atWork() ?? false;
		// Asked at once as well: a main thread held up from here on may get to its timer only when the other work is done.
		let beside = others();
		const asking = watch ? setInterval(() => (beside ||= others()), LOOK_EVERY_MS) : undefined;
		let timer: NodeJS.Timeout | undefined;
		const tooSlow = new Promise<never>((_, refuse) => {
			timer = setTimeout(
				() => refuse(new DocumentRenderError('document_too_slow')),
				Math.max(0, until - performance.now()),
			);
		});
		// With its browser gone nothing more comes of a drawing, whether it says so or not.
		const ended = watch?.ended.then(
			() => Promise.reject(new DocumentRenderError('document_too_large')),
			(why: unknown) => Promise.reject(new Unwatched(why)),
		);
		const drawn = watch?.drawing();
		try {
			return await Promise.race([drawing, tooSlow, ...(ended ? [ended] : [])]);
		} catch (error) {
			// The end is told in several ways, and when this thread was held up all of them are due at once, the time limit too. What
			// the watch wrote down before it ended the browser says which it was.
			const full = watch?.full();
			if (full) throw new MemoryFull(full, beside || usedBefore);
			throw watch?.hasEnded() ? new Unwatched('its figures could not be read') : error;
		} finally {
			clearTimeout(timer);
			clearInterval(asking);
			drawn?.();
		}
	}

	private async draw(browser: Browser, request: Turn): Promise<Uint8Array[]> {
		const context = await browser.newContext({
			// The document is ours, built from escaped values; scripts are still off.
			javaScriptEnabled: false,
			acceptDownloads: false,
			serviceWorkers: 'block',
			locale: 'en-IN',
			timezoneId: 'Asia/Kolkata',
		});
		try {
			const files = new Map(request.assets.map((asset) => [asset.path, asset]));
			let html = '';
			await context.route('**/*', async (route) => {
				const url = new URL(route.request().url());
				if (url.origin !== ORIGIN) return route.abort('blockedbyclient');
				const path = decodeURIComponent(url.pathname.replace(/^\//, ''));
				if (path === '' || path === 'index.html') {
					return route.fulfill({
						status: 200,
						contentType: 'text/html; charset=utf-8',
						body: html,
					});
				}
				const file = files.get(path);
				if (!file) return route.abort('blockedbyclient');
				return route.fulfill({ status: 200, contentType: file.contentType, body: Buffer.from(file.data) });
			});
			const page = await context.newPage();
			page.setDefaultTimeout(this.config.timeoutMs);
			const margin = request.page.marginMm;
			const pdfs: Uint8Array[] = [];
			for (const paper of request.papers) {
				html = paper.html;
				await page.goto(`${ORIGIN}/`, { waitUntil: 'load', timeout: this.config.timeoutMs });
				await fontsArrived(page);
				const pdf = await page.pdf({
					format: request.page.size,
					landscape: request.page.landscape,
					printBackground: true,
					// The document's own @page rules win (they carry the page counters).
					preferCSSPageSize: true,
					margin: {
						top: `${margin.top}mm`,
						right: `${margin.right}mm`,
						bottom: `${margin.bottom}mm`,
						left: `${margin.left}mm`,
					},
					// Tagged for screen readers; an outline only matters for long reports. Tags take several times the room of the
					// page itself, in the browser and in the file, and hold a part's pages together: a paper in parts has none.
					tagged: !request.part,
					outline: false,
					displayHeaderFooter: !!paper.footerHtml,
					headerTemplate: '<span></span>',
					footerTemplate: paper.footerHtml ?? '<span></span>',
				});
				pdfs.push(new Uint8Array(pdf));
			}
			return pdfs;
		} finally {
			await context.close().catch(() => undefined);
		}
	}

	async close(): Promise<void> {
		if (this.idleTimer) clearTimeout(this.idleTimer);
		this.idleTimer = null;
		const opening = this.opened;
		this.opened = null;
		const opened = await opening?.catch(() => null);
		if (opened) await letGo(opened);
	}
}
