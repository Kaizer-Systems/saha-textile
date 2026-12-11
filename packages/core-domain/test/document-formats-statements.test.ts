import type { DocumentBlock, DocumentFormat, DocumentKind, TaxRuleSetContent } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	blankBlocks,
	checkFormatBlocks,
	deleteRefusal,
	DOCUMENT_FIELDS_RULE_SET,
	DOCUMENT_SPECS,
	documentSpec,
	isStatementDoc,
	OLD_PARTY_FIELDS,
	ourBlocks,
	SELLER_LINES,
	seedDocumentFormats,
	seededFormatId,
	specOn,
	starterSheet,
	switchOffRefusal,
	switchOnPlan,
	upgradeSellerLines,
} from '../src/documents/index';
import { starterTemplates } from '../src/templates/index';

/**
 * Locations brief §9 (9.1, approved 7 Dec 2026): the financial statements as document formats, a PDF and an Excel
 * workbook each; and §9b (9.2): the seller block's lines in place of the one party tick.
 */

const STATEMENTS = ['profitAndLoss', 'balanceSheet', 'plByLocation'] as const;
/** The document-line rules as the library installs them (builder K's RS-DOC-FIELDS), read today. */
const LINE_RULES = {
	entries: (
		starterTemplates('2026-12-12T00:00:00.000Z')
			.find((template) => template.code === DOCUMENT_FIELDS_RULE_SET)
			?.versions.at(-1)?.content as TaxRuleSetContent
	).entries,
	day: '2026-12-12',
};
const types = (blocks: readonly DocumentBlock[]) => blocks.map((item) => item.type);
const byType = (blocks: readonly DocumentBlock[], type: string) => blocks.find((item) => item.type === type);

const format = (
	id: string,
	doc: DocumentKind,
	output: 'pdf' | 'xlsx' | undefined,
	active: boolean,
	seeded = false,
): DocumentFormat => ({
	id,
	doc,
	name: id,
	about: '',
	paper: 'a4',
	...(output ? { output } : {}),
	blocks: ourBlocks(doc, output ?? 'pdf'),
	active,
	seeded,
	version: 1,
	updatedAt: null,
	updatedBy: null,
});

