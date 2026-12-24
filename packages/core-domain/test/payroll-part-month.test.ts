import { describe, expect, it } from 'vitest';

import {
	advanceAskedOf,
	advanceSchedule,
	broughtInMonths,
	monthsBeforeBooks,
	openingPayProblem,
	partOfMonth,
} from '../src';

const heads = (basic: number, hra = 0) => ({ basic, da: 0, hra, special: 0, conveyance: 0, other: 0 });
const month = (m: string, patch: Record<string, unknown> = {}) => ({
	month: m,
	heads: heads(20_000, 8_000.5),
	paidDays: 30,
	pfINR: 1_800,
	esiINR: 0,
	ptINR: 200,
	tdsINR: 1_000,
	bonusWagesINR: 7_000,
	bonusProvidedINR: 583,
	...patch,
});
const staff = { joinedOn: '2025-06-01', leftOn: null };

describe('someone employed for a part of a month (C-09)', () => {
	it('names the ends of their employment inside the month, and nothing for a whole month', () => {
		const table: [string, string, string | null, ReturnType<typeof partOfMonth>][] = [
			['2026-11', '2026-01-10', null, null],
			['2026-11', '2026-11-01', null, null],
			['2026-11', '2026-01-10', '2026-11-30', null],
			['2026-11', '2026-11-23', null, { joinedOn: '2026-11-23', leftOn: null }],
			['2026-11', '2026-01-10', '2026-11-15', { joinedOn: null, leftOn: '2026-11-15' }],
			['2026-11', '2026-11-05', '2026-11-25', { joinedOn: '2026-11-05', leftOn: '2026-11-25' }],
			// Left on the first day: one day's pay. Leaving in another month is not named in this one.
			['2026-11', '2026-01-10', '2026-11-01', { joinedOn: null, leftOn: '2026-11-01' }],
			['2026-11', '2026-01-10', '2026-12-15', null],
		];
		for (const [m, joinedOn, leftOn, expected] of table)
			expect(partOfMonth(m, { joinedOn, leftOn })).toEqual(expected);
	});

	it('asks the leaving month’s pay for everything still owed, and other months for the monthly amount', () => {
		const owes = { perMonthPaise: 1_000_00, duePaise: 4_500_00 };
		expect(advanceAskedOf('2026-11', { ...owes, leftOn: null })).toBe(1_000_00);
		expect(advanceAskedOf('2026-11', { ...owes, leftOn: '2026-12-05' })).toBe(1_000_00);
		expect(advanceAskedOf('2026-12', { ...owes, leftOn: '2026-12-05' })).toBe(4_500_00);
		expect(advanceAskedOf('2026-11', { leftOn: null, perMonthPaise: 1_000_00, duePaise: 250_00 })).toBe(250_00);
		// No monthly amount at all: only the leaving month asks for it.
		expect(advanceAskedOf('2026-12', { leftOn: '2026-12-05', perMonthPaise: 0, duePaise: 300_00 })).toBe(300_00);
	});

	it('plans the balance in the leaving month and nothing after it', () => {
		const given = [{ month: '2026-10', paise: 6_000_00 }];
		const plan = (leftOn: string | null, postedThrough: string | null = null, recovered = {}) =>
			advanceSchedule({ given, recovered, postedThrough, perMonthPaise: 1_000_00, leftOn }).map((r) => [
				r.month,
				r.recoveredPaise,
				r.leftPaise,
				r.how,
			]);
		expect(plan('2026-12-10')).toEqual([
			['2026-10', 1_000_00, 5_000_00, 'planned'],
			['2026-11', 1_000_00, 4_000_00, 'planned'],
			['2026-12', 4_000_00, 0, 'planned'],
		]);
		expect(plan(null)).toHaveLength(6);
		// The last pay recovered less than was owed (the limit on deductions): the rest stays due, and no plan follows.
		expect(plan('2026-11-10', '2026-11', { '2026-10': 1_000_00, '2026-11': 2_500_00 })).toEqual([
			['2026-10', 1_000_00, 5_000_00, 'payroll'],
			['2026-11', 2_500_00, 2_500_00, 'payroll'],
			['2026-12', 0, 2_500_00, 'none'],
		]);
	});
});

