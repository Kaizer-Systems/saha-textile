import type { DocumentBlock, StatementCompany } from '@saha-textile/contracts';
import { ourBlocks } from '@saha-textile/core-domain';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';

import {
	contactLine,
	gstinLine,
	sheetLook,
	sheetPreviewHtml,
	statementBook,
	statementFooter,
	statementHtml,
	type StatementDocument,
} from '../src/reports/statement-documents';

/**
 * Locations brief §9 (9.1, approved 7 Dec 2026): a statement drawn by its format, PDF and Excel. Each block's ticks,
 * alignment and settings, the fixed conditions, and the builder's sheet preview.
 */

const COMPANY: StatementCompany = {
	tradeName: 'K.R. Marketing',
	legalName: 'Ananya Sen',
	kind: 'proprietorship',
	pan: 'DBYPS6736R',
	cin: null,
	llpin: null,
	people: [{ name: 'Ananya Sen', role: 'proprietor' }],
	address: '11/1A, K.B. Bose Road, Barasat, West Bengal 700124',
	place: 'Barasat',
	gstins: [
		{ gstin: '19DBYPS6736R1ZZ', state: 'West Bengal' },
		{ gstin: '16DBYPS6736R1Z5', state: 'Tripura' },
	],
	phone: '+91 33 0000 0000',
	email: 'wecare@saha-textile.test',
	here: null,
};
const HERE = { address: 'Agartala 799001', gstin: '16DBYPS6736R1Z5', state: 'Tripura', place: 'Agartala' };

const doc = (over: Partial<StatementDocument> = {}): StatementDocument => ({
	kind: 'profitAndLoss',
	company: COMPANY,
	sheet: 'Profit and loss',
	title: 'PROFIT AND LOSS ACCOUNT FOR THE YEAR ENDED 31 MARCH 2027',
	unit: 'All amounts in ₹',
	sheetUnit: 'All amounts in ₹',
	columns: [
		{ title: 'Year ended 31 Mar 2027', heading: ['Year ended', '31 Mar 2027'], holds: 'thisPeriod' },
		{ title: 'Year ended 31 Mar 2026', heading: ['Year ended', '31 Mar 2026'], holds: 'yearBefore' },
	],
	noted: true,
	rows: [
		{ label: 'Income', note: null, values: [null, null], kind: 'heading', depth: 0 },
		{ label: 'Revenue', note: 1, values: [100_000, null], kind: 'line', depth: 1 },
		{ label: 'Deep', note: null, values: [-2_500, 0], kind: 'line', depth: 3 },
		{ label: 'Total income', note: null, values: [97_500, 0], kind: 'total', depth: 0 },
		{ label: 'Profit for the year', note: null, values: [97_500, 0], kind: 'grand', depth: 0 },
	],
	dashForNothing: false,
	notesSheet: 'P&L notes',
	notesTitle: 'NOTES TO THE PROFIT AND LOSS ACCOUNT',
	notesUnit: 'All amounts in ₹, year ended 31 March 2027',
	notesColumn: 'Year ended 31 Mar 2027',
	notes: [
		{
			number: 1,
			title: 'Revenue',
			rows: [{ label: 'Sales', paise: 100_000 }],
			totalLabel: 'Total',
			paise: 100_000,
		},
	],
	partners: { columns: ['A Sen'], rows: [{ label: 'Balance', values: [5_000], bold: true }] },
	footer: 'K.R. Marketing · Profit and loss account, FY 2026-27',
	landscape: false,
	fileName: 'profit-and-loss-2026-04-01-to-2027-03-31',
	draft: null,
	...over,
});

/** Our blocks for a document and output, with some changed. */
const blocks = (
	kind: StatementDocument['kind'],
	output: 'pdf' | 'xlsx',
	change: Partial<Record<DocumentBlock['type'], Partial<DocumentBlock> | null>> = {},
): DocumentBlock[] =>
	ourBlocks(kind, output).flatMap((block) => {
		if (!(block.type in change)) return [block];
		const patch = change[block.type];
		return patch === null ? [] : [{ ...block, ...patch }];
	});

