import { VoucherKind } from '@saha-textile/contracts';
import { GST_LAW, LAW_YEARS, locationsUnder, type CreditByReturn } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { Gstr2bService } from '../src/gst/gstr2b.service';
import { Gstr3bInputs } from '../src/gst/gstr3b-inputs';
import { type LateInputClaim, LateInputClaims } from '../src/gst/late-input-claims';
import { inputTaxDocuments, type TestInputTax } from './input-tax-documents';

/** GSTR-3B's figures from the books and 2B (accounts brief G6): self-invoices, 2B credit, reversals, rule 37. */

const LOCATIONS = [
	{
		id: 'loc_bar',
		active: true,
		warehouse: true,
		shipsOnline: true,
		createdAt: '2026-01-01',
		gstRegistrationId: 'reg_wb',
	},
	{
		id: 'loc_shop',
		active: true,
		warehouse: false,
		shipsOnline: false,
		createdAt: '2026-01-02',
		gstRegistrationId: 'reg_wb',
	},
	{
		id: 'loc_tr',
		active: true,
		warehouse: false,
		shipsOnline: false,
		createdAt: '2026-01-03',
		gstRegistrationId: 'reg_tr',
	},
];
const CHART = {
	groups: [],
	ledgers: [
		{ id: 'led_igst', roles: ['input_igst'] },
		{ id: 'led_cgst', roles: ['input_cgst'] },
		{ id: 'led_sgst', roles: ['input_sgst'] },
	],
};
const line = (ledgerId: string, locationId: string, creditPaise: number, debitPaise = 0) => ({
	ledgerId,
	locationId,
	creditPaise,
	debitPaise,
});
const VOUCHERS = [
	// Stock written off at the warehouse: its input IGST taken back.
	{ id: 'jv_1', source: { type: 'stockAdjustment' }, lines: [line('led_igst', 'loc_bar', 300)] },
	// A purchase is not a reversal.
	{ id: 'jv_2', source: { type: 'purchaseEntry' }, lines: [line('led_igst', 'loc_bar', 999)] },
	// A returned piece written off: at the shop counts, at another GSTIN's location doesn't.
	{
		id: 'jv_3',
		source: { type: 'creditNoteInputTax' },
		lines: [line('led_cgst', 'loc_tr', 100), line('led_sgst', 'loc_shop', 70, 20)],
	},
];

const RANG = '27AAKFR1234M1Z2';
const LAW = [...GST_LAW.entries, ...LAW_YEARS.entries];

/** A line of a month's 2B: ₹5 of IGST on a supplier's bill, credit available. */
const line2b = (number: string, over: Record<string, unknown> = {}) => ({
	key: `${RANG}|invoice|${number}`,
	kind: 'invoice',
	supplierGstin: RANG,
	supplierName: 'Rang Mahal',
	number,
	date: '2026-11-05',
	supplierPeriod: null,
	filedOn: null,
	taxable: 10_000,
	igst: 500,
	cgst: 0,
	sgst: 0,
	reverseCharge: false,
	itcAvailable: true,
	reason: null,
	amends: null,
	...over,
});
const import2b = (month: string, lines: unknown[], decisions: Record<string, string> = {}) => ({
	id: `g2b_${month}`,
	gstRegistrationId: 'reg_wb',
	month,
	lines,
	decisions,
});

/** The bills of a test, by id: their supplier, number, date and tax in paise. */
interface Claimable {
	id: string;
	supplierGstin?: string | null;
	billNumber: string;
	billDate: string;
	totals?: { igstINR: number; cgstINR: number; sgstINR: number };
	igstINR?: number;
	cgstINR?: number;
	sgstINR?: number;
}
/** An approved GSTR-3B that claimed the whole credit of these bills. */
const claimedIn = (month: string, ...bills: unknown[]): CreditByReturn => ({
	months: [month],
	credit: (bills as Claimable[]).map((bill) => {
		const tax = bill.totals ?? {
			igstINR: bill.igstINR ?? 0,
			cgstINR: bill.cgstINR ?? 0,
			sgstINR: bill.sgstINR ?? 0,
		};
		return {
			why: 'claimed',
			supplierGstin: bill.supplierGstin ?? '',
			supplierName: 'Rang Mahal',
			number: bill.billNumber,
			date: bill.billDate,
			billId: bill.id,
			tax: { igst: tax.igstINR * 100, cgst: tax.cgstINR * 100, sgst: tax.sgstINR * 100 },
		};
	}),
});

/** The 2B side worked out for real, from the same bills, the 2Bs imported and what earlier returns claimed. */
const twoBOf = (from: {
	places: unknown;
	entries: unknown[];
	expense?: unknown[];
	branches?: unknown[];
	imports?: unknown[];
	returns?: CreditByReturn[];
	/** Fee invoices, payouts, petty cash bills and the charges' entries. */
	books?: Omit<TestInputTax, 'places'>;
	/** The GSTIN the returns are of; left out, whichever is asked. */
	of?: string;
}) => {
	const entries = {
		postedBetween: async (first: string, last: string, orReceived = false) =>
			(from.entries as { billDate: string; goodsReceivedOn: string }[]).filter((e) =>
				[e.billDate, ...(orReceived ? [e.goodsReceivedOn] : [])].some((day) => day >= first && day <= last),
			),
	};
	const documents = inputTaxDocuments({
		...from.books,
		places: from.places,
		entries,
		expenseBills: { list: async () => from.expense ?? [] },
		transfers: { branchInvoicesTo: async () => from.branches ?? [] },
	});
	const service = new Gstr2bService(
		{ listForRegistration: async () => from.imports ?? [] } as never,
		{ getRegistration: async (id: string) => ({ id, gstin: '19ABCDE1234F1Z5', terms: [] }) } as never,
		entries as never,
		documents,
		{ list: async () => [] } as never,
		{} as never,
		{ list: async () => from.expense ?? [] } as never,
		{ forSupplier: async () => [] } as never,
		{ ruleSetEntries: async () => LAW } as never,
		{ of: async (id: string) => (id === (from.of ?? id) ? (from.returns ?? []) : []) },
	);
	return { working: vi.fn(service.working.bind(service)), documents };
};

