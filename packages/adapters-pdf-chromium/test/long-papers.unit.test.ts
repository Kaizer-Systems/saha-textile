import {
	DRAWN_IN_ONE_GO,
	type DocumentRenderRequest,
	cutBetweenRows,
	cutInside,
	onItsOwnPage,
	pageHeadRule,
	pageNumberRule,
} from '@saha-textile/core-domain';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChromiumDocumentRenderer } from '../src/chromium-document-renderer';
import { drawnPdf, layOut, readPdf } from './drawn-pdf';

const { launch } = vi.hoisted(() => ({ launch: vi.fn() }));
vi.mock('playwright-core', () => ({ chromium: { launch } }));

type Print = { tagged: boolean; displayHeaderFooter: boolean; footerTemplate: string };

/** A browser that draws what `layOut` makes of a page. `refuse` may end a print; `drawn` has every page it was given. */
function smallBrowser(linesOnAPage: number, refuse: (html: string) => void = () => undefined) {
	const drawn: Array<{ html: string } & Print> = [];
	let html = '';
	const page = {
		setDefaultTimeout: vi.fn(),
		goto: vi.fn(async () => undefined),
		evaluate: vi.fn(async () => 'loaded'),
		pdf: vi.fn(async (print: Print) => {
			drawn.push({ html, ...print });
			refuse(html);
			const pages = layOut(html, linesOnAPage);
			// The page's own rule, or a band at its foot, writes the number.
			const numbered = html.includes('counter(page)') || print.displayHeaderFooter;
			return drawnPdf(
				numbered
					? pages.map((one, at) => ({ ...one, says: `${one.says} [${at + 1}/${pages.length}]`.trim() }))
					: pages,
			);
		}),
	};
	const context = {
		route: vi.fn(async (_all: string, serve: (route: unknown) => Promise<unknown>) => {
			await serve({
				request: () => ({ url: () => 'https://document.render.invalid/' }),
				fulfill: ({ body }: { body: string }) => (html = body),
			});
		}),
		newPage: vi.fn(async () => page),
		close: vi.fn(async () => undefined),
	};
	const browser = {
		on: vi.fn(),
		newContext: vi.fn(async () => context),
		close: vi.fn(async () => undefined),
	};
	launch.mockResolvedValue(browser);
	return drawn;
}

const config = { timeoutMs: 5_000, waitMs: 1_000, idleCloseMs: 10, concurrency: 1, memory: null };
const TABLE = '<table><thead><tr><th>Item</th><th>Counted</th></tr></thead><tbody>';
/** A row of four elements. */
const row = (at: number) => `<tr><td>Tant ${at}</td><td>${at % 7}</td></tr>`;
const rows = (from: number, to: number) => Array.from({ length: to - from }, (_, at) => row(from + at));
const table = (from: number, to: number) => cutBetweenRows(TABLE, rows(from, to), '</tbody></table>');
const STYLE = `@page{${pageNumberRule('@bottom-right{content:"Page " counter(page)}')}${pageHeadRule('@top-left{content:"Count \\"1\\" \\3c 2"}')}}`;
const paper = (body: string, more: Partial<DocumentRenderRequest> = {}): DocumentRenderRequest => ({
	html: `<!doctype html><html><head><style>${STYLE}</style></head><body>${body}</body></html>`,
	kind: 'stockCount',
	title: 'Stock count',
	author: 'Saha Textile',
	assets: [],
	page: { size: 'A4', landscape: false, marginMm: { top: 14, right: 12, bottom: 16, left: 12 } },
	...more,
});
/** What each page says when the paper is drawn in one go, with its number. */
const inOneGo = (html: string, linesOnAPage: number) => {
	const pages = layOut(html, linesOnAPage);
	return pages.map(({ says }, at) => `${says} · [${at + 1}/${pages.length}]`);
};
const ROWS = Math.ceil((DRAWN_IN_ONE_GO * 3.5) / 3);

beforeEach(() => launch.mockReset());

