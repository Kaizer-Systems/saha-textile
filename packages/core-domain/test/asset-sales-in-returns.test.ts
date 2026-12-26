import type { AssetExtraGst, AssetSale, FixedAsset } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { disposalFigures, disposalLines, saleNoteLines, type AssetPostingLine } from '../src/assets/disposal-rules';
import { gstinCheckCharacter } from '../src/company/gst-identity';
import {
	assetNumberCancelled,
	assetNumbers,
	assetSupplies,
	typedNumberProblem,
	type HeldNumber,
} from '../src/gst/asset-supplies';
import { gstr1 } from '../src/gst/gstr1-rules';
import { outwardFromGstr1 } from '../src/gst/gstr3b-rules';
import { GST_LAW, GSTR1_DOCUMENT_ROWS } from '../src/templates/law-packs';

/**
 * Money truth table: a fixed asset sold with GST, its books against GSTR-3B 3.1(a) to the paisa, month by month. The
 * books' side is read from the very voucher lines the sale, its undo and its credit note post.
 */

const HOME = '19';
const valid = (first14: string) => `${first14}${gstinCheckCharacter(first14)}`;
const KOLKATA_BUYER = valid('19AAGCB5678K1Z');
const MUMBAI_BUYER = valid('27AAKFR1234M1Z');
const LEDGERS = { assetLedgerId: 'a', accumulatedLedgerId: 'b', receivedInLedgerId: 'bank' };
const COST = 200_000_00;

interface Case {
	name: string;
	on: string;
	priceINR: number;
	rate?: number;
	state?: string;
	gstin?: string | null;
	extra?: AssetExtraGst;
	number?: string;
	/** Undone: the reversal is dated here (inside the sale's month). */
	undoneOn?: string;
	/** Taken back with a credit note on this day. */
	notedOn?: string;
	/** GSTR-1's tables that hold something in the month of the sale, 12 and 13 left out. */
	tables: string[];
	/** The tax heads in paise, igst / cgst / sgst, of each month. */
	tax: Record<string, [number, number, number]>;
}

const CASES: Case[] = [
	{
		name: 'inside the State, a consumer',
		on: '2026-10-10',
		priceINR: 40_000,
		tables: ['7'],
		tax: { '2026-10': [0, 3_600_00, 3_600_00] },
	},
	{
		name: 'inside the State, a registered buyer, with paise',
		on: '2026-10-10',
		priceINR: 12_345.67,
		rate: 5,
		gstin: KOLKATA_BUYER,
		tables: ['4A'],
		tax: { '2026-10': [0, 308_64, 308_64] },
	},
	{
		name: 'to another State, a registered buyer',
		on: '2026-10-10',
		priceINR: 40_000,
		state: '27',
		gstin: MUMBAI_BUYER,
		tables: ['4A'],
		tax: { '2026-10': [7_200_00, 0, 0] },
	},
	{
		name: 'to another State, a consumer, invoice value over the limit',
		on: '2026-10-10',
		priceINR: 1_00_000,
		state: '27',
		tables: ['5'],
		tax: { '2026-10': [18_000_00, 0, 0] },
	},
	{
		name: 'to another State, a consumer, invoice value at the limit',
		on: '2026-10-10',
		priceINR: 84_745.76,
		state: '27',
		tables: ['7'],
		tax: { '2026-10': [15_254_24, 0, 0] },
	},
	{
		name: 'the same value in July 2024, under the limit of that day',
		on: '2024-07-10',
		priceINR: 1_00_000,
		state: '27',
		tables: ['7'],
		tax: { '2024-07': [18_000_00, 0, 0] },
	},
	{
		name: 'a registered buyer, with more GST payable than the invoice charged',
		on: '2026-10-10',
		priceINR: 40_000,
		gstin: KOLKATA_BUYER,
		extra: { cgstINR: 3_000, sgstINR: 3_000, igstINR: 0 },
		tables: ['4A', '7'],
		tax: { '2026-10': [0, 6_600_00, 6_600_00] },
	},
	{
		name: 'undone before its return is filed',
		on: '2026-10-10',
		priceINR: 40_000,
		undoneOn: '2026-10-10',
		tables: [],
		tax: { '2026-10': [0, 0, 0], '2026-11': [0, 0, 0] },
	},
	{
		name: 'a consumer, taken back after its return is filed',
		on: '2026-10-10',
		priceINR: 40_000,
		notedOn: '2026-11-15',
		tables: ['7'],
		tax: { '2026-10': [0, 3_600_00, 3_600_00], '2026-11': [0, -3_600_00, -3_600_00] },
	},
	{
		name: 'a registered buyer, taken back after its return is filed; the extra stays paid',
		on: '2026-10-10',
		priceINR: 40_000,
		gstin: KOLKATA_BUYER,
		extra: { cgstINR: 3_000, sgstINR: 3_000, igstINR: 0 },
		notedOn: '2026-11-15',
		tables: ['4A', '7'],
		tax: { '2026-10': [0, 6_600_00, 6_600_00], '2026-11': [0, -3_600_00, -3_600_00] },
	},
	{
		name: 'a large consumer sale to another State, taken back after its return is filed',
		on: '2026-10-10',
		priceINR: 1_00_000,
		state: '27',
		notedOn: '2026-11-15',
		tables: ['5'],
		tax: { '2026-10': [18_000_00, 0, 0], '2026-11': [-18_000_00, 0, 0] },
	},
];