/** A branch invoice received on a day, with its IGST in rupees; everything sent arrived. */
const branchInvoice = (id: string, receivedOn: string, igstINR: number) => ({
	id,
	number: `TF/${id}`,
	toLocationId: 'loc_bar',
	valueINR: 10_000,
	shortValueINR: 0,
	timeline: [{ status: 'received', at: `${receivedOn}T06:00:00.000Z` }],
	branchInvoice: {
		number: `TI/${id}`,
		date: receivedOn,
		fromGstin: '27ABCDE1234F1Z9',
		taxableINR: 10_000,
		igstINR,
		cgstINR: 0,
		sgstINR: 0,
	},
});
const entry = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	number: `PE/${id}`,
	billNumber: id,
	itcClaimable: true,
	supplierGstin: RANG,
	supplierName: 'Rang Mahal',
	supplierKind: 'regular',
	supplierStateCode: '27',
	locationId: null,
	lines: [],
	billDate: '2026-05-20',
	goodsReceivedOn: over['billDate'] ?? '2026-05-20',
	creditedINR: 0,
	totals: { taxableINR: 1000, igstINR: 180, cgstINR: 0, sgstINR: 0, totalINR: 1180 },
	...over,
});
const ENTRIES = [
	// 180 days end on 17 October with 680 unpaid: that part's credit goes back in November's return (rule 37(2)).
	entry('pe_due', { billDate: '2026-04-20' }),
	// 180 days ended in August, unpaid then, paid in full in November: its credit comes back.
	entry('pe_reclaim', {
		billDate: '2026-03-01',
		totals: { taxableINR: 1000, igstINR: 0, cgstINR: 25, sgstINR: 25, totalINR: 1050 },
	}),
	// Not yet 180 days, no credit claimed, no supplier GSTIN: rule 37 doesn't look at them.
	entry('pe_later', { billDate: '2026-11-01' }),
	entry('pe_no_credit', { itcClaimable: false }),
	entry('pe_no_gstin', { supplierGstin: null }),
	entry('pe_nov', {
		billNumber: 'RM/101',
		billDate: '2026-11-05',
		totals: { taxableINR: 100, igstINR: 5, cgstINR: 0, sgstINR: 0, totalINR: 105 },
	}),
];
const billed = (id: string) => ENTRIES.find((e) => e.id === id);
/** What the returns of the bills' own months claimed, and September's reversal of the one paid since. */
const RETURNS: CreditByReturn[] = [
	claimedIn('2026-03', billed('pe_reclaim')),
	claimedIn('2026-04', billed('pe_due')),
	{
		months: ['2026-09'],
		credit: claimedIn('2026-09', billed('pe_reclaim')).credit.map((row) => ({
			...row,
			why: 'unpaid' as const,
			tax: { igst: 0, cgst: -2_500, sgst: -2_500 },
		})),
	},
];
/** November's 2B: the matched bill, one not entered but accepted, and one nobody decided. */
const NOVEMBER = import2b('2026-11', [line2b('RM/101'), line2b('RM/102'), line2b('RM/103')], {
	[`${RANG}|invoice|RM/102`]: 'accept',
});
const PAYMENTS: Record<string, unknown[]> = {
	pe_due: [
		{ paidOn: '2026-06-01', amountINR: 500, tdsINR: 0, reversedAt: null },
		{ paidOn: '2026-06-02', amountINR: 680, tdsINR: 0, reversedAt: '2026-06-03T06:00:00.000Z' },
	],
	pe_reclaim: [{ paidOn: '2026-11-10', amountINR: 1050, tdsINR: 0, reversedAt: null }],
};

/** A bill as a return's list names it. */
const rowOf = (id: string) => {
	const { supplierGstin, supplierName, billNumber, billDate } = billed(id) as Claimable & { supplierName: string };
	return { supplierGstin, supplierName, number: billNumber, date: billDate, billId: id };
};
const NOVEMBER_ROW = { supplierGstin: RANG, supplierName: 'Rang Mahal', number: 'RM/101', date: '2026-11-05' };

/** Audit V-02: the GSTIN's locations, by core `locationsUnder`. */
const placesOf = (all: unknown[], home: { id: string; stateCode: string } | null = null) => ({
	under: async (id: string) => ({ all, home, here: locationsUnder(id, all as never, home) }),
});

function build(
	options: {
		locations?: unknown[];
		chart?: unknown;
		pages?: { items: unknown[]; total: number }[];
		imports?: unknown[];
		invoices?: unknown[];
		bills?: Record<string, unknown>;
	} = {},
) {
	const pages = options.pages ?? [
		{ items: VOUCHERS.slice(0, 2), total: 3 },
		{ items: VOUCHERS.slice(2), total: 3 },
	];
	const places = placesOf(options.locations ?? LOCATIONS);
	const gstr2b = twoBOf({
		places,
		entries: ENTRIES,
		imports: options.imports ?? [NOVEMBER],
		returns: RETURNS,
		of: 'reg_wb',
	});
	const selfInvoices = {
		issuedForGstin: vi.fn(
			async (_registration: string, _from: string, _to: string) =>
				options.invoices ?? [
					{ taxableINR: 600, igstINR: 0, cgstINR: 54, sgstINR: 54 },
					// Revision 10, H2: a bill from abroad's self-invoice, claimed in 4(A)(2).
					{ taxableINR: 4_041.6, igstINR: 727.49, cgstINR: 0, sgstINR: 0, importOfServices: true },
				],
		),
	};
	const ledger = {
		chart: async () => options.chart ?? CHART,
		listVouchers: vi.fn(async (query: { page: number }) => pages[query.page - 1] ?? { items: [], total: 0 }),
	};
	const entries = { postedBetween: vi.fn(async (_from: string, _to: string) => ENTRIES) };
	const payments = { forEntry: vi.fn(async (id: string) => PAYMENTS[id] ?? []) };
	const inputs = new Gstr3bInputs(
		gstr2b as never,
		gstr2b.documents,
		selfInvoices as never,
		ledger as never,
		places as never,
		entries as never,
		payments as never,
		{ list: async () => [], get: async (id: string) => options.bills?.[id] ?? null } as never,
		{ forDocument: async () => [] } as never,
		{ ruleSetEntries: async () => LAW } as never,
	);
	return { inputs, gstr2b, selfInvoices, ledger, entries, payments };
}