const read = async (book: ExcelJS.Workbook) => {
	const back = new ExcelJS.Workbook();
	await back.xlsx.load((await book.xlsx.writeBuffer()) as never);
	return back;
};

describe('the company header’s lines (§9)', () => {
	it('prints every GSTIN, or only the chosen location’s on its own statement', () => {
		expect(gstinLine(COMPANY, 'all')).toBe('GSTIN 19DBYPS6736R1ZZ (West Bengal) · 16DBYPS6736R1Z5 (Tripura)');
		expect(gstinLine(COMPANY, 'chosen')).toBe(gstinLine(COMPANY, 'all'));
		expect(gstinLine({ ...COMPANY, here: HERE }, 'chosen')).toBe('GSTIN 16DBYPS6736R1Z5 (Tripura)');
		expect(gstinLine({ ...COMPANY, here: { ...HERE, gstin: null } }, 'chosen')).toBe('');
		expect(gstinLine({ ...COMPANY, gstins: [] }, 'all')).toBe('');
		expect(contactLine(COMPANY)).toBe('+91 33 0000 0000 · wecare@saha-textile.test');
		expect(contactLine({ ...COMPANY, phone: '', email: '' })).toBe('');
	});

	it('ticks the owner, address, GSTINs and contact, centred or on the left', () => {
		const all = statementHtml(
			doc({ company: { ...COMPANY, here: HERE } }),
			'',
			blocks('profitAndLoss', 'pdf', {
				companyHeader: {
					fields: ['tradeName', 'owner', 'address', 'gstins', 'contact'],
					align: 'left',
					gstinsOf: 'chosen',
				},
			}),
		);
		expect(all).toContain(
			'<div class="head left"><h1>K.R. MARKETING</h1><p>Proprietor: Ananya Sen · PAN DBYPS6736R</p><p>Agartala 799001</p><p>GSTIN 16DBYPS6736R1Z5 (Tripura)</p><p>+91 33 0000 0000 · wecare@saha-textile.test</p></div>',
		);
		const bare = statementHtml(
			doc(),
			'',
			blocks('profitAndLoss', 'pdf', {
				companyHeader: { fields: ['tradeName'], align: undefined, gstinsOf: undefined },
			}),
		);
		expect(bare).toContain('<div class="head"><h1>K.R. MARKETING</h1></div>');
		// A header block with no GSTIN choice prints them all.
		const choiceless = statementHtml(
			doc(),
			'',
			blocks('profitAndLoss', 'pdf', { companyHeader: { fields: ['tradeName', 'gstins'], gstinsOf: undefined } }),
		);
		expect(choiceless).toContain('<p>GSTIN 19DBYPS6736R1ZZ (West Bengal) · 16DBYPS6736R1Z5 (Tripura)</p>');
	});
});