const saleOf = (c: Case): AssetSale => ({
	invoiceNumber: c.number ?? 'AS/26-27/01',
	buyerName: 'Sen Traders',
	buyerGstin: c.gstin ?? null,
	stateCode: c.state ?? HOME,
	hsn: '84713010',
	gstRatePct: c.rate ?? 18,
});
const figuresOf = (c: Case) =>
	disposalFigures({
		costPaise: COST,
		depreciation: { adjustPaise: 0, accumulatedPaise: 0 },
		proceedsINR: c.priceINR,
		sale: { gstRatePct: c.rate ?? 18, interState: (c.state ?? HOME) !== HOME },
		extraGst: c.extra ?? null,
	});

/** The asset as the register keeps it after the case, and the vouchers the case posted. */
function played(c: Case, id = 'fa_1'): { asset: FixedAsset; vouchers: { date: string; lines: AssetPostingLine[] }[] } {
	const figures = figuresOf(c);
	const sale = saleOf(c);
	const entry = { figures, sale, extraGst: c.extra ?? null, gstRegistrationId: 'gst_wb', bookedOn: c.on };
	const back = c.undoneOn ?? c.notedOn;
	const lines = disposalLines(COST, figures, c.extra ?? null, LEDGERS);
	const vouchers = [{ date: c.on, lines }];
	if (c.undoneOn)
		vouchers.push({
			date: c.undoneOn,
			lines: lines.map((l) => ({ ...l, debitPaise: l.creditPaise, creditPaise: l.debitPaise })),
		});
	if (c.notedOn) vouchers.push({ date: c.notedOn, lines: saleNoteLines(COST, figures, LEDGERS) });
	return {
		vouchers,
		asset: {
			id,
			tag: id.replace('fa_', 'FA-000'),
			name: 'Computer',
			disposalRuns: 1,
			disposedOn: back ? null : c.on,
			disposal: back ? null : { ...entry, voucherId: 'jv_1', at: `${c.on}T06:00:00.000Z` },
			salesTakenBack: back
				? [
						{
							...entry,
							run: 1,
							soldOn: c.on,
							soldAt: `${c.on}T06:00:00.000Z`,
							note: c.notedOn ? { number: 'ACN/01', date: c.notedOn } : null,
							takenBackOn: back,
							voucherId: 'jv_2',
							reason: 'taken back',
							by: null,
							at: `${back}T06:00:00.000Z`,
						},
					]
				: [],
		} as unknown as FixedAsset,
	};
}