describe('GSTR-3B’s figures from the books and 2B (G6)', () => {
	it('takes the month’s self-invoices, 2B’s accepted credit, the books’ reversals and rule 37, in paise', async () => {
		const { inputs, gstr2b, selfInvoices, ledger, entries, payments } = build();
		const books = await inputs.collect('reg_wb', '2026-11');
		expect(selfInvoices.issuedForGstin).toHaveBeenCalledWith('reg_wb', '2026-11-01', '2026-11-30');
		expect(gstr2b.working).toHaveBeenCalledWith('reg_wb', '2026-11');
		expect(entries.postedBetween).toHaveBeenCalledWith('2025-04-01', '2026-11-30');
		expect(payments.forEntry.mock.calls.map(([id]) => id)).toEqual(['pe_due', 'pe_reclaim']);
		expect(ledger.listVouchers).toHaveBeenCalledTimes(2);
		expect(ledger.listVouchers).toHaveBeenCalledWith({
			from: '2026-11-01',
			to: '2026-11-30',
			kinds: VoucherKind.options,
			search: '',
			page: 1,
			pageSize: 200,
		});
		expect(books).toEqual({
			selfInvoices: [
				{ taxable: 60_000, igst: 0, cgst: 5_400, sgst: 5_400, importOfServices: false },
				{ taxable: 404_160, igst: 72_749, cgst: 0, sgst: 0, importOfServices: true },
			],
			twoBImported: true,
			// The matched bill; the one accepted before it is entered and the one nobody decided claim nothing.
			itc2b: { igst: 500, cgst: 0, sgst: 0 },
			acceptedNotInBooks: 1,
			notesAsked: 0,
			restricted: { igst: 0, cgst: 0, sgst: 0 },
			reversedInBooks: { igst: 300, cgst: 0, sgst: 50 },
			// No bill claimed earlier was cancelled or changed.
			changed: { igst: 0, cgst: 0, sgst: 0 },
			// 680 of 1,180 unpaid: 18,000 × 68,000 / 118,000 paise of IGST.
			rule37: { igst: 10_373, cgst: 0, sgst: 0 },
			reclaimed: { igst: 0, cgst: 2_500, sgst: 2_500 },
			// Audit V-04: the bill rule 37 takes credit back on, for table 5.1's interest.
			rule37Reversals: [{ entryId: 'pe_due', dueOn: '2026-10-17', tax: { igst: 10_373, cgst: 0, sgst: 0 } }],
			// No ISD distribution among the month's vouchers.
			isdCredit: { igst: 0, cgst: 0, sgst: 0 },
			// No self-invoice from a bill with blocked lines, and none on the month's other bills.
			blockedReverseCharge: { igst: 0, cgst: 0, sgst: 0 },
			blockedOnBills: { igst: 0, cgst: 0, sgst: 0 },
			// No bill of the month without tax (table 5).
			inward: { gst: { inter: 0, intra: 0 }, nonGst: { inter: 0, intra: 0 } },
			// The return's own list: each document's credit it moves.
			credit: [
				{ ...NOVEMBER_ROW, why: 'claimed', billId: 'pe_nov', tax: { igst: 500, cgst: 0, sgst: 0 } },
				{ ...rowOf('pe_reclaim'), why: 'paid', tax: { igst: 0, cgst: 2_500, sgst: 2_500 } },
				{ ...rowOf('pe_due'), why: 'unpaid', tax: { igst: -10_373, cgst: 0, sgst: 0 } },
			],
			waiting: [],
		});
	});

	it('takes back in 4(B)(1) the blocked reverse-charge tax of bills whose self-invoices were issued (CA D7.10 (a))', async () => {
		const invoices = [
			// A bill from abroad: IGST, its blocked lines' tax taken back.
			{
				taxableINR: 10_000,
				igstINR: 1_800,
				cgstINR: 0,
				sgstINR: 0,
				interState: true,
				expenseBillId: 'eb_abroad',
			},
			// Within the State: the blocked tax split into CGST and SGST, the odd paisa to CGST.
			{ taxableINR: 1_000, igstINR: 0, cgstINR: 90, sgstINR: 90, interState: false, expenseBillId: 'eb_local' },
			// A bill with nothing blocked, a bill no longer found, and a self-invoice made by hand.
			{ taxableINR: 500, igstINR: 90, cgstINR: 0, sgstINR: 0, interState: true, expenseBillId: 'eb_clear' },
			{ taxableINR: 500, igstINR: 90, cgstINR: 0, sgstINR: 0, interState: true, expenseBillId: 'eb_gone' },
			{ taxableINR: 500, igstINR: 0, cgstINR: 45, sgstINR: 45, interState: false },
		];
		const bills = {
			eb_abroad: { blockedTaxINR: 360 },
			eb_local: { blockedTaxINR: 18.01 },
			eb_clear: { blockedTaxINR: 0 },
		};
		const { inputs } = build({ invoices, bills });
		expect((await inputs.collect('reg_wb', '2026-11')).blockedReverseCharge).toEqual({
			igst: 36_000,
			cgst: 901,
			sgst: 900,
		});
		// The year's reversals carry it too, so GSTR-9 table 7 agrees with the 3Bs.
		const year = await inputs.reversedFor('reg_wb', '2026-04-01', '2027-03-31');
		const plain = await build({ invoices: [] }).inputs.reversedFor('reg_wb', '2026-04-01', '2027-03-31');
		expect(year).toEqual({ igst: plain.igst + 36_000, cgst: plain.cgst + 901, sgst: plain.sgst + 900 });
	});

	it('stops reading vouchers at an empty page, whatever the total says', async () => {
		const { inputs, ledger } = build({ pages: [{ items: VOUCHERS.slice(0, 1), total: 5 }] });
		expect((await inputs.collect('reg_wb', '2026-11')).reversedInBooks).toEqual({ igst: 300, cgst: 0, sgst: 0 });
		expect(ledger.listVouchers).toHaveBeenCalledTimes(2);
	});

	it('takes nothing back before the input tax ledgers are mapped, and runs rule 37 on purchases received at the GSTIN’s locations', async () => {
		const { inputs, ledger } = build({ chart: { groups: [], ledgers: [] }, imports: [] });
		// The entries came in at the stock location, which is West Bengal's: none of them is Tripura's.
		const other = await inputs.collect('reg_tr', '2026-11');
		expect(ledger.listVouchers).not.toHaveBeenCalled();
		expect(other).toMatchObject({
			twoBImported: false,
			reversedInBooks: { igst: 0, cgst: 0, sgst: 0 },
			rule37: { igst: 0, cgst: 0, sgst: 0 },
			reclaimed: { igst: 0, cgst: 0, sgst: 0 },
		});
		const noStock = build({ locations: [] });
		expect((await noStock.inputs.collect('reg_wb', '2026-11')).rule37).toEqual({ igst: 0, cgst: 0, sgst: 0 });
		// No location and nothing claimed either: no bill is looked for.
		noStock.entries.postedBetween.mockClear();
		await noStock.inputs.collect('reg_tr', '2026-11');
		expect(noStock.entries.postedBetween).not.toHaveBeenCalled();
	});
});

