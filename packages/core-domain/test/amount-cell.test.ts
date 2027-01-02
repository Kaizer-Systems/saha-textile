import { describe, expect, it } from 'vitest';

import { amountText, readAmount } from '../src/index';
import { chance } from './file-import-made-files';

/** Amounts as files write them: worked out by hand, and then held against a second way of reading over made ones. */
describe('an amount in a cell of a file', () => {
	it('is read as it is written in India and elsewhere', () => {
		const table: [string, bigint][] = [
			['1234.50', 123_450n],
			['₹1,234.50', 123_450n],
			['Rs. 1,23,456', 12_345_600n],
			['rs 99.9', 9_990n],
			['INR 1,234,567.00', 123_456_700n],
			['500 INR', 50_000n],
			["'45", 4_500n],
			['1,250/-', 125_000n],
			['.5', 50n],
			['5.', 500n],
			['0', 0n],
			['1500.0000', 150_000n],
			['-45.00', -4_500n],
			['−45.00', -4_500n],
			['₹-45', -4_500n],
			['- ₹ 45', -4_500n],
			['45.00-', -4_500n],
			['(45.00)', -4_500n],
			['\u00a0 12.34 \u202f', 1_234n],
			['9007199254740993.01', 900_719_925_474_099_301n],
		];
		for (const [text, paise] of table) expect(readAmount(text), text).toEqual({ paise, rounded: false });
	});

	it('is rounded to the paisa, half a paisa away from nil, and says so', () => {
		const table: [string, bigint][] = [
			['1250.4567', 125_046n],
			['1250.454', 125_045n],
			['1250.455', 125_046n],
			['-1250.455', -125_046n],
			['-1250.4549', -125_045n],
			['0.005', 1n],
			['0.001', 0n],
			['99.995', 10_000n],
		];
		for (const [text, paise] of table) expect(readAmount(text), text).toEqual({ paise, rounded: true });
	});

	it('is none where it could be something else', () => {
		const none = ['', ' ', '-', '()', '.', '₹', 'ten', '12 345', '12,50', '1,2345', '1.234,50', '1,23,45', ',100'];
		const odd = ['1.2E+03', '0x10', 'Infinity', '--5', '(-5)', '-5-', '(5', '5)', 'USD 5', '5 Cr', '1.2.3', '৫০'];
		for (const text of [...none, ...odd]) expect(readAmount(text), text).toBeNull();
	});

	it('answers at once for a text of any length', () => {
		const began = Date.now();
		for (const text of [' '.repeat(1_000_000), `1${' '.repeat(1_000_000)}x`, '9'.repeat(1_000_000)])
			expect(readAmount(text)).toBeNull();
		expect(readAmount(`${' '.repeat(1_000_000)}5`)).toEqual({ paise: 500n, rounded: false });
		expect(Date.now() - began).toBeLessThan(2_000);
	});

	it('comes back the same from every way of writing it', () => {
		const next = chance(7);
		for (let time = 0; time < 2_000; time += 1) {
			const paise = BigInt(next(1_000_000_000)) * (next(2) ? 1n : -1n);
			const size = paise < 0n ? -paise : paise;
			// Written by the language's own money format, which knows nothing of the reader.
			const shown = Number(size) / 100;
			const local = ['en-IN', 'en-US'][next(2)];
			const digits = new Intl.NumberFormat(local, {
				minimumFractionDigits: 2,
				useGrouping: next(2) === 1,
			}).format(shown);
			const unit = ['', '₹', 'Rs. ', 'INR '][next(4)] as string;
			const ways =
				paise < 0n ? [`-${unit}${digits}`, `${unit}${digits}-`, `(${unit}${digits})`] : [unit + digits];
			const text = ways[next(ways.length)] as string;
			expect(readAmount(text), text).toEqual({ paise, rounded: false });
			expect(readAmount(amountText(paise))).toEqual({ paise, rounded: false });
			expect(Number(amountText(paise))).toBe(Number(paise) / 100);
		}
	});
});
