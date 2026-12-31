import type { GstRegistration, GstReturnDraft, GstReturnPrepare } from '@saha-textile/contracts';
import { GST_LAW, LAW_YEARS } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { GstSchemesService, quarterCredit } from '../src/gst/gst-schemes.service';

/**
 * The other kinds of taxpayer's returns (accounts brief G1–G3, G7): QRMP's IFF, quarterly GSTR-1 and GSTR-3B and
 * PMT-06; composition's CMP-08 and GSTR-4; an input service distributor's GSTR-6. The core rules run for real; the
 * stores are in memory.
 */

const refusal = (code: string) => ({ response: { message: code } });
const ZERO = { igst: 0, cgst: 0, sgst: 0 };

const terms = (from: string, over: Record<string, unknown> = {}) => ({
	from,
	kind: 'regular',
	scheme: 'monthly',
	compositionRatePercent: null,
	lastYearTurnoverINR: 0,
	eInvoice: false,
	eInvoiceThirtyDays: false,
	annualReturn: true,
	reconciliationStatement: false,
	hsnDigits: 6,
	...over,
});
const registration = (id: string, gstin: string, stateCode: string, list: unknown[]) =>
	({ id, gstin, stateCode, terms: list }) as unknown as GstRegistration;

const ISD_GSTIN = '19AAACI1234A1Z5';
/** QRMP all year. */
const QRMP = registration('reg_q', '19AAACQ1234A1Z5', '19', [terms('2026-04-01', { scheme: 'qrmp' })]);
/** Monthly until September, QRMP from October. */
const SWITCHED = registration('reg_s', '19AAACS1234A1Z5', '19', [
	terms('2026-10-01', { scheme: 'qrmp' }),
	terms('2026-04-01'),
]);
const MONTHLY = registration('reg_m', '19AAACM1234A1Z5', '19', [terms('2026-04-01')]);
/** Composition at the default rate (none set) and at 5%. */
const COMPOSITION = registration('reg_c', '19AAACC1234A1Z5', '19', [terms('2026-04-01', { kind: 'composition' })]);
const RESTAURANT = registration('reg_r', '19AAACR1234A1Z5', '19', [
	terms('2026-04-01', { kind: 'composition', compositionRatePercent: 5 }),
]);
const ISD = registration('reg_isd', ISD_GSTIN, '19', [terms('2026-04-01', { kind: 'isd' })]);
/** Registered only from 2027. */
const LATER = registration('reg_later', '19AAACL1234A1Z5', '19', [terms('2027-04-01')]);
/** The ISD's recipients: a regular GSTIN in its State and a casual one in Maharashtra. */
const KOLKATA = registration('reg_kol', '19AAACK1234A1Z5', '19', [terms('2025-04-01')]);
const MUMBAI = registration('reg_mum', '27AAACK1234A1Z5', '27', [terms('2025-04-01', { kind: 'casual' })]);

const prepare = (returnType: string, month: string, over: Partial<GstReturnPrepare> = {}) =>
	({
		gstRegistrationId: 'reg',
		returnType,
		month,
		adjustments: [],
		pmt06Method: 'self_assessment',
		...over,
	}) as GstReturnPrepare;

/** A GSTR-1 portal file with one B2B invoice. */
const b2b = (number: string) => ({
	b2b: [
		{
			ctin: '19AABCG1234A1Z5',
			inv: [{ inum: number, val: 1050, itms: [{ itm_det: { txval: 1000, camt: 25, samt: 25 } }] }],
		},
	],
	cdnr: [{ ctin: '19AABCG1234A1Z5', nt: [{ nt_num: `CN-${number}`, ntty: 'C', itms: [] }] }],
});

/** GSTR-3B's books for a month, with a reverse-charge self-invoice when asked. */
const books = (rcmIgst = 0) => ({
	selfInvoices: rcmIgst ? [{ taxable: rcmIgst * 10, igst: rcmIgst, cgst: 0, sgst: 0 }] : [],
	twoBImported: false,
	itc2b: ZERO,
	acceptedNotInBooks: 0,
	reversedInBooks: ZERO,
	rule37: ZERO,
	reclaimed: ZERO,
	credit: [],
	waiting: [],
});

