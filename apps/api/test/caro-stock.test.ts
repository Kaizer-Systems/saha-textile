import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { CaroStockController, CaroStockService } from '../src/reports/caro-stock';
import { ReportsModule } from '../src/reports/reports.module';

/** CARO 2020 3(ii)(a) (accounts brief R1): stock counts posted in a period, each class against the 10% line. */

const line = (
	soldBy: 'piece' | 'metre',
	expected: number | null,
	counted: number | null,
	valueINR: number | null = null,
) => ({
	soldBy,
	expected,
	counted,
	valueINR,
});
const count = (id: string, postedAt: string | null, lines: unknown[] = []) => ({
	id,
	number: `SC/${id}`,
	label: `Count ${id}`,
	postedAt,
	lines,
});
/** Sarees 15% short (reportable), fabric 2% short (not). */
const MARCH = count('march', '2027-03-31T12:00:00.000Z', [
	line('piece', 60, 50, -4_000),
	line('piece', 40, 35, -2_000),
	line('metre', 50, 49, -150.5),
	line('piece', null, 3),
]);
/** Two pieces found where the books had none: reportable, though no percent can be worked out. */
const APRIL = count('april', '2026-04-01T06:00:00.000Z', [line('piece', 0, 2)]);

/** RS-CARO as the data gives it: private company limits of ₹1 crore and ₹10 crore, the 10% line. */
const LIMIT = (key: string, limitINR: number, kinds: string[] | null = ['private_limited']) => ({
	key,
	code: '',
	ratePercent: 0,
	limitINR,
	from: '2021-04-01',
	to: null,
	kinds,
	testedOn: 'year_end',
});
const RS_CARO = [
	{ ...LIMIT('caro_not_applicable', 0, ['private_limited_opc']), limitINR: null },
	LIMIT('caro_private_paid_up_reserves', 10_000_000),
	LIMIT('caro_private_borrowings', 10_000_000),
	LIMIT('caro_private_revenue', 100_000_000),
	LIMIT('small_company_paid_up', 40_000_000),
	LIMIT('small_company_turnover', 400_000_000),
	{ ...LIMIT('caro_inventory_discrepancy', 0, null), limitINR: null, ratePercent: 10 },
];
const CHART = {
	groups: [
		{ id: 'g_cap', parentId: null, systemKey: 'share_capital' },
		{ id: 'g_res', parentId: null, systemKey: 'reserves_and_surplus' },
		{ id: 'g_loans', parentId: null, systemKey: 'secured_loans' },
		{ id: 'g_sales', parentId: null, systemKey: 'sales_accounts' },
	],
	ledgers: [
		{ id: 'led_cap', groupId: 'g_cap', nature: 'equity' },
		{ id: 'led_res', groupId: 'g_res', nature: 'equity' },
		{ id: 'led_loan', groupId: 'g_loans', nature: 'liability' },
		{ id: 'led_sales', groupId: 'g_sales', nature: 'income' },
		{ id: 'led_rent', groupId: 'g_x', nature: 'expense' },
	],
};
/** A company of ₹5 crore paid up (a small company it is not): CARO applies. */
const BIG: Record<string, Record<string, number>> = {
	'2027-03-31': { led_cap: -500_000_000_00, led_sales: -20_000_000_00, led_rent: 5_000_000_00 },
	'2026-03-31': { led_sales: -8_000_000_00 },
	'2025-03-31': {},
};

function build(
	pages: unknown[][],
	options: {
		kind?: string;
		balances?: Record<string, Record<string, number>>;
		caro?: unknown[];
		loans?: unknown[];
	} = {},
) {
	const all = pages.flat() as { id: string }[];
	const counts = {
		// The list leaves a count's lines out; the count read whole has them.
		list: vi.fn(async (query: { page: number }) => ({
			items: ((pages[query.page - 1] ?? []) as Record<string, unknown>[]).map(({ lines: _l, ...rest }) => rest),
		})),
		findById: vi.fn(async (id: string) => all.find((c) => c.id === id) ?? null),
	};
	const balances = options.balances ?? BIG;
	const books = {
		balancesAt: vi.fn(async (day: string) => balances[day] ?? {}),
		balanceBefore: vi.fn(async () => 0),
		statementLines: vi.fn(async () => options.loans ?? []),
	};
	const service = new CaroStockService(
		counts as never,
		{
			getProfile: async () => (options.kind === undefined ? { kind: 'private_limited' } : { kind: options.kind }),
		} as never,
		{ ruleSetEntries: vi.fn(async () => options.caro ?? RS_CARO) } as never,
		{ chart: async () => CHART } as never,
		books as never,
	);
	return { service, counts, books };
}