describe('the statements among the documents (§9)', () => {
	it('puts the three statements in their own group, making a PDF or an Excel workbook', () => {
		for (const doc of STATEMENTS) {
			expect(isStatementDoc(doc)).toBe(true);
			expect(DOCUMENT_SPECS[doc]).toMatchObject({ doc, group: 'statements', gst: false });
			expect(documentSpec(doc).outputs).toEqual(['pdf', 'xlsx']);
		}
		expect(isStatementDoc('taxInvoice')).toBe(false);
		expect(isStatementDoc('payslip')).toBe(false);
		expect(documentSpec('taxInvoice').outputs).toEqual(['pdf']);
	});

	it('gives a statement’s PDF the company header, title, table, notes, partners, signatures and footer', () => {
		expect(types(ourBlocks('profitAndLoss'))).toEqual([
			'companyHeader',
			'statementTitle',
			'statementTable',
			'statementNotes',
			'partners',
			'caSignatures',
			'footer',
		]);
		const header = byType(ourBlocks('balanceSheet'), 'companyHeader');
		expect(header).toMatchObject({
			fields: ['tradeName', 'owner', 'address', 'gstins'],
			align: 'centre',
			gstinsOf: 'all',
			hidden: false,
		});
		expect(header).not.toHaveProperty('sheet');
		// P&L by location has no notes or partners, and ours keeps its signatures switched off.
		const byLocation = ourBlocks('plByLocation');
		expect(types(byLocation)).toEqual([
			'companyHeader',
			'statementTitle',
			'statementTable',
			'caSignatures',
			'footer',
		]);
		expect(byType(byLocation, 'caSignatures')?.hidden).toBe(true);
		expect(blankBlocks('profitAndLoss').map((item) => [item.type, item.fields])).toEqual([
			['companyHeader', ['tradeName']],
			['statementTitle', []],
			['statementTable', []],
		]);
	});

	it('starts a statement’s workbook as the approved sample', () => {
		const sheet = ourBlocks('profitAndLoss', 'xlsx');
		expect(types(sheet)).toEqual(['sheetHeader', 'sheetHeadings', 'sheetRows', 'notesSheet', 'printSetup']);
		const header = byType(sheet, 'sheetHeader');
		expect(header?.align).toBe('centre');
		expect(header?.sheet).toEqual({
			rows: [
				{ shows: 'tradeName', size: 16, bold: true, italic: false },
				{ shows: 'owner', size: 10, bold: false, italic: false },
				{ shows: 'address', size: 10, bold: false, italic: false },
				{ shows: 'gstins', size: 10, bold: false, italic: false },
				{ shows: 'blank', size: 10, bold: false, italic: false },
				{ shows: 'title', size: 12, bold: true, italic: false },
				{ shows: 'unit', size: 10, bold: false, italic: true },
			],
			merge: 'data',
		});
		expect(byType(sheet, 'sheetHeadings')).toMatchObject({
			fields: ['filters', 'freeze', 'headingStyle'],
			sheet: {
				headingRow: 9,
				fill: '#E7F0EC',
				columns: [
					{ shows: 'particulars', width: 50 },
					{ shows: 'note', width: 8 },
					{ shows: 'thisPeriod', width: 22 },
					{ shows: 'yearBefore', width: 22 },
				],
			},
		});
		expect(byType(sheet, 'sheetRows')).toMatchObject({
			fields: ['indent', 'totalsBold', 'finalDouble', 'blankFirstYear', 'notesWithShowNotes'],
			sheet: { numbers: 'brackets' },
		});
		expect(byType(sheet, 'notesSheet')).toMatchObject({ fields: ['noteNumber'] });
		expect(byType(sheet, 'notesSheet')).not.toHaveProperty('sheet');
		expect(byType(sheet, 'printSetup')?.sheet).toEqual({ orientation: 'portrait' });

		const byLocation = ourBlocks('plByLocation', 'xlsx');
		expect(types(byLocation)).toEqual(['sheetHeader', 'sheetHeadings', 'sheetRows', 'printSetup']);
		expect(byType(byLocation, 'sheetHeadings')?.sheet?.columns).toEqual([
			{ shows: 'particulars', width: 50 },
			{ shows: 'location', width: 22 },
			{ shows: 'total', width: 22 },
		]);
		expect(byType(byLocation, 'sheetRows')?.fields).toContain('linesWithShowNotes');
		expect(byType(byLocation, 'printSetup')?.sheet).toEqual({ orientation: 'auto' });
		expect(blankBlocks('balanceSheet', 'xlsx').map((item) => item.type)).toEqual([
			'sheetHeader',
			'sheetHeadings',
			'sheetRows',
		]);
		// A block with no sheet settings of its own, and a document with no workbook at all.
		expect(starterSheet('profitAndLoss', 'notesSheet')).toBeUndefined();
		expect(starterSheet('taxInvoice', 'table')).toBeUndefined();
		expect(ourBlocks('taxInvoice', 'xlsx')).toEqual([]);
	});

	it('passes ours and a blank start in both outputs, and refuses a block of the other output', () => {
		for (const doc of STATEMENTS) {
			for (const output of ['pdf', 'xlsx'] as const) {
				expect(checkFormatBlocks(doc, ourBlocks(doc, output), output)).toEqual([]);
				expect(checkFormatBlocks(doc, blankBlocks(doc, output), output)).toEqual([]);
			}
		}
		const mixed = [...ourBlocks('profitAndLoss'), ...ourBlocks('profitAndLoss', 'xlsx').slice(0, 1)];
		expect(checkFormatBlocks('profitAndLoss', mixed)).toEqual([
			{ code: 'wrong_output', blockId: 'sheetHeader', field: null },
		]);
		expect(
			checkFormatBlocks(
				'profitAndLoss',
				[...ourBlocks('profitAndLoss', 'xlsx'), ourBlocks('profitAndLoss')[0]!],
				'xlsx',
			),
		).toEqual([{ code: 'wrong_output', blockId: 'companyHeader', field: null }]);
	});

	it('checks a workbook’s heading row and columns', () => {
		const ours = ourBlocks('profitAndLoss', 'xlsx');
		const change = (type: string, sheet: DocumentBlock['sheet']) =>
			ours.map((item) => (item.type === type ? { ...item, sheet } : item));
		const codes = (blocks: DocumentBlock[], doc: DocumentKind = 'profitAndLoss') =>
			checkFormatBlocks(doc, blocks, 'xlsx').map((item) => `${item.code}:${item.blockId}`);
		const headings = byType(ours, 'sheetHeadings')?.sheet;

		// On the last header row, or above it: refused. One row below the header rows is fine.
		expect(codes(change('sheetHeadings', { ...headings, headingRow: 7 }))).toEqual([
			'heading_row_overlaps:sheetHeadings',
		]);
		expect(codes(change('sheetHeadings', { ...headings, headingRow: 8 }))).toEqual([]);
		// Headings with no settings of their own sit two rows below the header and show no columns.
		expect(codes(change('sheetHeadings', undefined))).toEqual(['columns_invalid:sheetHeadings']);
		// A header with no rows, or no settings at all, leaves any heading row free.
		expect(codes(change('sheetHeader', { merge: 'data' }))).toEqual([]);
		expect(codes(change('sheetHeader', undefined))).toEqual([]);

		const columns = (shows: string[]) =>
			change('sheetHeadings', {
				...headings,
				columns: shows.map((item) => ({ shows: item as 'particulars', width: 20 })),
			});
		expect(codes(columns(['note', 'particulars']))).toEqual(['columns_invalid:sheetHeadings']);
		expect(codes(columns(['particulars', 'note', 'note']))).toEqual(['columns_invalid:sheetHeadings']);
		expect(codes(columns(['particulars', 'location']))).toEqual(['columns_invalid:sheetHeadings']);
		expect(codes(columns(['particulars', 'thisPeriod']))).toEqual([]);
		const byLocation = ourBlocks('plByLocation', 'xlsx');
		expect(
			codes(
				byLocation.map((item) =>
					item.type === 'sheetHeadings'
						? {
								...item,
								sheet: {
									...item.sheet,
									columns: [
										{ shows: 'particulars' as const, width: 40 },
										{ shows: 'yearBefore' as const, width: 20 },
									],
								},
							}
						: item,
				),
				'plByLocation',
			),
		).toEqual(['columns_invalid:sheetHeadings']);
		// Without a headings block the workbook misses a block it needs; the sheet checks say nothing more.
		expect(codes(ours.filter((item) => item.type !== 'sheetHeadings'))).toEqual(['required_block_missing:null']);
	});
});