describe('the signatures, notes and footer as ticked (§9)', () => {
	it('signs as the CA, the business or both, with the place of the location’s statement', () => {
		const ca = statementHtml(doc(), '', blocks('profitAndLoss', 'pdf', { caSignatures: { fields: ['caBlock'] } }));
		expect(ca).toContain('Chartered Accountants');
		expect(ca).not.toContain('<b>For K.R. Marketing</b>');
		expect(ca).not.toContain('Place:');
		const business = statementHtml(
			doc({ company: { ...COMPANY, here: HERE } }),
			'',
			blocks('profitAndLoss', 'pdf', { caSignatures: { fields: ['businessBlock', 'place'] } }),
		);
		expect(business).toContain('<div class="sig"><div></div>');
		expect(business).toContain('<b>For K.R. Marketing</b>');
		expect(business).toContain('Place: Agartala · Date: ____________');
		// Only the place: no signature boxes at all.
		const placeOnly = statementHtml(
			doc(),
			'',
			blocks('profitAndLoss', 'pdf', { caSignatures: { fields: ['place'] } }),
		);
		expect(placeOnly).not.toContain('class="sig"');
		expect(placeOnly).toContain('Place: Barasat');
		// A location with no place of its own: the company's.
		expect(
			statementHtml(
				doc({ company: { ...COMPANY, here: { ...HERE, place: '' } } }),
				'',
				blocks('profitAndLoss', 'pdf', { caSignatures: { fields: ['place'] } }),
			),
		).toContain('Place: Barasat');
	});

	it('puts the notes and the partners after the statement’s page in the format’s order, each only when shown', () => {
		const order = blocks('profitAndLoss', 'pdf');
		const partnersFirst = [
			...order.filter((b) => b.type !== 'statementNotes' && b.type !== 'footer'),
			...order.filter((b) => b.type === 'statementNotes'),
		];
		const html = statementHtml(doc(), '', partnersFirst);
		expect(html.indexOf('Partners’ capital')).toBeLessThan(html.indexOf('Note 1 · Revenue'));
		// Notes hidden, partners shown: the partners alone after the page, and no Note column.
		const noNotes = statementHtml(doc(), '', blocks('profitAndLoss', 'pdf', { statementNotes: { hidden: true } }));
		expect(noNotes).toContain('Partners’ capital');
		expect(noNotes).not.toContain('Note 1 ·');
		expect(noNotes).not.toContain('<th class="n">Note</th>');
		// Partners hidden, or none to show; the header hidden: the notes' page starts with the trade name alone.
		const notesOnly = statementHtml(
			doc({ partners: null }),
			'',
			blocks('profitAndLoss', 'pdf', { companyHeader: { hidden: true } }),
		);
		expect(notesOnly).toContain('<div class="pb"></div><div class="head"><h1>K.R. MARKETING</h1></div>');
		expect(notesOnly).not.toContain('Partners’ capital');
		const partnersOff = statementHtml(doc(), '', blocks('profitAndLoss', 'pdf', { partners: { hidden: true } }));
		expect(partnersOff).not.toContain('Partners’ capital');
		// Nothing to print after the page: no new page.
		expect(statementHtml(doc({ notes: [], partners: null }), '')).not.toContain('class="pb"');
	});

	it('prints the footer’s line and page numbers as ticked, or an empty band', () => {
		const document = doc();
		expect(
			statementFooter(document, blocks('profitAndLoss', 'pdf', { footer: { fields: ['pageNumber'] } })),
		).toContain('<span></span><span>Page');
		expect(
			statementFooter(document, blocks('profitAndLoss', 'pdf', { footer: { fields: ['footerLine'] } })),
		).toContain('FY 2026-27</span><span></span>');
		expect(statementFooter(document, blocks('profitAndLoss', 'pdf', { footer: null }))).toContain(
			'<span></span><span></span>',
		);
	});

	it('draws P&L by location without a Note column, its section lines only with Show notes', () => {
		const byLocation = doc({
			kind: 'plByLocation',
			noted: true,
			columns: [
				{ title: 'BAR · Barasat', heading: ['BAR', 'Barasat'], holds: 'location' },
				{ title: 'Total', heading: ['Total', ''], holds: 'total' },
			],
			rows: [
				{ label: 'Income', note: null, values: [100, 100], kind: 'line', depth: 0, bold: true },
				{ label: 'Revenue', note: null, values: [100, 100], kind: 'line', depth: 1, detail: true },
			],
			dashForNothing: true,
			notes: [],
			partners: null,
		});
		const html = statementHtml(byLocation, '', ourBlocks('plByLocation', 'pdf'));
		expect(html).not.toContain('<th class="n">Note</th>');
		expect(html).toContain('<td>Revenue</td>');
		expect(html).toContain('<th>Total</th>');
	});
});

