import { DocumentRenderError, type DocumentRenderRequest, type DocumentRendererPort } from '@saha-textile/core-domain';
import { type Browser, type LaunchOptions, type Page, chromium } from 'playwright-core';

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
	/** Longest a single document may take from start to end, in milliseconds. */
	timeoutMs: number;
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
}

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

/** A fault that has a name, or the error as it came. */
const named = (error: unknown): unknown => {
	if (!(error instanceof Error)) return error;
	if (error.name === 'TimeoutError') return new DocumentRenderError('document_too_slow');
	return STOPPED.test(error.message) ? new DocumentRenderError('document_too_large') : error;
};

export class ChromiumDocumentRenderer implements DocumentRendererPort {
	private browser: Promise<Browser> | null = null;
	private idleTimer: NodeJS.Timeout | null = null;
	private running = 0;
	private readonly waiting: Array<() => void> = [];

	constructor(private readonly config: ChromiumRendererConfig) {}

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

	private async open(): Promise<Browser> {
		if (this.idleTimer) {
			clearTimeout(this.idleTimer);
			this.idleTimer = null;
		}
		this.browser ??= chromium.launch(this.launchOptions()).then((browser) => {
			// A crashed browser is replaced on the next document instead of failing every one after it.
			browser.on('disconnected', () => {
				this.browser = null;
			});
			return browser;
		});
		try {
			return await this.browser;
		} catch (error) {
			this.browser = null;
			throw error;
		}
	}

	private async slot(): Promise<void> {
		if (this.running < Math.max(1, this.config.concurrency)) {
			this.running += 1;
			return;
		}
		await new Promise<void>((resolve) => this.waiting.push(resolve));
		this.running += 1;
	}

	private release(): void {
		this.running -= 1;
		const next = this.waiting.shift();
		if (next) {
			next();
			return;
		}
		if (this.running === 0) {
			this.idleTimer = setTimeout(() => void this.close(), this.config.idleCloseMs);
			this.idleTimer.unref();
		}
	}

	async renderPdf(request: DocumentRenderRequest): Promise<Uint8Array> {
		await this.slot();
		try {
			const browser = await this.open();
			try {
				return await this.inTime(this.draw(browser, request));
			} catch (caught) {
				const error = named(caught);
				// What is left of a document too large still holds the memory the next one needs: the browser goes first.
				if (error instanceof DocumentRenderError) {
					this.browser = null;
					await browser.close().catch(() => undefined);
				}
				throw error;
			}
		} finally {
			this.release();
		}
	}

	/** Printing has no time limit of its own in the browser, and one short of memory never ends. */
	private async inTime(drawing: Promise<Uint8Array>): Promise<Uint8Array> {
		let timer: NodeJS.Timeout | undefined;
		const late = new Promise<never>((_, refuse) => {
			timer = setTimeout(() => refuse(new DocumentRenderError('document_too_slow')), this.config.timeoutMs);
		});
		try {
			return await Promise.race([drawing, late]);
		} finally {
			clearTimeout(timer);
		}
	}

	private async draw(browser: Browser, request: DocumentRenderRequest): Promise<Uint8Array> {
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
			await context.route('**/*', async (route) => {
				const url = new URL(route.request().url());
				if (url.origin !== ORIGIN) return route.abort('blockedbyclient');
				const path = decodeURIComponent(url.pathname.replace(/^\//, ''));
				if (path === '' || path === 'index.html') {
					return route.fulfill({
						status: 200,
						contentType: 'text/html; charset=utf-8',
						body: request.html,
					});
				}
				const file = files.get(path);
				if (!file) return route.abort('blockedbyclient');
				return route.fulfill({ status: 200, contentType: file.contentType, body: Buffer.from(file.data) });
			});
			const page = await context.newPage();
			page.setDefaultTimeout(this.config.timeoutMs);
			await page.goto(`${ORIGIN}/`, { waitUntil: 'load', timeout: this.config.timeoutMs });
			await fontsArrived(page);
			const margin = request.page.marginMm;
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
				// Tagged for screen readers; an outline only matters for long reports.
				tagged: true,
				outline: false,
				displayHeaderFooter: !!request.footerHtml,
				headerTemplate: '<span></span>',
				footerTemplate: request.footerHtml ?? '<span></span>',
			});
			return new Uint8Array(pdf);
		} finally {
			await context.close().catch(() => undefined);
		}
	}

	async close(): Promise<void> {
		if (this.idleTimer) clearTimeout(this.idleTimer);
		this.idleTimer = null;
		const browser = this.browser;
		this.browser = null;
		if (browser) await (await browser.catch(() => null))?.close().catch(() => undefined);
	}
}
