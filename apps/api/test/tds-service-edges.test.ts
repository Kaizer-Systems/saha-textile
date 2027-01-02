import type { TaxRuleEntry, TdsChallan, TdsChallanWrite, TdsDeduction } from '@saha-textile/contracts';
import {
	LAW_YEARS_V2,
	TDS_CHALLAN_LINES,
	TDS_CHALLAN_RULE_SET,
	TDS_DUE_DATES,
	TDS_DUE_RULE_SET,
	TDS_FORM_SET,
	TDS_FORMS,
	TDS_SECTIONS_V3,
	entriesInForce,
} from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { TdsService } from '../src/ledger/tds.service';

/**
 * TDS where something is missing or someone else was first: a rule set that is not installed is said, never guessed;
 * a purchase's payment counts before GST; a challan the database refuses, and one undone twice; the return periods the
 * page offers and the interest rates beside a late challan.
 */

const refusal = (error: unknown) => {
	const body = (error as { response?: { message?: string; issues?: { params?: unknown }[] } }).response;
	return [body?.message, body?.issues?.[0]?.params ?? {}];
};
const owner = { userId: 'adm_owner', permissions: ['accounts.edit', 'accounts.lock'] } as never;
const NOW = new Date('2026-12-08T06:30:00.000Z');
const RULE = { ruleSet: 'RS-TDS', version: 3, key: 'contractor_other_payment' };

const deduction = (over: Partial<TdsDeduction> = {}): TdsDeduction => ({
	id: 'tds_1',
	date: '2026-11-05',
	supplierId: 'sup_1',
	partyName: 'Nabadwip Transport',
	partyPan: 'ABCPK1234F',
	key: 'contractor_other_payment',
	code: '393',
	name: 'Contractor, others',
	baseINR: 100_000,
	ratePercent: 2,
	amountINR: 2_000,
	noPan: false,
	source: { type: 'expenseBillPayment', id: 'pay_1', number: 'PV/26-27/000001' },
	challanId: null,
	reversed: false,
	createdAt: '2026-11-05T06:00:00.000Z',
	createdBy: 'adm_owner',
	...over,
});
const write = (over: Partial<TdsChallanWrite> = {}): TdsChallanWrite => ({
	month: '2026-11',
	code: '393',
	amountINR: 2_000,
	paidOn: '2026-12-07',
	cin: '0510308-07122026-00042',
	paidFromLedgerId: 'led_hdfc',
	...over,
});
const kept = (over: Partial<TdsChallan> = {}) =>
	({ ...write(), id: 'tdc_1', line: '1024', payee: 'others', voucherId: 'jv_1', ...over }) as TdsChallan;

type Vouchers = { date: string; amountINR: number; tdsINR: number; against: { kind: string; id: string } }[];

