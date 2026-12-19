import { describe, expect, it } from 'vitest';

import { applyDiscountINR, convertFromINR, discountAmountINR, paypalGrossUp, roundMoney } from '../src/index';

/**
 * The owner's money rule (19 Dec 2026): under half rounds down, half and over rounds up, at any size, and a negative
 * amount rounds the same way as its positive. Amounts that are not numbers are refused, never passed on.
 */
describe('roundMoney follows the owner’s half-up rule', () => {
	it.each([
		[10000.005, 10000.01],
		[1234567.125, 1234567.13],
		[99999999.995, 100000000],
		[1.005, 1.01],
		[8.675, 8.68],
		[10000.004, 10000],
	])('rounds %s to %s', (amount, expected) => {
		expect(roundMoney(amount)).toBe(expected);
	});

	it.each([
		[-2.345, -2.35],
		[-10000.005, -10000.01],
		[-0.005, -0.01],
		[-1.004, -1],
	])('rounds the negative %s like its positive, to %s', (amount, expected) => {
		expect(roundMoney(amount)).toBe(expected);
	});

	it('gives plain zero, never minus zero, for a negative amount under half a paisa', () => {
		expect(Object.is(roundMoney(-0.004), 0)).toBe(true);
	});

	it.each([
		[1499.49, 1499],
		[1499.5, 1500],
		[-1499.5, -1500],
		[0.5, 1],
	])('rounds %s to the whole rupee %s', (amount, expected) => {
		expect(roundMoney(amount, 0)).toBe(expected);
	});

	it('rounds a calculated half paisa up even when the float lands just under it', () => {
		expect((10000.3 * 95) / 100).toBe(9500.284999999998);
		expect(roundMoney((10000.3 * 95) / 100)).toBe(9500.29);
		expect(roundMoney((150 * 95) / 10000)).toBe(1.43);
		expect(roundMoney((-150 * 95) / 10000)).toBe(-1.43);
	});

	it('keeps very large amounts, which carry no fraction to round, as they are', () => {
		expect(roundMoney(1234567890123456)).toBe(1234567890123456);
		expect(roundMoney(5e15 + 2)).toBe(5e15 + 2);
	});

	it('reads amounts small enough to print with an exponent', () => {
		expect(roundMoney(5e-7, 6)).toBe(0.000001);
		expect(roundMoney(1e-7)).toBe(0);
	});

	it('leaves an amount that is already whole and too large for decimals as it is', () => {
		expect(roundMoney(1e21)).toBe(1e21);
		expect(roundMoney(-2e22)).toBe(-2e22);
	});

	it.each([-1, 1.5, 7])('refuses %s decimals', (decimals) => {
		expect(() => roundMoney(1, decimals)).toThrow('decimals');
	});
});

describe('the price helpers refuse amounts that are not numbers', () => {
	it('refuses a converted amount or rate that is not a finite number', () => {
		expect(() => convertFromINR(Number.NaN, 0.012)).toThrow('non-negative');
		expect(() => convertFromINR(Number.POSITIVE_INFINITY, 0.012)).toThrow('non-negative');
		expect(() => convertFromINR(100, Number.NaN)).toThrow('positive');
		expect(() => convertFromINR(100, Number.POSITIVE_INFINITY)).toThrow('positive');
	});

	it('refuses a PayPal percentage, net or fee that is not a finite number', () => {
		expect(() => paypalGrossUp(100, Number.NaN, 0.3)).toThrow('pct');
		expect(() => paypalGrossUp(Number.NaN, 0.044, 0.3)).toThrow('non-negative');
		expect(() => paypalGrossUp(100, 0.044, Number.NaN)).toThrow('non-negative');
		expect(() => paypalGrossUp(100, 0.044, Number.POSITIVE_INFINITY)).toThrow('non-negative');
	});

	it('refuses a discounted price or promotion value that is not a finite number', () => {
		expect(() => discountAmountINR(Number.NaN, { type: 'fixed', value: 10 })).toThrow('priceINR');
		expect(() => applyDiscountINR(100, { type: 'percentage', value: Number.NaN })).toThrow('promotion value');
		expect(() => discountAmountINR(100, { type: 'fixed', value: Number.POSITIVE_INFINITY })).toThrow(
			'promotion value',
		);
	});
});
