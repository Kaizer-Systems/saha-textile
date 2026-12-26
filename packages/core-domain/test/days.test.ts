import { describe, expect, it } from 'vitest';

import {
	INDIA_TIME_ZONE,
	addDays,
	addMonths,
	dayAfter,
	dayBefore,
	dayOfMonth,
	daysBetween,
	daysInMonth,
	firstMomentAfter,
	firstMomentOf,
	lastMomentOf,
	indiaClockOf,
	indiaStampOf,
	indiaMoment,
	isRealDay,
	dayMonthYear,
	readDayMonthYear,
	istDay,
	istDayBounds,
	monthEnd,
	monthPlus,
	todayInIndia,
	wholeYear,
	yearBefore,
} from '../src/days/days';

import { onEveryClock } from './every-zone';

/** A moment, its day in India and what a clock in India reads. */
const MOMENTS: readonly [what: string, moment: string, day: string, clock: string][] = [
	['the last second of the books year', '2027-03-31T18:29:59.999Z', '2027-03-31', '23:59'],
	['the first moment of the next', '2027-03-31T18:30:00.000Z', '2027-04-01', '00:00'],
	['05:29 in India, still the day before in UTC', '2027-03-31T23:59:59.999Z', '2027-04-01', '05:29'],
	['05:30 in India, the same day in UTC', '2027-04-01T00:00:00.000Z', '2027-04-01', '05:30'],
	['the last second of the calendar year', '2026-12-31T18:29:59.999Z', '2026-12-31', '23:59'],
	['the first moment of the new year', '2026-12-31T18:30:00.000Z', '2027-01-01', '00:00'],
	['26 December, just after midnight', '2026-12-25T18:30:00.000Z', '2026-12-26', '00:00'],
	['26 December, its last second', '2026-12-26T18:29:59.000Z', '2026-12-26', '23:59'],
	['the last second of 28 February in a year without a 29th', '2027-02-28T18:29:59.000Z', '2027-02-28', '23:59'],
	['1 March after it', '2027-02-28T18:30:00.000Z', '2027-03-01', '00:00'],
	['29 February', '2028-02-28T18:30:00.000Z', '2028-02-29', '00:00'],
	['1 March of a leap year', '2028-02-29T18:30:00.000Z', '2028-03-01', '00:00'],
	['New York skips an hour', '2027-03-14T07:00:00.000Z', '2027-03-14', '12:30'],
	['New York has an hour twice', '2027-11-07T06:00:00.000Z', '2027-11-07', '11:30'],
	['London skips an hour', '2027-03-28T01:00:00.000Z', '2027-03-28', '06:30'],
	['London has an hour twice', '2027-10-31T01:00:00.000Z', '2027-10-31', '06:30'],
	['Sydney has an hour twice', '2027-04-03T16:00:00.000Z', '2027-04-03', '21:30'],
	['Sydney skips an hour', '2027-10-02T16:00:00.000Z', '2027-10-02', '21:30'],
	['Lord Howe goes back half an hour', '2027-04-03T15:00:00.000Z', '2027-04-03', '20:30'],
];

onEveryClock(() => {
	it.each(MOMENTS)('%s', (_what, moment, day, clock) => {
		expect(istDay(moment)).toBe(day);
		expect(istDay(new Date(moment))).toBe(day);
		expect(todayInIndia(new Date(moment))).toBe(day);
		expect(indiaClockOf(moment)).toBe(clock);
		expect(indiaStampOf(moment).slice(0, 16)).toBe(`${day} ${clock}`);
		expect(indiaStampOf(new Date(moment))).toHaveLength(19);
		// The moment lies in its own day and in no other.
		const at = new Date(moment).toISOString();
		expect(firstMomentOf(day) <= at && at < firstMomentAfter(day)).toBe(true);
		expect(indiaMoment(day, clock) <= at).toBe(true);
		// The same answer as the zone's own data gives.
		expect(new Intl.DateTimeFormat('en-CA', { timeZone: INDIA_TIME_ZONE }).format(new Date(moment))).toBe(day);
	});

	it('a moment sent from a clock that has an hour twice or never is still one moment', () => {
		// 01:30 in New York on 7 November 2027, once in summer time and once an hour later.
		expect(indiaClockOf('2027-11-07T01:30:00-04:00')).toBe('11:00');
		expect(indiaClockOf('2027-11-07T01:30:00-05:00')).toBe('12:00');
		// 31 March, 15:00 in New York is already 1 April in India, and 31 March in Pago Pago is too.
		expect(istDay('2027-03-31T15:00:00-04:00')).toBe('2027-04-01');
		expect(istDay('2027-03-31T12:00:00-11:00')).toBe('2027-04-01');
		// 1 April at 04:00 in Kiritimati is still 31 March in India.
		expect(istDay('2027-04-01T04:00:00+14:00')).toBe('2027-03-31');
	});

	it('every day of two years, one of them a leap year, ends where the next begins and is counted once', () => {
		let day = '2027-01-01';
		for (let n = 0; n < 731; n += 1) {
			const next = dayAfter(day);
			expect(firstMomentAfter(day)).toBe(firstMomentOf(next));
			expect(istDay(firstMomentOf(day))).toBe(day);
			expect(istDay(lastMomentOf(day))).toBe(day);
			expect(Date.parse(lastMomentOf(day)) + 1).toBe(Date.parse(firstMomentAfter(day)));
			expect(dayBefore(next)).toBe(day);
			expect(daysBetween('2027-01-01', day)).toBe(n);
			expect(addDays('2027-01-01', n)).toBe(day);
			day = next;
		}
		expect(day).toBe('2029-01-01');
	});

	it('gives today by the clock when it is asked nothing', () => {
		expect([istDay(new Date(Date.now() - 1000)), istDay(new Date())]).toContain(todayInIndia());
	});
});