const draft = (registrationId: string, returnType: string, month: string, over: Partial<GstReturnDraft> = {}) =>
	({ id: `${returnType}_${month}`, gstRegistrationId: registrationId, returnType, month, ...over }) as GstReturnDraft;
const setOff = (cash: typeof ZERO, reverseChargeCash = ZERO) =>
	({ cash, reverseChargeCash }) as unknown as GstReturnDraft['setOff'];

/** The ISD's rent bill S1 as booked: ₹1,000 with CGST ₹90 and SGST ₹90 (brief 25 EB2). */
const BOOKED_S1 = {
	locationId: 'loc_isd',
	supplierGstin: '27AAKFR1234M1Z2',
	billNumber: 'S1',
	igstINR: 0,
	cgstINR: 90,
	sgstINR: 90,
};

function build(
	options: {
		drafts?: GstReturnDraft[];
		filings?: { gstRegistrationId: string; returnType: string; month: string }[];
		/** Invoices by `gstin|from`. */
		invoices?: Record<string, { status: string; taxableINR: number }[]>;
		selfInvoices?: unknown[];
		entries?: unknown[];
		rcmIgst?: number;
		/** Expense bills booked; by default the ISD's rent bill S1 that GSTR-6A lists. */
		expenseBills?: unknown[];
		/** Whether any location holds stock (the default stock location for entries before "Received at"). */
		noStock?: boolean;
		/** The rule entries read (RS-GST and RS-YEARS by default). */
		law?: unknown[];
	} = {},
) {
	const drafts = {
		find: vi.fn(
			async (registrationId: string, returnType: string, month: string) =>
				(options.drafts ?? []).find(
					(d) => d.gstRegistrationId === registrationId && d.returnType === returnType && d.month === month,
				) ?? null,
		),
	};
	const invoices = {
		listForGstin: vi.fn(
			async (gstin: string, from: string, _to: string) => options.invoices?.[`${gstin}|${from}`] ?? [],
		),
	};
	const selfInvoices = { issuedForGstin: vi.fn(async () => options.selfInvoices ?? []) };
	const entries = { postedBetween: vi.fn(async () => options.entries ?? []) };
	const inputs = { collect: vi.fn(async () => books(options.rcmIgst)) };
	const service = new GstSchemesService(
		{ listRegistrations: async () => [ISD, KOLKATA, MUMBAI, COMPOSITION, LATER] } as never,
		invoices as never,
		drafts as never,
		{ list: async () => options.filings ?? [] } as never,
		selfInvoices as never,
		entries as never,
		inputs as never,
		{ list: async () => options.expenseBills ?? [BOOKED_S1] } as never,
		{
			under: async (id: string) => {
				const all = [
					{
						id: 'loc_isd',
						active: true,
						warehouse: false,
						createdAt: '2026-01-01',
						gstRegistrationId: 'reg_isd',
					},
					{
						id: 'loc_c',
						active: true,
						warehouse: !options.noStock,
						createdAt: '2026-01-02',
						gstRegistrationId: 'reg_c',
					},
					{
						id: 'loc_kol',
						active: true,
						warehouse: !options.noStock,
						createdAt: '2026-01-03',
						gstRegistrationId: 'reg_k',
					},
				];
				return {
					all,
					home: null,
					here: new Set(all.filter((l) => l.gstRegistrationId === id).map((l) => l.id)),
				};
			},
		} as never,
		{ ruleSetEntries: async () => options.law ?? [...GST_LAW.entries, ...LAW_YEARS.entries] } as never,
	);
	return { service, drafts, invoices, selfInvoices, entries, inputs };
}
/** The returns service's GSTR-1 between two days, answering one portal file. */
const between = (portal: Record<string, unknown> = {}) =>
	vi.fn(async (..._args: unknown[]) => ({ summary: [], problems: [], portal }));

