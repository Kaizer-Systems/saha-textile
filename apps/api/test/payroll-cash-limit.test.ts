import { CASH_NOT_DEDUCTIBLE, type CashOverLimitPick, type PayrollAdvance } from '@saha-textile/contracts';
import { CASH_EXCEPTIONS, entriesInForce, type CashPaid } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { CashPayments } from '../src/cash/cash-payments';
import { PayrollAdvancesService } from '../src/payroll/payroll-advances.service';
import { HEAD, countedBooks, memoryStores, payrollDesk, person, sheetOf, step } from './payroll-desk';

/**
 * Audit A-70 for staff: salaries, a bonus and an advance paid in cash are judged by the day's limit on cash to one
 * person, asked about once for everyone above it, and leave a box at a location the person paying works at.
 */
const MONTH = '2026-10';
const NOW = new Date('2026-11-05T06:00:00.000Z');
const LIMIT = 10_000;
const pay = (rupees: number) => ({
	structure: { basic: rupees, da: 0, hra: 0, special: 0, conveyance: 0, other: 0 },
	pfOn: false,
	esiOn: false,
});
const ASHA = person('emp_asha', { name: 'Asha Roy', pan: 'ABCDE1234F', ...pay(24_000) });
const BIMAL = person('emp_bimal', { name: 'Bimal Das', ...pay(30_000) });
const CHHAYA = person('emp_chhaya', { name: 'Chhaya Sen', ...pay(9_000) });

