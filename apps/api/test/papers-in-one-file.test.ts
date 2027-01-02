import { ChromiumDocumentRenderer } from '@saha-textile/adapters-pdf-chromium';
import { DebitNote, type DocumentKind, type DocumentPaper } from '@saha-textile/contracts';
import { seedDocumentFormats } from '@saha-textile/core-domain';
import { afterAll, describe, expect, it } from 'vitest';

import { debitNoteData } from '../src/documents/credit-note-print';
import type { DocumentData } from '../src/documents/document-data';
import { DocumentFormatsService } from '../src/documents/document-formats.service';
import { previewDocument } from '../src/documents/document-previews';
import { PurchaseOrderDocument } from '../src/purchasing/purchase-order-document';
import { pagesIn, sizesIn } from './pdf-words';

/**
 * Several papers in one file, read back out of the finished PDF: each page is the one its paper has when it is printed alone,
 * with its own name above it, its own foot and count, and its own size. Needs Chrome, or another Chromium:
 *
 *   RUN_PDF_IT=1 PDF_CHROMIUM_CHANNEL=chrome pnpm --filter @saha-textile/api exec vitest run test/papers-in-one-file.test.ts
 */
describe.skipIf(process.env.RUN_PDF_IT !== '1')('several papers in one file', () => {
	const renderer = new ChromiumDocumentRenderer({
		channel: process.env.PDF_CHROMIUM_CHANNEL || undefined,
		executablePath: process.env.PDF_CHROMIUM_EXECUTABLE || undefined,
		noSandbox: process.env.PDF_CHROMIUM_NO_SANDBOX === 'true',
		timeoutMs: 30_000,
		idleCloseMs: 60_000,
		concurrency: 1,
	});
	afterAll(() => renderer.close());

	/** The formats every shop starts with, some on another paper. */
	const printer = (papers: Partial<Record<DocumentKind, DocumentPaper>> = {}) => {
		const formats = seedDocumentFormats().map((format) => ({
			...format,
			paper: papers[format.doc] ?? format.paper,
		}));
		return new DocumentFormatsService(
			{
				findActive: async (doc: DocumentKind) => formats.find((one) => one.doc === doc && one.active) ?? null,
			} as never,
			{} as never,
			{
				logo: async () => ({ asset: null, shopName: 'Saha Textile', themeColor: null }),
				loadStatic: () => PurchaseOrderDocument.prototype.loadStatic.call({ staticAssets: null } as never),
			} as never,
			renderer,
		);
	};

	/** A paper of its kind with so many lines, under its own number wherever the example says its own. */
	const paper = (doc: DocumentKind, number: string, lines: number, own: Partial<DocumentData> = {}): DocumentData => {
		const example = previewDocument(doc);
		const line = example.rows?.[0];
		const values = Object.fromEntries(
			Object.entries(example.values).map(([field, said]) => [field, said === example.number ? number : said]),
		);
		return {
			...example,
			number,
			values,
			...(line ? { rows: Array.from({ length: lines }, () => line) } : {}),
			...own,
		};
	};

	/** The words of each page and its size. */
	const read = (pdf: Uint8Array) => {
		const sizes = sizesIn(pdf);
		// What is laid over a page stands after its own words.
		return pagesIn(pdf).map((said, at) => ({ size: sizes[at], said: said.replace(/\s+/g, ' ').trim() }));
	};

	const irn = (letter: string) => ({
		values: { ...previewDocument('taxInvoice').values, irn: letter.repeat(64) },
	});
	const bengali = {
		title: 'ডেবিট নোট',
		seller: { ...previewDocument('debitNote').seller, name: 'রং মহল, জয়পুর' },
	};

	it.each<[string, [DocumentData, ...DocumentData[]], Partial<Record<DocumentKind, DocumentPaper>>?]>([
		['two of the same kind', [paper('debitNote', 'DN/1', 60), paper('debitNote', 'DN/2', 60)]],
		[
			'two of different kinds',
			[paper('debitNote', 'DN/1', 60), paper('supplementaryInvoice', 'SI/2', 60), paper('receipt', 'R/3', 1)],
		],
		[
			'one in Bengali beside one in English',
			[paper('debitNote', 'DN/1', 60, bengali), paper('debitNote', 'DN/2', 60)],
		],
		[
			'papers of three sizes',
			[paper('debitNote', 'DN/1', 60), paper('receipt', 'R/2', 1), paper('creditNote', 'CN/3', 60)],
			{ receipt: 'roll80', creditNote: 'a5' },
		],
		[
			'invoices with an e-invoice each, and one without',
			[
				paper('taxInvoice', 'TI/1', 60, irn('a')),
				paper('taxInvoice', 'TI/2', 60, irn('b')),
				paper('taxInvoice', 'TI/3', 60, { qrSvg: undefined }),
			],
		],
	])(
		'%s: each page is the one its paper has alone',
		async (_, papers, sizes) => {
			const formats = printer(sizes);
			const alone = [];
			for (const one of papers) {
				const pages = read(await formats.renderActive(one.doc, one));
				for (const [at, page] of pages.entries()) {
					if (at > 0) expect(page.said).toContain(`${one.title} ${one.number}`);
					expect(page.said).toContain(one.number);
				}
				alone.push(...pages);
			}
			expect(read(await formats.renderEachActive(papers))).toEqual(alone);
		},
		60_000,
	);

	it('debit notes from the books, picked together: every page has the number its note was issued with, and no other', async () => {
		const note = (number: string, own: object = {}) =>
			DebitNote.parse({
				id: `dn_${number.slice(-1)}`,
				number,
				date: '2026-11-25',
				gstRegistrationId: 'reg_wb',
				gstin: '19DBYPS6736R1ZZ',
				locationId: 'loc_bar',
				orderId: 'ord_1',
				orderNumber: 'ST-2611-482190',
				invoiceId: 'ti_1',
				invoiceNumber: 'TI/26-27/000145',
				creditNoteId: 'cn_1',
				creditNoteNumber: 'CN/26-27/000012',
				reason: 'The parcel was found again',
				buyer: { name: 'Ananya Das', gstin: null, address: 'Kolkata', stateCode: '19' },
				placeOfSupply: '19',
				interState: false,
				lines: Array.from({ length: 60 }, (_, at) => ({
					lineId: `l${at}`,
					sku: `BAN-${at}`,
					title: 'Banarasi Silk Saree',
					hsn: '5007',
					quantity: 1,
					unitPriceINR: 4_680,
					ratePercent: 5,
					taxableINR: 4_457.14,
					cgstINR: 111.43,
					sgstINR: 111.43,
					totalINR: 4_680,
				})),
				taxableINR: 267_428.4,
				cgstINR: 6_685.8,
				sgstINR: 6_685.8,
				igstINR: 0,
				roundOffINR: 0,
				totalINR: 280_800,
				createdAt: '2026-11-25T05:00:00.000Z',
				...own,
			});
		const notes = [
			note('DN/26-27/000001'),
			note('DN/26-27/000002', { kind: 'extra_charge', creditNoteId: null, creditNoteNumber: null }),
			note('DN/26-27/000003', { commercial: true }),
		];
		const papers = notes.map((one) => debitNoteData(one, { name: 'K.R. Marketing', lines: [] }));
		const formats = printer();
		const pages = read(await formats.renderEachActive(papers as [DocumentData, ...DocumentData[]])).map(
			({ said }) => ({
				numbers: said.match(/DN\/26-27\/\d{6}/g) ?? [],
				first: said.includes('Page 1 of '),
			}),
		);
		expect(pages.filter(({ first }) => first)).toHaveLength(3);
		let at = -1;
		for (const { numbers, first } of pages) {
			if (first) at += 1;
			// Beside the title and in its box on the first page; above every later one.
			expect(numbers.length).toBeGreaterThan(first ? 1 : 0);
			expect(new Set(numbers)).toEqual(new Set([notes[at]?.number]));
		}
	}, 60_000);

	it('three copies of one invoice count their own pages', async () => {
		const copy = (copyLabel: string) =>
			paper('taxInvoice', 'TI/1', 60, {
				qrSvg: undefined,
				values: { ...previewDocument('taxInvoice').values, copyLabel },
			});
		const pages = read(
			await printer().renderActiveCopies('taxInvoice', [copy('Original'), copy('Duplicate'), copy('Triplicate')]),
		);
		const each = pages.length / 3;
		expect(each).toBeGreaterThan(1);
		expect(pages.map(({ said }) => /Page \d+ of \d+/.exec(said)?.[0])).toEqual(
			[0, 1, 2].flatMap(() => Array.from({ length: each }, (_, at) => `Page ${at + 1} of ${each}`)),
		);
	}, 60_000);
});