describe('QRMP’s quarterly GSTR-1', () => {
	it('is for a quarter’s last month only', async () => {
		await expect(build().service.quarterGstr1(QRMP, '2026-11', between())).rejects.toMatchObject(
			refusal('gst_return_quarter_end_only'),
		);
	});

	it('works out the quarter, leaving out what the filed IFFs of its first two months reported', async () => {
		const { service } = build({
			drafts: [
				draft('reg_q', 'IFF', '2026-10', { portal: b2b('TI/1') }),
				// Prepared, never filed: what it holds is still reported in the quarter.
				draft('reg_q', 'IFF', '2026-11', { portal: b2b('TI/2') }),
			],
			filings: [{ gstRegistrationId: 'reg_q', returnType: 'IFF', month: '2026-10' }],
		});
		const run = between({ b2b: [] });
		expect(await service.quarterGstr1(QRMP, '2026-12', run)).toEqual({
			summary: [],
			problems: [],
			portal: { b2b: [] },
		});
		expect(run).toHaveBeenCalledWith(QRMP, '2026-10-01', '2026-12-31', '2026-12', new Set(['TI/1', 'CN-TI/1']));
		const none = between();
		await build().service.quarterGstr1(QRMP, '2027-03', none);
		expect(none).toHaveBeenCalledWith(QRMP, '2027-01-01', '2027-03-31', '2027-03', new Set());
	});
});

describe('QRMP’s quarterly GSTR-3B', () => {
	it('is for a quarter’s last month only', async () => {
		await expect(build().service.quarterGstr3b(QRMP, prepare('GSTR-3B', '2026-10'), {})).rejects.toMatchObject(
			refusal('gst_return_quarter_end_only'),
		);
	});

	it('adds the quarter’s books and counts only PMT-06 deposits that were paid', async () => {
		const paid = { igst: 10_000, cgst: 500, sgst: 500 };
		const one = build({
			rcmIgst: 1_800,
			drafts: [
				draft('reg_q', 'PMT-06', '2026-10', { challanVoucherId: 'jv_1', setOff: setOff(paid) }),
				// A challan with no set-off kept: nothing to count.
				draft('reg_q', 'PMT-06', '2026-11', { challanVoucherId: 'jv_2', setOff: null }),
			],
		});
		const result = await one.service.quarterGstr3b(QRMP, prepare('GSTR-3B', '2026-12'), {});
		expect(one.inputs.collect.mock.calls).toEqual([
			['reg_q', '2026-10'],
			['reg_q', '2026-11'],
			['reg_q', '2026-12'],
		]);
		expect(result.deposited).toEqual(paid);
		// Three months of ₹18 reverse-charge IGST.
		expect(result.reverseChargeCash).toEqual({ igst: 5_400, cgst: 0, sgst: 0 });

		const two = build({
			// Worked out but never paid by challan.
			drafts: [draft('reg_q', 'PMT-06', '2027-01', { challanVoucherId: null, setOff: setOff(paid) })],
		});
		expect((await two.service.quarterGstr3b(QRMP, prepare('GSTR-3B', '2027-03'), {})).deposited).toEqual(ZERO);
	});

	it('uses the credit and the negative tax the last 3B carried, as a monthly 3B does (audit 2 C-14)', async () => {
		const { service } = build({ rcmIgst: 1_800 });
		const result = await service.quarterGstr3b(
			QRMP,
			prepare('GSTR-3B', '2026-12'),
			{},
			{
				carriedIn: { igst: 2_000, cgst: 0, sgst: 0 },
				negativeIn: { igst: 300, cgst: 0, sgst: 0 },
			},
		);
		// No outward tax: the ₹3 carried below nil is carried again; the ₹20 of IGST credit is carried on unused.
		expect(result.setOff.negativeCarried).toEqual({ igst: 300, cgst: 0, sgst: 0 });
		expect(result.setOff.carried).toEqual({ igst: 7_400, cgst: 0, sgst: 0 });
	});
});