describe('days', () => {
	it('bounds a run of days by its first moment and the first moment after it', () => {
		expect(istDayBounds('2027-03-31', '2027-04-01')).toEqual([
			'2027-03-30T18:30:00.000Z',
			'2027-04-01T18:30:00.000Z',
		]);
		expect(indiaMoment('2027-04-01', '08:15')).toBe('2027-04-01T02:45:00.000Z');
	});

	it('counts days back and forth', () => {
		expect(daysBetween('2028-02-28', '2028-03-01')).toBe(2);
		expect(daysBetween('2027-02-28', '2027-03-01')).toBe(1);
		expect(daysBetween('2027-04-01', '2027-03-31')).toBe(-1);
		expect(daysBetween('2027-04-01', '2028-03-31')).toBe(365);
		expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
	});

	it.each([
		['2027-02', '2027-02-28'],
		['2028-02', '2028-02-29'],
		['2028-02-10', '2028-02-29'],
		['2100-02', '2100-02-28'],
		['2027-04-30', '2027-04-30'],
		['2026-12', '2026-12-31'],
	])('the month of %s ends on %s', (month, end) => {
		expect(monthEnd(month)).toBe(end);
	});

	it.each([
		['2027-12', 1, '2028-01'],
		['2027-01', -1, '2026-12'],
		['2027-01', -13, '2025-12'],
		['2027-04', 0, '2027-04'],
	])('%s and %i months is %s', (month, count, then) => {
		expect(monthPlus(month, count)).toBe(then);
	});

	it.each([
		['2027-01-31', 1, '2027-02-28'],
		['2028-01-31', 1, '2028-02-29'],
		['2027-01-29', 1, '2027-02-28'],
		['2027-03-31', -1, '2027-02-28'],
		['2027-10-31', 1, '2027-11-30'],
		['2027-02-28', 1, '2027-03-28'],
		['2028-02-29', 12, '2029-02-28'],
		['2028-02-29', 48, '2032-02-29'],
		['2026-12-26', 1, '2027-01-26'],
	])('%s and %i months is %s', (day, months, then) => {
		expect(addMonths(day, months)).toBe(then);
	});

	it('counts the days of a month, from the month or a day in it', () => {
		expect(['2027-01', '2027-02', '2027-04', '2028-02', '2100-02'].map(daysInMonth)).toEqual([31, 28, 30, 29, 28]);
		expect(daysInMonth('2028-02-10')).toBe(29);
	});

	it('takes a day of a month by its number, or the month’s last day', () => {
		expect(dayOfMonth('2027-04', 31)).toBe('2027-04-30');
		expect(dayOfMonth('2027-02', 29)).toBe('2027-02-28');
		expect(dayOfMonth('2028-02-10', 29)).toBe('2028-02-29');
		expect(dayOfMonth('2028-12', 7)).toBe('2028-12-07');
	});

	it.each([
		['2028-02-29', true],
		['2027-02-28', true],
		['2027-12-31', true],
		['2027-02-29', false],
		['2027-02-31', false],
		['2027-04-31', false],
		['2027-04-00', false],
		['2027-00-10', false],
		['2027-13-01', false],
		['2027-4-1', false],
		['2027-04-01T00:00:00Z', false],
		['', false],
	])('%s is a day of the calendar: %s', (text, real) => {
		expect(isRealDay(text)).toBe(real);
	});

	it.each([
		['2029-02-28', '2028-02-29'],
		['2028-02-29', '2027-02-28'],
		['2028-02-28', '2027-02-28'],
		['2028-02-15', '2027-02-15'],
		['2027-03-31', '2026-03-31'],
	])('a year before %s is %s', (day, before) => {
		expect(yearBefore(day)).toBe(before);
	});

	it.each([
		['2025-04-01', '2026-03-31', true],
		['2025-12-01', '2026-11-30', true],
		['2026-01-16', '2027-01-15', true],
		['2027-03-01', '2028-02-29', true],
		['2028-03-01', '2029-02-28', true],
		['2027-03-01', '2028-02-28', false],
		['2026-04-01', '2026-05-02', false],
		['2025-04-01', '2027-03-31', false],
	])('%s to %s is one whole year: %s', (from, to, whole) => {
		expect(wholeYear(from, to)).toBe(whole);
	});
});

describe('a day written day first, as the Government’s portals write it', () => {
	it('is written with a dash or a slash, and read back from either', () => {
		expect([dayMonthYear('2028-02-29', '-'), dayMonthYear('2026-04-01', '/')]).toEqual([
			'29-02-2028',
			'01/04/2026',
		]);
		expect([readDayMonthYear('29-02-2028'), readDayMonthYear('01/04/2026')]).toEqual(['2028-02-29', '2026-04-01']);
	});

	it.each(['29-02-2027', '04/13/2026', '31-04-2026', '00-01-2026', '1-4-2026', '2026-04-01', '01-04-26', ''])(
		'is no day when the calendar has none, or it is written otherwise: "%s"',
		(text) => {
			expect(readDayMonthYear(text)).toBeNull();
		},
	);
});
