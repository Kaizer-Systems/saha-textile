import { TestBed } from '@angular/core/testing';
import { DomSanitizer } from '@angular/platform-browser';
import { ActivatedRoute, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { BehaviorSubject, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { DocumentFormatService } from '@data-access/services/document-format.service';
import { NotificationService } from '@data-access/services/notification.service';

import { FormatBuilder } from './format-builder';

import type { DocumentBlock, DocumentFormat, DocumentSpec } from '@saha-textile/contracts';

/**
 * The format builder for statements and the seller's lines (locations brief §9 and §9b): what a format makes, the Excel
 * blocks' settings (header rows, headings, columns, fill), the seller lines' sources, Preview as a location, and an
 * Excel format's preview saved as a workbook.
 */

/** Queries read `h.data` by their key joined with "/"; `put()` changes one and makes the page read again. */
const h = vi.hoisted(() => ({
	data: new Map<string, unknown>(),
	queryFns: [] as Array<() => unknown>,
	bump: (): void => undefined,
}));
vi.mock('@tanstack/angular-query-experimental', async (original) => {
	const actual = await original<typeof import('@tanstack/angular-query-experimental')>();
	const { computed, signal } = await import('@angular/core');
	const version = signal(0);
	h.bump = () => version.update((value) => value + 1);
	return {
		...actual,
		injectQuery: (options: () => { queryKey: readonly unknown[]; queryFn: () => unknown }) => {
			h.queryFns.push(() => options().queryFn());
			return {
				data: computed(() => {
					version();
					return h.data.get(options().queryKey.join('/'));
				}),
				isPending: () => false,
			};
		},
	};
});
const put = (key: string, value: unknown) => {
	if (value === undefined) h.data.delete(key);
	else h.data.set(key, value);
	h.bump();
};

const block = (type: DocumentBlock['type'], extra: Partial<DocumentBlock> = {}): DocumentBlock => ({
	id: type,
	type,
	hidden: false,
	fields: [],
	heading: '',
	text: '',
	sizes: {},
	...extra,
});

const statementSpec = {
	doc: 'profitAndLoss',
	group: 'statements',
	gst: false,
	tree: false,
	outputs: ['pdf', 'xlsx'],
	blocks: [
		{ type: 'companyHeader', fields: ['tradeName', 'address'], lockedFields: [], required: true },
		{ type: 'footer', fields: ['pageNumber'], lockedFields: [], required: false },
		{ type: 'sheetHeader', fields: [], lockedFields: [], required: true, output: 'xlsx' },
		{
			type: 'sheetHeadings',
			fields: ['filters', 'freeze', 'headingStyle'],
			lockedFields: [],
			required: true,
			output: 'xlsx',
		},
		{
			type: 'sheetRows',
			fields: ['indent', 'totalsBold', 'finalDouble'],
			lockedFields: ['indent'],
			required: true,
			output: 'xlsx',
		},
		{
			type: 'printSetup',
			fields: ['oneWide', 'repeatHeadings'],
			lockedFields: [],
			required: false,
			output: 'xlsx',
		},
	],
} as unknown as DocumentSpec;

const sellerSpec = {
	doc: 'taxInvoice',
	group: 'sales',
	gst: true,
	tree: false,
	blocks: [{ type: 'brand', fields: ['logo', 'legalName', 'gstin', 'pan'], lockedFields: ['gstin'], required: true }],
} as unknown as DocumentSpec;

const VIEW = {
	groups: [
		{ group: 'statements', documents: [{ doc: 'profitAndLoss', spec: statementSpec }] },
		{ group: 'sales', documents: [{ doc: 'taxInvoice', spec: sellerSpec }] },
	],
};

const excel = (extra: Partial<DocumentFormat> = {}): DocumentFormat =>
	({
		id: 'dfm_pl_excel',
		doc: 'profitAndLoss',
		name: 'P&L workbook',
		about: '',
		paper: 'a4',
		output: 'xlsx',
		blocks: [
			block('sheetHeader', {
				sheet: {
					rows: [
						{ shows: 'tradeName', size: 16, bold: true, italic: false },
						{ shows: 'unit', size: 10, bold: false, italic: true },
					],
				},
			}),
			block('sheetHeadings', {
				fields: ['filters'],
				sheet: {
					headingRow: 9,
					fill: '#D9E1F2',
					columns: [
						{ shows: 'particulars', width: 40 },
						{ shows: 'note', width: 8 },
						{ shows: 'thisPeriod', width: 16 },
						{ shows: 'yearBefore', width: 16 },
					],
				},
			}),
			block('sheetRows', { fields: ['indent'] }),
		],
		active: true,
		seeded: true,
		version: 1,
		updatedAt: null,
		updatedBy: null,
		...extra,
	}) as DocumentFormat;

let words: Record<string, string> = {};
const t = (key: string, params?: Record<string, unknown>) =>
	words[key] ?? (params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key);

function setUp(format: DocumentFormat) {
	const service = {
		list: vi.fn(() => of(VIEW)),
		one: vi.fn(() => of(format)),
		preview: vi.fn((_id: string, _body: unknown) => of('<div class="dz-seller"><b>K.R. Marketing</b></div>')),
		draftPdf: vi.fn((_id: string, _body: unknown) => of(new Blob(['xlsx']))),
	};
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const locations = { list: vi.fn(() => of([])) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: DocumentFormatService, useValue: service },
			{ provide: LocationsGateway, useValue: locations },
			{ provide: QueryClient, useValue: { invalidateQueries: vi.fn(async () => undefined) } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: TranslocoService, useValue: { translate: t } },
			{ provide: AuthStore, useValue: { permissions: () => ['setting.edit'] } },
			{ provide: DomSanitizer, useValue: { bypassSecurityTrustHtml: (html: string) => html } },
			{
				provide: ActivatedRoute,
				useValue: { paramMap: new BehaviorSubject(convertToParamMap({ id: format.id })) },
			},
		],
	});
	TestBed.overrideComponent(FormatBuilder, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(FormatBuilder);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, service, notifier, locations };
}

