import { describe, expect, it } from 'vitest';

import type { Currency } from '@saha-textile/contracts';

import { applyFetchedRates, indiaClock, isDailyFetchDue } from '../src/fx/index';

/**
 * Date boundaries of the daily exchange-rate fetch, read on India time, and the rates a fetch
 * may write.
 */
const settings = (over: Partial<{ enabled: boolean; time: string; lastRunAt: string | null }> = {}) => ({
	dailyFetch: { enabled: true, time: '12:30', lastRunAt: null, lastError: null, ...over },
});

describe('indiaClock boundaries', () => {
	it('moves to the next India date at 18:30 UTC', () => {
		expect(indiaClock(new Date('2026-12-18T18:29:00.000Z'))).toEqual({ date: '2026-12-18', minutes: 23 * 60 + 59 });
		expect(indiaClock(new Date('2026-12-18T18:30:00.000Z'))).toEqual({ date: '2026-12-19', minutes: 0 });
	});

	it('crosses the year on India time before UTC does', () => {
		expect(indiaClock(new Date('2026-12-31T19:00:00.000Z')).date).toBe('2027-01-01');
	});

	it('reaches the 29 February of a leap year', () => {
		expect(indiaClock(new Date('2028-02-28T18:30:00.000Z')).date).toBe('2028-02-29');
	});
});

describe('isDailyFetchDue boundaries', () => {
	it('is due at the set minute itself, not a minute before', () => {
		expect(isDailyFetchDue(settings(), new Date('2026-12-19T06:59:00.000Z'))).toBe(false); // 12:29 IST
		expect(isDailyFetchDue(settings(), new Date('2026-12-19T07:00:00.000Z'))).toBe(true); // 12:30 IST
	});

	it('does not run twice when the last run was at the set minute today', () => {
		const lastRunAt = '2026-12-19T07:00:00.000Z';
		expect(isDailyFetchDue(settings({ lastRunAt }), new Date('2026-12-19T12:00:00.000Z'))).toBe(false);
	});

	it('treats a run late last night India time as yesterday, even when UTC says today', () => {
		// 23:50 IST on 18 Dec is 18:20 UTC on 18 Dec; now is 12:35 IST on 19 Dec.
		const lastRunAt = '2026-12-18T18:20:00.000Z';
		expect(isDailyFetchDue(settings({ lastRunAt }), new Date('2026-12-19T07:05:00.000Z'))).toBe(true);
	});

	it('runs a midnight schedule from the first minute of the India day', () => {
		const lastRunAt = '2026-12-17T18:30:00.000Z'; // 00:00 IST on 18 Dec
		expect(isDailyFetchDue(settings({ time: '00:00', lastRunAt }), new Date('2026-12-18T18:30:00.000Z'))).toBe(
			true,
		);
	});

	it('never runs a 23:59 schedule before that minute', () => {
		expect(isDailyFetchDue(settings({ time: '23:59' }), new Date('2026-12-19T18:28:00.000Z'))).toBe(false);
		expect(isDailyFetchDue(settings({ time: '23:59' }), new Date('2026-12-19T18:29:00.000Z'))).toBe(true);
	});

	it('stays off when disabled even long after the set time', () => {
		expect(
			isDailyFetchDue(
				settings({ enabled: false, lastRunAt: '2026-01-01T00:00:00.000Z' }),
				new Date('2026-12-19T12:00:00.000Z'),
			),
		).toBe(false);
	});
});

describe('applyFetchedRates edges', () => {
	const now = new Date('2026-12-19T07:00:00.000Z');

	it('skips zero, negative, infinite and non-number rates', () => {
		const updated = applyFetchedRates(
			[],
			{
				USD: 0,
				GBP: -0.01,
				EUR: Number.POSITIVE_INFINITY,
				CAD: Number.NaN,
				AUD: '0.018' as unknown as number,
				SGD: 0.0155,
			},
			now,
		);

		expect(updated.map((currency) => currency.code)).toEqual(['SGD']);
	});

	it('writes nothing for currencies the fetch did not return', () => {
		expect(applyFetchedRates([], {}, now)).toEqual([]);
	});

	it('ignores a returned currency that is neither launched nor stored', () => {
		expect(applyFetchedRates([], { JPY: 1.8 }, now)).toEqual([]);
	});

	it('never writes the home currency, whichever it is', () => {
		const updated = applyFetchedRates([], { USD: 0.0118, GBP: 0.0093 }, now, 'USD');

		expect(updated.map((currency) => currency.code)).toEqual(['GBP']);
	});

	it('keeps the staff settings of a stored currency and marks the rate as fetched', () => {
		const stored: Currency = {
			code: 'NZD',
			symbol: 'NZ$',
			enabled: false,
			rateFromINR: 0.019,
			paypalActive: false,
			paypalPct: 0.039,
			paypalFixed: 0.45,
			rateSetBy: 'staff',
			rateSetById: 'admin_1',
			rateSetAt: '2026-12-01T00:00:00.000Z',
		};

		const [updated] = applyFetchedRates([stored], { NZD: 0.0205 }, now);

		expect(updated).toEqual({
			...stored,
			rateFromINR: 0.0205,
			rateSetBy: 'fetch',
			rateSetById: null,
			rateSetAt: now.toISOString(),
		});
	});

	it('gives a new launch currency its own symbol, switched on, with no PayPal fee yet', () => {
		const [updated] = applyFetchedRates([], { EUR: 0.0109 }, now);

		expect(updated).toMatchObject({
			code: 'EUR',
			symbol: '€',
			enabled: true,
			paypalActive: true,
			paypalPct: 0,
			paypalFixed: 0,
		});
	});
});
