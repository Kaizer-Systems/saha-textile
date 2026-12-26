import { afterEach, describe, expect, it, vi } from 'vitest';

import { pickedParts, pickedRefused, pickedWords } from './when-picked.js';

const open = { first: null, last: null };

describe('what the calendar gives and the API takes', () => {
	afterEach(() => void vi.unstubAllEnvs());

	it.each(['UTC', 'America/Los_Angeles', 'Pacific/Kiritimati'])('is written the same on a computer in %s', (zone) => {
		vi.stubEnv('TZ', zone);
		expect(pickedWords('2028-02-29')).toBe('Tue, 29 Feb 2028');
		expect(pickedWords('2027-01-01T00:00')).toBe('Fri, 1 Jan 2027, 00:00');
		expect(pickedWords('2026-12-31T24:00')).toBe('Thu, 31 Dec 2026, 24:00');
		expect(pickedParts('2026-12-31T24:00')).toEqual({ day: '2026-12-31', time: '24:00' });
		expect(pickedParts('2026-12-31')).toEqual({ day: '2026-12-31', time: '' });
	});

	it('is a real day, or two in their order', () => {
		expect(pickedRefused([], open)).toBeNull();
		expect(pickedRefused(['2028-02-29'], open)).toBeNull();
		expect(pickedRefused(['2026-12-28', '2026-12-28'], open)).toBeNull();
		expect(pickedRefused(['2027-02-29'], open)).toBe('2027-02-29 is not a day.');
		expect(pickedRefused(['2026-12-28', '2027-02-31'], open)).toBe('2027-02-31 is not a day.');
		expect(pickedRefused(['2026-12-28T25:00'], open)).toBe('2026-12-28T25:00 is not a day.');
		expect(pickedRefused(['2026-12-28', '2026-12-27'], open)).toBe('The last day is before the first.');
	});

	it('lies between the first and the last day offered, both included, whatever its hour', () => {
		const limits = { first: '2026-12-26', last: '2026-12-31' };
		expect(pickedRefused(['2026-12-26', '2026-12-31'], limits)).toBeNull();
		expect(pickedRefused(['2026-12-26T00:00', '2026-12-31T24:00'], limits)).toBeNull();
		expect(pickedRefused(['2026-12-25T24:00', '2026-12-31T00:00'], limits)).toBe('Not before Sat, 26 Dec 2026.');
		expect(pickedRefused(['2026-12-26', '2027-01-01'], limits)).toBe('Not after Thu, 31 Dec 2026.');
	});

	it('ends after it starts, once it has times', () => {
		expect(pickedRefused(['2026-12-28T18:00', '2026-12-28T18:15'], open)).toBeNull();
		expect(pickedRefused(['2026-12-28T18:00', '2026-12-28T18:00'], open)).toBe('The end is not after the start.');
		expect(pickedRefused(['2026-12-28T18:00', '2026-12-28T09:00'], open)).toBe('The end is not after the start.');
	});
});