function desk(people = [ASHA, BIMAL, CHHAYA], paidToday: Partial<CashPaid>[] = [], works = ['loc_bar']) {
	const stores = memoryStores(people, [sheetOf(MONTH, people)]);
	const books = countedBooks();
	const turns: string[] = [];
	const cash = new CashPayments(
		{
			takeTurns: async (keys) => void turns.push(...keys),
			cashPaid: async () => paidToday as CashPaid[],
			boxes: async () => [{ ledgerId: 'led_box', locationId: 'loc_bar' }] as never,
		},
		{ findById: async () => null },
		{
			limitOn: async () => LIMIT,
			rulesOn: async (setCode: string, day: string) =>
				entriesInForce(CASH_EXCEPTIONS.entries, day).map((entry) => ({ entry, ref: { setCode, version: 1 } })),
		} as never,
		{ chart: books.ledger.chart } as never,
		{ access: async () => ({ all: false, locationIds: works }) } as never,
	);
	const payroll = payrollDesk({ stores, books, more: [null, null, null, null, null, null, null, cash] });
	const given: PayrollAdvance[] = [];
	const advances = new PayrollAdvancesService(
		stores.employees as never,
		{ list: async () => given, insert: async (advance: PayrollAdvance) => void given.push(advance) } as never,
		stores.runs as never,
		books.ledger as never,
		{ withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' }) } as never,
		cash,
	);
	const posted = async () => {
		await payroll.prepare(MONTH, NOW);
		await step(payroll, MONTH, 'approved', { now: NOW });
		return step(payroll, MONTH, 'posted', { now: NOW });
	};
	const paid = async (bankLedgerId: string, cashOverLimit: CashOverLimitPick | null = null) =>
		payroll.step(
			MONTH,
			{
				to: 'paid',
				version: (await payroll.getRun(MONTH))?.version ?? 0,
				bankLedgerId,
				paidOn: '2026-11-05',
				cashOverLimit,
			},
			HEAD,
			NOW,
		);
	return { stores, books, payroll, advances, given, turns, posted, paid };
}

describe('salaries paid in cash', () => {
	it('asks once for everyone above the limit, keeps the answer on their pay, and never pays twice', async () => {
		const { posted, paid, books, turns, payroll } = desk();
		const run = await posted();
		const net = Object.fromEntries(run.rows.map((row) => [row.employeeId, row.netPaise]));
		await expect(paid('led_box')).rejects.toMatchObject({
			response: {
				message: 'cash_payment_over_limit',
				issues: [
					{
						params: {
							payee: 'Asha Roy, Bimal Das',
							people: 2,
							day: '2026-11-05',
							limitINR: LIMIT,
							totalINR: (net['emp_bimal'] as number) / 100,
						},
					},
				],
			},
		});
		expect(books.balance('led_box')).toBe(0);
		// An exception that isn't on the day's list covers nobody.
		await expect(paid('led_box', 'no_such_exception')).rejects.toMatchObject({
			response: { message: 'cash_exception_not_offered' },
		});
		const done = await paid('led_box', CASH_NOT_DEDUCTIBLE);
		expect(done).toMatchObject({ status: 'paid', paidInCash: true });
		expect(done.rows.map((row) => [row.employeeId, row.cashOverLimit ?? null])).toEqual([
			['emp_asha', expect.objectContaining({ exception: null, limitINR: LIMIT, paidBeforeINR: 0 })],
			['emp_bimal', expect.objectContaining({ by: 'adm_head', at: NOW.toISOString() })],
			['emp_chhaya', null],
		]);
		expect(turns).toContain('payee:2026-11-05:employee:emp_asha');
		expect(turns).toContain('payee:2026-11-05:pan:ABCDE1234F');
		await expect(paid('led_box', CASH_NOT_DEDUCTIBLE)).rejects.toMatchObject({
			response: { message: 'payroll_wrong_step' },
		});
		const total = run.rows.reduce((sum, row) => sum + row.netPaise, 0);
		expect(books.balance('led_box')).toBe(-total);
		expect((await payroll.getRun(MONTH))?.status).toBe('paid');
	});

	it.each<[string, Partial<CashPaid>[], boolean]>([
		['within the limit by itself', [], false],
		[
			'above it with other cash of the day',
			[{ payee: { supplierId: null, pan: null, name: 'chhaya  sen' }, paise: 200_000 }],
			true,
		],
		[
			'another person’s cash that day',
			[{ payee: { supplierId: null, pan: null, name: 'Dola Pal' }, paise: 900_000 }],
			false,
		],
	])('counts the whole day for one person: %s', async (_what, paidToday, asked) => {
		const { posted, paid } = desk([CHHAYA], paidToday);
		await posted();
		if (asked)
			await expect(paid('led_box')).rejects.toMatchObject({ response: { message: 'cash_payment_over_limit' } });
		else expect((await paid('led_box')).rows[0]?.cashOverLimit).toBeUndefined();
	});

	it('asks nothing of salaries paid from a bank, and marks none of them as cash', async () => {
		const { posted, paid, turns } = desk();
		await posted();
		const done = await paid('led_bank');
		expect([done.status, done.paidInCash, done.rows.some((row) => row.cashOverLimit)]).toEqual([
			'paid',
			undefined,
			false,
		]);
		expect(turns).toEqual([]);
	});

	it('pays nobody from the cash box of a location the person paying doesn’t work at', async () => {
		const { posted, paid, advances, books } = desk(undefined, [], ['loc_shop']);
		await posted();
		await expect(paid('led_box', CASH_NOT_DEDUCTIBLE)).rejects.toMatchObject({
			response: { message: 'location_out_of_scope' },
		});
		await expect(advance(advances, 500)).rejects.toMatchObject({ response: { message: 'location_out_of_scope' } });
		expect(books.balance('led_box')).toBe(0);
	});
});

const advance = (
	advances: PayrollAdvancesService,
	amountINR: number,
	more: { ledgerId?: string; cashOverLimit?: string } = {},
) =>
	advances.give(
		'emp_asha',
		{
			amountINR,
			givenOn: '2026-11-05',
			ledgerId: 'led_box',
			perMonthINR: 1_000,
			note: 'Wedding',
			version: 0,
			...more,
		},
		HEAD,
		NOW,
	);

describe('an advance given in cash', () => {
	it.each<[string, number, string, string | undefined, { inCash: boolean; answered: boolean } | 'asked']>([
		['within the limit', 10_000, 'led_box', undefined, { inCash: true, answered: false }],
		['a rupee above it', 10_001, 'led_box', undefined, 'asked'],
		['above it, answered', 10_001, 'led_box', CASH_NOT_DEDUCTIBLE, { inCash: true, answered: true }],
		['above it from a bank', 50_000, 'led_bank', undefined, { inCash: false, answered: false }],
	])('%s', async (_what, amountINR, ledgerId, cashOverLimit, expected) => {
		const { advances, given } = desk();
		const giving = advance(advances, amountINR, { ledgerId, ...(cashOverLimit ? { cashOverLimit } : {}) });
		if (expected === 'asked') {
			await expect(giving).rejects.toMatchObject({ response: { message: 'cash_payment_over_limit' } });
			expect(given).toEqual([]);
			return;
		}
		await giving;
		expect(given.map((g) => ({ inCash: !!g.inCash, answered: !!g.cashOverLimit }))).toEqual([expected]);
	});
});