const yearOf = (day: string) => (day.slice(5) >= '04-01' ? day.slice(0, 4) : String(Number(day.slice(0, 4)) - 1));
function returnFor(assets: FixedAsset[], month: string, held: HeldNumber[] = []) {
	const supplies = assetSupplies({
		assets,
		gstRegistrationId: 'gst_wb',
		stateCode: HOME,
		from: `${month}-01`,
		to: `${month}-31`,
		held,
		maxNumberLength: 16,
		yearOf,
	});
	const result = gstr1({
		gstin: valid('19AAAPS4321Q1Z'),
		month,
		invoices: [],
		creditNotes: [],
		debitNotes: [],
		originals: new Map(),
		hsnDigits: 4,
		law: GST_LAW.entries,
		issued: [],
		documentRows: GSTR1_DOCUMENT_ROWS.entries,
		assets: supplies,
	});
	const { taxable } = outwardFromGstr1(result.portal as unknown as Record<string, unknown>);
	return { ...result, supplies, taxable };
}

/** What a month's vouchers put on the output ledgers, credit positive. */
const booksOf = (vouchers: { date: string; lines: AssetPostingLine[] }[], month: string) =>
	['output_igst', 'output_cgst', 'output_sgst'].map((role) =>
		vouchers
			.filter((v) => v.date.startsWith(month))
			.flatMap((v) => v.lines)
			.filter((l) => 'role' in l.ledger && l.ledger.role === role)
			.reduce((sum, l) => sum + l.creditPaise - l.debitPaise, 0),
	);

describe('a fixed asset sold with GST: the books against GSTR-1 and GSTR-3B', () => {
	it.each(CASES)('$name', (c) => {
		const { asset, vouchers } = played(c);
		for (const voucher of vouchers)
			expect(voucher.lines.reduce((sum, l) => sum + l.debitPaise - l.creditPaise, 0)).toBe(0);
		for (const [month, tax] of Object.entries(c.tax)) {
			const { summary, taxable, problems } = returnFor([asset], month);
			expect(booksOf(vouchers, month)).toEqual(tax);
			expect([taxable.igst, taxable.cgst, taxable.sgst]).toEqual(tax);
			expect(problems).toEqual([]);
			// The HSN summary carries the same tax as the supply tables.
			const total = (tables: string[]) =>
				summary.filter((r) => tables.includes(r.table)).reduce((s, r) => s + Math.round(r.tax * 100), 0);
			expect(total(['12'])).toBe(total(['4A', '5', '7', '9B']));
		}
		const { summary } = returnFor([asset], c.on.slice(0, 7));
		expect(summary.filter((r) => r.records && !['12', '13'].includes(r.table)).map((r) => r.table)).toEqual(
			c.tables,
		);
	});

	it('reports the invoice as issued: its own day and value, and one piece under its HSN', () => {
		const { asset } = played({ ...(CASES[2] as Case), notedOn: undefined });
		// Booked in November because October was shut: it is in November's return with October's date.
		(asset.disposal as { bookedOn: string }).bookedOn = '2026-11-01';
		expect(returnFor([asset], '2026-10').portal.b2b).toEqual([]);
		const { portal } = returnFor([asset], '2026-11');
		expect(portal.b2b).toMatchObject([
			{ ctin: MUMBAI_BUYER, inv: [{ inum: 'AS/26-27/01', idt: '10-10-2026', val: 47_200, pos: '27' }] },
		]);
		expect(portal.hsn.hsn_b2b).toMatchObject([{ hsn_sc: '84713010', uqc: 'PCS', qty: 1, txval: 40_000, rt: 18 }]);
	});

	it('nets a credit note where its sale was reported', () => {
		const [consumer, registered, large] = CASES.slice(-3) as [Case, Case, Case];
		const of = (c: Case) => returnFor([played(c).asset], '2026-11').portal;
		expect(of(consumer).b2cs).toMatchObject([{ sply_ty: 'INTRA', pos: HOME, txval: -40_000, camt: -3_600 }]);
		expect(of(registered).cdnr).toMatchObject([
			{ ctin: KOLKATA_BUYER, nt: [{ ntty: 'C', nt_num: 'ACN/01', nt_dt: '15-11-2026', val: 47_200 }] },
		]);
		expect(of(large).cdnur).toMatchObject([{ typ: 'B2CL', ntty: 'C', nt_num: 'ACN/01', val: 1_18_000 }]);
	});
});

