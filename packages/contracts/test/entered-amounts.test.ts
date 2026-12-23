import { describe, expect, it } from 'vitest';

import {
	EnteredINR,
	ExpenseBillLine,
	hasAtMostTwoDecimals,
	PurchaseEntryLineWrite,
	PurchaseEntryWrite,
} from '../src/index';

/** Amounts typed from someone else's document keep at most two decimals, exactly as entered (owner, 19 Dec 2026). */
describe('hasAtMostTwoDecimals', () => {
	it.each([0, 7, 1499.9, 1499.99, 9999999999.99, -3.5, -0.01, 1e21])('takes %s', (amount) => {
		expect(hasAtMostTwoDecimals(amount)).toBe(true);
	});

	it.each([1499.999, 0.001, 1e-7, -0.005, Number.NaN, Number.POSITIVE_INFINITY])('refuses %s', (amount) => {
		expect(hasAtMostTwoDecimals(amount)).toBe(false);
	});
});

describe('supplier and expense bills', () => {
	it('keeps a typed amount exactly as entered and refuses a third decimal', () => {
		expect(EnteredINR.parse(1499.99)).toBe(1499.99);
		expect(EnteredINR.safeParse(1499.995).error?.issues[0]?.message).toBe('two_decimals');
	});

	it('refuses a third decimal on a bill line’s price, the freight, the round off and the printed total', () => {
		const line = { variantId: 'var_1', quantity: 1, unitPriceINR: 120.5, gstRatePct: 5 };
		expect(PurchaseEntryLineWrite.safeParse(line).success).toBe(true);
		expect(PurchaseEntryLineWrite.safeParse({ ...line, unitPriceINR: 120.555 }).success).toBe(false);
		const entry = {
			supplierId: 'sup_1',
			billNumber: 'B-1',
			billDate: '2026-12-19',
			goodsReceivedOn: '2026-12-19',
			lines: [line],
		};
		expect(
			PurchaseEntryWrite.safeParse({ ...entry, freightINR: 80.25, roundOffINR: -0.4, printedTotalINR: 207 })
				.success,
		).toBe(true);
		for (const typo of [{ freightINR: 80.255 }, { roundOffINR: 0.405 }, { printedTotalINR: 207.001 }]) {
			expect(PurchaseEntryWrite.safeParse({ ...entry, ...typo }).success).toBe(false);
		}
	});

	it('refuses a third decimal on an expense bill line’s taxable value or foreign amount', () => {
		const line = { expenseLedgerId: 'led_1', what: 'Courier', taxableINR: 499.5, gstRatePct: 18 };
		expect(ExpenseBillLine.safeParse(line).success).toBe(true);
		expect(ExpenseBillLine.safeParse({ ...line, taxableINR: 499.505 }).success).toBe(false);
		expect(ExpenseBillLine.safeParse({ ...line, foreignAmount: 12.5 }).success).toBe(true);
		expect(ExpenseBillLine.safeParse({ ...line, foreignAmount: 12.505 }).success).toBe(false);
	});
});