async function builder(format: DocumentFormat = excel()) {
	const made = setUp(format);
	for (let i = 0; i < 6; i++) await Promise.resolve();
	return made;
}

const urls = URL as unknown as Record<string, unknown>;
beforeEach(() => {
	vi.useFakeTimers();
	words = {};
	h.data.clear();
	h.queryFns.length = 0;
	put('document-formats', VIEW);
	put('locations/list', [
		{ id: 'loc_bar', name: 'Barasat', active: true },
		{ id: 'loc_old', name: 'Closed shop', active: false },
		{ id: 'loc_aga', name: 'Agartala', active: true },
	]);
	urls['createObjectURL'] = vi.fn(() => 'blob:1');
	urls['revokeObjectURL'] = vi.fn();
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	delete urls['createObjectURL'];
	delete urls['revokeObjectURL'];
});

describe('a statement’s Excel format in the builder (§9)', () => {
	it('knows what the format makes, offers only that output’s missing blocks, and reads the active locations', async () => {
		const { page, locations } = await builder();
		expect(page.output()).toBe('xlsx');
		expect(page.statement()).toBe(true);
		expect(page.rowsBlock()?.id).toBe('sheetRows');
		expect(page.missing().map((row) => row.type)).toEqual(['printSetup']);
		expect(page.locations().map((row) => row.id)).toEqual(['loc_bar', 'loc_aga']);
		for (const read of h.queryFns) await read();
		expect(locations.list).toHaveBeenCalled();
		put('locations/list', undefined);
		expect(page.locations()).toEqual([]);

		const pdf = await builder(excel({ output: undefined, blocks: [block('companyHeader')] }));
		expect(pdf.page.output()).toBe('pdf');
		expect(pdf.page.rowsBlock()).toBeNull();
		expect(pdf.page.missing().map((row) => row.type)).toEqual(['footer']);
	});

	it('names the header rows’ and headings’ blocks by their row counts', async () => {
		const { page } = await builder();
		const [header, headings] = page.blocks();
		if (!header || !headings) throw new Error('blocks');
		expect(page.label(header)).toBe('docf_block_sheetHeader(2)');
		expect(page.label(headings)).toBe('docf_block_sheetHeadings(9)');
		expect(page.label(block('sheetHeader'))).toBe('docf_block_sheetHeader(0)');
		expect(page.label(block('sheetHeader', { sheet: {} }))).toBe('docf_block_sheetHeader(0)');
		expect(page.label(block('sheetHeadings'))).toBe('docf_block_sheetHeadings(9)');
		expect(page.label(block('sheetHeadings', { sheet: { headingRow: 4 } }))).toBe('docf_block_sheetHeadings(4)');
		expect(page.label(block('sheetRows'))).toBe('docf_block_sheetRows');
	});

	it('words a header row’s style, finds it among the choices, and changes it', async () => {
		const { page } = await builder();
		expect(page.styleWords({ size: 16, bold: true, italic: false })).toBe('16 · docf_style_bold');
		expect(page.styleWords({ size: 9, bold: false, italic: true })).toBe('9 · docf_style_italic');
		expect(page.styleWords({ size: 10, bold: false, italic: false })).toBe('10');
		expect(page.styleWords({ size: 12, bold: true, italic: true })).toBe(
			'12 · docf_style_bold · docf_style_italic',
		);
		const [first, second] = page.headerRows();
		if (!first || !second) throw new Error('rows');
		expect(page.styleIndex(first)).toBe(0);
		expect(page.styleIndex(second)).toBe(6);
		expect(page.styleIndex({ shows: 'blank', size: 20, bold: true, italic: true })).toBe(-1);
		page.setRowStyle(1, '7');
		expect(page.headerRows()[1]).toEqual({ shows: 'unit', size: 9, bold: false, italic: true });
		page.setRowStyle(1, 99);
		expect(page.headerRows()[1]?.size).toBe(9);
		page.setRow(0, { shows: 'owner' });
		expect(page.headerRows()[0]).toEqual({ shows: 'owner', size: 16, bold: true, italic: false });
		expect(page.dirty()).toBe(true);
		expect(page.rowShows).toContain('gstins');
		expect(page.rowStyles).toHaveLength(9);
	});

	it('adds a blank row and removes a row', async () => {
		const { page } = await builder();
		page.addRow();
		expect(page.headerRows()).toHaveLength(3);
		expect(page.headerRows()[2]).toEqual({ shows: 'blank', size: 10, bold: false, italic: false });
		page.removeRow(0);
		expect(page.headerRows().map((row) => row.shows)).toEqual(['unit', 'blank']);
		const bare = await builder(excel({ blocks: [block('sheetHeader')] }));
		expect(bare.page.headerRows()).toEqual([]);
		bare.page.addRow();
		expect(bare.page.headerRows()).toHaveLength(1);
	});

	it('changes nothing for an Excel block the format doesn’t hold', async () => {
		const { page } = await builder(excel({ blocks: [block('companyHeader')] }));
		page.patchSheet('sheetHeader', { merge: 'none' });
		page.setWidth(0, '20');
		page.toggleFieldOf('sheetRows', 'totalsBold', true);
		expect(page.dirty()).toBe(false);
		expect(page.headerRows()).toEqual([]);
		expect(page.mergeRange()).toBe('A–A');
	});

	it('merges over the headings’ columns, letters them, and keeps each width within Excel’s range', async () => {
		const { page } = await builder();
		expect(page.mergeRange()).toBe('A–D');
		expect([page.columnLetter(0), page.columnLetter(3), page.columnLetter(40)]).toEqual(['A', 'D', 'Z']);
		page.patchSheet('sheetHeader', { merge: 'none' });
		expect(page.blocks()[0]?.sheet?.merge).toBe('none');
		expect(page.blocks()[0]?.sheet?.rows).toHaveLength(2);
		const widths = () => page.blocks()[1]?.sheet?.columns?.map((column) => column.width);
		for (const value of ['abc', '3', '121', '']) page.setWidth(1, value);
		expect(widths()).toEqual([40, 8, 16, 16]);
		page.setWidth(1, '12');
		expect(widths()).toEqual([40, 12, 16, 16]);
		const bare = await builder(excel({ blocks: [block('sheetHeadings')] }));
		bare.page.setWidth(0, '20');
		expect(bare.page.blocks()[0]?.sheet?.columns).toEqual([]);
	});

	it('takes a headings row from 1 to 30 and a six-digit fill colour', async () => {
		const { page } = await builder();
		const sheet = () => page.blocks()[1]?.sheet;
		for (const value of ['0', '31', '2.5', 'x']) page.setHeadingRow(value);
		expect(sheet()?.headingRow).toBe(9);
		page.setHeadingRow('12');
		expect(sheet()?.headingRow).toBe(12);
		for (const value of ['#fff', 'red', '#12345G']) page.setFill(value);
		expect(sheet()?.fill).toBe('#D9E1F2');
		page.setFill('#a1b2c3');
		expect(sheet()?.fill).toBe('#A1B2C3');
	});

	it('ticks the data rows’ switches from the headings’ panel, never a locked one, in the document’s order', async () => {
		const { page } = await builder();
		expect(page.fieldsOf('sheetRows')).toEqual(['indent', 'totalsBold', 'finalDouble']);
		expect(page.fieldsOf('notesSheet')).toEqual([]);
		page.toggleFieldOf('sheetRows', 'finalDouble', true);
		page.toggleFieldOf('sheetRows', 'totalsBold', true);
		expect(page.rowsBlock()?.fields).toEqual(['indent', 'totalsBold', 'finalDouble']);
		page.toggleFieldOf('sheetRows', 'totalsBold', false);
		expect(page.rowsBlock()?.fields).toEqual(['indent', 'finalDouble']);
		page.toggleFieldOf('sheetRows', 'indent', false);
		expect(page.rowsBlock()?.fields).toEqual(['indent', 'finalDouble']);
		// A block the document's rules don't list can't be ticked.
		const loose = await builder(excel({ blocks: [block('notesSheet')] }));
		loose.page.toggleFieldOf('notesSheet', 'noteNumber', true);
		expect(loose.page.dirty()).toBe(false);
		put('document-formats', { groups: [] });
		expect(page.fieldsOf('sheetRows')).toEqual([]);
	});

	it('saves an Excel format’s preview as a workbook, drawn as the chosen location', async () => {
		const { page, service } = await builder();
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		await page.previewPdf();
		expect(service.draftPdf).toHaveBeenLastCalledWith('dfm_pl_excel', {
			paper: 'a4',
			blocks: page.blocks(),
		});
		expect(click).toHaveBeenCalledTimes(1);
		expect(open).not.toHaveBeenCalled();
		page.setPreviewAs('loc_aga');
		expect(page.previewAs()).toBe('loc_aga');
		await vi.advanceTimersByTimeAsync(1);
		expect(service.preview).toHaveBeenLastCalledWith('dfm_pl_excel', {
			paper: 'a4',
			blocks: page.blocks(),
			as: 'loc_aga',
		});
		await page.previewPdf();
		expect(service.draftPdf).toHaveBeenLastCalledWith('dfm_pl_excel', {
			paper: 'a4',
			blocks: page.blocks(),
			as: 'loc_aga',
		});
		vi.advanceTimersByTime(60_000);
		expect(URL.revokeObjectURL).toHaveBeenCalled();
	});
});

