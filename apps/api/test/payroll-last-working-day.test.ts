import type { AttendanceDay, CalendarDay, Employee, PayrollRun } from '@saha-textile/contracts';
import { salaryTdsDeductions } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { AttendanceDaysService, blankDay } from '../src/payroll/attendance-days';
import { BUILT_IN_PAYROLL_RULES, rulesOf } from '../src/payroll/payroll-rules.service';
import { countedBooks, HEAD, memoryStores, payrollDesk, person, sheetOf } from './payroll-desk';
import { inSteps } from './steps';

/**
 * Salaries booked and paid on the last working day of a month that ends on closed days (date rules, version 2, "Salary
 * day"): allowed once every day left is closed for everybody on the run, each by their own calendar. The entry carries
 * the day it is booked on, so the salary stays in its month and nothing in the books lies ahead.
 *
 * January 2027 ends on a Sunday, the 31st. November 2026 ends on Sunday the 29th and Monday the 30th.
 */
const at = (day: string, clock = '12:30') => new Date(`${day}T${clock}:00+05:30`);
const week = (...closed: number[]) => [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open: !closed.includes(day) }));
/** The Barasat shop shuts on Sundays; the Hatibagan one is open every day. */
const BARASAT = { id: 'loc_bar', name: 'Barasat', stateCode: '19', active: true, hours: week(0) };
const HATIBAGAN = { id: 'loc_shop', name: 'Hatibagan', stateCode: '19', active: true, hours: week() };
const SHUT_SUNDAYS = { ...HATIBAGAN, hours: week(0) };

const ASHA = person('asha');
const BINA = person('bina');
const RAFIQ = person('rafiq', { locationId: 'loc_shop' });

interface Setting {
	month?: string;
	people?: Employee[];
	/** The register, when somebody on the run is no longer in it. */
	register?: Employee[];
	locations?: object[];
	holidays?: { day: string; name: string; locationId: string | null }[];
	shifts?: object[];
	marked?: Partial<CalendarDay>[];
	days?: AttendanceDay[];
}

function setup(set: Setting = {}) {
	const { month = '2027-01', people = [ASHA, BINA], locations = [BARASAT, HATIBAGAN], days = [] } = set;
	const built = rulesOf(BUILT_IN_PAYROLL_RULES);
	const rules = {
		...built,
		shifts: (set.shifts ?? []) as typeof built.shifts,
		states: built.states.map((state) => ({ ...state, holidays: set.holidays ?? [] })),
	};
	const attendance = new AttendanceDaysService(
		{
			month: async (_month: string, { employeeIds }: { employeeIds: string[] }) =>
				days.filter((day) => employeeIds.includes(day.employeeId)),
		} as never,
		{ list: async () => set.register ?? people } as never,
		{ list: async () => locations } as never,
		{ forMonth: async () => rules } as never,
		null as never,
		null as never,
		inSteps,
		null,
		null,
		{ month: async () => set.marked ?? [] } as never,
	);
	const stores = memoryStores(people, [sheetOf(month, people)]);
	const books = countedBooks();
	const desk = payrollDesk({ stores, books, rules, more: [null, attendance] });
	const run = async () => (await stores.runs.get(month)) as PayrollRun;
	const step = async (write: object, now: Date) =>
		desk.step(
			month,
			{ bankLedgerId: null, paidOn: null, version: (await run()).version, ...write } as never,
			HEAD,
			now,
		);
	return {
		books,
		run,
		/** Publish, as its page sends it: approved, then posted. */
		publish: async (now: Date) => {
			await step({ to: 'approved', publish: { keepFigures: [] } }, now);
			return step({ to: 'posted' }, now);
		},
		post: (now: Date) => step({ to: 'posted' }, now),
		pay: (paidOn: string, now: Date) => step({ to: 'paid', bankLedgerId: 'led_bank', paidOn }, now),
		undo: async (reason: string, now: Date) =>
			desk.undoPosting(month, { version: (await run()).version, reason } as never, HEAD, now),
		/** Why the draft can't be published on a day; null when it can. */
		hold: async (day: string) => {
			await desk.prepare(month, at(day));
			return (await desk.getRun(month, HEAD, at(day)))?.postHold?.code ?? null;
		},
		entries: () => [...books.entries.values()].map(({ idempotencyKey, date }) => [idempotencyKey, date]),
	};
}
const NOT_OVER = 'payroll_month_not_over';

