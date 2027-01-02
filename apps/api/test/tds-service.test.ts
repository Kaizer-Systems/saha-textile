import { Reflector } from '@nestjs/core';
import type { TdsDeduction } from '@saha-textile/contracts';
import {
	LAW_YEARS_V2,
	TDS_CHALLAN_LINES,
	TDS_DUE_DATES,
	TDS_DUE_DATES_V2,
	TDS_DUE_RULE_SET,
	TDS_SECTIONS_V3,
	TDS_SECTIONS_V5,
	entriesOn,
} from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { TdsController } from '../src/ledger/tds.controller';
import { TdsService, quarterBounds, quoteWithoutTurnover } from '../src/ledger/tds.service';
import { dayChecks, dayRefusal } from './day-checks';

/**
 * TDS on payments to suppliers (brief 26 B2, B3): the sections in force from the TDS rule set, whether a payment
 * crosses a limit counting the year's and month's paid vouchers, the deduction kept with its payment and dropped when
 * it is reversed, TDS payable by month and section, a challan paid from the bank, and a quarter's deductions.
 */

const code = (error: unknown) => {
	const { response } = error as { response?: { message?: string; issues?: { code: string }[] } };
	return response?.issues?.[0]?.code ?? response?.message;
};
const owner = { userId: 'adm_owner', permissions: ['accounts.index', 'accounts.edit'] } as never;

const entry = (
	key: string,
	name: string,
	sectionCode: string,
	ratePercent: number,
	limitINR: number | null,
	limitPer: string | null,
	over: Record<string, unknown> = {},
) => ({
	key,
	name,
	code: sectionCode,
	ratePercent,
	limitINR,
	limitPer,
	from: '2025-04-01',
	to: null,
	source: 'Income-tax Act',
	kinds: null,
	...over,
});
/** Rent and professional fees; a contractor's two limits are one choice; partners only for a firm; one ended. */
const ENTRIES = [
	entry('rent_building', 'Rent of land or a building', '194-I', 10, 50_000, 'month'),
	entry('professional_fees', 'Fees for professional services', '194J', 10, 50_000, 'year'),
	entry('contractor_payment', 'Contractor, individual or HUF', '194C', 1, 30_000, 'payment'),
	entry('contractor_year', 'Contractor, individual or HUF', '194C', 1, 100_000, 'year'),
	entry('partner_payments', 'Payments to partners', '194T', 10, 20_000, 'year', { kinds: ['partnership'] }),
	entry('old_rent', 'Rent under the old Act', '194-I', 10, 240_000, 'year', { to: '2026-03-31' }),
	// MC-01: a proprietor under the limit deducts rent under 194-IB, paid by PAN on Form 26QC with no TAN.
	entry('rent_by_individual', 'Rent paid by an individual', '194-IB', 2, 50_000, 'month', {
		tds: { form: '26QC', tanNeeded: false, deductAt: 'year_or_tenancy_end' },
	}),
];
/** The section salary TDS goes under, by the Act in force for the month, as RS-TDS ships it. */
const SALARY = TDS_SECTIONS_V3.entries.filter((e) => e.tds?.effect === 'salary');
/** 206AA: 20% from a payee with no PAN, RS-TDS's higher-rate entry. */
const NO_PAN = entry('no_pan_rate', 'No PAN', '206AA', 20, null, null, { tds: { effect: 'higher_rate' } });
const SUPPLIERS: Record<string, unknown> = {
	sup_landlord: { id: 'sup_landlord', legalName: 'Sen Properties', pan: 'ABCPS1234K', gstin: null },
	sup_ca: { id: 'sup_ca', legalName: 'Ghosh & Co', pan: '', gstin: '19AAAFG1234A1Z5' },
	sup_painter: { id: 'sup_painter', legalName: 'Raju Painter', pan: '', gstin: null },
	sup_austin: { id: 'sup_austin', legalName: 'Austin Design', pan: '', gstin: null, abroad: { countryCode: 'US' } },
};
const voucher = (date: string, amountINR: number, tdsINR: number, status = 'paid', bill = '') => ({
	date,
	amountINR,
	tdsINR,
	status,
	against: { kind: bill ? 'expenseBill' : 'selfInvoice', id: bill || 'si_1', number: 'SI/1', detail: '' },
});
/** The landlord: paid in June and on 5 November this year, one cancelled, one last year, one after the day asked. */
const LANDLORD_VOUCHERS = [
	voucher('2026-06-10', 40_000, 4_000),
	voucher('2026-11-05', 27_000, 3_000),
	voucher('2026-11-06', 9_000, 1_000, 'cancelled'),
	voucher('2026-03-31', 99_000, 0),
	voucher('2026-11-30', 50_000, 0),
];
const deduction = (id: string, date: string, over: Partial<TdsDeduction> = {}): TdsDeduction => ({
	id,
	date,
	supplierId: 'sup_landlord',
	partyName: 'Sen Properties',
	partyPan: 'ABCPS1234K',
	key: 'rent_building',
	code: '194-I',
	name: 'Rent of land or a building',
	baseINR: 20_000,
	ratePercent: 10,
	amountINR: 2_000,
	noPan: false,
	source: { type: 'supplierPayment', id: 'pay_1', number: 'PE/26-27/000001' },
	challanId: null,
	reversed: false,
	createdAt: `${date}T06:00:00.000Z`,
	createdBy: 'adm_owner',
	...over,
});

