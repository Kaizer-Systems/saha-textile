import { afterEach, describe, expect, it, vi } from 'vitest';

import { INDIA_TIME_ZONE, indiaClock, indiaDay, indiaDayEnd, indiaDayStart, indiaWords } from './india-time.js';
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

	it('writes a dash for what is no time', () => {
		expect([indiaDay('soon'), indiaClock('soon'), indiaClock('soon', true)]).toEqual(['—', '—', '—']);
	});
});