describe('an Excel format’s look (§9)', () => {
	it('reads ours where a block leaves a setting out, and no print setup when it is hidden', () => {
		const look = sheetLook('profitAndLoss', [
			{ id: 'sheetHeader', type: 'sheetHeader', hidden: false, fields: [], heading: '', text: '', sizes: {} },
			{ id: 'sheetHeadings', type: 'sheetHeadings', hidden: false, fields: [], heading: '', text: '', sizes: {} },
			{ id: 'sheetRows', type: 'sheetRows', hidden: false, fields: [], heading: '', text: '', sizes: {} },
			{ id: 'printSetup', type: 'printSetup', hidden: false, fields: [], heading: '', text: '', sizes: {} },
		]);
		expect(look).toMatchObject({
			merge: 'data',
			align: 'centre',
			headingRow: 9,
			fill: null,
			numbers: 'brackets',
			notesSheet: false,
			print: { orientation: 'portrait', oneWide: false, repeatHeadings: false },
		});
		expect(look.rows).toHaveLength(7);
		expect(look.columns.map((c) => c.shows)).toEqual(['particulars', 'note', 'thisPeriod', 'yearBefore']);
		// No blocks at all: ours, no switches on.
		const none = sheetLook('balanceSheet', []);
		expect(none).toMatchObject({ headingRow: 9, filters: false, freeze: false, print: null });
		// A heading row above the header's last row moves below it.
		expect(
			sheetLook('profitAndLoss', blocks('profitAndLoss', 'xlsx', { sheetHeadings: { sheet: { headingRow: 3 } } }))
				.headingRow,
		).toBe(8);
		expect(
			sheetLook('profitAndLoss', blocks('profitAndLoss', 'xlsx', { printSetup: { hidden: true } })).print,
		).toBeNull();
		// A workbook without a print setup leaves Excel's own page settings.
		const unset = statementBook(doc(), blocks('profitAndLoss', 'xlsx', { printSetup: { hidden: true } }));
		expect((unset.worksheets[0] as ExcelJS.Worksheet).pageSetup.printTitlesRow).toBeUndefined();
		expect((unset.worksheets[0] as ExcelJS.Worksheet).pageSetup.paperSize).toBeUndefined();
		expect((unset.worksheets[0] as ExcelJS.Worksheet).pageSetup.fitToPage).toBeFalsy();
	});

	it('writes ours: merged header, filled bold headings, frozen, filters, totals, a double line under the result', async () => {
		const book = await read(statementBook(doc()));
		expect(book.worksheets.map((w) => w.name)).toEqual(['Profit and loss', 'P&L notes', 'Partners accounts']);
		const sheet = book.worksheets[0] as ExcelJS.Worksheet;
		expect(sheet.getCell('A1').value).toBe('K.R. MARKETING');
		expect(sheet.getCell('A9').fill).toMatchObject({ fgColor: { argb: 'FFE7F0EC' } });
		expect(sheet.views[0]).toMatchObject({ state: 'frozen', ySplit: 9 });
		expect(sheet.autoFilter).toBeTruthy();
		expect(sheet.pageSetup).toMatchObject({ orientation: 'portrait', fitToWidth: 1, printTitlesRow: '9:9' });
		// Revenue: indented one step, its note, the year before blank in the first year.
		expect(sheet.getRow(11).values).toEqual([undefined, 'Revenue', 1, 1000]);
		expect(sheet.getCell('A11').alignment).toMatchObject({ indent: 1 });
		expect(sheet.getCell('A13').font).toMatchObject({ bold: true });
		expect(sheet.getCell('C14').border).toMatchObject({ bottom: { style: 'double' } });
	});

	it('writes a format’s own choices: left, no merge, no fill or heading style, minus, no indent, totals plain, zeros', async () => {
		const own = blocks('profitAndLoss', 'xlsx', {
			sheetHeader: {
				align: 'left',
				sheet: {
					merge: 'none',
					rows: [
						{ shows: 'tradeName', size: 14, bold: true, italic: false },
						{ shows: 'contact', size: 9, bold: false, italic: false },
						{ shows: 'unit', size: 9, bold: false, italic: true },
					],
				},
			},
			sheetHeadings: {
				fields: [],
				sheet: {
					headingRow: 5,
					columns: [
						{ shows: 'particulars', width: 40 },
						{ shows: 'thisPeriod', width: 20 },
						{ shows: 'yearBefore', width: 20 },
					],
				},
			},
			sheetRows: { fields: ['notesWithShowNotes'], sheet: { numbers: 'minus' } },
			printSetup: { fields: [], sheet: { orientation: 'landscape' } },
		});
		const book = statementBook(doc({ noted: false }), own);
		// Show notes off with "notes only with Show notes": no notes sheet, no note column.
		expect(book.worksheets.map((w) => w.name)).toEqual(['Profit and loss']);
		const sheet = book.worksheets[0] as ExcelJS.Worksheet;
		expect(sheet.getCell('A1').alignment).toMatchObject({ horizontal: 'left' });
		expect(sheet.getCell('A2').value).toBe('+91 33 0000 0000 · wecare@saha-textile.test');
		expect(sheet.getCell('A3').font).toMatchObject({ italic: true, color: { argb: 'FF555555' } });
		expect(sheet.getRow(5).values).toEqual([
			undefined,
			'Particulars',
			'Year ended 31 Mar 2027',
			'Year ended 31 Mar 2026',
		]);
		expect(sheet.getCell('A5').font).toBeUndefined();
		expect(sheet.getCell('A5').fill).toBeUndefined();
		expect(sheet.views[0]).not.toHaveProperty('state', 'frozen');
		expect(sheet.autoFilter).toBeFalsy();
		expect(sheet.pageSetup).toMatchObject({ orientation: 'landscape' });
		expect(sheet.pageSetup.printTitlesRow).toBeUndefined();
		// The year before reads 0 (blank in the first year is off); a loss with a minus; no indent; plain totals.
		expect(sheet.getRow(7).values).toEqual([undefined, 'Revenue', 1000, 0]);
		expect(sheet.getCell('B8').numFmt).toBe('#,##0.00;-#,##0.00;"–"');
		expect(sheet.getCell('A7').alignment).toBeUndefined();
		expect(sheet.getCell('B9').border).toBeUndefined();
		// Without the double line, the result is a plain total.
		expect(sheet.getCell('B10').border).toBeUndefined();
		expect(sheet.getCell('B10').font).toBeUndefined();
		// With totals in bold, the result is too, ruled above.
		const bold = await read(
			statementBook(
				doc(),
				blocks('profitAndLoss', 'xlsx', {
					sheetRows: { fields: ['totalsBold'] },
					notesSheet: { hidden: true },
				}),
			),
		);
		const ruled = bold.worksheets[0] as ExcelJS.Worksheet;
		expect(bold.worksheets.map((w) => w.name)).toEqual(['Profit and loss']);
		expect(ruled.getCell('B14').border).toEqual({ top: { style: 'thin' } });
		// One column: nothing to merge the header over.
		const narrow = await read(
			statementBook(
				doc(),
				blocks('profitAndLoss', 'xlsx', {
					sheetHeadings: { sheet: { columns: [{ shows: 'particulars', width: 30 }] } },
				}),
			),
		);
		expect((narrow.worksheets[0] as ExcelJS.Worksheet).model.merges).toEqual([]);
	});

	it('prints P&L by location wide past four locations, its lines as its condition says', async () => {
		const locations = ['A', 'B', 'C', 'D', 'E'].map((code) => ({
			title: `${code} · ${code}`,
			heading: [code, code] as [string, string],
			holds: 'location' as const,
		}));
		const wide = doc({
			kind: 'plByLocation',
			noted: false,
			landscape: true,
			columns: [...locations, { title: 'Total', heading: ['Total', ''], holds: 'total' }],
			rows: [
				{ label: 'Income', note: null, values: [1, 2, 3, 4, 5, 15], kind: 'line', depth: 0, bold: true },
				{ label: 'Revenue', note: null, values: [1, 2, 3, 4, 5, 15], kind: 'line', depth: 1, detail: true },
			],
			notes: [],
			partners: null,
		});
		const tops = (await read(statementBook(wide))).worksheets[0] as ExcelJS.Worksheet;
		expect(tops.pageSetup.orientation).toBe('landscape');
		expect(tops.getRow(11).values).toEqual([]);
		// Every line, whatever Show notes says, when the format always shows them; portrait when not wide.
		const always = blocks('plByLocation', 'xlsx', { sheetRows: { fields: ['indent'] } });
		const lines = (await read(statementBook({ ...wide, landscape: false }, always)))
			.worksheets[0] as ExcelJS.Worksheet;
		expect(lines.getCell('A11').value).toBe('Revenue');
		expect(lines.pageSetup.orientation).toBe('portrait');
		// The notes sheet never goes with P&L by location.
		expect(statementBook(wide, always).worksheets).toHaveLength(1);
	});
});