describe('a month that ends on a closed day', () => {
	it('is booked and paid on Saturday, the entry on that day and the salary in its month', async () => {
		const { hold, publish, pay, books, entries, run } = setup();
		// On Friday the Saturday, a working day, is still to come.
		expect(await hold('2027-01-29')).toBe(NOT_OVER);
		await expect(publish(at('2027-01-29'))).rejects.toMatchObject({
			response: { issues: [{ code: NOT_OVER, params: { month: '2027-01' } }] },
		});
		expect([await hold('2027-01-30'), books.entries.size]).toEqual([null, 0]);
		await publish(at('2027-01-30'));
		await pay('2027-01-30', at('2027-01-30', '18:00'));
		expect(entries()).toEqual([
			['payroll:2027-01', '2027-01-30'],
			['payrollPay:2027-01', '2027-01-30'],
		]);
		expect(await run()).toMatchObject({ status: 'paid', paidOn: '2027-01-30' });
		// ₹20,000 each less West Bengal's professional tax of ₹130: owed on Saturday, and paid the same day.
		expect([books.balance('led_bank'), books.balance('led_salaries_and_wages')]).toEqual([-39_740_00, 40_000_00]);
		expect(books.balance('led_salary_payable')).toBe(0);
	});

	it('carries its last day from that day on, as every month does', async () => {
		const { hold, publish, entries } = setup();
		await hold('2027-01-31');
		await publish(at('2027-01-31', '00:01'));
		expect(entries()).toEqual([['payroll:2027-01', '2027-01-31']]);
	});

	it('undone on Saturday and booked again in February, carries its last day', async () => {
		const { hold, publish, undo, post, entries, books } = setup();
		await hold('2027-01-30');
		await publish(at('2027-01-30'));
		await undo('An advance was forgotten', at('2027-01-30', '15:00'));
		expect(books.undone).toEqual(['payroll:2027-01']);
		await post(at('2027-02-02'));
		expect(entries()).toEqual([
			['payroll:2027-01', '2027-01-30'],
			['payroll:2027-01:1', '2027-01-31'],
		]);
		expect(books.balance('led_salaries_and_wages')).toBe(40_000_00);
	});

	it('is never booked before the month itself has begun', async () => {
		const closed = Array.from({ length: 31 }, (_, i) => ({
			locationId: 'loc_bar',
			day: `2027-01-${String(i + 1).padStart(2, '0')}`,
			kind: 'closed' as const,
			reason: 'Rebuilding',
			paid: true,
		}));
		const { hold } = setup({ marked: closed });
		expect([await hold('2026-12-31'), await hold('2027-01-01')]).toEqual([NOT_OVER, null]);
	});
});

describe('a shop that pays on the 2nd or the 5th of the next month', () => {
	it('books the salary in the month worked and the payment on its own day, and owes it in between', async () => {
		for (const paidOn of ['2027-02-02', '2027-02-05']) {
			const { hold, publish, pay, entries, books, run } = setup();
			await hold('2027-02-01');
			await publish(at('2027-02-01'));
			expect(books.balance('led_salary_payable')).toBe(-39_740_00);
			await pay(paidOn, at(paidOn));
			expect(entries()).toEqual([
				['payroll:2027-01', '2027-01-31'],
				['payrollPay:2027-01', paidOn],
			]);
			expect([books.balance('led_salary_payable'), books.balance('led_bank')]).toEqual([0, -39_740_00]);
			expect(await run()).toMatchObject({ month: '2027-01', status: 'paid', paidOn });
			// The tax of the month worked, whatever day it is paid.
			const taxed = { ...(await run()), rows: (await run()).rows.map((row) => ({ ...row, tdsPaise: 500_00 })) };
			expect(salaryTdsDeductions([taxed], () => '392')).toEqual([
				{ date: '2027-01-01', code: '392', amountINR: 1_000, reversed: false },
			]);
		}
	});
});