describe('the numbers on asset sales', () => {
	const sold = (id: string, over: Partial<Case> = {}) => played({ ...(CASES[0] as Case), ...over }, id).asset;
	const codes = (assets: FixedAsset[], held: HeldNumber[] = [], month = '2026-10') =>
		returnFor(assets, month, held).problems.map((p) => `${p.table} ${p.problem} ${p.document}`);

	it('stops a missing number, one GSTR-1 cannot take, and one used twice in the year', () => {
		expect(codes([sold('fa_1', { number: '' })])).toEqual(['13 asset_number_missing FA-0001']);
		for (const number of ['NIL', 'AS 01', 'AS/2026-2027/000001'])
			expect(codes([sold('fa_1', { number })])).toEqual([`13 asset_number_shape ${number} (FA-0001)`]);
		// The other sale is in another month; upper and lower case are one number.
		const other = sold('fa_2', { on: '2026-05-02', number: 'as/26-27/01' });
		expect(codes([sold('fa_1'), other])).toEqual(['13 asset_number_repeated AS/26-27/01 (FA-0001)']);
		// The same number in another year is another number.
		expect(codes([sold('fa_1'), sold('fa_2', { on: '2025-05-02' })])).toEqual([]);
	});

	it('stops a number the shop already issued to someone else', () => {
		const line: HeldNumber = { series: 'taxInvoice', number: 'AS/26-27/01', day: '2026-06-01', assetId: null };
		expect(codes([sold('fa_1')], [line])).toEqual(['13 asset_number_repeated AS/26-27/01 (FA-0001)']);
	});

	it('lists a typed number on a line of its own, and leaves a number the app gave to the register', () => {
		const lines = (assets: FixedAsset[], held: HeldNumber[] = []) =>
			returnFor(assets, '2026-10', held).supplies.papers.map((p) => [p.number, p.cancelled]);
		expect(returnFor([sold('fa_1'), sold('fa_2', { number: 'AS/26-27/07' })], '2026-10').portal.doc_issue).toEqual({
			doc_det: [
				{
					doc_num: 1,
					docs: [
						{ num: 1, from: 'AS/26-27/01', to: 'AS/26-27/01', totnum: 1, cancel: 0, net_issue: 1 },
						{ num: 2, from: 'AS/26-27/07', to: 'AS/26-27/07', totnum: 1, cancel: 0, net_issue: 1 },
					],
				},
			],
		});
		const own: HeldNumber = { series: 'taxInvoice', number: 'AS/26-27/01', day: '2026-10-10', assetId: 'fa_1' };
		expect(lines([sold('fa_1')], [own])).toEqual([]);
		expect(codes([sold('fa_1')], [own])).toEqual([]);
		// Undone: one cancelled paper; undone and entered again on the same invoice: one paper that stands.
		const undone = sold('fa_1', { undoneOn: '2026-10-10' });
		expect(lines([undone])).toEqual([['AS/26-27/01', true]]);
		expect(lines([undone, sold('fa_2')])).toEqual([['AS/26-27/01', false]]);
		expect(codes([undone, sold('fa_2')])).toEqual([]);
	});

	it('says which numbers to look for, and which given ones are cancelled', () => {
		const noted = sold('fa_1', { notedOn: '2026-11-15' });
		expect(assetNumbers([noted], 'gst_wb', '2026-10-01', '2026-11-30')).toEqual([
			{ series: 'taxInvoice', number: 'AS/26-27/01' },
			{ series: 'creditNote', number: 'ACN/01' },
		]);
		expect(assetNumbers([noted], 'gst_other', '2026-10-01', '2026-11-30')).toEqual([]);
		expect(assetNumberCancelled(noted, 'ACN/01')).toBe(false);
		expect(assetNumberCancelled(noted, 'as/26-27/01')).toBe(false);
		expect(assetNumberCancelled(sold('fa_1'), 'AS/26-27/01')).toBe(false);
		expect(assetNumberCancelled(sold('fa_1', { undoneOn: '2026-10-10' }), 'AS/26-27/01')).toBe(true);
	});

	it('stops GST posted with no invoice, and extra IGST on a sale inside the State', () => {
		const scrapped = sold('fa_1');
		(scrapped.disposal as { sale: AssetSale | null }).sale = null;
		expect(codes([scrapped])).toEqual(['13 asset_number_missing FA-0001']);
		expect(codes([sold('fa_1', { extra: { cgstINR: 0, sgstINR: 0, igstINR: 500 } })])).toEqual([
			'7 asset_extra_tax_head FA-0001',
		]);
		const outside = returnFor(
			[sold('fa_1', { state: '27', gstin: MUMBAI_BUYER, extra: { cgstINR: 0, sgstINR: 0, igstINR: 500 } })],
			'2026-10',
		);
		expect(outside.problems).toEqual([]);
		expect(outside.taxable.igst).toBe(7_700_00);
	});

	it('refuses a typed number before it is posted, one the app’s own series will give out later among them', () => {
		const line: HeldNumber = { series: 'creditNote', number: 'ACN/07', day: '2026-06-01', assetId: null };
		const typed = (series: HeldNumber['series'], number: string, assets: FixedAsset[] = []) =>
			typedNumberProblem({
				paper: { series, number, day: '2026-10-20' },
				assets,
				gstRegistrationId: 'gst_wb',
				held: [line],
				ownPrefix: series === 'creditNote' ? 'CN' : 'TI',
				maxNumberLength: 16,
				yearOf,
			});
		expect(typed('taxInvoice', 'AS 01')).toBe('asset_number_shape');
		expect(typed('taxInvoice', 'ti/26-27/000900')).toBe('asset_number_own_series');
		expect(typed('creditNote', 'CN/26-27/000900')).toBe('asset_number_own_series');
		expect(typed('creditNote', 'acn/07')).toBe('asset_number_repeated');
		expect(typed('taxInvoice', 'ACN/07')).toBeNull();
		expect(typed('taxInvoice', 'AS/26-27/01', [sold('fa_1')])).toBe('asset_number_repeated');
		// Undone inside its month, its number may be used again on the same paper; after a credit note it may not.
		expect(typed('taxInvoice', 'AS/26-27/01', [sold('fa_1', { undoneOn: '2026-10-12' })])).toBeNull();
		expect(typed('taxInvoice', 'AS/26-27/01', [sold('fa_1', { notedOn: '2026-11-15' })])).toBe(
			'asset_number_repeated',
		);
	});

	it('leaves out an asset sold without GST or marked by a hand journal', () => {
		const none = sold('fa_1');
		(none.disposal as { gstRegistrationId: string | null }).gstRegistrationId = null;
		const byHand = sold('fa_2');
		(byHand.disposal as { figures: unknown }).figures = null;
		expect(returnFor([none, byHand], '2026-10').supplies).toMatchObject({
			invoices: [],
			papers: [],
			documents: [],
		});
	});
});

describe('a sale with GST and no invoice behind it, taken back with a credit note', () => {
	it('has nothing in the returns: the sale’s month names the asset, and its note stands on no invoice', () => {
		const { asset } = played({
			name: 'no invoice',
			on: '2026-10-10',
			priceINR: 40_000,
			notedOn: '2026-11-05',
			tables: [],
			tax: {},
		});
		const bare = {
			...asset,
			salesTakenBack: asset.salesTakenBack.map((sale) => ({ ...sale, sale: null })),
		};
		expect(returnFor([bare], '2026-10').problems).toContainEqual({
			table: '13',
			problem: 'asset_number_missing',
			document: 'FA-0001',
		});
		expect(returnFor([bare], '2026-11').supplies.notes).toEqual([]);
	});
});