describe('one active format per document and output (§9)', () => {
	const FORMATS = [
		format('pl_pdf', 'profitAndLoss', 'pdf', true, true),
		format('pl_pdf_2', 'profitAndLoss', undefined, false),
		format('pl_xlsx', 'profitAndLoss', 'xlsx', true, true),
		format('pl_xlsx_2', 'profitAndLoss', 'xlsx', false),
		format('bs_xlsx', 'balanceSheet', 'xlsx', true),
		format('bs_xlsx_old', 'balanceSheet', 'xlsx', false),
		format('bs_pdf', 'balanceSheet', undefined, true),
	];

	it('switches on in place of the active format of the same output only', () => {
		expect(switchOnPlan(FORMATS, 'pl_xlsx_2')).toEqual({ on: FORMATS[3], off: FORMATS[2] });
		// A format made before outputs existed makes a PDF.
		expect(switchOnPlan(FORMATS, 'pl_pdf_2')).toEqual({ on: FORMATS[1], off: FORMATS[0] });
		expect(switchOnPlan(FORMATS, 'pl_pdf')).toEqual({ on: FORMATS[0], off: null });
		expect(switchOnPlan(FORMATS, 'nope')).toBeNull();
	});

	it('counts a document’s formats per output when refusing to switch off or delete', () => {
		expect(switchOffRefusal(FORMATS, 'pl_xlsx')).toBe('switch_another');
		expect(switchOffRefusal(FORMATS, 'bs_pdf')).toBe('only_format');
		expect(switchOffRefusal(FORMATS, 'nope')).toBe('only_format');
		expect(deleteRefusal(FORMATS, 'pl_xlsx_2')).toBeNull();
		expect(deleteRefusal(FORMATS, 'pl_pdf_2')).toBeNull();
		expect(deleteRefusal(FORMATS, 'bs_xlsx_old')).toBeNull();
		expect(
			deleteRefusal([FORMATS[6]!, { ...FORMATS[6]!, id: 'bs_pdf_off', active: false }], 'bs_pdf_off'),
		).toBeNull();
		expect(deleteRefusal([FORMATS[4]!, { ...FORMATS[5]!, output: undefined }], 'bs_xlsx_old')).toBe('only_format');
	});

	it('seeds a statement’s PDF and Excel switched on, with fixed ids', () => {
		const seeds = seedDocumentFormats().filter((row) => row.doc === 'balanceSheet');
		expect(seeds.map((row) => [row.id, row.output, row.active, row.seeded, row.name])).toEqual([
			['dfm_balanceSheet_standard', 'pdf', true, true, 'Saha Textile standard'],
			['dfm_balanceSheet_excel', 'xlsx', true, true, 'Saha Textile standard'],
		]);
		expect(seededFormatId('plByLocation', 'excel')).toBe('dfm_plByLocation_excel');
		expect(seeds[1]?.blocks).toEqual(ourBlocks('balanceSheet', 'xlsx'));
	});
});

