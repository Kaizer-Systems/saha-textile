import { describe, expect, it } from 'vitest';

import { istInputKept, istInputToUtc, utcToIstInput } from './ist-time';

describe('India time in the admin', () => {
	it('reads a typed time as IST whatever the computer is set to', () => {
		expect(istInputToUtc('2027-09-27T23:59')).toBe('2027-09-27T18:29:00.000Z');
		expect(utcToIstInput('2027-09-27T18:29:00.000Z')).toBe('2027-09-27T23:59');
		expect(istInputToUtc('2027-02-30T10:00')).toBeNull();
		expect(istInputToUtc('')).toBeNull();
	});

	it('keeps the moment a box was given, to the second, until the box says another', () => {
		const given = '2027-09-27T18:29:59.999Z';
		expect(istInputKept('2027-09-27T23:59', given)).toBe(given);
		expect(istInputKept('2027-09-27T23:45', given)).toBe('2027-09-27T18:15:00.000Z');
		expect([istInputKept('', given), istInputKept('', null)]).toEqual([null, null]);
		expect(istInputKept('2027-09-27T23:59', undefined)).toBe('2027-09-27T18:29:00.000Z');
	});
});
