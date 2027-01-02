import type { DocumentBlock } from '@saha-textile/contracts';
import { ourBlocks } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import type { DocumentData } from '../src/documents/document-data';
import { documentHtml, eInvoiceBand } from '../src/documents/document-html';

const brand = { logoSrc: null, themeColor: null, fontFaces: '' };

const block = (
	type: DocumentBlock['type'],
	fields: string[] = [],
	over: Partial<DocumentBlock> = {},
): DocumentBlock => ({
	id: `${type}-x`,
	type,
	hidden: false,
	fields,
	heading: '',
	text: '',
	sizes: {},
	...over,
});

const base: DocumentData = {
	doc: 'taxInvoice',
	title: 'Tax invoice',
	number: 'INV/1',
	date: '22 Nov 2026',
	seller: { name: 'Saha Textile', lines: ['Kolkata'] },
	values: {},
	parties: {},
};

const page = (blocks: DocumentBlock[], data: Partial<DocumentData> = {}, options = {}) =>
	documentHtml({ name: 'Plain', paper: 'a4', blocks }, { ...base, ...data }, brand, options);

describe('the e-invoice band, edges', () => {
	it('leaves out facts it has no value for and the page number when the footer has none', () => {
		const format = { blocks: [block('einvoice', ['irn', 'signedQr']), block('footer', ['formatName'])] };
		const band = eInvoiceBand(format, { ...base, values: { irn: 'IRN-1', ackNo: '1122' }, qrSvg: '<svg ></svg>' });
		expect(band).toContain('Ack no.');
		expect(band).not.toContain('Ack date');
		expect(band).not.toContain('E-way bill');
		expect(band).not.toContain('class="pageNumber"');
	});

	it('prints no page number without a visible footer', () => {
		const band = eInvoiceBand(
			{ blocks: [block('einvoice', ['irn', 'signedQr'])] },
			{ ...base, values: { irn: 'IRN-1' }, qrSvg: '<svg ></svg>' },
		);
		expect(band).toContain('IRN-1');
		expect(band).not.toContain('class="pageNumber"');
	});
});

describe('document blocks, edges', () => {
	it('prints a brand of only a logo, with no seller box and no title beside it', () => {
		const html = documentHtml(
			{ name: 'Plain', paper: 'a4', blocks: [block('brand', ['logo']), block('facts', ['orderNo'])] },
			{ ...base, values: { orderNo: 'ST-1' } },
			{ ...brand, logoSrc: 'logo.png' },
		);
		expect(html).toContain('<img class="dz-logo" src="logo.png"');
		expect(html).not.toContain('class="dz-seller"');
		expect(html).not.toContain('class="dz-title"');
	});

	it('prints a title on its own, full width, when no brand comes before it', () => {
		const html = page([block('title', ['copyLabel'])], { values: { copyLabel: 'Original' } });
		expect(html).toContain('<div class="dz-title"><h1>Tax invoice</h1><div class="dz-copy">Original</div>');
	});

	it('names a fact the labels do not know by its own key', () => {
		const html = page([block('facts', ['shopCode'])], { values: { shopCode: 'K-1' } });
		expect(html).toContain('<span>shopCode</span><b>K-1</b>');
	});

	it('prints nothing for parties, a table, an HSN summary, totals and words with nothing to show', () => {
		const html = page([
			block('parties', ['billTo']),
			block('table', ['item', 'qty']),
			block('table', []),
			block('hsnSummary'),
			block('totals', ['totals', 'roundOff']),
			block('words'),
			block('payment', ['method']),
			block('text', [], { heading: 'Terms', text: '' }),
		]);
		expect(html).not.toContain('class="dz-parties"');
		expect(html).not.toContain('class="dz-table"');
		expect(html).not.toContain('class="dz-hsn"');
		expect(html).not.toContain('class="dz-totals"');
		expect(html).not.toContain('class="dz-words"');
		expect(html).not.toContain('class="dz-box dz-note"');
	});

	it('draws rows of a block saved before sizes existed, a sub line without a SKU and a row without a name', () => {
		const table = { ...block('table', ['item', 'tax', 'rate']), sizes: undefined } as unknown as DocumentBlock;
		const html = page([table], {
			rows: [
				{ kind: 'piece', depth: 1, cells: { item: 'Saree' }, sub: 'share of set' },
				{ kind: 'line', depth: 0, cells: {} },
			],
		});
		expect(html).toContain('<div class="dz-sub">share of set</div>');
		expect(html).toContain('<td class="dz-item dz-depth-0"><span></span></td>');
		// No tax heading on the document: the column's own name.
		expect(html).toContain('<th class="dz-num">Tax</th>');
		expect(html).not.toContain('style="font-size');
	});

	it('heads the HSN summary "Tax" when the document has no tax heading of its own', () => {
		const html = page([block('hsnSummary')], {
			hsnSummary: [{ hsn: '5007', taxable: '₹100.00', rate: '5%', tax: '₹5.00' }],
		});
		expect(html).toContain('<th class="dz-num">Tax</th></tr></thead><tbody><tr><td>5007</td>');
	});

	it('prints only the round off when the block does not show the sums, and nothing when the data has no totals', () => {
		const roundOff = page([block('totals', ['roundOff'])], {
			totals: {
				totals: [{ label: 'Total', value: '₹10.00' }],
				roundOff: [{ label: 'Round off', value: '₹0.40' }],
			},
		});
		expect(roundOff).toContain('<section class="dz-totals"><div class="dz-total"><span>Round off</span>');
		expect(roundOff).not.toContain('<span>Total</span>');
		const sumsOnly = page([block('totals', ['totals', 'roundOff'])], {
			totals: { totals: [{ label: 'Total', value: '₹10.00' }] },
		});
		expect(sumsOnly).toContain('<div class="dz-total"><span>Total</span><b>₹10.00</b></div>');
	});

	it('captions a signature the labels do not know by its own key', () => {
		const html = page([block('signature', ['witness'])], { signatures: { witness: 'Raju' } });
		expect(html).toContain('<b>Raju</b><div class="dz-sign-line"></div><span>witness</span>');
		const blank = page([block('signature', ['witness'])]);
		expect(blank).toContain('<b></b><div class="dz-sign-line"></div><span>witness</span>');
	});

	it('boxes a single note field the labels do not know, and heads a text block "Note" when it has no heading', () => {
		const html = page([block('note', ['memo']), block('text', [], { heading: '', text: 'Line one\nLine two' })], {
			values: { memo: 'Keep dry' },
		});
		expect(html).toContain('<span class="dz-label">memo</span><div>Keep dry</div>');
		expect(html).toContain('<span class="dz-label">Note</span><div>Line one<br>Line two</div>');
	});

	it('prints the footer without the format name when the block leaves it out, and no computer-made sentence', () => {
		const html = page([block('footer', [])]);
		// PD-D10 (approved 2 Dec 2026): that line is the signature block's own now.
		expect(html).toContain('<footer class="dz-foot"></footer>');
	});

	it('names the format alone in the footer of a document with no number (a revision letter, Form 16)', () => {
		expect(page([block('footer', ['formatName'])], { number: '' })).toContain('<span>Plain</span></footer>');
		expect(page([block('footer', ['formatName'])], { number: 'PV/26-27/000001' })).toContain(
			'<span>PV/26-27/000001 · Plain</span></footer>',
		);
	});
});

