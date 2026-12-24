import { VoucherKind } from '@saha-textile/contracts';
import { GST_LAW, LAW_YEARS, locationsUnder } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { Gstr3bInputs } from '../src/gst/gstr3b-inputs';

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

const row = (over: Record<string, unknown>) => ({
	key: 'k',
	result: 'matched',
	kind: 'invoice',
	supplierGstin: '27AAKFR1234M1Z2',
	supplierName: 'Rang Mahal',
	number: 'RM/101',
	date: '2026-11-05',
	reverseCharge: false,
	itcAvailable: true,
	books: { taxable: 10_000, igst: 500, cgst: 0, sgst: 0 },
	twoB: { taxable: 10_000, igst: 500, cgst: 0, sgst: 0 },
	entryId: 'pe_1',
	entryNumber: 'PE/1',
	action: 'accept',
	...over,
});
const TWO_B_ROWS = [
	row({ key: 'a' }),
	row({ key: 'b', result: 'only_2b', books: null, entryId: null, entryNumber: null }),
	row({ key: 'c', result: 'only_2b', books: null, entryId: null, entryNumber: null, action: 'pending' }),
];

const entry = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	itcClaimable: true,
	supplierGstin: '27AAKFR1234M1Z2',
	supplierKind: 'regular',
	supplierStateCode: '27',
	locationId: null,
	lines: [],
	billDate: '2026-05-20',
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
];
const PAYMENTS: Record<string, unknown[]> = {
	pe_due: [
		{ paidOn: '2026-06-01', amountINR: 500, tdsINR: 0, reversedAt: null },
		{ paidOn: '2026-06-02', amountINR: 680, tdsINR: 0, reversedAt: '2026-06-03T06:00:00.000Z' },
	],
	pe_reclaim: [{ paidOn: '2026-11-10', amountINR: 1050, tdsINR: 0, reversedAt: null }],
};

/** Audit V-02: the GSTIN's locations, by core `locationsUnder`. */
const placesOf = (all: unknown[], home: { id: string; stateCode: string } | null = null) => ({
	under: async (id: string) => ({ all, home, here: locationsUnder(id, all as never, home) }),
});

function build(
	options: {
		locations?: unknown[];
		chart?: unknown;
		pages?: { items: unknown[]; total: number }[];
		doc?: unknown;
		invoices?: unknown[];
		bills?: Record<string, unknown>;
	} = {},
) {
	const pages = options.pages ?? [
		{ items: VOUCHERS.slice(0, 2), total: 3 },
		{ items: VOUCHERS.slice(2), total: 3 },
	];
	const gstr2b = {
		rows: vi.fn(async () => ({ doc: options.doc === undefined ? { id: 'g2b_1' } : options.doc, rows: TWO_B_ROWS })),
	};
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
		selfInvoices as never,
		ledger as never,
		placesOf(options.locations ?? LOCATIONS) as never,
		entries as never,
		payments as never,
		{ list: async () => [], get: async (id: string) => options.bills?.[id] ?? null } as never,
		{ forDocument: async () => [] } as never,
		{ ruleSetEntries: async () => [...GST_LAW.entries, ...LAW_YEARS.entries] } as never,
	);
	return { inputs, gstr2b, selfInvoices, ledger, entries, payments };
}

