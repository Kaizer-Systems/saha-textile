import { deflateSync } from 'node:zlib';

import { ChromiumDocumentRenderer } from '@saha-textile/adapters-pdf-chromium';
import { EXPORT_PDF_CELLS_MAX } from '@saha-textile/contracts';
import { type DocumentRenderRequest, isLongPaper, longPaper, seedDocumentFormats } from '@saha-textile/core-domain';
import { afterAll, describe, expect, it } from 'vitest';

import { DOCUMENT_FONT_FACES } from '../src/documents/document-fonts';
import { documentHtml } from '../src/documents/document-html';
import { previewDocument } from '../src/documents/document-previews';
import { type Print, everyPrint, exportPrint, longExport } from './every-print';
import { pagesIn, placesIn, textIn, wordsLost } from './pdf-words';
import { wordsOn } from './print-glyphs';

/**
 * What a PDF says once a real browser has drawn it, read back out of the file: a page can carry every font and still print
 * lines without words, when it is printed before its fonts have come (27 Dec 2026). Needs Chrome, or another Chromium:
 *
 *   RUN_PDF_IT=1 PDF_CHROMIUM_CHANNEL=chrome pnpm --filter @saha-textile/api exec vitest run test/prints-say-their-words.test.ts
 */
const withBrowser = process.env.RUN_PDF_IT === '1';

const newRenderer = () =>
	new ChromiumDocumentRenderer({
		channel: process.env.PDF_CHROMIUM_CHANNEL || undefined,
		executablePath: process.env.PDF_CHROMIUM_EXECUTABLE || undefined,
		noSandbox: process.env.PDF_CHROMIUM_NO_SANDBOX === 'true',
		timeoutMs: 30_000,
		idleCloseMs: 60_000,
		concurrency: 1,
	});

type Route = { request(): { url(): string } };
type Context = { route(pattern: string, serve: (route: Route) => unknown): Promise<unknown> };
type Opened = { browser: { newContext(options: object): Promise<Context> } };
type Page = {
	emulateMedia(options: { media: 'print' }): Promise<void>;
	setContent(html: string): Promise<void>;
	evaluate(expression: string): Promise<string>;
	close(): Promise<void>;
};

/** The words a page shows on paper, as its browser tells them: a receipt of a till hides the lines of a set's own pieces. */
async function shownOn(renderer: ChromiumDocumentRenderer, html: string): Promise<string> {
	const { browser } = (await renderer['open']()) as unknown as { browser: { newPage(): Promise<Page> } };
	const page = await browser.newPage();
	try {
		await page.emulateMedia({ media: 'print' });
		await page.setContent(html);
		return await page.evaluate('document.body.innerText');
	} finally {
		await page.close();
	}
}

/**
 * Words that are known to be cut off, waiting for a picture of the sheet to be agreed: with every field on, the MRP does not
 * fit at the foot of the smallest label. Once it does, this list is empty.
 */
const CUT_OFF: Record<string, string[]> = { 'barcode labels': ['₹18,500'] };

/** A browser that has just started, where every font comes later than it is asked for, as on a server slower than this one. */
function whereFontsCome(lateMs: number): ChromiumDocumentRenderer {
	const renderer = newRenderer();
	const open = renderer['open'].bind(renderer) as unknown as () => Promise<Opened>;
	renderer['open'] = (async () => {
		const opened = await open();
		const { browser } = opened;
		const newContext = browser.newContext.bind(browser);
		browser.newContext = async (options) => {
			const context = await newContext(options);
			const route = context.route.bind(context);
			context.route = (pattern, serve) =>
				route(pattern, async (asked) => {
					if (asked.request().url().includes('/fonts/'))
						await new Promise((come) => setTimeout(come, lateMs));
					return serve(asked);
				});
			return context;
		};
		return opened;
	}) as never;
	return renderer;
}