describe('credit the books took back over any days (GSTR-9 table 7)', () => {
	it('reads the reversals between two days at the GSTIN’s own locations', async () => {
		const { inputs, ledger } = build();
		expect(await inputs.reversedFor('reg_wb', '2026-04-01', '2027-03-31')).toEqual({
			igst: 300,
			cgst: 0,
			sgst: 50,
		});
		expect(ledger.listVouchers).toHaveBeenCalledWith(
			expect.objectContaining({ from: '2026-04-01', to: '2027-03-31', page: 1 }),
		);
		// Only the other GSTIN's line at its own location counts for it.
		expect(await build().inputs.reversedFor('reg_tr', '2026-04-01', '2027-03-31')).toEqual({
			igst: 0,
			cgst: 100,
			sgst: 0,
		});
	});
});

describe('the GST audit fixes in 3B’s inputs (V-02, V-03, V-04, V-05, V-16, audit 2 A-04)', () => {
	/** West Bengal (home GSTIN, State 19) with a store never linked to it, and Tripura. */
	const PLACES = [
		{ ...LOCATIONS[0], stateCode: '19' },
		{
			id: 'loc_hp',
			active: true,
			warehouse: true,
			shipsOnline: false,
			createdAt: '2026-01-05',
			stateCode: '19',
			gstRegistrationId: null,
		},
		{ ...LOCATIONS[2], stateCode: '16' },
	];
	const HOME = { id: 'reg_wb', stateCode: '19' };
	const expenseBill = (id: string, over: Record<string, unknown> = {}) => ({
		id,
		number: `EB/${id}`,
		billNumber: id,
		locationId: 'loc_hp',
		supplierGstin: '19AABCK1234A1Z5',
		supplierName: 'Kolkata Traders',
		billDate: '2026-05-20',
		interState: false,
		reverseCharge: false,
		taxableINR: 10_000,
		cgstINR: 900,
		sgstINR: 900,
		igstINR: 0,
		blockedTaxINR: 0,
		totalINR: 11_800,
		lines: [{ taxableINR: 10_000, gstRatePct: 18, sac: '998212' }],
		...over,
	});
	function wide(
		options: {
			entries?: unknown[];
			payments?: Record<string, unknown[]>;
			expense?: unknown[];
			vouchers?: Record<string, unknown[]>;
			branches?: unknown[];
			places?: unknown[];
			pages?: { items: unknown[]; total: number }[];
			imports?: unknown[];
			returns?: CreditByReturn[];
			late?: LateInputClaim[];
			/** The day a document's voucher went to, its own day's month being shut. */
			moved?: Record<string, string>;
			books?: Omit<TestInputTax, 'places'>;
		} = {},
	) {
		const ledger = {
			chart: async () => CHART,
			listVouchers: vi.fn(
				async (query: { page: number }) => (options.pages ?? [])[query.page - 1] ?? { items: [], total: 0 },
			),
		};
		const expenseBills = { list: vi.fn(async () => options.expense ?? []), get: async () => null };
		const places = placesOf(options.places ?? PLACES, HOME);
		const { entries = [], expense, branches, imports, returns, books } = options;
		const gstr2b = twoBOf({ places, entries, expense, branches, imports, returns, books });
		const inputs = new Gstr3bInputs(
			gstr2b as never,
			gstr2b.documents,
			{ issuedForGstin: async () => [] } as never,
			ledger as never,
			places as never,
			{ postedBetween: async () => entries } as never,
			{ forEntry: async (id: string) => options.payments?.[id] ?? [] } as never,
			expenseBills as never,
			{ forDocument: async (_kind: string, id: string) => options.vouchers?.[id] ?? [] } as never,
			{ ruleSetEntries: async () => LAW } as never,
			options.late || options.moved
				? {
						at: async () => options.late ?? [],
						movedFrom: async () => new Map(Object.entries(options.moved ?? {})),
					}
				: null,
		);
		return { inputs, expenseBills, gstr2b };
	}

	it('counts the TDS deducted, an advance set against the bill and credit notes as settling it for rule 37 (V-03, CA J1.1 (a))', async () => {
		// Rent ₹70,800 on 20 May: ₹64,800 by bank and ₹6,000 TDS, within 180 days. Nothing goes back in December.
		const rent = expenseBill('eb_rent', { totalINR: 70_800, cgstINR: 5_400, sgstINR: 5_400, taxableINR: 60_000 });
		const settled = wide({
			expense: [rent],
			returns: [claimedIn('2026-05', rent)],
			vouchers: { eb_rent: [{ status: 'paid', date: '2026-06-10', amountINR: 64_800, tdsINR: 6_000 }] },
		});
		expect((await settled.inputs.collect('reg_wb', '2026-12')).rule37).toEqual({ igst: 0, cgst: 0, sgst: 0 });
		// The same bill paid by bank alone: the TDS part's tax went back before this fix; now only what is truly unpaid.
		const partly = expenseBill('eb_part', {
			totalINR: 11_800,
			creditedINR: 1_180,
			setOffs: [{ date: '2026-06-01', amountINR: 2_000, journalVoucherId: 'jv_s' }],
		});
		const part = wide({
			expense: [partly],
			returns: [claimedIn('2026-05', partly)],
			vouchers: {
				eb_part: [
					{ status: 'paid', date: '2026-06-10', amountINR: 5_000, tdsINR: 200 },
					{ status: 'cancelled', date: '2026-06-11', amountINR: 3_420, tdsINR: 0 },
				],
			},
		});
		// Owed at day 180: 11,800 − 1,180 credited − 2,000 set off − 5,200 paid = 3,420 → 1,800 × 3,420 / 11,800.
		expect((await part.inputs.collect('reg_wb', '2026-12')).rule37).toEqual({
			igst: 0,
			cgst: 26_085,
			sgst: 26_085,
		});
		// A purchase entry paid ₹1,000 with ₹180 TDS deducted: settled.
		const entries = [
			entry('pe_tds', {
				locationId: 'loc_bar',
				totals: { taxableINR: 1000, igstINR: 180, cgstINR: 0, sgstINR: 0, totalINR: 1180 },
			}),
		];
		const tds = wide({
			entries,
			returns: [claimedIn('2026-05', entries[0])],
			payments: { pe_tds: [{ paidOn: '2026-06-01', amountINR: 1_000, tdsINR: 180, reversedAt: null }] },
		});
		expect((await tds.inputs.collect('reg_wb', '2026-12')).rule37).toEqual({ igst: 0, cgst: 0, sgst: 0 });
	});

	it('reads a store with no GSTIN link of its own under the shop’s GSTIN in its State (V-02), purchases where received (A-04)', async () => {
		const reversal = {
			id: 'jv_loss',
			source: { type: 'stockAdjustment' },
			lines: [line('led_cgst', 'loc_hp', 2_755), line('led_sgst', 'loc_hp', 2_755)],
		};
		const both = wide({ pages: [{ items: [reversal], total: 1 }] });
		expect((await both.inputs.collect('reg_wb', '2026-11')).reversedInBooks).toEqual({
			igst: 0,
			cgst: 2_755,
			sgst: 2_755,
		});
		expect(await both.inputs.reversedFor('reg_tr', '2026-04-01', '2027-03-31')).toEqual({
			igst: 0,
			cgst: 0,
			sgst: 0,
		});
		// An unpaid bill received at Agartala reaches 180 days: Tripura takes it back, West Bengal does not.
		const agartala = [entry('pe_agt', { locationId: 'loc_tr', billDate: '2026-04-20' })];
		const returns = [claimedIn('2026-04', agartala[0])];
		expect((await wide({ entries: agartala, returns }).inputs.collect('reg_tr', '2026-11')).rule37).toEqual({
			igst: 18_000,
			cgst: 0,
			sgst: 0,
		});
		// The store moved to another GSTIN since: the bill is still the credit of the one that claimed it, not cancelled.
		const moved = [{ ...agartala[0], locationId: 'loc_bar' }];
		expect(await wide({ entries: moved, returns }).inputs.collect('reg_tr', '2026-11')).toMatchObject({
			rule37: { igst: 18_000, cgst: 0, sgst: 0 },
			changed: { igst: 0, cgst: 0, sgst: 0 },
		});
		// It was the GSTIN's last location: still not cancelled, and still looked at for not being paid.
		const without = PLACES.filter(({ id }) => id !== 'loc_tr');
		const last = (month: string) =>
			wide({ places: without, entries: moved, returns }).inputs.collect('reg_tr', month);
		expect((await last('2026-05')).credit).toEqual([]);
		expect((await last('2026-11')).rule37).toEqual({ igst: 18_000, cgst: 0, sgst: 0 });
		expect((await wide({ entries: agartala }).inputs.collect('reg_wb', '2026-11')).rule37).toEqual({
			igst: 0,
			cgst: 0,
			sgst: 0,
		});
		// With no location that holds stock, an entry from before "Received at" counts nowhere.
		const shops = [{ ...PLACES[2], warehouse: false }];
		const nowhere = wide({ places: shops, entries: [entry('pe_old', { billDate: '2026-04-20' })] });
		expect((await nowhere.inputs.collect('reg_tr', '2026-11')).rule37).toEqual({ igst: 0, cgst: 0, sgst: 0 });
	});

	it('takes nothing back on a bill no return claimed, and gives back what was claimed on one cancelled since (R2-03, R2-04)', async () => {
		const unclaimed = [entry('pe_due', { locationId: 'loc_bar', billDate: '2026-04-20' })];
		const nil = { igst: 0, cgst: 0, sgst: 0 };
		expect(await wide({ entries: unclaimed }).inputs.collect('reg_wb', '2026-11')).toMatchObject({
			rule37: nil,
			reclaimed: nil,
			rule37Reversals: [],
		});
		// Cancelled before its limit ended: its whole credit goes back in the next return, and the limit takes none.
		const returns = [claimedIn('2026-09', entry('pe_gone', { billDate: '2026-09-02' }))];
		expect(await wide({ returns }).inputs.collect('reg_wb', '2026-10')).toMatchObject({
			changed: { igst: 18_000, cgst: 0, sgst: 0 },
			credit: [{ why: 'changed', billId: 'pe_gone', tax: { igst: -18_000, cgst: 0, sgst: 0 } }],
		});
	});

	it('gives a bill’s credit back once when its supplier credits it and our entry is voided', async () => {
		const returns = [claimedIn('2026-09', entry('pe_gone', { billNumber: 'RM/9', billDate: '2026-09-02' }))];
		const note = (igst: number) =>
			line2b('CN/9', { key: `${RANG}|credit|CN9`, kind: 'credit', date: '2026-10-03', igst });
		const october = (lines: unknown[], entries: unknown[] = []) =>
			wide({ entries, returns, imports: [import2b('2026-10', lines)] }).inputs.collect('reg_wb', '2026-10');
		const back = ({ itc2b, changed }: { itc2b: { igst: number }; changed?: { igst: number } }) => [
			itc2b.igst,
			changed?.igst,
		];
		const whole = await october([note(18_000)]);
		expect([back(whole), whole.notesAsked]).toEqual([[-18_000, 0], 0]);
		expect(whole.credit).toMatchObject([{ why: 'note', number: 'CN/9', billId: 'pe_gone' }]);
		expect(back(await october([note(5_000)]))).toEqual([-5_000, 13_000]);
		// Its supplier has another bill in our books: a part of a bill can be on either, so the return waits.
		const other = entry('pe_other', { billNumber: 'RM/10', billDate: '2026-09-04' });
		const asked = await october([note(5_000)], [other]);
		expect([back(asked), asked.notesAsked]).toEqual([[0, 18_000], 1]);
	});

	it('lists a bill booked late until a 2B gives its credit, and claims it then (R2-07)', async () => {
		const late = [
			{
				billId: 'pe_late',
				sourceType: 'purchaseEntry',
				date: '2026-12-01',
				tax: { igst: 500, cgst: 0, sgst: 0 },
			},
			// Moved in the books after the month, and a bill of another GSTIN: not this return's.
			{
				billId: 'pe_next',
				sourceType: 'purchaseEntry',
				date: '2027-01-01',
				tax: { igst: 500, cgst: 0, sgst: 0 },
			},
			{ billId: 'pe_other', sourceType: 'purchaseEntry', date: '2026-12-01', tax: { igst: 9, cgst: 0, sgst: 0 } },
		];
		const small = { taxableINR: 100, igstINR: 5, cgstINR: 0, sgstINR: 0, totalINR: 105 };
		const entries = ['pe_late', 'pe_next'].map((id, n) =>
			entry(id, { locationId: 'loc_bar', billNumber: `RM/${201 + n}`, billDate: '2026-11-05', totals: small }),
		);
		const december = async (lines: unknown[]) =>
			wide({
				entries,
				late,
				returns: [{ months: ['2026-11'], credit: [] }],
				imports: [import2b('2026-11', []), import2b('2026-12', lines)],
			}).inputs.collect('reg_wb', '2026-12');
		const listed = { supplierName: 'Rang Mahal', number: 'RM/201', billId: 'pe_late', tax: late[0]?.tax };
		const missing = await december([]);
		expect(missing.itc2b).toEqual({ igst: 0, cgst: 0, sgst: 0 });
		expect(missing.waiting).toEqual([{ why: 'late_bill_not_in_2b', ...listed }]);
		const refused = await december([line2b('RM/201', { itcAvailable: false })]);
		expect(refused.itc2b).toEqual({ igst: 0, cgst: 0, sgst: 0 });
		expect(refused.waiting).toEqual([{ why: 'late_bill_not_accepted', ...listed }]);
		const given = await december([line2b('RM/201')]);
		expect(given.itc2b).toEqual({ igst: 500, cgst: 0, sgst: 0 });
		expect(given.waiting).toEqual([]);
	});

	it('fills table 5 from the month’s bills without tax (V-04)', async () => {
		const books = await wide({
			entries: [
				// A composition supplier from Bihar: the whole bill, inter-State.
				entry('pe_comp', {
					billDate: '2026-11-03',
					supplierKind: 'composition',
					supplierStateCode: '10',
					locationId: 'loc_bar',
					totals: { taxableINR: 2_000, igstINR: 0, cgstINR: 0, sgstINR: 0, totalINR: 2_000 },
				}),
				// A West Bengal supplier: its 0% line counts, its 5% line doesn't; the HSN on the bill first, else ours.
				entry('pe_mixed', {
					billDate: '2026-11-04',
					supplierStateCode: '19',
					lines: [
						{ taxableINR: 500, gstRatePct: 0, hsnOnBill: null, productHsn: '5208' },
						{ taxableINR: 900, gstRatePct: 5, hsnOnBill: '5208', productHsn: '5208' },
						{ taxableINR: 100, gstRatePct: 0, hsnOnBill: null, productHsn: null },
					],
				}),
				// October's bill belongs to October's table 5.
				entry('pe_october', { billDate: '2026-10-30', supplierKind: 'composition', supplierStateCode: '10' }),
			],
			expense: [
				expenseBill('eb_power', {
					billDate: '2026-11-07',
					lines: [{ taxableINR: 4_000, gstRatePct: 0, sac: '27160000' }],
				}),
				expenseBill('eb_diesel', {
					billDate: '2026-11-08',
					interState: true,
					lines: [{ taxableINR: 1_500, gstRatePct: 0, sac: '27101944' }],
				}),
				// A bill from abroad is reverse charge (3.1(d)), not table 5.
				expenseBill('eb_abroad', {
					billDate: '2026-11-09',
					reverseCharge: true,
					lines: [{ taxableINR: 9_000, gstRatePct: 0, sac: '998314' }],
				}),
			],
		}).inputs.collect('reg_wb', '2026-11');
		expect(books.inward).toEqual({ gst: { inter: 200_000, intra: 460_000 }, nonGst: { inter: 150_000, intra: 0 } });
	});

	it('works out the input credit the books took, by month, for GSTR-9 (V-05, V-16, A-04)', async () => {
		const { inputs } = wide({
			entries: [
				entry('pe_apr', { billDate: '2026-04-10', locationId: 'loc_bar' }),
				// Counted in last year's figures, not this year's.
				entry('pe_last_year', { billDate: '2026-03-25', locationId: 'loc_bar' }),
				entry('pe_none', { billDate: '2026-04-11', itcClaimable: false }),
				entry('pe_tr', { billDate: '2026-04-12', locationId: 'loc_tr' }),
			],
			expense: [
				expenseBill('eb_ca', {
					billDate: '2026-05-02',
					creditNotes: [
						{ date: '2026-06-01', cgstINR: 90, sgstINR: 90, igstINR: 0 },
						{ date: '2027-04-02', cgstINR: 9, sgstINR: 9, igstINR: 0 },
					],
				}),
				expenseBill('eb_abroad', { billDate: '2026-05-03', reverseCharge: true, igstINR: 500 }),
				expenseBill('eb_tr', { billDate: '2026-05-04', locationId: 'loc_tr' }),
				// A bill with no credit notes kept on it.
				expenseBill('eb_soft', { billDate: '2026-07-01' }),
				// Last year's bill (counted last year) with a credit note dated this year (review R P10).
				expenseBill('eb_last_year', {
					billDate: '2026-02-20',
					creditNotes: [{ date: '2026-08-10', cgstINR: 45, sgstINR: 45, igstINR: 0 }],
				}),
			],
			branches: [branchInvoice('t1', '2026-09-25', 368.8), branchInvoice('t2', '2027-04-03', 10)],
		});
		const credit = await inputs.creditTaken('reg_wb', '2026-04-01', '2027-03-31');
		expect(Object.fromEntries(credit)).toEqual({
			'2026-04': 18_000,
			'2026-05': 180_000,
			'2026-06': -18_000,
			'2026-07': 180_000,
			'2026-08': -9_000,
			'2026-09': 36_880,
		});
	});

	it('counts a purchase whose month was shut in the year its entry went to, as the input ledgers have it', async () => {
		// Goods of 29 March 2027, ₹40,000 and ₹2,000 GST; March's purchases locked, entered on 22 April.
		const totals = { taxableINR: 40_000, igstINR: 0, cgstINR: 1_000, sgstINR: 1_000, totalINR: 42_000 };
		const entries = [entry('pe_shut', { locationId: 'loc_bar', billDate: '2027-03-28', totals })];
		const years = async (books: Pick<Parameters<typeof wide>[0] & object, 'late' | 'moved'>) => {
			const { inputs } = wide({ entries, ...books });
			const taken = async (from: string, to: string) =>
				Object.fromEntries(await inputs.creditTaken('reg_wb', from, to));
			return [await taken('2026-04-01', '2027-03-31'), await taken('2027-04-01', '2028-03-31')];
		};
		expect(await years({})).toEqual([{ '2027-03': 2_000_00 }, {}]);
		// The entry went to 1 April, tax and all.
		expect(await years({ moved: { pe_shut: '2027-04-01' } })).toEqual([{}, { '2027-04': 2_000_00 }]);
		// February's goods booked on 1 March, whose return was filed: the tax went to April by a claim of its own.
		const claim = { billId: 'pe_shut', sourceType: 'purchaseEntry', date: '2027-04-01' };
		expect(await years({ late: [{ ...claim, tax: { igst: 0, cgst: 1_000_00, sgst: 1_000_00 } }] })).toEqual([
			{},
			{ '2027-04': 2_000_00 },
		]);
	});

	it('finds the documents whose input tax moved with their entry, whatever else moved', async () => {
		const voucher = (id: string | null, date: string, ledgerId: string) => ({
			source: id && { type: 'purchaseEntry', id },
			date,
			lines: [{ ledgerId: 'led_stock' }, { ledgerId }],
		});
		const standingFrom = vi.fn(async () => [
			voucher('pe_1', '2027-04-01', 'led_cgst'),
			// Its tax waits on another ledger; its claim says when it was taken.
			voucher('pe_2', '2027-03-01', 'led_wait'),
			voucher(null, '2027-04-01', 'led_sgst'),
		]);
		const claims = (chart: unknown) =>
			new LateInputClaims({ chart: async () => chart, standingFrom } as never).movedFrom('2026-04-01');
		expect([...(await claims(CHART))]).toEqual([['pe_1', '2027-04-01']]);
		expect(standingFrom).toHaveBeenCalledExactlyOnceWith(
			expect.arrayContaining(['purchaseEntry', 'expenseBillCreditNote', 'stockTransfer']),
			'2026-04-01',
			'9999-12-31',
			{ moved: true },
		);
		// Before the books are set up there are no input tax ledgers.
		expect((await claims({ groups: [], ledgers: [] })).size).toBe(0);
	});

	it('claims a bill of March whose goods came in April in April, the month and the year the books took it', async () => {
		// 28 March 2027, ₹40,000 with CGST and SGST ₹1,000 each; the goods came on 3 April.
		const totals = { taxableINR: 40_000, igstINR: 0, cgstINR: 1_000, sgstINR: 1_000, totalINR: 42_000 };
		const bill = { locationId: 'loc_bar', billNumber: 'RT/881', billDate: '2027-03-28', totals };
		const entries = [entry('pe_goods', { ...bill, goodsReceivedOn: '2027-04-03' })];
		const twoB = { date: '2027-03-28', taxable: 40_000_00, igst: 0, cgst: 1_000_00, sgst: 1_000_00 };
		const imports = [import2b('2027-03', [line2b('RT/881', twoB)])];
		const march = await wide({ entries, imports }).inputs.collect('reg_wb', '2027-03');
		expect([march.itc2b, march.credit, march.waiting]).toEqual([{ igst: 0, cgst: 0, sgst: 0 }, [], []]);
		const returns: CreditByReturn[] = [{ months: ['2027-03'], credit: march.credit }];
		const april = await wide({ entries, imports, returns }).inputs.collect('reg_wb', '2027-04');
		expect(april.itc2b).toEqual({ igst: 0, cgst: 1_000_00, sgst: 1_000_00 });
		expect(april.credit).toMatchObject([{ why: 'claimed', billId: 'pe_goods', date: '2027-03-28' }]);
		// GSTR-9's table 6 has it in 2027-28, as April's return does.
		const year = async (list: unknown[], from: string, to: string) =>
			Object.fromEntries(await wide({ entries: list }).inputs.creditTaken('reg_wb', from, to));
		expect(await year(entries, '2026-04-01', '2027-03-31')).toEqual({});
		expect(await year(entries, '2027-04-01', '2028-03-31')).toEqual({ '2027-04': 2_000_00 });
		// The bill came after its goods: the books took it in March, though its day is in the next year.
		const after = [entry('pe_after', { ...bill, billDate: '2027-04-02', goodsReceivedOn: '2027-03-29' })];
		expect(await year(after, '2026-04-01', '2027-03-31')).toEqual({ '2027-03': 2_000_00 });
		expect(await year(after, '2027-04-01', '2028-03-31')).toEqual({});
	});

	describe('the GST of a supplier’s bill that is never credit (s.17(5); Circular 170/02/2022, para 4.3)', () => {
		/** A hotel's bill of 20 May 2026 at 18%: a hall for ₹1,000 (credit) and the staff's dinner for ₹500 (blocked). */
		const hotel = (over: Record<string, unknown> = {}) =>
			expenseBill('eb_hotel', {
				locationId: 'loc_bar',
				billNumber: 'HY/9',
				supplierGstin: RANG,
				taxableINR: 1_500,
				cgstINR: 90,
				sgstINR: 90,
				blockedTaxINR: 90,
				totalINR: 1_770,
				...over,
			});
		const heads = (cgst: number, sgst = cgst) => ({ igst: 0, cgst: cgst * 100, sgst: sgst * 100 });
		/** The supplier reports one tax of ₹135 a half: 2B says nothing of what the buyer may claim. */
		const inMay = line2b('HY/9', { date: '2026-05-20', taxable: 1_500_00, ...heads(135) });
		const imports = [import2b('2026-05', [inMay])];
		const collect = async (options: Parameters<typeof wide>[0], month: string) =>
			wide(options).inputs.collect('reg_wb', month);
		const year = async (options: Parameters<typeof wide>[0], from = '2026-04-01', to = '2027-03-31') => {
			const { inputs } = wide(options);
			return {
				taken: Object.fromEntries(await inputs.creditTaken('reg_wb', from, to)),
				reversed: await inputs.reversedFor('reg_wb', from, to),
			};
		};

		it('is found on the bill’s 2B line and kept beside the claim, in the return’s list too', async () => {
			const may = await collect({ expense: [hotel()], imports }, '2026-05');
			expect([may.itc2b, may.blockedOnBills]).toEqual([heads(90), heads(45)]);
			expect(may.credit).toMatchObject([
				{ why: 'claimed', billId: 'eb_hotel', tax: heads(90) },
				{ why: 'blocked', billId: 'eb_hotel', tax: heads(45) },
			]);
			// The year's tables 6 and 7 take it in and out, as the return's 4(A)(5) and 4(B)(1) do.
			expect(await year({ expense: [hotel()] })).toEqual({ taken: { '2026-05': 270_00 }, reversed: heads(45) });
		});

		it('of a supplier’s credit note comes off both rows, and the note gives back only what was claimed', async () => {
			// ₹200 off the hall and ₹300 off the dinner: ₹36 of tax that was claimed, ₹54 that never was.
			const note = { id: 'ecn_1', number: 'CN/2', date: '2026-06-10', cgstINR: 18, sgstINR: 18, igstINR: 0 };
			const expense = [hotel({ creditNotes: [{ ...note, blockedTaxINR: 54 }] })];
			const theirs = line2b('CN/2', {
				key: `${RANG}|credit|CN2`,
				kind: 'credit',
				date: '2026-06-10',
				taxable: 500_00,
				...heads(45),
			});
			const may = await collect({ expense: [hotel()], imports }, '2026-05');
			const returns: CreditByReturn[] = [{ months: ['2026-05'], credit: may.credit }];
			const june = await collect(
				{ expense, imports: [...imports, import2b('2026-06', [theirs])], returns },
				'2026-06',
			);
			expect([june.itc2b, june.blockedOnBills]).toEqual([heads(-18), heads(-27)]);
			expect(june.credit.map(({ why, number }) => [why, number])).toEqual([
				['note', 'CN/2'],
				['note_blocked', 'CN/2'],
			]);
			expect(await year({ expense })).toEqual({
				taken: { '2026-05': 270_00, '2026-06': -90_00 },
				reversed: heads(18),
			});
			// The note is the next year's when it is dated there.
			const later = [hotel({ creditNotes: [{ ...note, date: '2027-04-10', blockedTaxINR: 54 }] })];
			expect(await year({ expense: later }, '2027-04-01', '2028-03-31')).toEqual({
				taken: { '2027-04': -90_00 },
				reversed: heads(-27),
			});
		});

		it('of a bill booked late goes into the return its claim went to', async () => {
			const claim = { billId: 'eb_hotel', sourceType: 'expenseBill', date: '2026-08-01', tax: heads(90) };
			expect(await year({ expense: [hotel()], late: [claim as LateInputClaim] })).toEqual({
				taken: { '2026-08': 270_00 },
				reversed: heads(45),
			});
		});

		it('of a bill with no credit at all, or paid from petty cash, stands in both rows alone', async () => {
			const dinner = hotel({ taxableINR: 500, cgstINR: 0, sgstINR: 0, totalINR: 590 });
			const its = import2b('2026-05', [{ ...inMay, taxable: 500_00, ...heads(45) }]);
			const may = await collect({ expense: [dinner], imports: [its] }, '2026-05');
			expect([may.itc2b, may.blockedOnBills]).toEqual([heads(0), heads(45)]);
			const petty = {
				id: 'pc_tea',
				number: 'PC/26-27/000009',
				date: '2026-05-21',
				locationId: 'loc_bar',
				gst: {
					supplierGstin: RANG,
					supplierName: 'Hotel Yamuna',
					billNumber: 'HY/9',
					billDate: '2026-05-20',
					ratePercent: 18,
					taxablePaise: 500_00,
					cgstPaise: 45_00,
					sgstPaise: 45_00,
					igstPaise: 0,
					showsOurGstin: true,
					credit: 'blocked',
				},
			};
			const books = { petty: [petty] };
			const paid = await collect({ imports: [its], books }, '2026-05');
			expect([paid.itc2b, paid.blockedOnBills]).toEqual([heads(0), heads(45)]);
			expect(paid.credit).toMatchObject([{ why: 'blocked', billId: 'pc_tea' }]);
			expect(await year({ books })).toEqual({ taken: { '2026-05': 90_00 }, reversed: heads(45) });
		});
	});

	it('counts a bill booked late in the month its claim moved the credit to, once (A-21)', async () => {
		const claim = (billId: string, date: string, paise: number): LateInputClaim => ({
			billId,
			sourceType: 'purchaseEntry',
			date,
			tax: { igst: paise, cgst: 0, sgst: 0 },
		});
		const credit = async (late: LateInputClaim[]) => {
			const { inputs } = wide({
				entries: [
					entry('pe_late', { billDate: '2026-04-10', locationId: 'loc_bar' }),
					entry('pe_apr', { billDate: '2026-04-12', locationId: 'loc_bar' }),
				],
				late,
			});
			return Object.fromEntries(await inputs.creditTaken('reg_wb', '2026-04-01', '2027-03-31'));
		};
		expect(await credit([])).toEqual({ '2026-04': 36_000 });
		expect(await credit([claim('pe_late', '2026-06-01', 18_000)])).toEqual({
			'2026-04': 18_000,
			'2026-06': 18_000,
		});
		// In two claims, and one of them after the year.
		expect(await credit([claim('pe_late', '2026-06-01', 10_000), claim('pe_late', '2027-04-01', 8_000)])).toEqual({
			'2026-04': 18_000,
			'2026-06': 10_000,
		});
	});
});