describe('GSTR-3B’s figures from the books and 2B (G6)', () => {
	it('takes the month’s self-invoices, 2B’s accepted credit, the books’ reversals and rule 37, in paise', async () => {
		const { inputs, gstr2b, selfInvoices, ledger, entries, payments } = build();
		const books = await inputs.collect('reg_wb', '2026-11');
		expect(selfInvoices.issuedForGstin).toHaveBeenCalledWith('reg_wb', '2026-11-01', '2026-11-30');
		expect(gstr2b.rows).toHaveBeenCalledWith('reg_wb', '2026-11');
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
			// The matched row and the accepted bill only in 2B; the pending one claims nothing.
			itc2b: { igst: 500, cgst: 0, sgst: 0 },
			acceptedNotInBooks: 1,
			lateClaims: { igst: 0, cgst: 0, sgst: 0 },
			restricted: { igst: 0, cgst: 0, sgst: 0 },
			reversedInBooks: { igst: 300, cgst: 0, sgst: 50 },
			// 680 of 1,180 unpaid: 18,000 × 68,000 / 118,000 paise of IGST.
			rule37: { igst: 10_373, cgst: 0, sgst: 0 },
			reclaimed: { igst: 0, cgst: 2_500, sgst: 2_500 },
			// Audit V-04: the bill rule 37 takes credit back on, for table 5.1's interest.
			rule37Reversals: [{ entryId: 'pe_due', dueOn: '2026-10-17', tax: { igst: 10_373, cgst: 0, sgst: 0 } }],
			// No ISD distribution among the month's vouchers.
			isdCredit: { igst: 0, cgst: 0, sgst: 0 },
			// No self-invoice from a bill with blocked lines.
			blockedReverseCharge: { igst: 0, cgst: 0, sgst: 0 },
			// No bill of the month without tax (table 5).
			inward: { gst: { inter: 0, intra: 0 }, nonGst: { inter: 0, intra: 0 } },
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
		const { inputs, ledger } = build({ chart: { groups: [], ledgers: [] }, doc: null });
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
		locationId: 'loc_hp',
		supplierGstin: '19AABCK1234A1Z5',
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
		} = {},
	) {
		const ledger = {
			chart: async () => CHART,
			listVouchers: vi.fn(
				async (query: { page: number }) => (options.pages ?? [])[query.page - 1] ?? { items: [], total: 0 },
			),
		};
		const expenseBills = { list: vi.fn(async () => options.expense ?? []), get: async () => null };
		const gstr2b = {
			rows: async () => ({ doc: { id: 'g2b' }, rows: [] }),
			receivedBranchInvoices: vi.fn(async () => options.branches ?? []),
		};
		const inputs = new Gstr3bInputs(
			gstr2b as never,
			{ issuedForGstin: async () => [] } as never,
			ledger as never,
			placesOf(options.places ?? PLACES, HOME) as never,
			{ postedBetween: vi.fn(async () => options.entries ?? []) } as never,
			{ forEntry: async (id: string) => options.payments?.[id] ?? [] } as never,
			expenseBills as never,
			{ forDocument: async (_kind: string, id: string) => options.vouchers?.[id] ?? [] } as never,
			{ ruleSetEntries: async () => [...GST_LAW.entries, ...LAW_YEARS.entries] } as never,
		);
		return { inputs, expenseBills, gstr2b };
	}

	it('counts the TDS deducted, an advance set against the bill and credit notes as settling it for rule 37 (V-03, CA J1.1 (a))', async () => {
		// Rent ₹70,800 on 20 May: ₹64,800 by bank and ₹6,000 TDS, within 180 days. Nothing goes back in December.
		const settled = wide({
			expense: [expenseBill('eb_rent', { totalINR: 70_800, cgstINR: 5_400, sgstINR: 5_400, taxableINR: 60_000 })],
			vouchers: { eb_rent: [{ status: 'paid', date: '2026-06-10', amountINR: 64_800, tdsINR: 6_000 }] },
		});
		expect((await settled.inputs.collect('reg_wb', '2026-12')).rule37).toEqual({ igst: 0, cgst: 0, sgst: 0 });
		// The same bill paid by bank alone: the TDS part's tax went back before this fix; now only what is truly unpaid.
		const part = wide({
			expense: [
				expenseBill('eb_part', {
					totalINR: 11_800,
					creditedINR: 1_180,
					setOffs: [{ date: '2026-06-01', amountINR: 2_000, journalVoucherId: 'jv_s' }],
				}),
			],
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
		expect((await wide({ entries: agartala }).inputs.collect('reg_tr', '2026-11')).rule37).toEqual({
			igst: 18_000,
			cgst: 0,
			sgst: 0,
		});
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
		const { inputs, expenseBills, gstr2b } = wide({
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
			branches: [
				{ bill: { igst: 36_880, cgst: 0, sgst: 0 }, receivedOn: '2026-09-25' },
				{ bill: { igst: 1_000, cgst: 0, sgst: 0 }, receivedOn: '2027-04-03' },
			],
		});
		const credit = await inputs.creditTaken('reg_wb', '2026-04-01', '2027-03-31');
		// Bills from the year before too, for their credit notes dated in this year (review R P10).
		expect(expenseBills.list).toHaveBeenCalledWith({ status: 'posted', from: '2025-04-01', to: '2027-03-31' });
		expect(gstr2b.receivedBranchInvoices).toHaveBeenCalledWith('reg_wb', '2026-04-01', '2027-03-31');
		expect(Object.fromEntries(credit)).toEqual({
			'2026-04': 18_000,
			'2026-05': 180_000,
			'2026-06': -18_000,
			'2026-07': 180_000,
			'2026-08': -9_000,
			'2026-09': 36_880,
		});
	});
});
