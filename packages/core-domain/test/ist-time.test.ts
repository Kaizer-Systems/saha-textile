import { describe, expect, it } from 'vitest';

import { countdownParts, formatIst, istDayRange } from '../src/catalog/ist-time';

describe('India time for shoppers', () => {
	it('writes the same fixed IST text for every shopper', () => {
		expect(formatIst('2027-09-27T18:29:00.000Z', 'en')).toBe('27 Sep 2027, 11:59 PM IST');
		expect(formatIst('2027-09-01T04:30:00.000Z', 'en')).toBe('1 Sep 2027, 10:00 AM IST');
		expect(formatIst('2027-09-27T18:29:00.000Z', 'bn')).toBe('27 সেপ্টেম্বর 2027, রাত 11:59 IST');
		expect(formatIst('2027-09-01T04:30:00.000Z', 'bn')).toBe('1 সেপ্টেম্বর 2027, সকাল 10:00 IST');
	});

	it('names each part of the Bengali day and writes noon and midnight as 12', () => {
		expect(formatIst('2027-09-01T07:30:00.000Z', 'bn')).toBe('1 সেপ্টেম্বর 2027, দুপুর 1:00 IST');
		expect(formatIst('2027-09-01T11:30:00.000Z', 'bn')).toBe('1 সেপ্টেম্বর 2027, বিকেল 5:00 IST');
		expect(formatIst('2027-09-01T13:30:00.000Z', 'bn')).toBe('1 সেপ্টেম্বর 2027, সন্ধ্যা 7:00 IST');
		expect(formatIst('2027-09-01T06:30:00.000Z', 'en')).toBe('1 Sep 2027, 12:00 PM IST');
		expect(formatIst('2027-08-31T18:45:00.000Z', 'en')).toBe('1 Sep 2027, 12:15 AM IST');
	});

	it('writes the days a sale runs as its email shows them, naming the month and year once', () => {
		// 25 Nov 10:00 AM IST to 30 Nov 11:59 PM IST: the template's own sample.
		expect(istDayRange('2026-11-25T04:30:00.000Z', '2026-11-30T18:29:00.000Z', 'en')).toBe('25–30 Nov 2026');
		expect(istDayRange('2026-11-25T04:30:00.000Z', '2026-11-30T18:29:00.000Z', 'bn')).toBe('25–30 নভেম্বর 2026');
		expect(istDayRange('2026-11-28T04:30:00.000Z', '2026-12-03T18:29:00.000Z', 'en')).toBe('28 Nov – 3 Dec 2026');
		expect(istDayRange('2026-12-28T04:30:00.000Z', '2027-01-03T18:29:00.000Z', 'en')).toBe(
			'28 Dec 2026 – 3 Jan 2027',
		);
		// One India-time day, though the UTC dates differ (11:59 PM IST is still 25 Nov).
		expect(istDayRange('2026-11-24T19:00:00.000Z', '2026-11-25T18:29:00.000Z', 'en')).toBe('25 Nov 2026');
	});

	it('names the day an end at midnight closes, not the one that starts then', () => {
		// 1 Dec 12:00 AM IST, picked as the end: the last day shoppers get the price is 30 Nov.
		const midnight = '2026-11-30T18:30:00.000Z';
		expect(istDayRange('2026-11-25T04:30:00.000Z', midnight, 'en')).toBe('25–30 Nov 2026');
		expect(istDayRange('2026-11-29T18:30:00.000Z', midnight, 'en')).toBe('30 Nov 2026');
		expect(istDayRange(null, midnight, 'bn')).toBe('30 নভেম্বর 2026 পর্যন্ত');
		// One minute later it runs into 1 Dec, and an end in the afternoon is its own day.
		expect(istDayRange(null, '2026-11-30T18:31:00.000Z', 'en')).toBe('Until 1 Dec 2026');
		expect(istDayRange(null, '2026-11-30T12:30:00.000Z', 'en')).toBe('Until 30 Nov 2026');
	});

	it('says until or from when only one end is set, and nothing when neither is', () => {
		expect(istDayRange(null, '2026-11-30T18:29:00.000Z', 'en')).toBe('Until 30 Nov 2026');
		expect(istDayRange(null, '2026-11-30T18:29:00.000Z', 'bn')).toBe('30 নভেম্বর 2026 পর্যন্ত');
		expect(istDayRange('2026-11-25T04:30:00.000Z', null, 'en')).toBe('From 25 Nov 2026');
		expect(istDayRange('2026-11-25T04:30:00.000Z', null, 'bn')).toBe('25 নভেম্বর 2026 থেকে');
		expect(istDayRange(null, null, 'en')).toBe('');
	});

	it('counts long waits in days', () => {
		expect(countdownParts(64 * 86_400_000 + 3_661_000)).toEqual({ days: 64, hours: 1, minutes: 1, seconds: 1 });
		expect(countdownParts(-5)).toEqual({ days: 0, hours: 0, minutes: 0, seconds: 0 });
	});
});