describe('the seller block’s lines (§9b)', () => {
	it('offers every line, locks what Rule 46 needs on a GST document, and ticks all but the S&E number in ours', () => {
		// Owner lock (12 Dec 2026): Rule 46's lines and the PAN come from the dated rules, laid over the spec on a day.
		const invoice = specOn('taxInvoice', LINE_RULES).blocks.find((item) => item.type === 'brand');
		expect(invoice?.fields).toEqual(['logo', ...SELLER_LINES]);
		expect(invoice?.lockedFields).toEqual(['legalName', 'address', 'state', 'gstin']);
		expect(invoice?.required).toBe(true);
		expect(DOCUMENT_SPECS.taxInvoice.blocks.find((item) => item.type === 'brand')?.lockedFields).toEqual([]);
		expect(byType(ourBlocks('taxInvoice'), 'brand')?.fields).not.toContain('pan');
		expect(byType(ourBlocks('taxInvoice', 'pdf', LINE_RULES), 'brand')?.fields).toEqual([
			'logo',
			'legalName',
			'name',
			'address',
			'state',
			'gstin',
			'phone',
			'email',
			'pan',
		]);
		// A party document: nothing locked, no PAN in ours, the block may be hidden.
		const slip = DOCUMENT_SPECS.packingSlip.blocks.find((item) => item.type === 'brand');
		expect(slip).toMatchObject({ lockedFields: [], required: false });
		expect(byType(ourBlocks('packingSlip', 'pdf', LINE_RULES), 'brand')?.fields).not.toContain('pan');
		// The payer always names itself; a stock document prints no logo; a payroll document needs its heading.
		expect(DOCUMENT_SPECS.paymentVoucher.blocks.find((item) => item.type === 'brand')).toMatchObject({
			lockedFields: ['legalName'],
			required: true,
		});
		expect(DOCUMENT_SPECS.stockCount.blocks.find((item) => item.type === 'brand')?.fields).toEqual([
			...SELLER_LINES,
		]);
		expect(DOCUMENT_SPECS.payslip.blocks.find((item) => item.type === 'brand')).toMatchObject({
			lockedFields: [],
			required: true,
		});
		expect(OLD_PARTY_FIELDS).toEqual(['seller', 'buyerShop', 'payer', 'shop']);
	});

	it('turns an old format’s party tick into ours’s lines, keeping its own logo, phone and email', () => {
		const old = (fields: string[]): DocumentBlock[] => [
			{ id: 'brand', type: 'brand', hidden: false, fields, heading: '', text: '', sizes: {} },
			byType(ourBlocks('taxInvoice'), 'title')!,
		];
		expect(upgradeSellerLines('taxInvoice', old(['seller', 'phone']), LINE_RULES)?.[0]?.fields).toEqual([
			'legalName',
			'name',
			'address',
			'state',
			'gstin',
			'phone',
			'pan',
		]);
		const upgraded = upgradeSellerLines('packingSlip', old(['logo', 'seller', 'email']));
		expect(upgraded?.[0]?.fields).toEqual(['logo', 'legalName', 'name', 'address', 'state', 'gstin', 'email']);
		expect(upgraded?.[1]).toEqual(old([])[1]);
		expect(upgradeSellerLines('stockCount', old(['shop']))?.[0]?.fields).toEqual([
			'legalName',
			'name',
			'address',
			'state',
			'gstin',
		]);
		expect(upgradeSellerLines('paymentVoucher', old(['payer', 'logo']))?.[0]?.fields).toEqual([
			'logo',
			'legalName',
			'name',
			'address',
			'state',
			'gstin',
		]);
		// Already lines, or a document without a seller block: nothing to do.
		expect(upgradeSellerLines('taxInvoice', ourBlocks('taxInvoice'))).toBeNull();
		expect(upgradeSellerLines('profitAndLoss', ourBlocks('profitAndLoss'))).toBeNull();
	});
});
