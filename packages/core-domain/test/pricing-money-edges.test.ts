import { describe, expect, it } from 'vitest';

import {
	applyDiscountINR,
	convertFromINR,
	discountAmountINR,
	inrPerUnitOf,
	paypalGrossUp,
	rateFromInrPerUnit,
	roundMoney,
} from '../src/index';

/**
 * Edge cases of the INR price helpers: paise rounding, the PayPal gross-up and its fixed fee,
 * discount caps and the refusal of out-of-range inputs.
 */
describe('roundMoney edges', () => {
	it('rounds a half paisa up on a small amount', () => {
		expect(roundMoney(1.005)).toBe(1.01);
		expect(roundMoney(0.125)).toBe(0.13);
	});

	it('removes binary noise from a sum of paise', () => {
		expect(roundMoney(0.1 + 0.2)).toBe(0.3);
	});

	it('rounds to whole rupees with no decimals', () => {
		expect(roundMoney(2.5, 0)).toBe(3);
		expect(roundMoney(2.49, 0)).toBe(2);
	});

	it('carries a rounding across the rupee', () => {
		expect(roundMoney(99.995)).toBe(100);
	});

	it('keeps zero as zero', () => {
		expect(roundMoney(0)).toBe(0);
	});

	it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])('refuses %s', (amount) => {
		expect(() => roundMoney(amount)).toThrow(RangeError);
	});
});

describe('convertFromINR edges', () => {
	it('converts zero rupees to zero', () => {
		expect(convertFromINR(0, 0.012)).toBe(0);
	});

	it('refuses a negative amount', () => {
		expect(() => convertFromINR(-1, 0.012)).toThrow(/non-negative/);
	});

	it('refuses a negative rate', () => {
		expect(() => convertFromINR(100, -0.012)).toThrow(/positive/);
	});

	it('round-trips through rupees per unit within a paisa', () => {
		const rate = rateFromInrPerUnit(inrPerUnitOf(0.0113));
		expect(roundMoney(convertFromINR(10_000, rate))).toBeCloseTo(113, 1);
	});
});

describe('paypalGrossUp edges', () => {
	it('charges only the fixed fee, grossed up, on a zero net', () => {
		expect(paypalGrossUp(0, 0.044, 0.3)).toBeCloseTo(0.3 / 0.956, 10);
	});

	it('is the net itself when there is no fee at all', () => {
		expect(paypalGrossUp(1499, 0, 0)).toBe(1499);
	});

	it('adds only the fixed fee when the percentage is zero', () => {
		expect(paypalGrossUp(100, 0, 0.3)).toBeCloseTo(100.3, 10);
	});

	it.each([
		[100, 0.044, 0.3],
		[1577.73, 0.0499, 0.49],
		[0.01, 0.039, 0],
	])('leaves exactly the net after PayPal takes its share (net %s)', (net, pct, fixed) => {
		const gross = roundMoney(paypalGrossUp(net, pct, fixed));
		const fee = gross * pct + fixed;
		expect(Math.abs(gross - fee - net)).toBeLessThanOrEqual(0.01);
	});

	it('accepts a percentage just below one', () => {
		expect(Number.isFinite(paypalGrossUp(1, 0.99, 0))).toBe(true);
	});

	it.each([
		['a negative percentage', 100, -0.01, 0],
		['a percentage above one', 100, 1.5, 0],
		['a negative net', -1, 0.044, 0],
		['a negative fixed fee', 100, 0.044, -0.3],
	])('refuses %s', (_label, net, pct, fixed) => {
		expect(() => paypalGrossUp(net, pct, fixed)).toThrow(RangeError);
	});
});

describe('discount edges', () => {
	it('gives no discount at 0 percent or a zero fixed value', () => {
		expect(discountAmountINR(1000, { type: 'percentage', value: 0 })).toBe(0);
		expect(discountAmountINR(1000, { type: 'fixed', value: 0 })).toBe(0);
	});

	it('takes the whole price at exactly 100 percent', () => {
		expect(applyDiscountINR(1499, { type: 'percentage', value: 100 })).toBe(0);
	});

	it('takes the whole price when the fixed value equals it', () => {
		expect(applyDiscountINR(500, { type: 'fixed', value: 500 })).toBe(0);
	});

	it('never discounts a free item below zero', () => {
		expect(applyDiscountINR(0, { type: 'fixed', value: 100 })).toBe(0);
		expect(applyDiscountINR(0, { type: 'percentage', value: 50 })).toBe(0);
	});

	it('leaves a fractional paisa for the caller to round', () => {
		expect(discountAmountINR(999, { type: 'percentage', value: 33 })).toBeCloseTo(329.67, 10);
		expect(roundMoney(applyDiscountINR(999, { type: 'percentage', value: 33 }))).toBe(669.33);
	});

	it('refuses a negative price', () => {
		expect(() => discountAmountINR(-1, { type: 'fixed', value: 10 })).toThrow(/priceINR/);
	});

	it('refuses a negative promotion value for either type', () => {
		expect(() => discountAmountINR(100, { type: 'percentage', value: -5 })).toThrow(/promotion value/);
		expect(() => applyDiscountINR(100, { type: 'fixed', value: -5 })).toThrow(/promotion value/);
	});
});

describe('rupees-per-unit edges', () => {
	it('rounds rupees per unit to four decimals', () => {
		expect(inrPerUnitOf(0.0113)).toBe(88.4956);
	});

	it.each([0, -0.01, Number.NaN])('refuses a rate of %s either way', (value) => {
		expect(() => inrPerUnitOf(value)).toThrow(RangeError);
		expect(() => rateFromInrPerUnit(value)).toThrow(RangeError);
	});
});