describe('preparing a scheme’s return', () => {
	it('refuses a month the GSTIN wasn’t registered in', async () => {
		await expect(build().service.work(LATER, prepare('IFF', '2026-10'), null, between())).rejects.toMatchObject(
			refusal('gst_registration_not_in_force'),
		);
	});

	it('refuses a return that isn’t this GSTIN’s', async () => {
		const { service } = build();
		const refused = (reg: GstRegistration, type: string, month: string) =>
			expect(service.work(reg, prepare(type, month), null, between())).rejects.toMatchObject(
				refusal('gst_return_not_for_this_gstin'),
			);
		await refused(MONTHLY, 'IFF', '2026-10');
		await refused(QRMP, 'IFF', '2026-12');
		await refused(MONTHLY, 'PMT-06', '2026-10');
		await refused(QRMP, 'PMT-06', '2026-12');
		await refused(QRMP, 'CMP-08', '2026-12');
		await refused(QRMP, 'GSTR-4', '2027-03');
		await refused(COMPOSITION, 'GSTR-4', '2026-12');
		await refused(QRMP, 'GSTR-6', '2026-11');
	});

	it('makes an IFF from the month’s B2B invoices and notes', async () => {
		const run = between(b2b('TI/7'));
		const work = await build().service.work(QRMP, prepare('IFF', '2026-10'), null, run);
		expect(run).toHaveBeenCalledWith(QRMP, '2026-10-01', '2026-10-31', '2026-10');
		expect(work.summary[0]).toEqual({ table: '4A', records: 1, taxable: 1000, tax: 50 });
		expect(work.portal).toMatchObject({ gstin: QRMP.gstin, fp: '102026' });
		expect([work.setOff, work.inward6a, work.isdShares]).toEqual([null, null, null]);
	});
});

describe('a quarter’s credit list', () => {
	it('is its months’ one after another, with what the last leaves unclaimed', () => {
		const month = (billId: string, waits: string) =>
			({ credit: [{ billId }], waiting: [{ billId: waits }] }) as unknown as Parameters<
				typeof quarterCredit
			>[0][0];
		expect(quarterCredit([month('pe_1', 'pe_2'), month('pe_2', 'pe_3')])).toEqual({
			credit: [{ billId: 'pe_1' }, { billId: 'pe_2' }],
			waiting: [{ billId: 'pe_3' }],
		});
		expect(quarterCredit([])).toEqual({ credit: [], waiting: [] });
	});
});

describe('PMT-06', () => {
	it('by fixed sum: 35% of a QRMP quarter’s cash, all of a monthly one’s, nothing without a last quarter', async () => {
		const cash = { igst: 10_000, cgst: 0, sgst: 0 };
		const fixed = prepare('PMT-06', '2027-01', { pmt06Method: 'fixed_sum' });
		const qrmp = build({
			drafts: [
				draft('reg_q', 'GSTR-3B', '2026-12', { setOff: setOff(cash, { igst: 0, cgst: 1_000, sgst: 1_000 }) }),
			],
		});
		const share = await qrmp.service.work(QRMP, fixed, null, between());
		expect(qrmp.drafts.find).toHaveBeenCalledWith('reg_q', 'GSTR-3B', '2026-12');
		expect(share.setOff).toMatchObject({ cash: { igst: 3_500, cgst: 400, sgst: 400 }, reverseChargeCash: ZERO });
		expect(share.portal).toMatchObject({ reason: 'FIXED_SUM' });

		const monthly = build({ drafts: [draft('reg_s', 'GSTR-3B', '2026-09', { setOff: setOff(cash) })] });
		const all = await monthly.service.work(
			SWITCHED,
			prepare('PMT-06', '2026-10', { pmt06Method: 'fixed_sum' }),
			null,
			between(),
		);
		expect(all.setOff?.cash).toEqual(cash);

		const none = await build().service.work(QRMP, fixed, null, between());
		expect(none.problems).toEqual([{ table: 'pmt06', problem: 'pmt06_no_last_quarter', document: '2027-01' }]);
		expect(none.setOff?.cash).toEqual(ZERO);
	});

	it('by self-assessment: the month’s own GSTR-3B worked out, reverse charge included', async () => {
		const { service, inputs } = build({ rcmIgst: 1_850 });
		const run = between();
		const work = await service.work(QRMP, prepare('PMT-06', '2026-11'), null, run);
		expect(run).toHaveBeenCalledWith(QRMP, '2026-11-01', '2026-11-30', '2026-11');
		expect(inputs.collect).toHaveBeenCalledWith('reg_q', '2026-11');
		// Whole rupees, never short.
		expect(work.setOff).toMatchObject({ cash: { igst: 1_900, cgst: 0, sgst: 0 }, deposited: null });
		expect(work.portal).toMatchObject({ reason: 'SELF_ASSESSMENT' });
	});
});

