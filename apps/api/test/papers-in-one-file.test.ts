import { ChromiumDocumentRenderer } from '@saha-textile/adapters-pdf-chromium';
import type { DocumentKind, DocumentPaper } from '@saha-textile/contracts';
import { seedDocumentFormats } from '@saha-textile/core-domain';
import { afterAll, describe, expect, it } from 'vitest';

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

	/** A paper of its kind with so many lines, under its own number. */
	const paper = (doc: DocumentKind, number: string, lines: number, own: Partial<DocumentData> = {}): DocumentData => {
		const example = previewDocument(doc);
		const line = example.rows?.[0];
		return { ...example, number, ...(line ? { rows: Array.from({ length: lines }, () => line) } : {}), ...own };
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
