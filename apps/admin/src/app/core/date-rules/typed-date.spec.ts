import { describe, expect, it } from 'vitest';

import { typedDate, type TypedAround } from './typed-date';

/** 26 December 2026; books from 1 April 2025, nothing after today. */
const past: TypedAround = { today: '2026-12-26', first: '2025-04-01', last: '2026-12-26' };
const free: TypedAround = { today: '2026-12-26', first: null, last: null };
const day = (text: string, around = past) => typedDate(text, 'day', around)?.value ?? null;

describe('a day typed by hand', () => {
	it('is read day first, in every common way of writing it', () => {
		for (const text of [
			'5/8/26',
			'05/08/2026',
			'05-08-2026',
			'5.8.2026',
			'5 8 2026',
			'2026-08-05',
			'2026/8/5',
			'5 Aug 2026',
			'5 aug 26',
			'5 August 2026',
			'5-Aug-2026',
			'05aug2026',
			'5 Aug, 2026',
			'5 augu 2026',
			'  5   Aug   2026 ',
		])
			expect([text, day(text)]).toEqual([text, '2026-08-05']);
	});

	it('is read back from the box’s own words, in English and in Bengali', () => {
		expect(day('Wed, 5 Aug 2026')).toBe('2026-08-05');
		expect(day('বুধ, 5 আগস্ট 2026')).toBe('2026-08-05');
		expect(day('৫/৮/২০২৬')).toBe('2026-08-05');
		expect(day('4 সেপ্টেম্বর 2026')).toBe('2026-09-04');
		expect(day('4 Sept 2026')).toBe('2026-09-04');
	});

	it('is nothing when the calendar has no such day, or the month could be two', () => {
		for (const text of [
			'',
			'31/2/2026',
			'29 Feb 2026',
			'5/13/2026',
			'5 Ju 2026',
			'5 Jux 2026',
			'soon',
			'5',
			'2026',
			'5/8/202',
			'0/5/2026',
			'5/0/2026',
		])
			expect([text, day(text)]).toEqual([text, null]);
		expect(day('29 Feb 2028')).toBe('2028-02-29');
	});

	it('takes a two-digit year as the latest inside the limits: a birth in 98 is 1998, in 08 it is 2008', () => {
		const birth = { today: '2026-12-26', first: null, last: '2012-12-26' };
		expect(day('03/05/98', birth)).toBe('1998-05-03');
		expect(day('03/05/08', birth)).toBe('2008-05-03');
		// Limits that couldn't be read: 1998, not 2098; and a plan of next year stays this century's.
		expect(day('03/05/98', free)).toBe('1998-05-03');
		expect(day('03/05/27', free)).toBe('2027-05-03');
		// Neither is inside: this century's, and the box says why it can't be used.
		expect(day('03/05/20')).toBe('2020-05-03');
	});

	it('takes a day with no year as the nearest such day that can be chosen', () => {
		expect(day('5 Aug')).toBe('2026-08-05');
		expect(day('5/8')).toBe('2026-08-05');
		// Typed in January, December is last year's.
		expect(day('28 Dec', { today: '2027-01-05', first: '2025-04-01', last: '2027-01-05' })).toBe('2026-12-28');
		// A plan is the next one.
		const plan = { today: '2026-12-26', first: '2026-12-26', last: '2027-12-26' };
		expect(day('5 Aug', plan)).toBe('2027-08-05');
		expect(day('5 Jan', plan)).toBe('2027-01-05');
		// The day after tomorrow is a slip to be told of, never quietly a day of last year.
		expect(day('28 Dec')).toBe('2026-12-28');
		expect(day('20 Jun', { today: '2026-12-26', first: '2026-12-01', last: '2026-12-26' })).toBe('2026-06-20');
	});
});

describe('a day and time typed by hand', () => {
	const moment = (text: string) => typedDate(text, 'moment', free);

	it('takes the time with the day, in twelve hours or twenty-four', () => {
		const at = (time: string) => ({ value: '2026-05-08', time });
		expect(moment('8 May 2026, 11:00 am')).toEqual(at('11:00'));
		expect(moment('8 May 2026 11.30 pm')).toEqual(at('23:30'));
		expect(moment('8/5/2026 11pm')).toEqual(at('23:00'));
		expect(moment('8/5/2026 12:15 a.m.')).toEqual(at('00:15'));
		expect(moment('2026-05-08T23:59')).toEqual(at('23:59'));
		expect(moment('8 May 2026 16:17')).toEqual(at('16:17'));
		expect(moment('Fri, 8 May 2026 · 11:00 am')).toEqual(at('11:00'));
	});

	it('leaves the time to the box when none is typed, and reads no impossible one', () => {
		expect(moment('8 May 2026')).toEqual({ value: '2026-05-08', time: null });
		for (const text of ['8 May 2026 25:00', '8 May 2026 13 pm', '8 May 2026 0 am', '8 May 2026 10:75', '11:00 am'])
			expect([text, moment(text)]).toEqual([text, null]);
	});
});

describe('a month or a financial year typed by hand', () => {
	it('is read in every common way of writing it', () => {
		for (const text of ['2026-05', '5/2026', '05-2026', 'May 2026', 'may 26', '05/26'])
			expect([text, typedDate(text, 'month', free)?.value]).toEqual([text, '2026-05']);
		for (const text of ['13/2026', 'Mayhem 2026', '2026', 'x'])
			expect([text, typedDate(text, 'month', free)]).toEqual([text, null]);
		for (const text of ['2026-27', '2026', '2026/27', '2026-2027'])
			expect([text, typedDate(text, 'year', free)?.value]).toEqual([text, '2026-27']);
		for (const text of ['2026-28', '26-27', 'x'])
			expect([text, typedDate(text, 'year', free)]).toEqual([text, null]);
	});
});