describe('the builder’s sheet preview (§9)', () => {
	it('draws the first sheet as a grid with letters, merged rows, the frozen row and filter buttons', () => {
		const book = statementBook(doc());
		const html = sheetPreviewHtml(book, sheetLook('profitAndLoss', ourBlocks('profitAndLoss', 'xlsx')));
		expect(html).toContain(
			'Profit and loss | P&amp;L notes | Partners accounts · frozen below row 9 · filters on row 9',
		);
		expect(html).toContain('<th>A</th><th>B</th><th>C</th><th>D</th>');
		expect(html).toContain('colspan="4"');
		expect(html).toContain('<tr class="fz"><th>9</th>');
		expect(html).toContain('<span class="fb">▾</span>');
		expect(html).toContain('font-style:italic');
		expect(html).toContain('background:#E7F0EC');
		expect(html).toContain('(25.00)');
		expect(html).toContain('3px double #333');
		expect(html).toContain('padding-left:13px');
	});

	it('writes a loss with a minus, nothing as a dash, and plain cells and columns as Excel would', () => {
		const book = new ExcelJS.Workbook();
		const sheet = book.addWorksheet('Plain');
		sheet.getCell('A1').value = 'Words';
		sheet.getCell('B1').value = -12.5;
		sheet.getCell('B1').numFmt = '#,##0.00;-#,##0.00;"–"';
		sheet.getCell('C1').value = 0;
		sheet.getCell('C1').numFmt = '#,##0.00';
		sheet.getCell('D1').value = 7;
		sheet.getCell('E1').value = 8;
		sheet.getCell('E1').numFmt = '0';
		sheet.getCell('E1').alignment = { horizontal: 'center', wrapText: true };
		sheet.getCell('A2').border = { top: { style: 'thin' }, bottom: { style: 'thin' } };
		sheet.getCell('A2').font = { size: 10 };
		const look = { ...sheetLook('profitAndLoss', []), freeze: false };
		const html = sheetPreviewHtml(book, look);
		expect(html).toContain('<div class="tabs">Plain</div>');
		expect(html).toContain('>-12.50<');
		expect(html).toContain('>–<');
		expect(html).toContain('>7<');
		expect(html).toContain('text-align:center;white-space:normal');
		expect(html).toContain('border-top:1px solid #333;border-bottom:1px solid #333');
		expect(html).toContain('<col style="width:68px">');
		expect(html).not.toContain('class="fz"');
		expect(html).not.toContain('class="fb"');
		// Past Z the letters go AA, AB…
		const wide = new ExcelJS.Workbook();
		wide.addWorksheet('Wide').getCell('AB1').value = 'x';
		expect(sheetPreviewHtml(wide, look)).toContain('<th>Z</th><th>AA</th><th>AB</th>');
	});
});