describe('CMP-08', () => {
	const BILLS = {
		[`${COMPOSITION.gstin}|2026-10-01`]: [
			{ status: 'issued', taxableINR: 10_000 },
			{ status: 'cancelled', taxableINR: 5_000 },
		],
		[`${RESTAURANT.gstin}|2026-10-01`]: [{ status: 'issued', taxableINR: 10_000 }],
	};

	it('is for a quarter’s last month only', async () => {
		await expect(
			build().service.work(COMPOSITION, prepare('CMP-08', '2026-11'), null, between()),
		).rejects.toMatchObject(refusal('gst_return_quarter_end_only'));
	});

	it('needs a rate: the registration’s own, else RS-GST’s trader rate in force for the quarter', async () => {
		await expect(
			build({ law: [] }).service.work(COMPOSITION, prepare('CMP-08', '2026-12'), null, between()),
		).rejects.toMatchObject(refusal('composition_rate_missing'));
	});

	it('taxes the quarter’s live bills at the rate (RS-GST’s 1% when none is set) and pays the reverse-charge tax', async () => {
		const { service, selfInvoices, invoices } = build({
			invoices: BILLS,
			selfInvoices: [{ taxableINR: 1_000, igstINR: 0, cgstINR: 25, sgstINR: 25 }],
		});
		const work = await service.work(COMPOSITION, prepare('CMP-08', '2026-12'), null, between());
		expect(invoices.listForGstin).toHaveBeenCalledWith(COMPOSITION.gstin, '2026-10-01', '2026-12-31', {
			take: 'taxIn',
			months: ['2026-10', '2026-11', '2026-12'],
		});
		expect(selfInvoices.issuedForGstin).toHaveBeenCalledWith('reg_c', '2026-10-01', '2026-12-31');
		// ₹10,000 at 1%: ₹50 CGST and ₹50 SGST, plus the ₹25 + ₹25 reverse-charge tax, all paid in cash (posting
		// takes the reverse-charge part back out for its own ledger); the cancelled bill counts for nothing.
		expect(work.setOff).toMatchObject({
			cash: { igst: 0, cgst: 7_500, sgst: 7_500 },
			reverseChargeCash: { igst: 0, cgst: 2_500, sgst: 2_500 },
		});
		const restaurant = await build({ invoices: BILLS }).service.work(
			RESTAURANT,
			prepare('CMP-08', '2026-12'),
			null,
			between(),
		);
		expect(restaurant.setOff).toMatchObject({
			cash: { igst: 0, cgst: 25_000, sgst: 25_000 },
			reverseChargeCash: ZERO,
		});
	});
});