function build(
	options: {
		found?: TdsDeduction | null;
		locations?: unknown[];
		runs?: unknown[];
		profile?: unknown;
		deductions?: TdsDeduction[];
		dueRules?: unknown[];
		/** MC-01: the duty the deductor test gives each section (every one owed unless given). */
		duty?: Record<string, { liable: boolean; basis: string }>;
		/** RS-TDS's other entries (the 206AA no-PAN rate) and RS-LIMITS. */
		higher?: unknown[];
		limits?: unknown[];
		/** Each supplier record's payment vouchers, and the records under the payee's PAN. */
		paid?: Record<string, unknown[]>;
		samePan?: string[];
		/** What set-offs paid of their bills, and the undos. */
		setOffs?: unknown[] | null;
	} = {},
) {
	const inserted: unknown[] = [];
	const store = {
		insertDeduction: vi.fn(async (_d: TdsDeduction, _context?: unknown) => undefined),
		deductions: vi.fn(
			async (_from: string, _to: string) =>
				options.deductions ?? [
					deduction('tds_1', '2026-11-05'),
					deduction('tds_2', '2026-11-12', { reversed: true }),
					deduction('tds_3', '2026-10-20', { code: '194J', amountINR: 5_000 }),
				],
		),
		forSource: vi.fn(async () => (options.found === undefined ? null : options.found)),
		markReversed: vi.fn(async () => undefined),
		insertChallan: vi.fn(async (challan: unknown) => {
			inserted.push(challan);
		}),
		/** The month and section as the transaction reads it: what is kept, and the challan it just wrote. */
		claimMonth: vi.fn(
			async (month: string, code: string): Promise<{ deductions: unknown[]; challans: unknown[] }> => {
				const here = (row: unknown) => (row as { code: string }).code === code;
				return {
					deductions: (await store.deductions(`${month}-01`, `${month}-31`)).filter(
						(d) => here(d) && (d as { date: string }).date.startsWith(month),
					),
					challans: [...(await store.challans()), ...inserted].filter(
						(c) => here(c) && (c as { month: string }).month === month,
					),
				};
			},
		),
		tieChallan: vi.fn(async (_ids: readonly string[], _challanId: string, _context?: unknown) => undefined),
		challans: vi.fn(async () => [
			{
				id: 'tdc_j',
				month: '2026-10',
				code: '194J',
				cin: '0510308-07112026-00042',
				paidOn: '2026-11-07',
				amountINR: 5_000,
			},
		]),
		// Revision 10, H7: TDS customers deducted from us.
		receivables: vi.fn(async () => ['receivable']),
		receivable: vi.fn(async (id: string) => (id === 'gone' ? null : { id, date: '2026-11-12', in26asOn: null })),
		markIn26as: vi.fn(async (id: string, in26as: boolean) => ({ id, in26as })),
	};
	// The TDS sections (RS-TDS) with each one's duty as K's deductor test gives it, the no-PAN rate (206AA), the limits
	// (RS-LIMITS), and the due-date rules as shipped (RS-TDS-DUE), or none installed.
	const higher = options.higher ?? [NO_PAN];
	const templates = {
		ruleSetEntries: vi.fn(async (code: string, _day?: string) =>
			code === TDS_DUE_RULE_SET
				? (options.dueRules ?? TDS_DUE_DATES.entries)
				: code === 'RS-LIMITS'
					? (options.limits ?? [])
					: code === 'RS-YEARS'
						? LAW_YEARS_V2.entries
						: [...ENTRIES, ...higher, ...SALARY],
		),
		tdsSectionsOn: vi.fn(async (day: string) =>
			entriesOn(ENTRIES as never, 'proprietorship', day).map((e) => ({
				entry: e,
				duty: options.duty?.[e.key] ?? { liable: true, basis: 'always' },
				ref: null,
			})),
		),
		kind: async () => 'proprietorship',
	};
	const ledger = {
		chart: async () => ({
			groups: [
				{ id: 'g_bank', parentId: null, systemKey: 'bank_accounts' },
				{ id: 'g_cash', parentId: null, systemKey: 'cash_in_hand' },
			],
			ledgers: [
				{ id: 'led_hdfc', groupId: 'g_bank', active: true },
				{ id: 'led_cash', groupId: 'g_cash', active: true },
			],
		}),
		post: vi.fn(async (_request: unknown, _context: unknown, _by: string | null) => ({ id: 'jv_challan' })),
		ensureRoleLedger: vi.fn(async (role: string) => `led_role_${role}`),
	};
	const log = { append: vi.fn(async (..._args: unknown[]) => undefined) };
	const service = new TdsService(
		store as never,
		{
			findById: async (id: string) => SUPPLIERS[id] ?? null,
			findByPan: async (pan: string) => (options.samePan ?? []).map((id) => ({ id, pan })),
		} as never,
		{
			forSupplier: async (id: string) => options.paid?.[id] ?? (id === 'sup_landlord' ? LANDLORD_VOUCHERS : []),
		} as never,
		templates as never,
		ledger as never,
		{ withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' }) } as never,
		{
			list: async () =>
				options.locations ?? [
					{ id: 'loc_bar', active: true, warehouse: true, shipsOnline: true, createdAt: '2026-01-01' },
				],
		} as never,
		log as never,
		{ list: async () => options.runs ?? [] } as never,
		{
			getProfile: async () =>
				options.profile === undefined ? { pan: 'DBYPS6736R', tan: 'CALK12345E' } : options.profile,
		} as never,
		null,
		{ get: async () => ({ taxableINR: 28_000, totalINR: 33_040 }) as never },
		null,
		// Null: a set-up of the tests with no business accounts to read.
		options.setOffs === null ? undefined : { setOffsOf: async () => (options.setOffs ?? []) as never },
		dayChecks(),
	);
	return { service, store, templates, ledger, log };
}

describe('the TDS sections of a day (B2)', () => {
	it('offers the sections in force for the business, two limits of one section as one choice', async () => {
		const { service, templates } = build();
		const choices = await service.choices('2026-11-20');
		expect(templates.tdsSectionsOn).toHaveBeenCalledWith('2026-11-20');
		expect(choices.map((c) => [c.key, c.code, c.limits.map((l) => l.per)])).toEqual([
			['rent_building', '194-I', ['month']],
			['professional_fees', '194J', ['year']],
			['contractor_payment', '194C', ['payment', 'year']],
			['rent_by_individual', '194-IB', ['month']],
		]);
	});
});

describe('the sections a customer deducted under (H7, 2 Jan 2027)', () => {
	it('are the rule set’s own on the day the money came, under the number of that day', async () => {
		const { service, templates } = build();
		templates.ruleSetEntries.mockResolvedValue(TDS_SECTIONS_V5.entries as never);
		const on = async (day: string) => (await service.sectionsFromUs(day)).map(({ code, key }) => [code, key]);
		const before = await on('2026-03-31');
		expect(templates.ruleSetEntries).toHaveBeenCalledWith('RS-TDS');
		expect([before[0], before.at(-1)]).toEqual([
			['194Q', 'purchase_of_goods'],
			['194-O', 'ecommerce_operator_sales'],
		]);
		expect(await on('2026-04-01')).toEqual(before.map(([, key]) => ['393', key]));
	});
});

describe('what a payee was paid this year (audit A-69)', () => {
	/** Bills of ₹28,000 plus ₹5,040 GST, one paid each month from June. */
	const paid = (months: readonly string[], tdsINR = 0) =>
		months.map((month) => voucher(`2026-${month}-10`, 33_040 - tdsINR, tdsINR, 'paid', 'eb_1'));
	const ask = (options: Parameters<typeof build>[0]) =>
		build({ deductions: [], ...options }).service.quote({
			key: 'contractor_payment',
			baseINR: 28_000,
			supplierId: 'sup_landlord',
			day: '2026-11-20',
		});

	it('counts bills before GST, on every supplier record under one PAN, and says what earlier payments carried no TDS', async () => {
		// Three bills are ₹84,000 before GST (₹99,120 with it): the fourth crosses ₹1,00,000, not the third.
		const two = await ask({ paid: { sup_landlord: paid(['06', '07']) } });
		expect([two.applies, two.paidThisYearINR, two.earlierUntaxed]).toEqual([false, 56_000, undefined]);
		const crossing = {
			applies: true,
			crossed: 'year',
			paidThisYearINR: 84_000,
			taxedINR: 28_000,
			amountINR: 280,
			earlierUntaxed: { amountINR: 84_000, wholeINR: 112_000, wholeTdsINR: 1_120 },
		};
		expect(await ask({ paid: { sup_landlord: paid(['06', '07', '08']) } })).toMatchObject(crossing);
		// The same payee under two records: the limit is the person's.
		const split = { sup_landlord: paid(['06']), sup_twin: paid(['07', '08']) };
		expect((await ask({ paid: split })).applies).toBe(false);
		expect(await ask({ paid: split, samePan: ['sup_landlord', 'sup_twin'] })).toMatchObject(crossing);
	});

	it('counts what a set-off paid of their bills on its own day, while it stands', async () => {
		const setOff = (id: string, on: string, over: Record<string, unknown> = {}) => ({
			id,
			kind: 'setOff',
			setOff: { on, bills: [{ kind: 'expenseBill', id: 'eb_1', amountINR: 33_040 }] },
			...over,
		});
		const undone = { id: 'led_back', kind: 'reversal', reversalOf: 'led_undone' };
		const quote = await ask({
			paid: { sup_landlord: paid(['06']) },
			setOffs: [
				setOff('led_1', '2026-11-02'),
				// Last income-tax year, after the payment's day, or undone since: none counts.
				setOff('led_2', '2026-03-30'),
				setOff('led_3', '2026-11-21'),
				setOff('led_undone', '2026-11-03'),
				undone,
				// Recorded before a set-off settled bills: it says nothing of what it paid.
				{ id: 'led_old', kind: 'setOff' },
			],
		});
		expect([quote.paidThisYearINR, quote.paidThisMonthINR]).toEqual([56_000, 28_000]);
		const without = await ask({ paid: { sup_landlord: paid(['06']) }, setOffs: null });
		expect([without.paidThisYearINR, without.paidThisMonthINR]).toEqual([28_000, 0]);
	});

	it('leaves out what already carried TDS under the section, and what a reversed deduction no longer covers', async () => {
		const section = { key: 'contractor_payment', code: '194C', name: 'Contractor, individual or HUF' };
		const taxed = (over: Partial<TdsDeduction>) => deduction('tds_9', '2026-08-10', { ...section, ...over });
		const months = { sup_landlord: paid(['06', '07', '08']) };
		const untaxed = async (deductions: TdsDeduction[]) =>
			(await ask({ paid: months, deductions })).earlierUntaxed?.amountINR;
		expect(await untaxed([taxed({ baseINR: 28_000 })])).toBe(56_000);
		// Caught up on the whole year: nothing is left to say.
		expect(await untaxed([taxed({ baseINR: 84_000 })])).toBeUndefined();
		expect(await untaxed([taxed({ baseINR: 28_000, reversed: true })])).toBe(84_000);
		expect(await untaxed([taxed({ baseINR: 28_000, code: '194J', name: 'Fees' })])).toBe(84_000);
	});
});

describe('whether a payment takes TDS (B2)', () => {
	it('says what TDS was worked on already with a paper’s payments that stand, never with another paper’s', async () => {
		const paidOn = (id: string, bill: string, tdsINR: number, status = 'paid') => ({
			...voucher('2026-11-05', 20_000, tdsINR, status, bill),
			id,
		});
		const { service, store } = build({
			paid: {
				sup_landlord: [
					paidOn('pv_1', 'eb_1', 800),
					paidOn('pv_2', 'eb_1', 0),
					paidOn('pv_3', 'eb_1', 800, 'cancelled'),
					paidOn('pv_4', 'eb_2', 800),
				],
			},
			deductions: [],
		});
		store.forSource.mockImplementation((async (_type: string, id: string) =>
			deduction(`tds_${id}`, '2026-11-05', { baseINR: id === 'pv_1' ? 40_000 : 9_000 })) as never);
		const ask = { key: 'professional_fees', baseINR: 60_000, supplierId: 'sup_landlord', day: '2026-11-28' };
		expect((await service.quote({ ...ask, paperId: 'eb_1' })).workedOnPaperINR).toBe(40_000);
		expect(await service.quote(ask)).not.toHaveProperty('workedOnPaperINR');
		expect(await service.quote({ ...ask, paperId: 'eb_3' })).not.toHaveProperty('workedOnPaperINR');
	});

	it('shares a set-off’s TDS over the bills it settled, beside a bill’s own payments, and drops an undone one’s', async () => {
		// Each bill here is ₹33,040 for ₹28,000 before GST.
		const settled = (documentId: string, tdsINR: number, bills: [string, number][]) => ({
			id: `row_${documentId}`,
			kind: 'setOff',
			documentId,
			setOff: {
				on: '2026-11-02',
				tdsINR,
				bills: bills.map(([id, amountINR]) => ({ kind: 'expenseBill', id, amountINR })),
			},
		});
		const { service, store } = build({
			paid: { sup_landlord: [{ ...voucher('2026-11-01', 5_000, 100, 'paid', 'eb_1'), id: 'pv_1' }] },
			setOffs: [
				settled('so_1', 700, [
					['eb_1', 16_520],
					['eb_2', 24_780],
				]),
				settled('so_undone', 560, [['eb_1', 33_040]]),
				{ id: 'row_back', kind: 'reversal', reversalOf: 'row_so_undone' },
				// With no TDS, or with one no longer on record: nothing was worked on.
				settled('so_plain', 0, [['eb_3', 33_040]]),
				settled('so_lost', 560, [['eb_3', 33_040]]),
			],
			deductions: [],
		});
		store.forSource.mockImplementation((async (type: string, id: string) =>
			id === 'so_lost'
				? null
				: deduction(`tds_${id}`, '2026-11-02', {
						baseINR: type === 'businessSetOff' ? 35_000 : 5_000,
					})) as never);
		// 35,000 over 14,000 and 21,000 before GST; eb_1 had 5,000 more on its own payment.
		expect([...(await service.workedOn('sup_landlord'))]).toEqual([
			['eb_1', 19_000],
			['eb_2', 21_000],
		]);
		// With no business accounts to read, the payments alone count.
		const alone = build({ setOffs: null, deductions: [] }).service;
		expect([...(await alone.workedOn('sup_other'))]).toEqual([]);
	});

	it('counts this year’s and this month’s paid vouchers, TDS included, and crosses the month’s limit', async () => {
		const quote = await build().service.quote({
			key: 'rent_building',
			baseINR: 25_000,
			supplierId: 'sup_landlord',
			day: '2026-11-20',
		});
		// This year: June ₹44,000 and November ₹30,000; this month ₹30,000, so ₹55,000 with this payment passes ₹50,000.
		expect(quote).toEqual({
			applies: true,
			crossed: 'month',
			ratePercent: 10,
			taxedINR: 25_000,
			amountINR: 2_500,
			noPan: false,
			paidThisYearINR: 74_000,
			paidThisMonthINR: 30_000,
			tanMissing: false,
			// Every class deducts rent here: required, with no turnover test to name.
			duty: { required: true, basis: 'always', financialYear: null, turnover: null, limits: [] },
		});
	});

	it('says a proprietor under last year’s limits need not deduct, names the year, turnover and limits, and still lets them (MC-01)', async () => {
		const under = { liable: false, basis: 'turnover_not_above' };
		const tested = {
			tds: {
				test: {
					test: 'prev_year_turnover_above',
					limits: ['tds_deductor_turnover_business', 'tds_deductor_turnover_profession'],
				},
			},
		};
		const limits = [
			{ ...entry('tds_deductor_turnover_business', 'Business', 'business', 0, 10_000_000, 'year'), ...tested },
			{
				...entry('tds_deductor_turnover_profession', 'Profession', 'profession', 0, 5_000_000, 'year'),
				...tested,
			},
			entry('tax_audit_turnover', 'Tax audit', '', 0, 10_000_000, 'year'),
		];
		const profile = {
			pan: 'DBYPS6736R',
			tan: null,
			financialYearStartMonth: 4,
			yearTurnovers: [{ financialYear: '2025-26', businessINR: 6_420_000, professionINR: 0 }],
		};
		// The rent entry carries the proprietor's turnover test (K's RS-TDS v2 shape).
		ENTRIES.push({ ...entry('rent_tested', 'Rent, tested', '194-I', 10, 50_000, 'month'), ...tested } as never);
		try {
			const { service } = build({ duty: { rent_tested: under }, limits, profile });
			const query = { key: 'rent_tested', baseINR: 60_000, supplierId: 'sup_landlord', day: '2026-11-20' };
			const quote = await service.quote(query);
			expect(quote.duty).toEqual({
				required: false,
				basis: 'turnover_not_above',
				financialYear: '2025-26',
				turnover: { businessINR: 6_420_000, professionINR: 0 },
				limits: [
					{ code: 'business', limitINR: 10_000_000 },
					{ code: 'profession', limitINR: 5_000_000 },
				],
			});
			expect([quote.applies, quote.amountINR]).toEqual([true, 6_000]);
			// Someone who pays without seeing the books is told why and for which year, never the turnover.
			expect(quoteWithoutTurnover(quote)).toEqual({
				...quote,
				duty: {
					required: false,
					basis: 'turnover_not_above',
					financialYear: '2025-26',
					turnover: null,
					limits: [],
				},
			});
			// Deducting by choice is still allowed.
			expect(
				(await service.prepare({ key: 'rent_tested', baseINR: 60_000 }, 'sup_landlord', '2026-11-20'))
					.amountINR,
			).toBe(6_000);
			// The year not confirmed: no turnover to name. Settings › Company never saved: the year is named all the same.
			const noYear = build({ duty: { rent_tested: under }, limits, profile: { ...profile, yearTurnovers: [] } });
			expect((await noYear.service.quote(query)).duty?.turnover).toBeNull();
			const noProfile = build({ duty: { rent_tested: under }, limits, profile: null });
			expect((await noProfile.service.quote(query)).duty).toMatchObject({
				financialYear: '2025-26',
				turnover: null,
			});
		} finally {
			ENTRIES.pop();
		}
	});

	it('deducts 194-IB once: nothing before the year’s last month, then the year’s rent, never more than that payment (MC-01)', async () => {
		const query = { key: 'rent_by_individual', baseINR: 60_000, supplierId: 'sup_landlord', day: '2026-11-20' };
		const { service } = build({ profile: null });
		const november = await service.quote(query);
		expect([november.applies, november.deferred, november.amountINR, november.tanMissing]).toEqual([
			false,
			true,
			0,
			false,
		]);
		await expect(
			service.prepare({ key: 'rent_by_individual', baseINR: 60_000 }, 'sup_landlord', '2026-11-20'),
		).rejects.toMatchObject({
			response: { message: 'tds_deducted_at_year_end' },
		});
		// The tenancy ends in November: this payment carries the year's 2%: ₹1,34,000 → ₹2,680.
		const ends = await service.quote({ ...query, tenancyEnds: true });
		expect([ends.applies, ends.taxedINR, ends.amountINR]).toEqual([true, 134_000, 2_680]);
		// March, the income-tax year's last month: the year's rent (₹1,24,000 paid since April and ₹51,000 now) at 2%.
		const march = await build().service.work(
			{ key: 'rent_by_individual', baseINR: 51_000 },
			'sup_landlord',
			'2027-03-20',
		);
		expect([march.quote.crossed, march.quote.taxedINR, march.amountINR]).toEqual(['month', 175_000, 3_500]);
	});

	it('says when the company has no TAN yet, and still quotes the TDS (V-06, rule 114A)', async () => {
		const query = { key: 'rent_building', baseINR: 25_000, supplierId: 'sup_landlord', day: '2026-11-20' };
		for (const profile of [null, { pan: 'DBYPS6736R', tan: null }]) {
			const quote = await build({ profile }).service.quote(query);
			expect([quote.applies, quote.amountINR, quote.tanMissing]).toEqual([true, 2_500, true]);
		}
	});

	it('never says a TAN is missing for a section paid by PAN (194-IB, 194M, 194-IA: V-06 with MC-01)', async () => {
		const query = { key: 'rent_by_individual', baseINR: 60_000, supplierId: 'sup_landlord', day: '2026-11-20' };
		expect((await build({ profile: null }).service.quote(query)).tanMissing).toBe(false);
	});

	it('guesses no rate for a payee with no PAN while no 206AA rule is installed (owner lock)', async () => {
		const query = { key: 'professional_fees', baseINR: 60_000 };
		await expect(build({ higher: [] }).service.work(query, 'sup_painter', '2026-11-20')).rejects.toMatchObject({
			response: { message: 'tds_no_pan_rate_not_installed' },
		});
		// A payee with a PAN needs none.
		expect((await build({ higher: [] }).service.work(query, 'sup_landlord', '2026-11-20')).quote.ratePercent).toBe(
			10,
		);
	});

	it('reads the PAN inside a GSTIN, and takes 20% from a payee with no PAN at all', async () => {
		const { service } = build();
		const ca = await service.work({ key: 'professional_fees', baseINR: 60_000 }, 'sup_ca', '2026-11-20');
		expect([ca.partyPan, ca.quote.ratePercent, ca.amountINR]).toEqual(['AAAFG1234A', 10, 6_000]);
		expect(ca.paid).toEqual({ year: 0, month: 0, taxed: 0 });
		const painter = await service.work({ key: 'contractor_payment', baseINR: 40_000 }, 'sup_painter', '2026-11-20');
		expect([painter.partyPan, painter.quote.noPan, painter.quote.ratePercent, painter.amountINR]).toEqual([
			'',
			true,
			20,
			8_000,
		]);
		expect(painter.partyName).toBe('Raju Painter');
	});

	it('refuses a section not in force and a supplier it doesn’t know', async () => {
		const { service } = build();
		const refused = (key: string, supplierId: string) =>
			service.work({ key, baseINR: 1_000 }, supplierId, '2026-11-20').catch((e: unknown) => code(e));
		expect(await refused('old_rent', 'sup_landlord')).toBe('tds_section_unknown');
		expect(await refused('partner_payments', 'sup_landlord')).toBe('tds_section_unknown');
		expect(await refused('rent_building', 'sup_gone')).toBe('tds_supplier_unknown');
		// The sections are for payees in India: a supplier abroad is under none of them, in whatever currency it bills.
		expect(await refused('rent_building', 'sup_austin')).toBe('tds_supplier_abroad');
	});
});

describe('a payment’s deduction kept and dropped (B2)', () => {
	it('works the TDS out before the payment and keeps it in the payment’s own transaction', async () => {
		const { service, store } = build();
		const prepared = await service.prepare({ key: 'rent_building', baseINR: 25_000 }, 'sup_landlord', '2026-11-20');
		expect(prepared.amountINR).toBe(2_500);
		const source = { type: 'supplierPayment' as const, id: 'pay_9', number: 'PE/26-27/000009' };
		const kept = await prepared.keep(source, 'adm_owner', { session: 'tx' } as never);
		expect(kept).toMatchObject({
			date: '2026-11-20',
			supplierId: 'sup_landlord',
			partyName: 'Sen Properties',
			partyPan: 'ABCPS1234K',
			key: 'rent_building',
			code: '194-I',
			name: 'Rent of land or a building',
			baseINR: 25_000,
			ratePercent: 10,
			amountINR: 2_500,
			noPan: false,
			source,
			challanId: null,
			reversed: false,
			createdBy: 'adm_owner',
		});
		expect(kept.id).toMatch(/^tds_[0-9a-f-]{36}$/);
		expect(store.insertDeduction).toHaveBeenCalledWith(kept, { session: 'tx' });
	});

	it('keeps what the rate was applied to when it is not the payment: the rent of a year deducted once', async () => {
		const { service } = build();
		const kept = async (baseINR: number, key: string, day: string) =>
			(await service.prepare({ key, baseINR }, 'sup_landlord', day)).keep(
				{ type: 'supplierPayment', id: 'pay_y', number: 'PE/26-27/000010' },
				null,
				{ session: 'tx' } as never,
			);
		expect(await kept(51_000, 'rent_by_individual', '2027-03-20')).toMatchObject({
			baseINR: 51_000,
			taxedINR: 175_000,
			amountINR: 3_500,
		});
		expect(await kept(25_000, 'rent_building', '2026-11-20')).not.toHaveProperty('taxedINR');
	});

	it('refuses TDS on a payment under the limits, at preparing or keeping', async () => {
		const { service, store } = build();
		const small = { key: 'professional_fees', baseINR: 10_000 };
		expect(await service.prepare(small, 'sup_ca', '2026-11-20').catch((e: unknown) => code(e))).toBe(
			'tds_under_limit',
		);
		const worked = await service.work(small, 'sup_ca', '2026-11-20');
		const kept = await service
			.keep(worked, '2026-11-20', { type: 'supplierPayment', id: 'pay_1', number: 'x' }, null, {} as never)
			.catch((e: unknown) => code(e));
		expect(kept).toBe('tds_under_limit');
		expect(store.insertDeduction).not.toHaveBeenCalled();
	});

	it('drops the deduction of a payment reversed, once, and does nothing for a payment that had none', async () => {
		// When, by whom and why goes with it: a quarter already filed lists it for the correction.
		const undone = { at: '2026-12-01T06:00:00.000Z', by: 'adm_owner', reason: 'Paid twice' };
		const reverse = async (found: TdsDeduction | null) => {
			const built = build({ found });
			await built.service.reverse('supplierPayment', 'pay_1', undone, { session: 'tx' } as never);
			return built.store;
		};
		const live = await reverse(deduction('tds_1', '2026-11-05'));
		expect(live.forSource).toHaveBeenCalledWith('supplierPayment', 'pay_1', { session: 'tx' });
		expect(live.markReversed).toHaveBeenCalledWith('tds_1', undone, { session: 'tx' });
		expect(
			(await reverse(deduction('tds_1', '2026-11-05', { reversed: true }))).markReversed,
		).not.toHaveBeenCalled();
		expect((await reverse(null)).markReversed).not.toHaveBeenCalled();
	});
});

describe('the TDS a year’s closing took from a firm’s partners (R2-14)', () => {
	const SECTION = { key: 'partner_payments', code: '194T', name: 'Payments to partners', ratePercent: 10 };
	const PARTNER = { id: 'prt_1', name: 'Rina Das', pan: 'ABCPA1111A', baseINR: 120_000, amountINR: 12_000 };
	const undone = { reason: 'Posted again', at: '2027-04-20T06:00:00.000Z', by: 'adm_owner' };
	const taken = (over: Record<string, unknown> = {}) => ({
		year: '2026-27',
		run: 2,
		day: '2027-03-31',
		section: SECTION,
		partners: [PARTNER],
		...over,
	});
	const kept = (id: string, over: Partial<TdsDeduction> = {}) =>
		deduction(id, '2027-03-31', {
			supplierId: 'prt_1',
			partyName: 'Rina Das',
			partyPan: 'ABCPA1111A',
			key: 'partner_payments',
			code: '194T',
			name: 'Payments to partners',
			baseINR: 120_000,
			ratePercent: 10,
			amountINR: 12_000,
			source: { type: 'partnerShare', id: '2026-27:1:prt_1', number: '2026-27' },
			...over,
		});
	const context = { session: 'tx' } as never;

	it('is kept as one deduction for each partner, dated the day the amounts were credited', async () => {
		const { service, store, templates } = build({ deductions: [] });
		const ref = {
			setCode: 'RS-TDS',
			version: 3,
			entry: 1,
			key: 'partner_payments',
			code: '194T',
			from: '2025-04-01',
		};
		templates.tdsSectionsOn.mockResolvedValue([
			{ entry: { ...SECTION, code: '393' }, duty: { liable: true, basis: 'always' }, ref: null },
			{ entry: SECTION, duty: { liable: true, basis: 'always' }, ref },
		] as never);
		await service.keepForPartners(taken(), undone, context);
		expect(store.deductions).toHaveBeenCalledWith('2027-03-31', '2027-03-31', context);
		expect(store.insertDeduction.mock.calls).toEqual([
			[
				{
					id: expect.stringMatching(/^tds_[0-9a-f-]{36}$/),
					date: '2027-03-31',
					supplierId: 'prt_1',
					partyName: 'Rina Das',
					partyPan: 'ABCPA1111A',
					...SECTION,
					baseINR: 120_000,
					amountINR: 12_000,
					noPan: false,
					source: { type: 'partnerShare', id: '2026-27:2:prt_1', number: '2026-27' },
					challanId: null,
					reversed: false,
					rule: ref,
					createdAt: undone.at,
					createdBy: 'adm_owner',
				},
				context,
			],
		]);
		expect(store.claimMonth).toHaveBeenCalledExactlyOnceWith('2027-03', '194T', context);
		expect(store.markReversed).not.toHaveBeenCalled();
	});

	it('is left as it stands, challan and all, when the year is posted again with the same figures', async () => {
		const { service, store } = build({
			deductions: [
				kept('tds_same', { challanId: 'tdc_1' }),
				// A supplier's of the same day, and one taken back before, are none of its business.
				deduction('tds_supplier', '2027-03-31'),
				kept('tds_gone', { amountINR: 9_000, reversed: true }),
			],
		});
		await service.keepForPartners(taken(), undone, context);
		expect(store.markReversed).not.toHaveBeenCalled();
		expect(store.insertDeduction).not.toHaveBeenCalled();
		expect(store.claimMonth).not.toHaveBeenCalled();
	});

	it('takes back what reads otherwise now, keeps the new one, and matches the month’s challans again', async () => {
		const { service, store } = build({
			deductions: [
				kept('tds_old', { amountINR: 9_000, baseINR: 90_000 }),
				kept('tds_left', { supplierId: 'prt_2' }),
			],
		});
		await service.keepForPartners(taken(), undone, context);
		expect(store.markReversed.mock.calls).toEqual([
			['tds_old', undone, context],
			['tds_left', undone, context],
		]);
		expect(store.insertDeduction.mock.calls.map(([d]) => [d.supplierId, d.amountINR, d.source.id])).toEqual([
			['prt_1', 12_000, '2026-27:2:prt_1'],
		]);
		// No entry to name: the deduction stands without one, and is listed as such.
		expect(store.insertDeduction.mock.calls[0]?.[0]).not.toHaveProperty('rule');
		expect(store.claimMonth).toHaveBeenCalledExactlyOnceWith('2027-03', '194T', context);
		// The profit kept in the business instead: nothing is taken from a partner any more.
		const none = build({ deductions: [kept('tds_old')] });
		await none.service.keepForPartners(taken({ section: null }), undone, context);
		expect(none.store.markReversed).toHaveBeenCalledExactlyOnceWith('tds_old', undone, context);
		expect(none.store.insertDeduction).not.toHaveBeenCalled();
	});

	it('is paid by its own challan, from the ledger the closing holds it on', async () => {
		const { service, ledger, store } = build({ deductions: [kept('tds_1')] });
		const challan = await service.challan(
			{
				month: '2027-03',
				code: '194T',
				amountINR: 12_000,
				paidOn: '2027-04-25',
				cin: '0510308-25042027-00007',
				paidFromLedgerId: 'led_hdfc',
			},
			owner,
			new Date('2027-04-25T06:00:00.000Z'),
		);
		expect(ledger.post.mock.calls[0]?.[0]).toMatchObject({
			lines: [
				{ ledger: { role: 'tds_payable_partners' }, debitPaise: 1_200_000, locationId: 'loc_bar' },
				{ ledger: { id: 'led_hdfc' }, creditPaise: 1_200_000, locationId: 'loc_bar' },
			],
		});
		expect(store.tieChallan).toHaveBeenCalledWith(['tds_1'], challan.id, { session: 'tx' });
	});
});

describe('the deduction a payment voucher prints (revision 6, C4)', () => {
	it('finds it under the voucher, or under the supplier payment of a purchase entry, and none without TDS', async () => {
		const found = deduction('tds_1', '2026-11-05');
		const { service, store } = build({ found });
		const voucher = (kind: string, tdsINR: number) =>
			({
				id: 'pv_1',
				tdsINR,
				supplierPaymentId: kind === 'purchaseEntry' ? 'pay_1' : null,
				against: { kind },
			}) as never;
		expect(await service.ofVoucher(voucher('expenseBill', 800))).toBe(found);
		expect(store.forSource).toHaveBeenLastCalledWith('expenseBillPayment', 'pv_1');
		await service.ofVoucher(voucher('selfInvoice', 800));
		expect(store.forSource).toHaveBeenLastCalledWith('selfInvoicePayment', 'pv_1');
		await service.ofVoucher(voucher('purchaseEntry', 800));
		expect(store.forSource).toHaveBeenLastCalledWith('supplierPayment', 'pay_1');
		expect(await service.ofVoucher(voucher('expenseBill', 0))).toBeNull();
		expect(store.forSource).toHaveBeenCalledTimes(3);
	});
});

describe('TDS payable and its challans (B3)', () => {
	it('lists each month and section with what was deducted, when it is due and the challans that paid it', async () => {
		const { service, store } = build();
		const rows = await service.payable();
		expect(store.deductions).toHaveBeenCalledWith('1900-01-01', '9999-12-31');
		expect(rows.map((r) => [r.month, r.code, r.deductedINR, r.dueOn, r.paidINR])).toEqual([
			['2026-11', '194-I', 2_000, '2026-12-07', 0],
			['2026-10', '194J', 5_000, '2026-11-07', 5_000],
		]);
	});

	it('reads each month’s due day from the TDS due-date rule in force for it, and says so when none are installed', async () => {
		const { service, templates } = build();
		await service.payable();
		// Every installed entry, read once; each month takes the entry in force for it (salary's section from RS-TDS).
		expect(templates.ruleSetEntries.mock.calls).toEqual([
			['RS-TDS'],
			['RS-TDS-CHALLANS'],
			['RS-TDS'],
			['RS-TDS-DUE'],
		]);
		expect(
			await build({ dueRules: [] })
				.service.payable()
				.catch((e: unknown) => code(e)),
		).toBe('tds_due_dates_not_installed');
	});

	it('gives property and rent paid by an individual thirty days from the month’s end, beside the 7th of the rest', async () => {
		const { service, templates } = build({
			deductions: [
				deduction('contractor', '2026-11-28', { key: 'contractor_other_payment', code: '393', amountINR: 800 }),
				deduction('shop', '2026-11-28', { key: 'immovable_property_purchase', code: '393', amountINR: 60_000 }),
				deduction('flat', '2025-12-10', { key: 'rent_by_individual', code: '194-IB', amountINR: 6_600 }),
				deduction('office', '2025-12-10', { key: 'rent_building', code: '194-I', amountINR: 6_000 }),
			],
		});
		templates.ruleSetEntries.mockImplementation(
			async (code: string) =>
				({
					[TDS_DUE_RULE_SET]: TDS_DUE_DATES_V2.entries,
					'RS-TDS-CHALLANS': TDS_CHALLAN_LINES.entries,
				})[code] ?? TDS_SECTIONS_V5.entries,
		);
		const rows = (await service.payable()).filter((r) => r.deductedINR > 0);
		expect(rows.map((r) => [r.month, r.line?.code ?? r.code, r.deductedINR, r.dueOn])).toEqual([
			['2026-11', '1024', 800, '2026-12-07'],
			['2026-11', '3(i)', 60_000, '2026-12-30'],
			['2025-12', '194-I', 6_000, '2026-01-07'],
			['2025-12', '194-IB', 6_600, '2026-01-30'],
		]);
	});

	it('lists a posted payroll run’s salary TDS as section 392 of its month (REQUEST-37)', async () => {
		const { service } = build({
			runs: [
				{ month: '2026-10', status: 'paid', rows: [{ tdsPaise: 7_345_00 }, { tdsPaise: 0 }] },
				{ month: '2026-11', status: 'draft', rows: [{ tdsPaise: 7_345_00 }] },
			],
		});
		const rows = await service.payable();
		expect(rows.map((r) => [r.month, r.code, r.deductedINR, r.dueOn, r.paidINR])).toEqual([
			['2026-11', '194-I', 2_000, '2026-12-07', 0],
			['2026-10', '194J', 5_000, '2026-11-07', 5_000],
			['2026-10', '392', 7_345, '2026-11-07', 0],
		]);
	});

	it('pays a challan from the bank: TDS payable against the bank, kept and logged', async () => {
		const { service, store, ledger, log } = build();
		const write = {
			month: '2026-11',
			code: '194-I',
			amountINR: 2_000,
			paidOn: '2026-12-05',
			cin: '0510308-05122026-00007',
			paidFromLedgerId: 'led_hdfc',
		};
		// Recorded on 26 December, 21 days after it was paid.
		const challan = await service.challan(write, owner, new Date('2026-12-26T06:00:00.000Z'));
		expect(challan).toMatchObject({ ...write, voucherId: 'jv_challan', createdBy: 'adm_owner' });
		expect(challan.id).toMatch(/^tdc_[0-9a-f-]{36}$/);
		expect(ledger.post).toHaveBeenCalledWith(
			{
				kind: 'payment',
				date: '2026-12-05',
				narration: 'TDS 194-I for 2026-11 · challan 0510308-05122026-00007',
				lines: [
					{ ledger: { role: 'tds_payable' }, debitPaise: 2_000_00, locationId: 'loc_bar' },
					{ ledger: { id: 'led_hdfc' }, creditPaise: 2_000_00, locationId: 'loc_bar' },
				],
				source: { type: 'tdsChallan', id: challan.id, number: '0510308-05122026-00007' },
				idempotencyKey: `tdsChallan:${challan.id}`,
				stamp: { date: '2026-12-05', keyedLate: 21, kind: 'money' },
				mayPostWhenClosed: false,
			},
			{ session: 'tx' },
			'adm_owner',
		);
		expect(store.insertChallan).toHaveBeenCalledWith(challan, { session: 'tx' });
		// Audit 2, C-12: the month's deduction it pays carries its challan, for the 26Q.
		expect(store.tieChallan).toHaveBeenCalledWith(['tds_1'], challan.id, { session: 'tx' });
		expect(store.deductions).toHaveBeenCalledWith('2026-11-01', '2026-11-31');
		expect(log.append).toHaveBeenCalledWith(
			'adm_owner',
			'tds.challan.record',
			'tdsChallan',
			challan.id,
			[{ field: 'amount', before: null, after: 2_000 }],
			{},
			{ session: 'tx' },
		);
	});

	it('books a challan paid in a shut month on the first open day accepted; the challan keeps the day it was paid', async () => {
		const { service, store, ledger } = build();
		const write = {
			month: '2026-11',
			code: '194-I',
			amountINR: 2_000,
			paidOn: '2026-12-05',
			cin: '0510308-05122026-00007',
			paidFromLedgerId: 'led_hdfc',
		};
		const challan = await service.challan({ ...write, bookOn: '2027-01-01' }, owner);
		expect(ledger.post.mock.calls[0]?.[0]).toMatchObject({ date: '2026-12-05', late: { bookOn: '2027-01-01' } });
		expect(challan).toMatchObject(write);
		expect(store.insertChallan.mock.calls[0]?.[0]).not.toHaveProperty('bookOn');
	});

	it('refuses a challan paid from a ledger that isn’t a bank, or with no location to book it, and posts as no one unsigned', async () => {
		const write = {
			month: '2026-11',
			code: '194-I',
			amountINR: 2_000,
			paidOn: '2026-12-05',
			cin: '0510308-05122026-00007',
			paidFromLedgerId: 'led_cash',
		};
		expect(
			await build()
				.service.challan(write, owner)
				.catch((e: unknown) => code(e)),
		).toBe('cash_move_needs_bank');
		const bank = { ...write, paidFromLedgerId: 'led_hdfc' };
		expect(
			await build({ locations: [] })
				.service.challan(bank, owner)
				.catch((e: unknown) => code(e)),
		).toBe('books_need_a_location');
		const unsigned = build();
		expect((await unsigned.service.challan(bank, undefined)).createdBy).toBeNull();
		expect(unsigned.ledger.post.mock.calls[0]?.[2]).toBeNull();
	});

	it('refuses a challan while the company has no TAN, and one dated after today (V-06, audit 2 DT-04)', async () => {
		const write = {
			month: '2026-11',
			code: '194-I',
			amountINR: 2_000,
			paidOn: '2026-12-05',
			cin: '0510308-05122026-00007',
			paidFromLedgerId: 'led_hdfc',
		};
		for (const profile of [null, { pan: 'DBYPS6736R', tan: null }]) {
			const { service, ledger } = build({ profile });
			expect(await service.challan(write, owner).catch((e: unknown) => code(e))).toBe('tds_tan_missing');
			expect(ledger.post).not.toHaveBeenCalled();
		}
		const now = new Date('2026-12-04T18:29:00.000Z');
		// The month after the running one has no tax yet, whatever day it is paid.
		await expect(build().service.challan({ ...write, month: '2027-01' }, owner, now)).rejects.toMatchObject(
			dayRefusal('date_after_today'),
		);
		expect(
			await build()
				.service.challan(write, owner, now)
				.catch((e: unknown) => code(e)),
		).toBe('paid_in_future');
		// 5 December in India begins at 18:30 UTC on the 4th.
		expect((await build().service.challan(write, owner, new Date('2026-12-04T18:30:00.000Z'))).paidOn).toBe(
			'2026-12-05',
		);
	});

	it('takes a challan without a TAN when every deduction it pays is paid by PAN, and only then (V-06)', async () => {
		const write = {
			month: '2026-11',
			code: '194-IB',
			amountINR: 1_200,
			paidOn: '2026-12-05',
			cin: '0510308-05122026-00021',
			paidFromLedgerId: 'led_hdfc',
		};
		const ib = (id: string, over: Partial<TdsDeduction> = {}) =>
			deduction(id, '2026-11-30', { key: 'rent_by_individual', code: '194-IB', amountINR: 1_200, ...over });
		const byPan = build({
			profile: null,
			deductions: [ib('tds_ib'), ib('tds_gone', { key: 'rent_building', reversed: true })],
		});
		expect((await byPan.service.challan(write, owner, new Date('2026-12-05T06:00:00.000Z'))).code).toBe('194-IB');
		// One deduction of the challan's section under a TAN-based rule: the TAN is needed. With none, nothing is owed.
		for (const [deductions, refusal] of [
			[[ib('tds_ib'), ib('tds_tan', { key: 'rent_building' })], 'tds_tan_missing'],
			[[], 'tds_challan_over_due'],
		] as const)
			expect(
				await build({ profile: null, deductions: [...deductions] })
					.service.challan(write, owner, new Date('2026-12-05T06:00:00.000Z'))
					.catch((e: unknown) => code(e)),
			).toBe(refusal);
	});

	it('names the month of the first TDS under a TAN, salary TDS among it, never one paid by PAN (V-06)', async () => {
		const ib = deduction('tds_ib', '2026-08-30', { key: 'rent_by_individual', code: '194-IB' });
		const gone = deduction('tds_gone', '2026-07-01', { reversed: true });
		const fees = deduction('tds_fees', '2026-10-02', { key: 'professional_fees', code: '194J' });
		expect(await build({ deductions: [ib, gone, fees] }).service.tanDutySince()).toBe('2026-10');
		expect(await build({ deductions: [ib, gone] }).service.tanDutySince()).toBeNull();
		const runs = [
			{
				month: '2026-09',
				status: 'posted',
				rows: [{ employeeId: 'emp_1', name: 'Asha', tdsPaise: 7_345_00 }],
			},
		];
		expect(await build({ deductions: [ib, fees], runs }).service.tanDutySince()).toBe('2026-09');
	});

	it('books interest paid on the same challan to its own ledger, made at first use, and the bank pays both', async () => {
		const { service, ledger } = build();
		const challan = await service.challan(
			{
				month: '2026-11',
				code: '194-I',
				amountINR: 2_000,
				paidOn: '2026-12-12',
				cin: '0510308-12122026-00009',
				paidFromLedgerId: 'led_hdfc',
				interestINR: 30,
			},
			owner,
			new Date('2026-12-12T06:00:00.000Z'),
		);
		expect(challan.interestINR).toBe(30);
		expect(ledger.ensureRoleLedger).toHaveBeenCalledWith(
			'late_payment_interest',
			'Interest on late statutory payments',
			'indirect_expenses',
			'adm_owner',
		);
		expect((ledger.post.mock.calls[0]?.[0] as { lines: unknown[] }).lines).toEqual([
			{ ledger: { role: 'tds_payable' }, debitPaise: 2_000_00, locationId: 'loc_bar' },
			{ ledger: { id: 'led_role_late_payment_interest' }, debitPaise: 30_00, locationId: 'loc_bar' },
			{ ledger: { id: 'led_hdfc' }, creditPaise: 2_030_00, locationId: 'loc_bar' },
		]);
	});

	it('ties a challan to the oldest deductions it covers, leaves the rest for the next, and ties none when it covers none (C-12)', async () => {
		const month = [
			deduction('tds_a', '2026-11-02', { amountINR: 1_000, challanId: 'tdc_old' }),
			deduction('tds_b', '2026-11-05', { amountINR: 1_500 }),
			deduction('tds_c', '2026-11-09', { amountINR: 900 }),
			deduction('tds_x', '2026-11-10', { amountINR: 700, reversed: true, challanId: 'tdc_old' }),
		];
		const write = {
			month: '2026-11',
			code: '194-I',
			amountINR: 1_500,
			paidOn: '2026-12-05',
			cin: '0510308-05122026-00011',
			paidFromLedgerId: 'led_hdfc',
		};
		const { service, store } = build({ deductions: month });
		// Read twice: for a challan already recorded under the CIN, and for what the month still owes.
		store.challans.mockResolvedValue([
			{ id: 'tdc_old', month: '2026-11', code: '194-I', cin: 'old', paidOn: '2026-12-01', amountINR: 1_700 },
		]);
		// ₹1,700 + ₹1,500 paid, ₹1,000 already tied (the reversed ₹700 frees its share): ₹2,200 covers B, not C.
		const challan = await service.challan(write, owner);
		expect(store.tieChallan).toHaveBeenCalledWith(['tds_b'], challan.id, { session: 'tx' });
		const none = build({ deductions: [deduction('tds_big', '2026-11-05', { amountINR: 9_000 })] });
		await none.service.challan(write, owner);
		expect(none.store.tieChallan).not.toHaveBeenCalled();
	});

	it('gives a quarter’s deductions for the 26Q, leaving out those reversed', async () => {
		const { service, store, templates } = build();
		expect((await service.quarter('2026-Q3')).map((d) => d.id)).toEqual(['tds_1', 'tds_3']);
		expect(store.deductions).toHaveBeenCalledWith('2026-10-01', '2026-12-31');
		// The quarter's months are the TDS return rules' for the year, read by the year's own first day.
		expect(templates.ruleSetEntries).toHaveBeenCalledWith('RS-TDS-DUE');
		await service.quarter('2026-Q4');
		expect(store.deductions).toHaveBeenLastCalledWith('2027-01-01', '2027-03-31');
	});

	it('refuses a 26Q quarter the return rules do not give, or with no rules installed (owner lock)', async () => {
		// Half-yearly returns: a year has two periods, so there is no third.
		const half = TDS_DUE_DATES.entries.map((e) =>
			e.due?.returnType === 'TDS-RETURN' ? { ...e, due: { ...e.due, months: [9, 3] } } : e,
		);
		expect(
			await build({ dueRules: half })
				.service.quarter('2026-Q3')
				.catch((e: unknown) => code(e)),
		).toBe('tds_quarter_unknown');
		expect(
			await build({ dueRules: [] })
				.service.quarter('2026-Q1')
				.catch((e: unknown) => code(e)),
		).toBe('tds_due_dates_not_installed');
	});
});

describe('the TDS routes (B2, B3)', () => {
	it('hand each call on; reading needs accounts.index, a challan accounts.edit', async () => {
		const tds = new Proxy(
			{},
			{
				get:
					(_target, name: string) =>
					(...args: unknown[]) => [name, ...args],
			},
		);
		const c = new TdsController(tds as never, {} as never);
		const quote = { key: 'rent_building', baseINR: 20_000, supplierId: 'sup_landlord', day: '2026-11-20' };
		const write = {
			month: '2026-11',
			code: '194-I',
			amountINR: 2_000,
			paidOn: '2026-12-05',
			cin: '0510308-05122026-00007',
			paidFromLedgerId: 'led_hdfc',
		};
		expect([
			c.choices({ day: '2026-11-20' }),
			await c.quote(quote, owner),
			c.payable(),
			c.challan(write, owner),
			c.quarter({ quarter: '2026-Q3' }),
			c.receivable({ from: '2026-10-01', to: '2026-12-31' }),
			c.in26as('tdsr_1', { in26as: true, on: '2026-12-02' }, owner),
			c.in26as('tdsr_1', { in26as: false, on: null }),
			c.importStatement({ fileName: '26as.txt', content: 'x' }, owner),
			c.importStatement({ fileName: 'ais.csv', content: 'y' }),
		]).toEqual([
			['choices', '2026-11-20'],
			['quote', quote],
			['payable'],
			['challan', write, owner],
			['quarter', '2026-Q3'],
			['receivables', '2026-10-01', '2026-12-31'],
			['markIn26as', 'tdsr_1', { in26as: true, on: '2026-12-02' }, owner],
			['markIn26as', 'tdsr_1', { in26as: false, on: null }, undefined],
			['importStatement', { fileName: '26as.txt', content: 'x' }, (owner as { userId: string }).userId],
			['importStatement', { fileName: 'ais.csv', content: 'y' }, null],
		]);
		expect(
			(['receivable', 'in26as', 'importStatement'] as const).map((m) => [
				new Reflector().get(PERMISSIONS_KEY, TdsController.prototype[m]),
				Reflect.getMetadata('path', TdsController.prototype[m]),
			]),
		).toEqual([
			[['accounts.index'], 'receivable'],
			[['accounts.edit'], 'receivable/:id/26as'],
			[['accounts.edit'], 'receivable/import'],
		]);
		const routes = ['choices', 'quote', 'payable', 'challan', 'quarter'] as const;
		expect(routes.map((m) => new Reflector().get(PERMISSIONS_KEY, TdsController.prototype[m]))).toEqual([
			[['accounts.index', 'purchase.payment']],
			[['accounts.index', 'purchase.payment']],
			['accounts.index'],
			['accounts.edit'],
			['accounts.index'],
		]);
		expect(routes.map((m) => Reflect.getMetadata('path', TdsController.prototype[m]))).toEqual([
			'choices',
			'quote',
			'payable',
			'challans',
			'26q',
		]);
	});
});

describe('TDS customers deducted from us (brief 26 revision 10, H7)', () => {
	it('lists a period’s deductions and ticks what 26AS shows, in the edit log', async () => {
		const { service, store, log } = build();
		expect(await service.receivables('2026-10-01', '2026-12-31')).toEqual(['receivable']);
		expect(store.receivables).toHaveBeenCalledWith('2026-10-01', '2026-12-31');
		const now = new Date('2026-12-04T06:00:00.000Z');
		expect(await service.markIn26as('tdsr_1', { in26as: true, on: '2026-12-02' }, owner, now)).toEqual({
			id: 'tdsr_1',
			in26as: true,
		});
		expect(store.markIn26as).toHaveBeenCalledWith('tdsr_1', true, '2026-12-02', { session: 'tx' });
		expect(log.append).toHaveBeenCalledWith(
			(owner as { userId: string }).userId,
			'tds.receivable.in26as',
			'tdsReceivable',
			'tdsr_1',
			[],
			expect.objectContaining({ in26as: true }),
			{ session: 'tx' },
		);
		// Unticked, and ticked with no day: nothing to judge.
		await service.markIn26as('tdsr_1', { in26as: false, on: null }, undefined, now);
		await service.markIn26as('tdsr_1', { in26as: true, on: null }, undefined, now);
		expect(log.append).toHaveBeenLastCalledWith(
			null,
			'tds.receivable.in26as',
			'tdsReceivable',
			'tdsr_1',
			[],
			{
				in26as: true,
			},
			{ session: 'tx' },
		);
		await expect(service.markIn26as('gone', { in26as: true, on: null }, owner, now)).rejects.toThrow(
			'tds_receivable_unknown',
		);
	});

	it('a tick is dated from the day of the deduction to today', async () => {
		const { service, store } = build();
		const now = new Date('2026-12-04T06:00:00.000Z');
		const tick = (on: string) => service.markIn26as('tdsr_1', { in26as: true, on }, owner, now);
		await expect(tick('2026-11-11')).rejects.toMatchObject(dayRefusal('date_before_event'));
		await expect(tick('2026-12-05')).rejects.toMatchObject(dayRefusal('date_after_today'));
		expect(store.markIn26as).not.toHaveBeenCalled();
		for (const on of ['2026-11-12', '2026-12-04']) await tick(on);
		expect(store.markIn26as).toHaveBeenCalledTimes(2);
		// Kept before the rule: the same day again is no new day.
		store.receivable.mockResolvedValueOnce({ id: 'tdsr_1', date: '2026-11-12', in26asOn: '2026-11-01' } as never);
		await tick('2026-11-01');
		expect(store.markIn26as).toHaveBeenLastCalledWith('tdsr_1', true, '2026-11-01', { session: 'tx' });
	});

	const receivable = (id: string, over: Record<string, unknown> = {}) => ({
		id,
		date: '2026-11-12',
		businessId: 'biz_1',
		partyName: 'Bharat Weaves Pvt Ltd',
		section: '194Q',
		amountINR: 50,
		receiptId: 'rc_1',
		receiptNumber: 'RC/26-27/000004',
		in26as: false,
		in26asOn: null,
		reversed: false,
		createdAt: '2026-11-12T06:00:00.000Z',
		createdBy: null,
		...over,
	});
	const FORM_26AS = [
		'^PART-I - Details of Tax Deducted at Source^',
		'1^BHARAT WEAVES PRIVATE LIMITED^CALB12345C^^^^^60000.00^60.00^60.00^',
		'^1^194Q^12-Nov-2026^F^28-Jan-2027^-^50000.00^50.00^50.00^',
		'^2^194Q^31-Jan-2027^U^-^-^10000.00^10.00^10.00^',
	].join('\n');

	it('ticks from a 26AS file what it shows, each once, over the quarters it covers, and lists the rest with why', async () => {
		const { service, store, log } = build();
		store.receivables.mockResolvedValue([receivable('tdsr_1'), receivable('tdsr_2', { amountINR: 999 })] as never);
		const result = await service.importStatement(
			{ fileName: '26AS-DBYPS6736R-2027.txt', content: FORM_26AS },
			'adm_1',
			new Date('2027-02-01T06:00:00.000Z'),
		);
		expect(store.receivables).toHaveBeenCalledWith('2026-10-01', '2027-03-31');
		expect(store.markIn26as).toHaveBeenCalledWith('tdsr_1', true, '2027-02-01', { session: 'tx' });
		expect(store.markIn26as).toHaveBeenCalledTimes(1);
		expect(result).toEqual({
			format: '26as',
			rows: 2,
			ticked: [
				{
					receivableId: 'tdsr_1',
					partyName: 'Bharat Weaves Pvt Ltd',
					section: '194Q',
					date: '2026-11-12',
					amountINR: 50,
				},
			],
			missed: [
				{
					deductor: 'BHARAT WEAVES PRIVATE LIMITED',
					tan: 'CALB12345C',
					section: '194Q',
					date: '2027-01-31',
					taxINR: 10,
					status: 'U',
					reason: 'not_final',
				},
			],
		});
		expect(log.append).toHaveBeenCalledWith(
			'adm_1',
			'tds.receivable.import',
			'tdsReceivable',
			'26AS-DBYPS6736R-2027.txt',
			[],
			{
				format: '26as',
				rows: 2,
				ticked: 1,
			},
			// In the step of the ticks: a file half ticked, or ticked with no line, is never kept.
			{ session: 'tx' },
		);
	});

	it('refuses a file that is neither statement, and reads nothing for one with no deductions', async () => {
		const { service, store } = build();
		await expect(service.importStatement({ fileName: 'notes.txt', content: 'hello' }, null)).rejects.toThrow(
			'tds_statement_unreadable',
		);
		const empty = await service.importStatement(
			{ fileName: '26as.txt', content: '^PART-I - Details of Tax Deducted at Source^\n' },
			null,
		);
		expect(empty).toEqual({ format: '26as', rows: 0, ticked: [], missed: [] });
		expect(store.receivables).not.toHaveBeenCalled();
		// A line that lists a deduction but can't be read is counted and named by its place in the file.
		const unread = await service.importStatement(
			{
				fileName: '26as.txt',
				content: FORM_26AS.replace(/^\^1\^.*$/m, '^1^194Q^12-Nov-26^F^^-^50000.00^50.00^'),
			},
			null,
		);
		expect([unread.rows, unread.missed.map((row) => row.reason)]).toEqual([2, ['not_final', 'unreadable']]);
		expect(unread.missed[1]).toEqual({
			deductor: 'BHARAT WEAVES PRIVATE LIMITED',
			tan: 'CALB12345C',
			section: '194Q',
			date: null,
			taxINR: 50,
			status: 'F',
			reason: 'unreadable',
			line: 3,
		});
	});

	it('takes a quarter as the calendar’s three months, February’s end in a leap year too', () => {
		expect(
			['2026-04-01', '2026-06-30', '2026-11-12', '2027-01-31', '2028-03-15'].map((day) =>
				quarterBounds(day, TDS_DUE_DATES.entries),
			),
		).toEqual([
			['2026-04-01', '2026-06-30'],
			['2026-04-01', '2026-06-30'],
			['2026-10-01', '2026-12-31'],
			['2027-01-01', '2027-03-31'],
			['2028-01-01', '2028-03-31'],
		]);
	});
});
