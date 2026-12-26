import { describe, expect, it } from 'vitest';

import { STAFF_ID_PATTERN, staffIdCandidate, staffIdLetters } from '../src/auth/staff-id';

describe('the staff ID (Users and Roles round 2)', () => {
	it.each([
		['Asha', 'Mondal', 'moas'],
		['José', 'Núñez', 'nujo'],
		['A', 'Sen', 'sena'],
		['Bimal', 'D', 'dbim'],
		['Sharmila', '', 'shar'],
		['', 'Ghosh', 'ghos'],
		['Li', 'U', 'ulix'],
		['A', '', 'axxx'],
		["Mary-Jane O'", 'Das', 'dama'],
	])('makes the letters of %s %s: %s', (first, last, letters) => expect(staffIdLetters(first, last)).toBe(letters));

	it('makes none for a name with no English letter', () => {
		expect(staffIdLetters('আশা', 'মণ্ডল')).toBeNull();
	});

	it('adds a number from 1000 to 9999', () => {
		const asked: number[] = [];
		const random = (answer: number) => (below: number) => {
			asked.push(below);
			return answer;
		};
		expect(staffIdCandidate('moas', random(0))).toBe('moas1000');
		expect(staffIdCandidate('moas', random(8_999))).toBe('moas9999');
		expect(asked).toEqual([9_000, 9_000]);
		expect(staffIdCandidate('moas', random(3_004))).toMatch(STAFF_ID_PATTERN);
	});
});