function build(
	options: {
		rules?: Record<string, readonly TaxRuleEntry[]>;
		vouchers?: Vouchers;
		runs?: unknown[];
		challans?: TdsChallan[];
		papers?: boolean;
	} = {},
) {
	const store = {
		insertDeduction: vi.fn(async () => undefined),
		deductions: vi.fn(async () => [deduction()]),
		challans: vi.fn(async (): Promise<TdsChallan[]> => options.challans ?? []),
		filings: vi.fn(async () => []),
		insertChallan: vi.fn(async (_challan: TdsChallan) => undefined),
		undoChallan: vi.fn(async (id: string, undone: TdsChallan['undone']): Promise<TdsChallan | null> =>
			kept({ id, undone }),
		),
		claimMonth: vi.fn(async (): Promise<{ deductions: TdsDeduction[]; challans: TdsChallan[] }> => ({
			deductions: [deduction()],
			challans: [],
		})),
		tieChallan: vi.fn(async (_ids: readonly string[], _challanId: string) => undefined),
		receivables: vi.fn(async (_from: string, _to: string) => [] as unknown[]),
		markIn26as: vi.fn(async () => undefined),
	};
	const rules: Record<string, readonly TaxRuleEntry[]> = {
		'RS-TDS': TDS_SECTIONS_V3.entries,
		'RS-YEARS': LAW_YEARS_V2.entries,
		'RS-LIMITS': [],
		[TDS_DUE_RULE_SET]: TDS_DUE_DATES.entries,
		[TDS_CHALLAN_RULE_SET]: TDS_CHALLAN_LINES.entries,
		[TDS_FORM_SET]: TDS_FORMS.entries,
		...options.rules,
	};
	const templates = {
		ruleSetEntries: async (set: string, day?: string) =>
			(rules[set] ?? []).filter((entry) => !day || (entry.from <= day && (!entry.to || entry.to >= day))),
		tdsSectionsOn: async (day: string) =>
			entriesInForce(TDS_SECTIONS_V3.entries, day, { kind: 'private_limited', deductor: 'company' })
				.filter((entry) => (entry.tds?.effect ?? 'deduct') === 'deduct')
				.map((entry) => ({ entry, duty: { liable: true, basis: 'always' }, ref: RULE })),
		kind: async () => 'private_limited',
	};
	const ledger = {
		chart: async () => ({
			groups: [{ id: 'g_bank', parentId: null, systemKey: 'bank_accounts' }],
			ledgers: [{ id: 'led_hdfc', groupId: 'g_bank', active: true }],
		}),
		post: vi.fn(async () => ({ id: 'jv_challan' })),
		ensureRoleLedger: async (role: string) => `led_role_${role}`,
		undoHold: vi.fn(async (): Promise<string | null> => null),
		undoByKeys: vi.fn(async (): Promise<{ id: string } | null> => ({ id: 'jv_back' })),
	};
	const log = { append: vi.fn(async (..._args: unknown[]) => undefined) };
	const service = new TdsService(
		store as never,
		{
			findById: async () => ({ id: 'sup_1', legalName: 'Nabadwip Transport', pan: 'ABCPK1234F' }),
			findByPan: async () => [],
		} as never,
		{ forSupplier: async () => (options.vouchers ?? []).map((v) => ({ status: 'paid', ...v })) } as never,
		templates as never,
		ledger as never,
		{ withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' }) } as never,
		{
			list: async () => [
				{ id: 'loc_bar', active: true, warehouse: true, shipsOnline: true, createdAt: '2026-01-01' },
			],
		} as never,
		log as never,
		{ list: async () => options.runs ?? [] } as never,
		{ getProfile: async () => ({ pan: 'AABCQ1234F', tan: 'CALK12345E' }) } as never,
		null,
		options.papers === false ? undefined : { get: async () => null },
		options.papers === false
			? undefined
			: ({
					findById: async (id: string) =>
						id === 'pe_1' ? { totals: { taxableINR: 28_000, totalINR: 29_400 } } : null,
				} as never),
	);
	return { service, store, ledger, log };
}

describe('what counts to a section’s limit is before GST', () => {
	const paid = (kind: string, id: string): Vouchers => [
		{ date: '2026-11-03', amountINR: 29_000, tdsINR: 400, against: { kind, id } },
	];
	const counted = async (options: Parameters<typeof build>[0]) =>
		(
			await build(options).service.quote({
				key: 'contractor_other_payment',
				baseINR: 20_000,
				supplierId: 'sup_1',
				day: '2026-11-20',
			})
		).paidThisYearINR;

	it('for a purchase entry too, and whole when the paper can’t be read', async () => {
		// ₹29,400 paid with its TDS on a purchase of ₹28,000 before GST.
		expect(await counted({ vouchers: paid('purchaseEntry', 'pe_1') })).toBe(28_000);
		expect(await counted({ vouchers: paid('purchaseEntry', 'pe_gone') })).toBe(29_400);
		expect(await counted({ vouchers: paid('expenseBill', 'eb_gone') })).toBe(29_400);
		expect(await counted({ vouchers: paid('expenseBill', 'eb_1'), papers: false })).toBe(29_400);
		expect(await counted({ vouchers: paid('purchaseEntry', 'pe_1'), papers: false })).toBe(29_400);
	});

	it('and the deduction keeps the rule it was read from', async () => {
		const { service, store } = build();
		const ready = await service.prepare(
			{ key: 'contractor_other_payment', baseINR: 40_000 },
			'sup_1',
			'2026-11-20',
		);
		const made = await ready.keep(deduction().source, 'adm_owner', { session: 'tx' } as never);
		expect(made).toMatchObject({ amountINR: 800, baseINR: 40_000, rule: RULE, date: '2026-11-20' });
		expect(store.insertDeduction).toHaveBeenCalledWith(made, { session: 'tx' });
	});
});

describe('a rule set that isn’t installed is said, never guessed (owner lock)', () => {
	const said = (work: Promise<unknown>) => work.then(() => 'taken', refusal);

	it('the income-tax year, salary’s section and the return periods', async () => {
		const noYears = build({ rules: { 'RS-YEARS': [] } }).service;
		expect(
			await said(noYears.prepare({ key: 'contractor_other_payment', baseINR: 40_000 }, 'sup_1', '2026-11-20')),
		).toEqual(['income_tax_year_not_installed', {}]);
		const noSalary = {
			rules: { 'RS-TDS': TDS_SECTIONS_V3.entries.filter((entry) => entry.tds?.effect !== 'salary') },
			runs: [{ month: '2026-11', status: 'posted', rows: [{ tdsPaise: 7_345_00 }] }],
			challans: [kept()],
		};
		expect(await said(build(noSalary).service.payable())).toEqual(['tds_salary_section_not_installed', {}]);
		expect(await said(build(noSalary).service.salaryTdsPaid('2026-11'))).toEqual([
			'tds_salary_section_not_installed',
			{},
		]);
		expect(await said(build({ rules: { [TDS_DUE_RULE_SET]: [] } }).service.quarters(NOW))).toEqual([
			'tds_due_dates_not_installed',
			{},
		]);
	});

	it('the periods a 26AS file’s days fall in: refused with none, and a day between them ticks nothing', async () => {
		const row = (day: string, index: number) => `^${index}^194Q^${day}^F^28-Jan-2027^-^50000.00^50.00^50.00^`;
		const file = (...days: string[]) => ({
			fileName: '26as.txt',
			content: [
				'^PART-I - Details of Tax Deducted at Source^',
				'1^BHARAT WEAVES PRIVATE LIMITED^CALB12345C^^^^^60000.00^60.00^60.00^',
				...days.map((day, index) => row(day, index + 1)),
			].join('\n'),
		});
		const none = build({ rules: { [TDS_DUE_RULE_SET]: [] } });
		expect(await said(none.service.importStatement(file('12-Nov-2026'), null, NOW))).toEqual([
			'tds_due_dates_not_installed',
			{},
		]);
		expect(none.store.receivables).not.toHaveBeenCalled();
		// The return rules say nothing of January to March 2027.
		const gap = TDS_DUE_DATES.entries
			.filter((entry) => !entry.to)
			.flatMap((entry) => [
				{ ...entry, to: '2026-12-31' },
				{ ...entry, from: '2027-04-01' },
			]);
		const { service, store } = build({ rules: { [TDS_DUE_RULE_SET]: gap } });
		const result = await service.importStatement(file('12-Nov-2026', '20-Jan-2027', '12-May-2027'), null, NOW);
		expect(store.receivables).toHaveBeenCalledWith('2026-10-01', '2027-06-30');
		expect([result.rows, result.ticked, result.missed.map((m) => m.date)]).toEqual([
			3,
			[],
			['2026-11-12', '2027-01-20', '2027-05-12'],
		]);
	});
});

describe('a challan the database has the last word on', () => {
	it('is refused when another took the money in the same moment, with what is left', async () => {
		const { service, store, log } = build();
		// Read again inside the transaction: ₹1,500 of the ₹2,000 has gone to another bank challan meanwhile.
		store.claimMonth.mockImplementation(async () => ({
			deductions: [deduction()],
			challans: [
				kept({ id: 'tdc_other', cin: 'another', amountINR: 1_500 }),
				store.insertChallan.mock.calls[0]?.[0] as TdsChallan,
			],
		}));
		expect(await service.challan(write(), owner, NOW).then(() => 'taken', refusal)).toEqual([
			'tds_challan_over_due',
			{ owedINR: 500 },
		]);
		expect(log.append).not.toHaveBeenCalled();
	});

	it('passes any other failure on, and says "already recorded" when the one that was first is gone again', async () => {
		const down = build();
		down.store.insertChallan.mockRejectedValueOnce(new Error('db down'));
		await expect(down.service.challan(write(), owner, NOW)).rejects.toThrow('db down');
		down.store.insertChallan.mockRejectedValueOnce('a word');
		await expect(down.service.challan(write(), owner, NOW)).rejects.toBe('a word');
		const undone = build();
		undone.store.insertChallan.mockRejectedValueOnce(new Error('tds_challan_already_recorded'));
		expect(await undone.service.challan(write(), owner, NOW).then(() => 'taken', refusal)).toEqual([
			'tds_challan_already_recorded',
			{},
		]);
	});
});

describe('a challan undone (NB-01)', () => {
	const undo = { reason: 'Paid from the other bank' } as never;

	it('turns its entry round on the day asked, frees what it paid and logs who and why', async () => {
		const { service, store, ledger, log } = build({ challans: [kept()] });
		const undone = await service.undoChallan(
			'tdc_1',
			{ reason: 'Wrong month', on: '2026-12-07' } as never,
			owner,
			NOW,
		);
		const stamp = {
			on: '2026-12-07',
			reason: 'Wrong month',
			at: NOW.toISOString(),
			by: 'adm_owner',
			voucherId: 'jv_back',
		};
		expect(undone.undone).toEqual(stamp);
		expect(ledger.undoHold).toHaveBeenCalledWith(['tdsChallan:tdc_1'], '2026-12-07', '2026-12-08');
		expect(ledger.undoByKeys).toHaveBeenCalledWith(
			['tdsChallan:tdc_1'],
			{ on: '2026-12-07', reason: 'Wrong month' },
			{ session: 'tx' },
			'adm_owner',
			true,
		);
		expect(store.undoChallan).toHaveBeenCalledWith('tdc_1', stamp, { session: 'tx' });
		expect(store.claimMonth).toHaveBeenCalledWith('2026-11', '393', { session: 'tx' });
		expect(log.append).toHaveBeenCalledWith(
			'adm_owner',
			'tds.challan.undo',
			'tdsChallan',
			'tdc_1',
			[],
			{
				reason: 'Wrong month',
				on: '2026-12-07',
			},
			{ session: 'tx' },
		);
	});

	it('is India’s today when no day is given, and needs no entry of its own nor a known person', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-08T20:00:00.000Z') });
		try {
			const { service, store, ledger } = build({ challans: [kept()] });
			// One recorded before the books posted challans has no entry to turn round.
			ledger.undoByKeys.mockResolvedValueOnce(null);
			await service.undoChallan('tdc_1', undo, undefined);
			// 01:30 on the 9th in India.
			expect(store.undoChallan.mock.calls[0]?.[1]).toMatchObject({ on: '2026-12-09', by: null, voucherId: null });
			expect(ledger.undoByKeys.mock.calls[0]).toEqual([
				['tdsChallan:tdc_1'],
				{ on: '2026-12-09', reason: 'Paid from the other bank' },
				{ session: 'tx' },
				null,
				false,
			]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('is refused when unknown or held by the bank, and changes nothing the second time', async () => {
		const { service, store, ledger, log } = build({ challans: [kept()] });
		expect(await service.undoChallan('tdc_gone', undo, owner, NOW).catch(refusal)).toEqual([
			'tds_challan_not_found',
			{},
		]);
		ledger.undoHold.mockResolvedValueOnce('undo_bank_matched');
		expect(await service.undoChallan('tdc_1', undo, owner, NOW).catch(refusal)).toEqual(['undo_bank_matched', {}]);
		expect(store.undoChallan).not.toHaveBeenCalled();
		// Undone already: answered as it stands. Undone by another person between the read and the write: theirs stands.
		const stands = kept({
			undone: { on: '2026-12-08', reason: 'Theirs', at: NOW.toISOString(), by: 'adm_ca', voucherId: 'jv_2' },
		});
		const before = build({ challans: [stands] });
		expect(await before.service.undoChallan('tdc_1', undo, owner, NOW)).toBe(stands);
		expect(before.ledger.undoHold).not.toHaveBeenCalled();
		store.undoChallan.mockResolvedValueOnce(null);
		store.challans.mockResolvedValueOnce([kept()]).mockResolvedValueOnce([stands]);
		expect(await service.undoChallan('tdc_1', undo, owner, NOW)).toBe(stands);
		expect(store.claimMonth).not.toHaveBeenCalled();
		expect(log.append).not.toHaveBeenCalled();
	});
});

describe('what the TDS page offers', () => {
	it('this income-tax year’s return periods and last year’s, newest first, the running one marked', async () => {
		const quarters = await build().service.quarters(NOW);
		expect(quarters.map((q) => [q.quarter, q.from, q.to, q.current, q.form])).toEqual([
			// What the return is called follows the Act the quarter's sums were paid or credited under.
			['2026-Q4', '2027-01-01', '2027-03-31', false, '140'],
			['2026-Q3', '2026-10-01', '2026-12-31', true, '140'],
			['2026-Q2', '2026-07-01', '2026-09-30', false, '140'],
			['2026-Q1', '2026-04-01', '2026-06-30', false, '140'],
			['2025-Q4', '2026-01-01', '2026-03-31', false, '26Q'],
			['2025-Q3', '2025-10-01', '2025-12-31', false, '26Q'],
			['2025-Q2', '2025-07-01', '2025-09-30', false, '26Q'],
			['2025-Q1', '2025-04-01', '2025-06-30', false, '26Q'],
		]);
		// Asked with no day, it is today's year.
		expect((await build().service.quarters()).filter((q) => q.current)).toHaveLength(1);
		// No name in the rules: the period is offered without one.
		const unnamed = await build({ rules: { [TDS_FORM_SET]: [] } }).service.quarters(NOW);
		expect(new Set(unnamed.map((q) => q.form))).toEqual(new Set([null]));
	});

	it('the interest on TDS paid or deducted late, or none where no rule is in force', async () => {
		const { service } = build();
		expect(await service.interestRates('2026-12-08')).toEqual({
			day: '2026-12-08',
			latePaymentPercent: 1.5,
			lateDeductionPercent: 1,
		});
		// The day before the first of them.
		expect(await service.interestRates('2010-06-30')).toEqual({
			day: '2010-06-30',
			latePaymentPercent: null,
			lateDeductionPercent: null,
		});
	});
});
