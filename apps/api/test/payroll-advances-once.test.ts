import type { Employee } from '@saha-textile/contracts';
import { advanceAskedElsewhere, advanceFromPay, advanceSchedule } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { HEAD, NOW, countedBooks, memoryStores, payrollDesk, person, sheetOf, step } from './payroll-desk';

/** One advance is recovered by one run: months prepared before an earlier one is posted ask only for what is left. */

const MONTHS = ['2026-10', '2026-11', '2026-12'] as const;
const refusal = (code: string) => ({ response: { message: code } });

function desk(priya: Partial<Employee>) {
	const people = [person('emp_priya', { name: 'Priya', ...priya })];
	const stores = memoryStores(
		people,
		MONTHS.map((month) => sheetOf(month, people)),
	);
	const books = countedBooks();
	const payroll = payrollDesk({ stores, books });
	const asked = async (month: string) => (await stores.runs.get(month))?.rows[0]?.advancePaise;
	const due = async () => (await stores.employees.get('emp_priya'))?.advanceDueINR;
	return { payroll, stores, books, asked, due };
}

describe('what other months’ runs already ask of an advance', () => {
	const run = (month: string, status: 'draft' | 'approved' | 'posted' | 'paid', advancePaise: number) => ({
		month,
		status,
		rows: [
			{ employeeId: 'a', advancePaise },
			{ employeeId: 'b', advancePaise: 7 },
		],
	});
	it.each([
		['an earlier draft', [run('2026-10', 'draft', 100)], 100],
		['an earlier approved run', [run('2026-10', 'approved', 100)], 100],
		[
			'a posted run, which has taken it off already',
			[run('2026-10', 'posted', 100), run('2026-09', 'paid', 100)],
			0,
		],
		['a later draft, approved after this one', [run('2026-12', 'draft', 100)], 0],
		['a later approved run', [run('2026-12', 'approved', 100)], 100],
		['the month itself', [run('2026-11', 'draft', 100)], 0],
		['several', [run('2026-09', 'approved', 100), run('2026-10', 'draft', 30)], 130],
	])('%s', (_, runs, paise) => {
		expect(advanceAskedElsewhere('a', '2026-11', runs)).toBe(paise);
	});
});

describe('two months prepared before the first is posted', () => {
	it.each([
		// due, a month, October, November, December
		[1_000, 1_000, [1_000, 0, 0]],
		[1_500, 1_000, [1_000, 500, 0]],
		[5_000, 1_000, [1_000, 1_000, 1_000]],
		[0, 1_000, [0, 0, 0]],
	])('₹%i due at ₹%i a month is asked for once', async (advanceDueINR, advancePerMonthINR, months) => {
		const { payroll, books, asked, due } = desk({ advanceDueINR, advancePerMonthINR });
		for (const month of MONTHS) await payroll.prepare(month, NOW);
		expect(await Promise.all(MONTHS.map(asked))).toEqual(months.map((inr) => inr * 100));
		for (const month of MONTHS) await step(payroll, month, 'approved');
		for (const month of MONTHS) await step(payroll, month, 'posted');
		const taken = months.reduce((sum, inr) => sum + inr, 0);
		expect(await due()).toBe(advanceDueINR - taken);
		expect(books.balance('led_advance')).toBe(0 - taken * 100);
	});

	it('a later month prepared first is out of date once the earlier month asks for the same advance', async () => {
		const { payroll, asked } = desk({ advanceDueINR: 1_000, advancePerMonthINR: 1_000 });
		await payroll.prepare('2026-11', NOW);
		await payroll.prepare('2026-10', NOW);
		expect([await asked('2026-10'), await asked('2026-11')]).toEqual([100_000, 100_000]);
		await expect(step(payroll, '2026-11', 'approved')).rejects.toMatchObject(refusal('payroll_prepare_again'));
		await payroll.prepare('2026-11', NOW);
		expect(await asked('2026-11')).toBe(0);
		await step(payroll, '2026-11', 'approved');
		await step(payroll, '2026-10', 'approved');
	});
});

