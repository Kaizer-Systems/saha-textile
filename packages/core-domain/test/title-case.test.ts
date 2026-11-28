import { describe, expect, it } from 'vitest';

import { titleCaseWords } from '../src/catalog/title-case';

/** Brief 26 B10: names and addresses start each word with a capital; the rest of each word stays as typed. */
describe('titleCaseWords', () => {
	it('capitalises the first letter of each word only, after spaces, hyphens, commas, stops, slashes and brackets', () => {
		expect(
			[
				'priya das',
				'12 lake road, salt lake',
				"d'souza McDonald",
				'ram-krishna path',
				'flat 4b/2 (first floor)',
				'IIT kharagpur',
				'st.thomas',
				'  priya',
				'প্রিয়া দাস',
				'',
			].map(titleCaseWords),
		).toEqual([
			'Priya Das',
			'12 Lake Road, Salt Lake',
			"D'souza McDonald",
			'Ram-Krishna Path',
			'Flat 4b/2 (First Floor)',
			'IIT Kharagpur',
			'St.Thomas',
			'  Priya',
			'প্রিয়া দাস',
			'',
		]);
	});
});
