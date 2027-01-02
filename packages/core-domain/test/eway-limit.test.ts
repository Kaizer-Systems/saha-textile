import { describe, expect, it } from 'vitest';

import { aboveEWayBillLimit } from '../src/edocs/eway-limit';

/** Rule 138's limit as RS-GST has it on the days these papers are judged; the rule itself never names a figure. */
const LIMIT = 50_000;
const above = (value: number) => aboveEWayBillLimit(value, LIMIT);

describe('the e-way bill limit', () => {
	it('is passed only above it: exactly the limit needs no e-way bill, one paisa more does', () => {
		expect([49_999.99, 50_000, 50_000.01].map(above)).toEqual([false, false, true]);
		// A sum of paise that a number can't hold exactly is still read to the paisa.
		expect(above(49_999.9 + 0.1)).toBe(false);
		expect(above(49_999.7 + 0.2 + 0.1 + 0.01)).toBe(true);
	});

	it('asks for none while no limit is in force', () => {
		expect(aboveEWayBillLimit(9_00_000, null)).toBe(false);
	});
});