describe('the CARO stock verification report (R1)', () => {
	it('reads every posted count, page by page, and keeps those posted in the period, each class against 10%', async () => {
		const outside = Array.from({ length: 197 }, (_, i) => count(`old${i}`, '2026-03-31T18:00:00.000Z'));
		const { service, counts } = build([
			[APRIL, count('unposted', null), count('later', '2027-04-01T00:00:00.000Z'), ...outside],
			[MARCH],
		]);
		const report = await service.report({ from: '2026-04-01', to: '2027-03-31', locationId: null });
		expect(counts.list.mock.calls.map(([q]) => q)).toEqual([
			{ filter: 'posted', page: 1, pageSize: 200 },
			{ filter: 'posted', page: 2, pageSize: 200 },
		]);
		expect(report.from).toBe('2026-04-01');
		expect(report.to).toBe('2027-03-31');
		expect(report.counts.map((c) => [c.id, c.number, c.label, c.postedAt])).toEqual([
			['april', 'SC/april', 'Count april', '2026-04-01T06:00:00.000Z'],
			['march', 'SC/march', 'Count march', '2027-03-31T12:00:00.000Z'],
		]);
		expect(report.counts[0]?.classes).toEqual([
			{
				soldBy: 'piece',
				bookQty: 0,
				countedQty: 2,
				differenceQty: 2,
				percent: null,
				differenceINR: 0,
				reportable: true,
			},
		]);
		expect(report.counts[1]?.classes).toEqual([
			{
				soldBy: 'piece',
				bookQty: 100,
				countedQty: 85,
				differenceQty: -15,
				percent: 15,
				differenceINR: -6_000,
				reportable: true,
			},
			{
				soldBy: 'metre',
				bookQty: 50,
				countedQty: 49,
				differenceQty: -1,
				percent: 2,
				differenceINR: -150.5,
				reportable: false,
			},
		]);
		expect(report.reportable).toBe(2);
	});

	it('reports nothing when no count was posted', async () => {
		expect(await build([[]]).service.report({ from: '2026-04-01', to: '2027-03-31', locationId: null })).toEqual({
			from: '2026-04-01',
			to: '2027-03-31',
			locationId: null,
			counts: [],
			reportable: 0,
			caro: { yearEnd: '2027-03-31', applies: true, basis: 'applies', linePercent: 10 },
		});
	});

	it('lists no counts where CARO does not apply: a kind it never applies to, or a company within the dated limits', async () => {
		const period = { from: '2026-04-01', to: '2027-03-31', locationId: null };
		const proprietor = await build([[MARCH]], { kind: 'proprietorship' }).service.report(period);
		expect(proprietor).toMatchObject({
			counts: [],
			reportable: 0,
			caro: { applies: false, basis: 'not_a_company' },
		});
		const opc = await build([[MARCH]], { kind: 'private_limited_opc' }).service.report(period);
		expect(opc.caro).toMatchObject({ applies: false, basis: 'excluded_kind' });
		// ₹50 lakh paid up and ₹2 crore of sales the year before: a small company.
		const small = {
			'2027-03-31': { led_cap: -5_000_000_00, led_sales: -3_000_000_00 },
			'2026-03-31': { led_sales: -2_000_000_00 },
		};
		expect((await build([[MARCH]], { balances: small }).service.report(period)).caro).toMatchObject({
			basis: 'small_company',
		});
		// ₹2 crore paid up but within the private-company limits on reserves, borrowings and revenue? Not here: the
		// loan reached ₹1.5 crore on one day, so CARO applies.
		const middling = {
			'2027-03-31': { led_cap: -5_000_000_00, led_res: 6_000_000_00, led_sales: -5_000_000_00 },
			// ₹50 crore of sales the year before: no small company.
			'2026-03-31': { led_sales: -500_000_000_000 },
		};
		const lent = [{ date: '2026-09-01', debitPaise: 0, creditPaise: 1_500_000_000 }];
		expect((await build([[MARCH]], { balances: middling, loans: lent }).service.report(period)).caro).toMatchObject(
			{
				applies: true,
			},
		);
		expect((await build([[MARCH]], { balances: middling }).service.report(period)).caro).toMatchObject({
			applies: false,
			basis: 'private_within_limits',
		});
	});

	it('flags nothing where no line is in force, and reads a company with no profile as the contract’s default kind', async () => {
		const period = { from: '2026-04-01', to: '2027-03-31', locationId: null };
		const noLine = await build([[MARCH]], {
			caro: RS_CARO.filter((e) => e.key !== 'caro_inventory_discrepancy'),
		}).service.report(period);
		expect(noLine).toMatchObject({ reportable: 0, caro: { linePercent: null } });
		const { service } = build([[MARCH]]);
		(service as unknown as { company: unknown }).company = { getProfile: async () => null };
		expect((await service.report(period)).caro?.yearEnd).toBe('2027-03-31');
	});

	it('answers on the reports route with accounts.index', async () => {
		const caro = { report: vi.fn(async () => 'report') };
		const period = { from: '2026-04-01', to: '2027-03-31', locationId: null };
		expect(await new CaroStockController(caro as never).report(period)).toBe('report');
		expect(caro.report).toHaveBeenCalledWith(period);
		expect(new Reflector().get(PERMISSIONS_KEY, CaroStockController.prototype.report)).toEqual(['accounts.index']);
		expect(Reflect.getMetadata('controllers', ReportsModule)).toContain(CaroStockController);
		expect(Reflect.getMetadata('providers', ReportsModule)).toContain(CaroStockService);
	});
});