describe('a paper too long for one go', () => {
	it('is drawn in parts and comes as one PDF: every row once, its heading on every page, one count of pages', async () => {
		const drawn = smallBrowser(45);
		const long = paper(`<h1>Stock count</h1>${table(0, ROWS)}<p>Counted by Rina</p>`);
		const pdf = await new ChromiumDocumentRenderer(config).renderPdf(long);
		const { pages } = await readPdf(pdf);
		expect(pages).toEqual(inOneGo(long.html, 45));
		expect(pages.at(0)).toMatch(/^Stock count ItemCounted Tant 00 .*\[1\/\d+\]$/);
		expect(pages.at(-1)).toContain('Counted by Rina');
		// Four parts, and the pages that only hold a number.
		expect(drawn).toHaveLength(5);
		// Tags take several times the room of the page itself.
		expect(drawn.every(({ tagged }) => !tagged)).toBe(true);
		// Only the last print knows how many pages there are, and has nothing above them.
		expect(drawn.map(({ html }) => html.includes('counter(page)'))).toEqual([false, false, false, false, true]);
		expect(drawn.map(({ html }) => html.includes('@top-left'))).toEqual([true, true, true, true, false]);
		// The words in the margins stand on the page as well, unseen, so that their fonts come.
		expect(drawn[1]?.html).toContain('<div class="part-margins">Count  1   2 0123456789</div>');
	});

	it('gives each part the cells that make its columns as wide as in the others', async () => {
		const drawn = smallBrowser(45);
		const wide = '<tr><td>Kanjivaram silk with a very long name</td><td>10,000 pieces</td></tr>';
		const body = cutBetweenRows(TABLE, [...rows(0, ROWS), wide], '</tbody></table>');
		await new ChromiumDocumentRenderer(config).renderPdf(paper(body));
		for (const { html } of drawn.slice(0, -1)) {
			const unseen = /<tbody class="part-widths">(.*?)<\/tbody>/.exec(html)?.[1];
			expect(unseen).toContain('Kanjivaram silk with a very long name');
			expect(unseen).toContain('10,000 pieces');
		}
	});

	it('is cut where a paper or a sheet begins a page of its own, and nothing is drawn twice there', async () => {
		const drawn = smallBrowser(45);
		const papers = Array.from({ length: 12 }, (_, at) => {
			const inside = `<h1>Invoice ${at}</h1>${table(at * 1000, at * 1000 + 600)}<p>Signed</p>`;
			return at ? onItsOwnPage(cutInside('<div style="break-before:page">', inside, '</div>')) : inside;
		});
		const long = paper(papers.join('\n'));
		const { pages } = await readPdf(await new ChromiumDocumentRenderer(config).renderPdf(long));
		expect(pages).toEqual(inOneGo(long.html, 45));
		// Three papers of 1,800 elements to a part: no part begins or ends inside one.
		expect(drawn).toHaveLength(5);
		expect(drawn.slice(0, 4).map(({ html }) => html.match(/<h1/g)?.length)).toEqual([3, 3, 3, 3]);
		expect(drawn.slice(0, 4).every(({ html }) => !html.includes('class="part-widths"'))).toBe(true);
	});

	it('writes a band at the foot of the pages, with their number, once all of them are there', async () => {
		const drawn = smallBrowser(45);
		const footerHtml = '<div>Page <span class="pageNumber"></span></div>';
		const long = paper(table(0, ROWS), { footerHtml });
		const { pages } = await readPdf(await new ChromiumDocumentRenderer(config).renderPdf(long));
		expect(pages).toEqual(inOneGo(long.html, 45));
		expect(drawn.map(({ displayHeaderFooter }) => displayHeaderFooter)).toEqual([false, false, false, false, true]);
		expect(drawn.at(-1)?.footerTemplate).toBe(footerHtml);
	});

	it('has no page numbers where the paper writes none', async () => {
		const drawn = smallBrowser(45);
		const long = paper(table(0, ROWS));
		long.html = long.html.replace(/<style>.*<\/style>/, '<style></style>');
		const { pages } = await readPdf(await new ChromiumDocumentRenderer(config).renderPdf(long));
		expect(pages).toEqual(layOut(long.html, 45).map(({ says }) => says));
		expect(drawn).toHaveLength(4);
	});

	it('keeps to one go when it fits, with its tags', async () => {
		const drawn = smallBrowser(45);
		await new ChromiumDocumentRenderer(config).renderPdf(paper(table(0, 500)));
		expect(drawn).toHaveLength(1);
		expect(drawn[0]).toMatchObject({ tagged: true });
		expect(drawn[0]?.html).toContain('counter(page)');
	});
});

