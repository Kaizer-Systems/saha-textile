import { afterEach, describe, expect, it, vi } from 'vitest';

import { codeHistoryQuerySchema } from './code.js';
import {
	dayPlus,
	dayPlusMonths,
	INDIA_TIME_ZONE,
	indiaClock,
	indiaDay,
	indiaDayEnd,
	indiaDayStart,
	indiaIso,
	indiaWords,
	isRealDay,
	todayInIndia,
} from './india-time.js';
import * as shop from '../../core-domain/src/days/days';

/** Both sides of India's midnight, the year's and the leap day's, and the hours London and New York change their clocks. */
const MOMENTS = [
	'2027-03-31T18:29:59.999Z',
	'2027-03-31T18:30:00.000Z',
	'2026-12-31T18:30:00.000Z',
	'2028-02-28T18:30:00.000Z',
	'2028-02-29T18:29:59.000Z',
	'2027-03-28T01:00:00.000Z',
	'2027-11-07T06:00:00.000Z',
];

describe('the console’s clock', () => {
	afterEach(() => void vi.unstubAllEnvs());

	it.each(['UTC', 'Asia/Kolkata', 'America/Los_Angeles', 'Pacific/Kiritimati', 'Australia/Lord_Howe'])(
		'is India’s and says what the shop’s own helpers say, on a computer in %s',
		(zone) => {
			vi.stubEnv('TZ', zone);
			expect(INDIA_TIME_ZONE).toBe(shop.INDIA_TIME_ZONE);
			for (const at of MOMENTS) {
				expect(indiaDay(at)).toBe(shop.istDay(at));
				expect(todayInIndia(new Date(at))).toBe(shop.todayInIndia(new Date(at)));
				expect(indiaIso(at).slice(0, 19).replace('T', ' ')).toBe(shop.indiaStampOf(at));
				expect(indiaClock(at)).toBe(shop.indiaClockOf(at));
				expect(indiaDayStart(indiaDay(at))).toBe(shop.firstMomentOf(shop.istDay(at)));
				expect(Date.parse(indiaDayEnd(indiaDay(at))) + 1000).toBe(
					Date.parse(shop.firstMomentAfter(shop.istDay(at))),
				);
			}
			expect(indiaClock('2027-03-31T18:29:59.999Z', true)).toBe('23:59:59');
			expect(indiaWords('2027-03-31T18:30:00Z', { day: 'numeric', month: 'short' })).toBe('1 Apr');
			expect(
				indiaWords(Date.parse('2027-03-31T03:35:00Z'), { hour: '2-digit', minute: '2-digit' }, 'en-IN'),
			).toBe('09:05 am');
		},
	);

	it('moves by days and by months as the shop’s own helpers do, at a month’s end and a leap day too', () => {
		for (const day of ['2027-01-31', '2028-01-31', '2028-02-29', '2026-12-26', '2026-12-31', '2027-03-01'])
			for (const by of [-25, -12, -1, 0, 1, 2, 12, 13]) {
				expect(dayPlus(day, by)).toBe(shop.addDays(day, by));
				expect(dayPlusMonths(day, by)).toBe(shop.addMonths(day, by));
			}
	});

	it('knows a day of the calendar, a leap year’s last of February too', () => {
		for (const day of ['2028-02-29', '2027-02-28', '2026-12-26', '2027-12-31', '2000-02-29'])
			expect(isRealDay(day)).toBe(true);
		for (const day of [
			'2027-02-29',
			'2100-02-29',
			'2027-02-31',
			'2027-13-01',
			'2027-04-00',
			'2027-2-9',
			'today',
			'',
		])
			expect(isRealDay(day)).toBe(false);
	});

	it('takes only real days up to today for a list of commits, the end not before the start', () => {
		vi.useFakeTimers({ now: Date.parse('2028-02-29T18:29:59Z'), toFake: ['Date'] });
		const asked = (since: string, until: string) =>
			codeHistoryQuerySchema.safeParse({ ref: 'main', path: '', since, until }).success;
		expect(asked('2028-02-29', '2028-02-29')).toBe(true);
		expect(asked('', '2026-12-26')).toBe(true);
		expect(asked('2026-12-26', '')).toBe(true);
		expect(asked('2027-02-29', '')).toBe(false);
		expect(asked('', '2027-02-30')).toBe(false);
		expect(asked('2026-12-26', '2026-12-25')).toBe(false);
		expect(asked('', '2028-03-01')).toBe(false);
		// A second later it is 1 March in India.
		vi.setSystemTime(Date.parse('2028-02-29T18:30:00Z'));
		expect(asked('', '2028-03-01')).toBe(true);
		vi.useRealTimers();
	});

	it('writes a dash for what is no time', () => {
		expect([indiaDay('soon'), indiaClock('soon'), indiaClock('soon', true)]).toEqual(['—', '—', '—']);
	});

	it('says today by the clock now when no time is given', () => {
		vi.useFakeTimers({ now: new Date('2026-12-02T19:00:00Z') });
		expect(todayInIndia()).toBe('2026-12-03');
		vi.useRealTimers();
	});
});
