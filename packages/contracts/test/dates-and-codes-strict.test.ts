import { describe, expect, it } from 'vitest';

import { Currency, IsoDate, IsoDateTime, isCalendarDate, SessionNoticeResponse } from '../src/index';

/** Dates name days the calendar has, datetimes are ISO 8601, and a currency code is three capital letters. */
describe('isCalendarDate', () => {
	it.each(['2026-02-28', '2028-02-29', '2026-12-31', '2026-01-01T00:00:00Z'])('takes %s', (text) => {
		expect(isCalendarDate(text)).toBe(true);
	});

	it.each(['2026-02-30', '2026-02-29', '2026-13-01', '2026-00-10', '2026-04-31', '2026-1-1', 'soon'])(
		'refuses %s',
		(text) => {
			expect(isCalendarDate(text)).toBe(false);
		},
	);
});

describe('IsoDateTime', () => {
	it.each([
		'2026-12-19T04:30:00.000Z',
		'2026-12-19T10:00:00+05:30',
		'2026-12-19T10:00Z',
		'2026-12-19T10:00:00.123456789-04:00',
	])('takes %s', (text) => {
		expect(IsoDateTime.safeParse(text).success).toBe(true);
	});

	it.each(['t', '', '2026-12-19', '2026-12-19 10:00:00', '2026-02-30T10:00:00Z', '2026-12-19T25:00:00Z'])(
		'refuses %j',
		(text) => {
			expect(IsoDateTime.safeParse(text).success).toBe(false);
		},
	);
});

describe('calendar dates in requests and answers', () => {
	it('refuses 30 February on a bill date, with the words key the forms show', () => {
		const result = IsoDate.safeParse('2026-02-30');
		expect(result.success).toBe(false);
		expect(result.error?.issues[0]?.message).toBe('date_shape');
		expect(IsoDate.safeParse('2026-02-28').success).toBe(true);
	});

	it('refuses a day the calendar lacks on a sign-out notice', () => {
		expect(SessionNoticeResponse.safeParse({ signedOutAt: '2026-04-31' }).success).toBe(false);
		expect(SessionNoticeResponse.safeParse({ signedOutAt: '2026-04-30' }).success).toBe(true);
	});
});

describe('currency codes', () => {
	const currency = (code: string) => ({
		code,
		symbol: '$',
		enabled: true,
		rateFromINR: 0.012,
		updatedAt: '2026-12-19T04:30:00.000Z',
	});

	it('takes three capital letters and refuses any other code', () => {
		expect(Currency.shape.code.safeParse('USD').success).toBe(true);
		for (const code of ['usd', 'Usd', 'US1', 'US', 'USDT']) {
			expect(Currency.shape.code.safeParse(code).success).toBe(false);
		}
		expect(currency('usd').code).toBe('usd');
	});
});
