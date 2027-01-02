import { describe, expect, it } from 'vitest';

import { PaperAmountError, leftOut, paperAmounts } from '../src/gst/portal-amounts';

const paper = { number: 'RS/118', supplier: 'Rang Silks' };
const read = paperAmounts(paper);

describe('an amount in a file from the GST portal', () => {
	it('is read in paise from a number, or from text that says one', () => {
		for (const [value, paise] of [
			[1250, 125_000],
			[1250.55, 125_055],
			[-40, -4_000],
			['1250.00', 125_000],
			[' 1250 ', 125_000],
			['-40.5', -4_050],
			['12,50,000.10', 125_000_010],
			['1,250,000', 125_000_000],
		] as const)
			expect(read(value)).toBe(paise);
	});

	it('is nil only where the file leaves it out', () => {
		for (const value of [undefined, null, '', '  ']) {
			expect(leftOut(value)).toBe(true);
			expect(read(value)).toBe(0);
		}
		for (const value of [0, '0', false]) expect(leftOut(value)).toBe(false);
		expect(read(0)).toBe(0);
	});

	it('names its paper when it says no number', () => {
		for (const value of ['n/a', '1.250,00', '12,5', '2.5O', '1e3', '-', Number.NaN, Infinity, true, {}, [5]]) {
			expect(() => read(value)).toThrow(PaperAmountError);
			expect(() => read(value)).toThrow('gst_paper_amount_unreadable');
		}
		expect(new PaperAmountError(paper).paper).toEqual(paper);
	});
});