describe('the stock-out note’s boxes (Order to Invoice brief, picture 21)', () => {
	it('prints empty boxes to tick and a line to write on, and the marks once made on screen', () => {
		const html = documentHtml(
			{ name: 'Standard A4', paper: 'a4', blocks: ourBlocks('stockOutNote') },
			{
				...base,
				doc: 'stockOutNote',
				title: 'Stock-out note',
				values: { noteNo: 'SN/26-27/000001', takeFrom: 'Barasat warehouse', pieces: '2 pieces' },
				rows: [
					{
						kind: 'line',
						depth: 0,
						cells: {
							good: '',
							cantGo: '',
							index: '1',
							item: 'Maroon Handloom Tant Saree',
							qty: '1',
							wrong: '',
						},
					},
					{
						kind: 'line',
						depth: 0,
						cells: {
							good: '',
							cantGo: 'yes',
							index: '2',
							item: 'Cream Kalamkari Print Saree',
							qty: '1',
							wrong: 'Damaged or torn',
						},
					},
				],
				signatures: { checkedPackedBy: '' },
			},
			brand,
		);
		expect(html).toContain('Take from');
		expect(html).toContain('If it can’t go: what is wrong');
		expect(html).toContain('<div class="dz-write"></div>');
		// Its words are not broken over two lines, whatever their length.
		expect(html).toContain('<th class="dz-one-line">Can’t go</th>');
		expect(html).toContain('.dz-one-line{white-space:nowrap}');
		expect(html).toContain('<span class="dz-tick">✓</span>');
		expect(html).toContain('Damaged or torn');
		expect(html).toContain('Checked and packed by');
	});

	it('leaves room in its rows to write by hand, on every paper size, and in no other document’s rows', () => {
		const printed = (doc: 'stockOutNote' | 'packingSlip', paper: 'a4' | 'a5' | 'roll80') =>
			documentHtml(
				{ name: 'Plain', paper, blocks: ourBlocks(doc) },
				{ ...base, doc, rows: [{ kind: 'line', depth: 0, cells: { index: '1', item: 'Saree', qty: '1' } }] },
				brand,
			);
		for (const paper of ['a4', 'a5', 'roll80'] as const)
			expect(printed('stockOutNote', paper)).toContain('<table class="dz-table dz-by-hand">');
		expect(printed('packingSlip', 'a4')).toContain('<table class="dz-table">');
		// After the narrow roll's own row rule, so it holds there too.
		const css = printed('stockOutNote', 'roll80');
		expect(css.indexOf('.dz-table.dz-by-hand td{padding-top:10px;padding-bottom:10px}')).toBeGreaterThan(
			css.indexOf('.dz-paper-roll80 .dz-table td{padding:3px 2px}'),
		);
	});
});
