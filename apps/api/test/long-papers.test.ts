import { EventEmitter } from 'node:events';

import type { GiftCardEntry } from '@saha-textile/contracts';
import { type DocumentRenderRequest, type LongPaper, longPaper, seedDocumentFormats } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { whenGone } from '../src/common/when-gone';
import { type DocumentData, documentHtml, documentHtmlPages } from '../src/documents/document-html';
import { previewDocument } from '../src/documents/document-previews';
import { ExportsController, ExportsService } from '../src/exports/exports.service';
import { statementHtml } from '../src/gift-cards/gift-card-files';
import { PurchaseOrderDocument } from '../src/purchasing/purchase-order-document';
import { PurchasingPrints } from '../src/purchasing/purchasing-prints';
import { exportPages } from './export-pages';
import { exportPrint, longExport } from './every-print';

/**
 * A paper can be of any length: the papers that hold a list say where they may be cut, and whoever draws them does it in
 * parts. A cut is only ever between two rows, or where a page of its own begins.
 */

const COMMENTS = /<!--.*?-->/g;
const read = (html: string) => longPaper(html) as LongPaper;
const rowsOf = ({ pieces }: LongPaper) => pieces.filter(({ html }) => html.startsWith('<tr'));

/** What the paper is without its marks, and what its pieces are, put together again. */
function putTogether(html: string): { is: string; from: string } {
	const { pieces } = read(html);
	let from = '';
	let open: Array<{ open: string; close: string }> = [];
	const around = (piece: (typeof pieces)[number] | undefined) => {
		const all: Array<{ open: string; close: string }> = [];
		for (let one = piece?.around ?? null; one; one = one.outer) all.unshift(one);
		return all;
	};
	for (const piece of [...pieces, undefined]) {
		const next = around(piece);
		const stays = open.findIndex((one, at) => one !== next[at]);
		const same = stays < 0 ? open.length : stays;
		for (const one of open.slice(same).reverse()) from += one.close;
		for (const one of next.slice(same)) from += one.open;
		from += piece?.html ?? '';
		open = next;
	}
	const body = html.slice(html.indexOf('>', html.indexOf('<body')) + 1, html.lastIndexOf('</body>'));
	return { is: body.replace(COMMENTS, ''), from };
}

const brand = { logoSrc: null, themeColor: null, fontFaces: '' };
const invoice = seedDocumentFormats().find(({ doc }) => doc === 'taxInvoice') as ReturnType<
	typeof seedDocumentFormats
>[number];
const example = previewDocument('taxInvoice');
const withRows = (rows: number): DocumentData => ({
	...example,
	rows: Array.from({ length: rows }, (_, at) => ({ ...example.rows[0], name: `Tant ${at}` })) as DocumentData['rows'],
});