describe('GSTR-4', () => {
	it('reads the year’s CMP-08s it can find and the year’s purchases, bills and self-invoices', async () => {
		const { service, drafts, entries, selfInvoices } = build({
			drafts: [
				draft('reg_c', 'CMP-08', '2026-06', { portal: {} }),
				draft('reg_c', 'CMP-08', '2026-12', { portal: {} }),
			],
			entries: [
				// Received at the composition GSTIN's own location, and (before "Received at") at the default stock one.
				{
					supplierGstin: '19AABCG1234A1Z5',
					locationId: 'loc_c',
					totals: { taxableINR: 1_000, igstINR: 0, cgstINR: 25, sgstINR: 25 },
				},
				{
					supplierGstin: '19AABCG1234A1Z5',
					locationId: null,
					totals: { taxableINR: 2_000, igstINR: 0, cgstINR: 50, sgstINR: 50 },
				},
				// Received at another GSTIN's location (audit 2 A-04): not this return's.
				{
					supplierGstin: '19AABCG1234A1Z5',
					locationId: 'loc_kol',
					totals: { taxableINR: 9_000, igstINR: 0, cgstINR: 225, sgstINR: 225 },
				},
			],
			selfInvoices: [{ taxableINR: 500, igstINR: 90, cgstINR: 0, sgstINR: 0 }],
		});
		const work = await service.work(COMPOSITION, prepare('GSTR-4', '2027-03'), null, between());
		// Table 4A: the two bills received here, ₹3,000 with ₹150 of tax; table 4B the self-invoice.
		expect(work.summary.find((row) => row.table === 'gstr4_4a')).toMatchObject({ records: 2, taxable: 3_000 });
		// With no location that holds stock, an entry from before "Received at" counts nowhere.
		const shops = build({
			noStock: true,
			entries: [
				{
					supplierGstin: '19AABCG1234A1Z5',
					locationId: null,
					totals: { taxableINR: 7_000, igstINR: 0, cgstINR: 175, sgstINR: 175 },
				},
			],
		});
		const none = await shops.service.work(COMPOSITION, prepare('GSTR-4', '2027-03'), null, between());
		expect(none.summary.find((row) => row.table === 'gstr4_4a')).toMatchObject({ records: 0, taxable: 0 });
		expect(drafts.find.mock.calls.map((c) => c[2])).toEqual(['2026-06', '2026-09', '2026-12', '2027-03']);
		expect(entries.postedBetween).toHaveBeenCalledWith('2026-04-01', '2027-03-31');
		expect(selfInvoices.issuedForGstin).toHaveBeenCalledWith('reg_c', '2026-04-01', '2027-03-31');
		expect(work.summary.length).toBeGreaterThan(0);
		expect([work.setOff, work.inward6a, work.isdShares]).toEqual([null, null, null]);
	});
});