describe('pay from before the books start (GL-1)', () => {
	it('asks for the months of the financial year before the books start, and none when they start with the year', () => {
		expect(monthsBeforeBooks('2026-07-01')).toEqual({ year: '2026-27', months: ['2026-04', '2026-05', '2026-06'] });
		expect(monthsBeforeBooks('2027-01-01').months).toHaveLength(9);
		expect(monthsBeforeBooks('2027-04-01')).toEqual({ year: '2027-28', months: [] });
		expect(monthsBeforeBooks(null)).toEqual({ year: null, months: [] });
	});

	it('refuses a month outside the year before the books, one run here, and one the person was not employed in', () => {
		const facts: Parameters<typeof openingPayProblem>[1] = {
			booksStartOn: '2026-07-01',
			roll: staff,
			runMonths: new Set(),
		};
		const opening = (...months: ReturnType<typeof month>[]) => ({ year: '2026-27', months, note: 'Old payroll' });
		const table: [ReturnType<typeof opening>, Partial<typeof facts>, ReturnType<typeof openingPayProblem>][] = [
			[opening(month('2026-04'), month('2026-06')), {}, null],
			[opening(month('2026-07')), {}, 'opening_pay_before_books_only'],
			[opening(month('2026-03')), {}, 'opening_pay_before_books_only'],
			[{ ...opening(month('2026-04')), year: '2025-26' }, {}, 'opening_pay_before_books_only'],
			[opening(month('2026-04')), { booksStartOn: null }, 'opening_pay_before_books_only'],
			[opening(month('2026-06')), { runMonths: new Set(['2026-06']) }, 'opening_pay_month_run'],
			[opening(month('2026-04')), { roll: { joinedOn: '2026-05-10', leftOn: null } }, 'opening_pay_not_employed'],
			// Joined on 10 May: 22 days of it, so 23 paid days are too many.
			[opening(month('2026-05', { paidDays: 22 })), { roll: { joinedOn: '2026-05-10', leftOn: null } }, null],
			[
				opening(month('2026-05', { paidDays: 23 })),
				{ roll: { joinedOn: '2026-05-10', leftOn: null } },
				'opening_pay_not_employed',
			],
		];
		for (const [given, patch, expected] of table)
			expect(openingPayProblem(given, { ...facts, ...patch })).toBe(expected);
	});

	it('reads each month as a payroll row in paise, oldest first, never one a run here already pays', () => {
		const employee = {
			id: 'emp_1',
			name: 'Asha',
			locationId: 'loc_1',
			openingPay: [{ year: '2026-27', months: [month('2026-06'), month('2026-04')], note: 'Old payroll' }],
		};
		const all = broughtInMonths(employee, []);
		expect(all.map((m) => m.month)).toEqual(['2026-04', '2026-06']);
		expect(all[0]?.row).toMatchObject({
			employeeId: 'emp_1',
			locationId: 'loc_1',
			grossPaise: 28_000_50,
			headsPaise: { basic: 20_000_00, hra: 8_000_50 },
			pfEmployeePaise: 1_800_00,
			ptPaise: 200_00,
			tdsPaise: 1_000_00,
			netPaise: 25_000_50,
			bonusWagesPaise: 7_000_00,
			bonusPaise: 583_00,
			// Returned and paid from the old payroll: never counted here again.
			pfWagesPaise: 0,
			pfEmployerPaise: 0,
			esiEmployerPaise: 0,
		});
		const row = all[0]?.row;
		if (!row) throw new Error('the month is there');
		expect(broughtInMonths(employee, [{ month: '2026-04', rows: [row] }]).map((m) => m.month)).toEqual(['2026-06']);
		// A run that does not pay this person takes nothing away.
		const other = { ...row, employeeId: 'emp_2' };
		expect(broughtInMonths(employee, [{ month: '2026-04', rows: [other] }])).toHaveLength(2);
		expect(broughtInMonths({ ...employee, openingPay: undefined }, [])).toEqual([]);
	});
});