describe('a part to be repaid in cash', () => {
	it.each([
		// due, of it in cash, a payroll may take
		[1_000, undefined, 100_000],
		[1_000, 0, 100_000],
		[1_000, 400, 60_000],
		[1_000, 1_000, 0],
		[1_500.5, 500.25, 100_025],
	])('of ₹%f due with ₹%f in cash, a payroll may take %i paise', (advanceDueINR, repayInCashINR, paise) => {
		expect(advanceFromPay({ advanceDueINR, repayInCashINR })).toBe(paise);
	});

	it('is never asked for by a run, in the month they leave either, and stays due', async () => {
		const { payroll, asked, due } = desk({
			advanceDueINR: 1_500,
			repayInCashINR: 600,
			advancePerMonthINR: 500,
			leftOn: '2026-11-30',
		});
		for (const month of ['2026-10', '2026-11']) await payroll.prepare(month, NOW);
		expect([await asked('2026-10'), await asked('2026-11')]).toEqual([50_000, 40_000]);
		for (const month of ['2026-10', '2026-11']) {
			await step(payroll, month, 'approved');
			await step(payroll, month, 'posted');
		}
		expect(await due()).toBe(600);
	});

	it('the schedule plans what a payroll takes, after what was received back', () => {
		const rows = advanceSchedule({
			given: [{ month: '2026-10', paise: 300_000 }],
			recovered: { '2026-10': 50_000 },
			postedThrough: '2026-10',
			perMonthPaise: 50_000,
			// Received back ₹400; ₹2,100 left, ₹1,300 of it in cash.
			settledPaise: 40_000,
			inCashPaise: 130_000,
		});
		expect(rows.map((r) => [r.month, r.recoveredPaise, r.leftPaise, r.how])).toEqual([
			['2026-10', 50_000, 250_000, 'payroll'],
			['2026-11', 50_000, 160_000, 'planned'],
			['2026-12', 30_000, 130_000, 'planned'],
			['2027-01', 0, 130_000, 'none'],
		]);
	});
});

describe('never more than is due', () => {
	it('refuses a payslip typed to take more than is due, and lowering what is due under an approved run', async () => {
		const { payroll, stores, due } = desk({ advanceDueINR: 1_000, advancePerMonthINR: 400 });
		await payroll.prepare('2026-10', NOW);
		const draft = (await stores.runs.get('2026-10')) as NonNullable<Awaited<ReturnType<typeof stores.runs.get>>>;
		const row = draft.rows[0] as (typeof draft.rows)[number];
		// Typed on the payslip: ₹1,200 of an advance with ₹1,000 due.
		const byRules = {
			headsPaise: { ...(row.headsPaise ?? {}) },
			grossPaise: row.grossPaise,
			pfEmployeePaise: row.pfEmployeePaise,
			pfEmployerPaise: row.pfEmployerPaise,
			esiEmployeePaise: row.esiEmployeePaise,
			esiEmployerPaise: row.esiEmployerPaise,
			ptPaise: row.ptPaise,
			tdsPaise: row.tdsPaise,
			advancePaise: row.advancePaise,
			netPaise: row.netPaise,
		};
		await stores.runs.save(
			{
				...draft,
				rows: [
					{
						...row,
						byRules,
						edits: {
							heads: {},
							added: [],
							deductions: { advance: 120_000 },
							reasons: { advance: 'asked' },
						},
					},
				],
			},
			draft.version,
		);
		await payroll.prepare('2026-10', NOW);
		await expect(step(payroll, '2026-10', 'approved')).rejects.toMatchObject({
			response: {
				message: 'payroll_advance_over',
				issues: [{ params: { name: 'Priya', askedINR: 1_200, dueINR: 1_000 } }],
			},
		});
		expect((await stores.runs.get('2026-10'))?.status).toBe('draft');

		const other = desk({ advanceDueINR: 1_000, advancePerMonthINR: 400 });
		await other.payroll.prepare('2026-10', NOW);
		await step(other.payroll, '2026-10', 'approved');
		const {
			id: _i,
			createdAt: _c,
			updatedAt: _u,
			...edit
		} = (await other.stores.employees.get('emp_priya')) as Employee;
		await expect(
			other.payroll.updateEmployee('emp_priya', { ...edit, advanceDueINR: 300 }, NOW, HEAD),
		).rejects.toMatchObject({
			response: { message: 'employee_advance_in_run', issues: [{ params: { month: '2026-10', askedINR: 400 } }] },
		});
		await other.payroll.updateEmployee('emp_priya', { ...edit, advanceDueINR: 400 }, NOW, HEAD);
		await step(other.payroll, '2026-10', 'posted');
		expect(await other.due()).toBe(0);
		expect(await due()).toBe(1_000);
	});

	it('an undone posting gives back exactly what it took, and posting again takes it once', async () => {
		const { payroll, stores, books, due } = desk({ advanceDueINR: 1_500.5, advancePerMonthINR: 1_000 });
		await payroll.prepare('2026-10', NOW);
		await step(payroll, '2026-10', 'approved');
		await step(payroll, '2026-10', 'posted');
		expect(await due()).toBe(500.5);
		const version = (await stores.runs.get('2026-10'))?.version ?? 0;
		await payroll.undoPosting('2026-10', { reason: 'wrong month', version }, HEAD, NOW);
		expect([await due(), books.balance('led_advance')]).toEqual([1_500.5, 0]);
		// Still the approved run's: the next month asks only for the rest.
		await payroll.prepare('2026-11', NOW);
		expect((await stores.runs.get('2026-11'))?.rows[0]?.advancePaise).toBe(50_000);
		await step(payroll, '2026-10', 'posted');
		expect([await due(), books.balance('led_advance')]).toEqual([500.5, -100_000]);
	});
});