describe('GSTR-6 for an input service distributor', () => {
	const FILE = {
		gstin: ISD_GSTIN,
		fp: '112026',
		b2b: [
			{
				ctin: '27AAKFR1234M1Z2',
				inv: [
					{
						inum: 'S1',
						idt: '05-11-2026',
						itms: [{ itm_det: { txval: 1_000, iamt: 0, camt: 90, samt: 90 } }],
					},
				],
			},
		],
	};
	/** Kolkata sold ₹3,000 last year and Mumbai ₹1,000; a cancelled bill counts for nothing. */
	const LAST_YEAR = {
		[`${KOLKATA.gstin}|2025-04-01`]: [
			{ status: 'issued', taxableINR: 3_000 },
			{ status: 'cancelled', taxableINR: 9_000 },
		],
		[`${MUMBAI.gstin}|2025-04-01`]: [{ status: 'issued', taxableINR: 1_000 }],
	};

	it('needs a GSTR-6A file, given now or kept from the last prepare, that reads and is this GSTIN’s month', async () => {
		const { service } = build();
		const refused = (write: GstReturnPrepare, code: string) =>
			expect(service.work(ISD, write, null, between())).rejects.toMatchObject(refusal(code));
		await refused(prepare('GSTR-6', '2026-11'), 'gstr6a_needed');
		await refused(
			prepare('GSTR-6', '2026-11', { inward6a: { gstin: 'bad', fp: '112026' } }),
			'gstr6a_file_unreadable',
		);
		const bill = { inum: 'S1', idt: '05-11-2026', itms: [{ itm_det: { txval: 1_000, camt: 'ninety' } }] };
		await expect(
			service.work(
				ISD,
				prepare('GSTR-6', '2026-11', { inward6a: { ...FILE, b2b: [{ ctin: KOLKATA.gstin, inv: [bill] }] } }),
				null,
				between(),
			),
		).rejects.toMatchObject({
			response: {
				issues: [{ code: 'gst_paper_amount_unreadable', params: { number: 'S1', supplier: KOLKATA.gstin } }],
			},
		});
		await refused(
			prepare('GSTR-6', '2026-11', { inward6a: { ...FILE, gstin: KOLKATA.gstin } }),
			'gstr6a_other_gstin',
		);
		await refused(prepare('GSTR-6', '2026-10', { inward6a: FILE }), 'gstr6a_other_month');
		// Rule 39's last year needs the GST year (RS-YEARS).
		const noYear = build({ law: [...GST_LAW.entries] });
		await expect(
			noYear.service.work(ISD, prepare('GSTR-6', '2026-11', { inward6a: FILE }), null, between()),
		).rejects.toMatchObject(refusal('gst_year_not_in_rules'));
	});

	it('shares the credit among the other regular and casual GSTINs by last year’s turnover', async () => {
		const { service, invoices } = build({ invoices: LAST_YEAR });
		const existing = draft('reg_isd', 'GSTR-6', '2026-11', { inward6a: FILE });
		const work = await service.work(ISD, prepare('GSTR-6', '2026-11'), existing, between());
		// Only last year was read: everyone had turnover.
		expect(invoices.listForGstin.mock.calls).toEqual([
			[KOLKATA.gstin, '2025-04-01', '2026-03-31'],
			[MUMBAI.gstin, '2025-04-01', '2026-03-31'],
		]);
		expect(work.isdShares?.map((s) => [s.registrationId, s.ratioPercent, s.credit])).toEqual([
			['reg_kol', 75, { igst: 0, cgst: 6_750, sgst: 6_750 }],
			// Outside the ISD's State: CGST and SGST reach it as IGST.
			['reg_mum', 25, { igst: 4_500, cgst: 0, sgst: 0 }],
		]);
		expect(work.inward6a).toEqual(FILE);
		expect(work.inward6a).not.toBe(FILE);
		expect(work.setOff).toBeNull();
		// Prepared again, each recipient keeps the ISD invoice number it was given.
		const numbers = (one: typeof work) =>
			one.isdShares?.map((share) => [share.registrationId, share.invoiceNumber]);
		const given = (work.isdShares ?? []).map((share) => ({
			...share,
			invoiceNumber: `KEPT/${share.registrationId}`,
		}));
		const again = await service.work(
			ISD,
			prepare('GSTR-6', '2026-11'),
			draft('reg_isd', 'GSTR-6', '2026-11', { inward6a: FILE, isdShares: given }),
			between(),
		);
		expect(numbers(again)).toEqual([
			['reg_kol', 'KEPT/reg_kol'],
			['reg_mum', 'KEPT/reg_mum'],
		]);
	});

	it('asks for 6A’s invoices to be booked to the ISD as expense bills, with the same tax (brief 25 EB2)', async () => {
		const run = async (expenseBills: unknown[]) => {
			const { service } = build({ invoices: LAST_YEAR, expenseBills });
			const existing = draft('reg_isd', 'GSTR-6', '2026-11', { inward6a: FILE });
			return (await service.work(ISD, prepare('GSTR-6', '2026-11'), existing, between())).problems;
		};
		const problem = (name: string) => [{ table: 'isd', problem: name, document: '27AAKFR1234M1Z2 S1' }];
		expect(await run([BOOKED_S1])).toEqual([]);
		// Not booked, booked elsewhere, or booked without the supplier's GSTIN: not in the books.
		expect(await run([])).toEqual(problem('isd_bill_not_in_books'));
		expect(await run([{ ...BOOKED_S1, locationId: 'loc_kol' }])).toEqual(problem('isd_bill_not_in_books'));
		expect(await run([{ ...BOOKED_S1, supplierGstin: null }])).toEqual(problem('isd_bill_not_in_books'));
		// Booked with ₹10 less CGST: the tax differs.
		expect(await run([{ ...BOOKED_S1, cgstINR: 80 }])).toEqual(problem('isd_bill_tax_differs'));
	});

	it('shares by the last quarter’s turnover when a recipient sold nothing last year', async () => {
		const { service, invoices } = build({
			invoices: {
				[`${KOLKATA.gstin}|2025-04-01`]: [{ status: 'issued', taxableINR: 3_000 }],
				[`${KOLKATA.gstin}|2026-07-01`]: [{ status: 'issued', taxableINR: 1_000 }],
				[`${MUMBAI.gstin}|2026-07-01`]: [{ status: 'issued', taxableINR: 1_000 }],
			},
		});
		const work = await service.work(ISD, prepare('GSTR-6', '2026-11', { inward6a: FILE }), null, between());
		expect(invoices.listForGstin.mock.calls.slice(2)).toEqual([
			[KOLKATA.gstin, '2026-07-01', '2026-09-30'],
			[MUMBAI.gstin, '2026-07-01', '2026-09-30'],
		]);
		expect(work.isdShares?.map((s) => s.ratioPercent)).toEqual([50, 50]);
	});
});