describe('the seller’s lines in the builder (§9b)', () => {
	it('names a field in its block’s own words where they differ, else the shared ones', async () => {
		words = { docf_field_brand_pan: 'PAN (GST documents only)' };
		const { page } = await builder(excel({ doc: 'taxInvoice', output: 'pdf', blocks: [block('brand')] }));
		const brand = page.blocks()[0] as DocumentBlock;
		expect(page.fieldLabel(brand, 'pan')).toBe('PAN (GST documents only)');
		expect(page.fieldLabel(brand, 'gstin')).toBe('docf_field_gstin');
		expect(page.statement()).toBe(false);
	});

	it('says where each seller line is filled from: the location, the registration, or the company', async () => {
		const { page } = await builder(excel({ doc: 'taxInvoice', output: 'pdf', blocks: [block('brand')] }));
		const brand = page.blocks()[0] as DocumentBlock;
		expect(['address', 'state', 'phone', 'email', 'shopsEstablishment'].map((f) => page.source(brand, f))).toEqual([
			'location',
			'location',
			'location',
			'location',
			'location',
		]);
		expect(page.source(brand, 'gstin')).toBe('registration');
		expect(page.source(brand, 'legalName')).toBeNull();
		expect(page.source(block('companyHeader'), 'address')).toBeNull();
	});

	it('draws a PDF format’s preview as a location and opens its PDF in a tab', async () => {
		const { page, service } = await builder(excel({ doc: 'taxInvoice', output: 'pdf', blocks: [block('brand')] }));
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		page.setPreviewAs('loc_bar');
		await vi.advanceTimersByTimeAsync(1);
		expect(service.preview).toHaveBeenLastCalledWith('dfm_pl_excel', {
			paper: 'a4',
			blocks: page.blocks(),
			as: 'loc_bar',
		});
		expect(page.sellerName()).toBe('K.R. Marketing');
		await page.previewPdf();
		expect(open).toHaveBeenCalledWith('blob:1', '_blank', 'noopener');
		page.setPreviewAs('');
		await vi.advanceTimersByTimeAsync(1);
		expect(service.preview).toHaveBeenLastCalledWith('dfm_pl_excel', { paper: 'a4', blocks: page.blocks() });
	});
});