describe('the papers that can be long', () => {
	it('an export may be cut before every row, its opening balance and its totals among them', async () => {
		const { html } = await exportPrint(
			longExport(40, { opening: { c0: 'Opening balance' }, totals: { c0: 'Total' } }),
		);
		const paper = read(html);
		const rows = rowsOf(paper);
		expect(rows).toHaveLength(42);
		expect(rows.every(({ begins }) => begins === 'row')).toBe(true);
		expect(rows[0]?.html).toContain('Opening balance');
		expect(rows.at(-1)?.html).toMatch(/^<tr class="t">.*Total/);
		// The heading is what every part repeats; who printed it stands once, after the last row.
		expect(rows[0]?.around?.open).toContain('<thead>');
		expect(paper.pieces.at(-1)?.html).toContain('Printed by');
		expect(putTogether(html).from).toBe(putTogether(html).is);
	});

	it('an export without either is rows and nothing else', async () => {
		const { html } = await exportPrint(longExport(3));
		expect(rowsOf(read(html))).toHaveLength(3);
	});

	it('a business paper may be cut between its lines; its page numbers are written last', () => {
		const html = documentHtml(invoice, withRows(60), brand);
		const paper = read(html);
		expect(rowsOf(paper)).toHaveLength(60);
		expect(paper.numbered).toBe(true);
		expect(paper.head).not.toContain('counter(page)');
		expect(paper.numbersHead).toContain('counter(page)');
		// The words above the later pages are drawn with the parts, not with the numbers.
		expect(paper.head).toContain('@top-left{content:"');
		expect(paper.numbersHead.match(/@top-left\{content:"/)).toBeNull();
		expect(putTogether(html).from).toBe(putTogether(html).is);
	});

	it('papers picked together may also be cut before each of them', () => {
		const html = documentHtmlPages(
			[3, 4, 5].map((rows) => ({ format: invoice, data: withRows(rows) })),
			brand,
		);
		const paper = read(html);
		expect(rowsOf(paper)).toHaveLength(12);
		const papers = paper.pieces.filter(({ begins }) => begins === 'page');
		expect(papers).toHaveLength(2);
		expect(papers.every(({ around }) => around?.open.includes('break-before:page'))).toBe(true);
		expect(putTogether(html).from).toBe(putTogether(html).is);
	});

	it('labels may be cut between two sheets', () => {
		const none = null as never;
		const prints = new PurchasingPrints(none, none, none, none, new PurchaseOrderDocument(), none);
		const html = prints.labelsHtml(
			{ sheet: 'a4_65', startAt: 1, fields: ['name', 'sku', 'barcode', 'price', 'mrp'] },
			Array.from({ length: 150 }, (_, at) => ({
				sku: `ST-BAN-${at}`,
				name: 'Banarasi',
				priceINR: 15_900,
				mrpINR: 18_500,
				metre: false,
			})),
		);
		const { pieces } = read(html);
		expect(pieces.map(({ begins }) => begins)).toEqual(['page', 'page', 'page']);
		expect(putTogether(html).from).toBe(putTogether(html).is);
	});

	it('a gift card statement may be cut between its rows', () => {
		const row = {
			at: '2026-12-26T04:00:00.000Z',
			kind: 'added',
			party: 'Rina',
			orderNumber: null,
			last4: '7Q4R',
			until: '2027-12-26',
			amountINR: 0,
			cardBalanceINR: 2_500,
			balanceINR: 2_500,
		} as unknown as GiftCardEntry;
		const html = statementHtml('Rina', Array(30).fill(row), '');
		expect(rowsOf(read(html))).toHaveLength(30);
		expect(putTogether(html).from).toBe(putTogether(html).is);
	});

	it('nobody can bring a mark of their own: what is typed is escaped', async () => {
		const typed = 'a<!--row-->b<!--page-->';
		const { html } = await exportPrint(longExport(1, { title: typed, rows: [{ c0: typed }] as never }));
		expect(rowsOf(read(html))).toHaveLength(1);
		const data = { ...withRows(2), title: typed, number: typed };
		expect(rowsOf(read(documentHtml(invoice, data, brand)))).toHaveLength(2);
	});
});

describe('a person who closes the page while a list is being made', () => {
	const response = (writableFinished: boolean) => Object.assign(new EventEmitter(), { writableFinished });

	it('has gone when the connection closes before the answer was sent', () => {
		const open = response(false);
		const gone = whenGone(open as never);
		expect(gone.aborted).toBe(false);
		open.emit('close');
		expect(gone.aborted).toBe(true);
		const answered = response(true);
		const got = whenGone(answered as never);
		answered.emit('close');
		expect(got.aborted).toBe(false);
	});

	it('is told to whoever draws the PDF', async () => {
		const renderPdf = vi.fn(
			async (_print: DocumentRenderRequest, _asker?: { gone?: AbortSignal }) => new Uint8Array(),
		);
		const formats = exportPages({ renderPdf });
		const service = new ExportsService(formats as never, { append: async () => undefined } as never, {} as never);
		const raw = response(false);
		const reply = { raw, header: () => reply, send: () => reply };
		await new ExportsController(service).file(longExport(2), reply as never, undefined);
		const gone = renderPdf.mock.calls[0]?.[1]?.gone;
		expect(gone?.aborted).toBe(false);
		raw.emit('close');
		expect(gone?.aborted).toBe(true);
		// A list nobody can walk away from, such as one made by a test or a script, says nothing about it.
		await service.file(longExport(2), undefined);
		expect(renderPdf.mock.calls[1]).toHaveLength(1);
	});
});