describe('every day left is closed for everybody on the run, by their own calendar', () => {
	const on30th = (set: Setting) => setup(set).hold('2027-01-30');

	it('waits while one of two shops is open on the Sunday, and goes when both are shut', async () => {
		const people = [ASHA, RAFIQ];
		expect(await on30th({ people })).toBe(NOT_OVER);
		expect(await on30th({ people, locations: [BARASAT, SHUT_SUNDAYS] })).toBeNull();
		// The company shuts the Hatibagan shop for that one day.
		const shut = {
			locationId: 'loc_shop',
			day: '2027-01-31',
			kind: 'closed' as const,
			reason: 'Repairs',
			paid: true,
		};
		expect(await on30th({ people, marked: [shut] })).toBeNull();
	});

	it('goes over a weekly off followed by a holiday, on either of the last days before them', async () => {
		const month = '2026-11';
		const holidays = [{ day: '2026-11-30', name: 'A holiday of the State', locationId: null }];
		const { hold, publish, entries } = setup({ month, holidays });
		// Friday the 27th, with the Saturday to come; Saturday; and Sunday, with only the holiday left.
		expect([await hold('2026-11-27'), await hold('2026-11-28'), await hold('2026-11-29')]).toEqual([
			NOT_OVER,
			null,
			null,
		]);
		await publish(at('2026-11-28'));
		expect(entries()).toEqual([['payroll:2026-11', '2026-11-28']]);
		// Without the holiday Monday is a day of work.
		expect(await setup({ month }).hold('2026-11-28')).toBe(NOT_OVER);
	});

	it('waits for an extra working day, also for those who have it off', async () => {
		const extra = {
			locationId: 'loc_bar',
			day: '2027-01-31',
			kind: 'extra' as const,
			reason: 'Stock count',
			paid: true,
		};
		expect(await on30th({ marked: [extra] })).toBe(NOT_OVER);
	});

	it('reads the person’s own times, days and last day before the shop’s', async () => {
		const shift = { start: '10:00', end: '19:00', fullDayHours: 8, graceMinutes: 0 };
		// Bina's own week has Monday off, so she works that Sunday, unless she has left by then.
		const bina = person('bina', { shift: { ...shift, weeklyOff: [1] } });
		expect(await on30th({ people: [ASHA, bina] })).toBe(NOT_OVER);
		expect(await on30th({ people: [ASHA, { ...bina, leftOn: '2027-01-30' }] })).toBeNull();
		// Rafiq's shop is open; his own times have Sundays off.
		expect(await on30th({ people: [{ ...RAFIQ, shift: { ...shift, weeklyOff: [0] } }] })).toBeNull();
		// A day off set for him that day is a closed day; leave isn't, he takes it from a day of work.
		const set = (status: AttendanceDay['status'], leaveKey: string | null = null) => [
			{ ...blankDay(RAFIQ, '2027-01-31'), status, leaveKey, changedBy: 'adm_manager' },
		];
		expect(await on30th({ people: [RAFIQ], days: set('weekly_off') })).toBeNull();
		expect(await on30th({ people: [RAFIQ], days: set('leave', 'CL') })).toBe(NOT_OVER);
	});

	it('goes where Sunday is set as the weekly off, and waits where nobody has set it', async () => {
		const { hours: _hours, ...unset } = BARASAT;
		expect(await on30th({ locations: [BARASAT] })).toBeNull();
		// The attendance takes this shop's Sundays off too; the run doesn't build on what nobody has said.
		expect(await on30th({ locations: [unset] })).toBe(NOT_OVER);
		const shift = { start: '10:00', end: '19:00', fullDayHours: 8, graceMinutes: 0, weeklyOff: [0] };
		expect(await on30th({ locations: [unset], shifts: [{ ...shift, locationId: 'loc_shop' }] })).toBe(NOT_OVER);
		expect(await on30th({ locations: [unset], shifts: [{ ...shift, locationId: 'loc_bar' }] })).toBeNull();
		// Somebody on the run who isn't in the register.
		expect(await on30th({ register: [ASHA] })).toBe(NOT_OVER);
	});
});