describe('when there is less room than there usually is', () => {
	/** A browser that has room for so many rows. */
	const roomFor = (most: number) => (html: string) => {
		const held = html.replace(/<tbody class="part-widths">.*?<\/tbody>/gs, '').match(/<tr/g)?.length ?? 0;
		if (held > most) throw new Error('page.pdf: Target crashed');
	};

	it('halves the part that ran short and goes on with the smaller size', async () => {
		const drawn = smallBrowser(45, roomFor(1200));
		const long = paper(table(0, ROWS));
		const { pages } = await readPdf(await new ChromiumDocumentRenderer(config).renderPdf(long));
		expect(pages).toEqual(inOneGo(long.html, 45));
		const sizes = drawn.map(({ html }) => html.match(/id="part-piece/g)?.length ?? 0);
		expect(sizes[0]).toBe(DRAWN_IN_ONE_GO / 3);
		expect(Math.max(...sizes.slice(1))).toBeLessThanOrEqual(DRAWN_IN_ONE_GO / 6 + 1);
	});

	it('draws a paper in parts that would have fitted one go on another day', async () => {
		const drawn = smallBrowser(45, roomFor(700));
		const usual = paper(table(0, 1000));
		const { pages } = await readPdf(await new ChromiumDocumentRenderer(config).renderPdf(usual));
		expect(pages).toEqual(inOneGo(usual.html, 45));
		expect(drawn.length).toBeGreaterThan(2);
	});

	it('refuses the paper when not even a few pages of it can be drawn', async () => {
		const drawn = smallBrowser(45, roomFor(50));
		await expect(new ChromiumDocumentRenderer(config).renderPdf(paper(table(0, ROWS)))).rejects.toMatchObject({
			fault: 'document_too_large',
		});
		// 6,000 elements, 3,000, 1,500 and 750.
		expect(drawn).toHaveLength(4);
	});

	it('refuses a paper that can’t be cut, as before', async () => {
		smallBrowser(45, roomFor(50));
		const whole = paper(`${TABLE}${rows(0, 100).join('')}</tbody></table>`);
		await expect(new ChromiumDocumentRenderer(config).renderPdf(whole)).rejects.toMatchObject({
			fault: 'document_too_large',
		});
	});

	it('hands any other failure on as it came', async () => {
		smallBrowser(45, () => {
			throw new Error('logo could not be read');
		});
		const renderer = new ChromiumDocumentRenderer(config);
		await expect(renderer.renderPdf(paper(table(0, ROWS)))).rejects.toThrow('logo could not be read');
		await expect(renderer.renderPdf(paper(table(0, 10)))).rejects.toThrow('logo could not be read');
	});

	it('refuses a paper with a row longer than the part it stands in', async () => {
		// Every row of this paper takes more pages than a part has rows.
		smallBrowser(100_000);
		await expect(new ChromiumDocumentRenderer(config).renderPdf(paper(table(0, ROWS)))).rejects.toMatchObject({
			fault: 'document_too_large',
			detail: 'no page is full after 2000 pieces',
		});
	});
});

describe('whoever waits for a long paper', () => {
	const short = paper('<p>Receipt</p>', { kind: 'receipt' });
	const kinds = (drawn: Array<{ html: string }>) =>
		drawn.map(({ html }) => (html.includes('Receipt') ? 'receipt' : 'part'));

	it('gets a short one after the part that is being drawn, before the others', async () => {
		const receipts: Array<Promise<Uint8Array>> = [];
		const drawn = smallBrowser(45, () => {
			// They are asked for while the first part is drawn, and a second long paper is already waiting.
			if (drawn.length === 1) receipts.push(renderer.renderPdf(short), renderer.renderPdf(short));
		});
		const renderer = new ChromiumDocumentRenderer(config);
		await Promise.all([1, 2].map(() => renderer.renderPdf(paper(table(0, ROWS)))));
		await Promise.all(receipts);
		expect(kinds(drawn).slice(0, 5)).toEqual(['part', 'receipt', 'receipt', 'part', 'part']);
	});

	it('has gone: nothing more of it is drawn', async () => {
		const gone = new AbortController();
		const drawn = smallBrowser(45, () => gone.abort());
		const left = new ChromiumDocumentRenderer(config).renderPdf(paper(table(0, ROWS)), { gone: gone.signal });
		await expect(left).rejects.toMatchObject({
			fault: 'document_too_slow',
			detail: 'nobody waits for it any more',
		});
		expect(drawn).toHaveLength(1);
	});

	it('is told at once when the paper can’t be ready in the time they wait', async () => {
		let now = 0;
		const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
		// Each part takes two seconds.
		const drawn = smallBrowser(45, () => void (now += 2_000));
		const refused = new ChromiumDocumentRenderer(config).renderPdf(paper(table(0, ROWS)), { waitsMs: 4_000 });
		await expect(refused).rejects.toMatchObject({
			fault: 'document_too_large',
			detail: expect.stringMatching(/^\d+ of 7000 pieces drawn: all of them would take \d+ s$/),
		});
		expect(drawn).toHaveLength(1);
		clock.mockRestore();
	});

	it('isn’t told so for the time the paper stood behind another', async () => {
		let now = 0;
		const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
		// The receipt before it takes eight seconds, each part two.
		smallBrowser(45, (html) => void (now += html.includes('Receipt') ? 8_000 : 2_000));
		const renderer = new ChromiumDocumentRenderer(config);
		const receipt = renderer.renderPdf(short);
		const pdf = await renderer.renderPdf(paper(table(0, ROWS)), { waitsMs: 20_000 });
		expect((await readPdf(pdf)).pages.at(-1)).toContain(`Tant ${ROWS - 1}`);
		await receipt;
		clock.mockRestore();
	});
});
