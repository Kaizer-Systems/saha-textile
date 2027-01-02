import { describe, expect, it } from 'vitest';

import { type LineMoney, lineLeft, partOfLineLeft } from '../src/invoicing/line-part';

/** Money of a line, in the order of its columns: taxable, CGST, SGST, IGST, total. */
const money = (taxableINR: number, cgstINR: number, sgstINR: number, igstINR: number, totalINR: number): LineMoney => ({
	taxableINR,
	cgstINR,
	sgstINR,
	igstINR,
	totalINR,
});

describe('what a credit note takes of an invoice line', () => {
	const two = money(1_902.86, 47.57, 47.57, 0, 1_998);

	it('is all that is left, in every column, for as much or more than the line has left', () => {
		const first = partOfLineLeft(two, undefined, 999);
		expect(first).toEqual(money(951.44, 23.78, 23.78, 0, 999));
		expect(partOfLineLeft(two, first, 999)).toEqual(money(951.42, 23.79, 23.79, 0, 999));
		expect(partOfLineLeft(two, first, 5_000)).toEqual(money(951.42, 23.79, 23.79, 0, 999));
	});

	it('is never less than nothing, whatever was taken', () => {
		expect(lineLeft(two)).toEqual(two);
		expect(lineLeft(two, money(2_000, 50, 50, 1, 2_101))).toEqual(money(0, 0, 0, 0, 0));
	});

	it('carries no tax when it is too small to hold it', () => {
		// One paisa of a line of 3 paise at two heads of 1 paisa each.
		expect(partOfLineLeft(money(0.01, 0.01, 0.01, 0, 0.03), undefined, 0.01)).toEqual(money(0.01, 0, 0, 0, 0.01));
	});

	it('takes from the tax that is left what the taxable value has no room for', () => {
		// An earlier paper took all of the taxable value: what is left is the tax alone.
		const line = money(1, 0.09, 0.09, 0, 1.18);
		const taken = money(1, 0, 0, 0, 1);
		expect(partOfLineLeft(line, taken, 0.1)).toEqual(money(0, 0.09, 0.01, 0, 0.1));
		expect(partOfLineLeft(line, taken, 0.05)).toEqual(money(0, 0.05, 0, 0, 0.05));
	});
});