describe.skipIf(!withBrowser)('what a PDF says once a real browser has drawn it', () => {
	const renderer = newRenderer();
	afterAll(() => renderer.close());

	it.each([0, 50, 250])(
		'a short export in a browser just started says every word, its fonts %i ms late',
		async (late) => {
			const print = await exportPrint(longExport(12));
			const first = whereFontsCome(late);
			try {
				const pdf = await first.renderPdf(print);
				expect(wordsLost(wordsOn(print.html), pdf)).toEqual([]);
				expect(textIn(pdf)).toContain('₹12,34,567.89');
			} finally {
				await first.close();
			}
		},
		60_000,
	);

	it('every kind of print says every word its page shows, and its footer', async () => {
		const page: DocumentRenderRequest['page'] = {
			size: 'A4',
			landscape: false,
			marginMm: { top: 14, right: 12, bottom: 16, left: 12 },
		};
		const lost: Record<string, string[]> = {};
		for (const [name, print] of Object.entries(await everyPrint())) {
			const pdf = await renderer.renderPdf({ kind: name, title: name, author: 'Saha Textile', page, ...print });
			const words = wordsLost(`${await shownOn(renderer, print.html)} ${wordsOn(print.footerHtml ?? '')}`, pdf);
			if (words.length) lost[name] = words;
		}
		expect(lost).toEqual(CUT_OFF);
	}, 180_000);

	/** Every business paper that holds a list, each longer than one go, and an export as long as one is taken. */
	const longPrints = async (): Promise<Record<string, Print>> => {
		const { assets, html, footerHtml } = await exportPrint(longExport(Math.floor(EXPORT_PDF_CELLS_MAX / 12)));
		const prints: Record<string, Print> = { 'an export': { html, assets, footerHtml } };
		const look = { logoSrc: null, themeColor: null, fontFaces: DOCUMENT_FONT_FACES };
		for (const format of seedDocumentFormats()) {
			const data = previewDocument(format.doc);
			const { rows = [] } = data;
			// A paper without a list of lines, such as a receipt of money.
			if (rows.length === 0) continue;
			const long = (count: number) => {
				const more = Array.from({ length: count }, (_, at) => {
					const row = rows[at % rows.length] as (typeof rows)[number];
					// Its number behind its name, so that a row that is missing or stands twice is seen.
					const [first = ''] = Object.keys(row.cells);
					return { ...row, cells: { ...row.cells, [first]: `${row.cells[first]} r${at}r` } };
				});
				return documentHtml(format, { ...data, rows: more }, look);
			};
			if (longPaper(long(50))) prints[`${format.doc}, ${format.name}`] = { html: long(1_500), assets };
		}
		return prints;
	};

	it('a paper drawn in parts is the paper it would be in one go, page by page', async () => {
		const page: DocumentRenderRequest['page'] = {
			size: 'A4',
			landscape: false,
			marginMm: { top: 14, right: 12, bottom: 16, left: 12 },
		};
		const differs: Record<string, unknown> = {};
		const prints = await longPrints();
		for (const [name, print] of Object.entries(prints)) {
			const request = { kind: name, title: name, author: 'Saha Textile', page, ...print };
			const inParts = await renderer.renderPdf(request);
			const joined = pagesIn(inParts);
			// The way a short paper is drawn, whatever its length. In parts no row is divided between two pages, so not here either.
			const html = isLongPaper(print.html)
				? print.html.replace('</head>', '<style>tr{break-inside:avoid}</style></head>')
				: print.html;
			const inOneGo = await renderer['whole']({ ...request, html }, () => performance.now() + 60_000);
			const whole = pagesIn(inOneGo);
			const places = placesIn(inOneGo);
			const near = (one: string, other: string) => {
				const [x = 0, y = 0, toX = 0, toY = 0] = `${one}, ${other}`.split(', ').map(Number);
				return Math.abs(x - toX) < 0.4 && Math.abs(y - toY) < 0.4;
			};
			const moved = placesIn(inParts).flatMap((page, at) =>
				page
					.filter((place) => !places[at]?.some((other) => near(place, other)))
					.map((place) => `page ${at + 1}: ${place}`),
			);
			// The number of a page is laid over it, so it stands after the page's own words.
			const words = (pages: string[]) =>
				pages.map((said, at) => {
					const number = `Page ${at + 1} of ${pages.length}`;
					return [said.includes(number), said.replace(number, '').replace(/\s/g, '')];
				});
			const first = words(whole).findIndex((said, at) => `${said}` !== `${words(joined)[at]}`);
			if (first >= 0 || whole.length !== joined.length || moved.length)
				differs[name] = {
					pages: [whole.length, joined.length],
					first,
					whole: whole[first],
					joined: joined[first],
					moved: moved.slice(0, 5),
				};
		}
		expect(Object.keys(prints).length).toBeGreaterThan(10);
		expect(differs).toEqual({});
	}, 300_000);
});

describe('reading a PDF', () => {
	const map = (codes: string) => `1 begincodespacerange\n<00> <FF>\nendcodespacerange\n${codes}\nendcmap`;
	/** A file as Chrome writes one: a page, its font with a map of its codes, and what the page draws. */
	const file = (
		drawn: string,
		codes = '2 beginbfchar\n<01> <20B9>\n<02> <0995>\nendbfchar\n1 beginbfrange\n<10> <12> <0041>\nendbfrange',
	) => {
		const stream = (text: string) => {
			const packed = deflateSync(Buffer.from(text, 'latin1'));
			return Buffer.concat([
				Buffer.from(`<</Filter /FlateDecode\n/Length ${packed.length}>> stream\n`),
				packed,
				Buffer.from('\nendstream'),
			]);
		};
		const objects = [
			Buffer.from('<</Type /Page\n/Resources <</Font <</F1 2 0 R>>>>\n/Contents 4 0 R>>'),
			Buffer.from('<</Type /Font\n/Subtype /Type3\n/ToUnicode 3 0 R>>'),
			stream(map(codes)),
			stream(drawn),
		];
		const parts = objects.flatMap((object, at) => [
			Buffer.from(`${at + 1} 0 obj\n`),
			object,
			Buffer.from('\nendobj\n'),
		]);
		return new Uint8Array(Buffer.concat([Buffer.from('%PDF-1.4\n'), ...parts]));
	};

	it('gives the letters the codes stand for, and those the file names itself in place of the drawn signs', () => {
		const drawn = [
			'/TH <</MCID 0 >>BDC\nBT\n/F1 9 Tf\n<0110> Tj\n12 0 Td <1112> Tj\nET\nEMC',
			'BT\n/F1 9 Tf\n/Span<</ActualText <FEFF09950995> >> BDC\n<02> Tj\n<02> Tj\nEMC\n<10> Tj\nET',
		].join('\n');
		expect(textIn(file(drawn))).toBe('₹ABCককA\n');
		expect(wordsLost('₹abc কক', file(drawn))).toEqual([]);
	});

	it('misses every word of a page that has only its lines', () => {
		expect(wordsLost('Period: দিনের খাতা Period:', file('0 63 66 31 re\nf'))).toEqual(['Period:', 'দিনের', 'খাতা']);
	});
});
