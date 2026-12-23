import { describe, expect, it } from 'vitest';

import { CatalogRupee, CurrencyCode, Money, PriceINR } from '../src/common';
import { Currency, ShopCurrency } from '../src/currency';

const rupees = {
	code: 'INR',
	symbol: '₹',
	enabled: true,
	rateFromINR: 1,
};

describe('PriceINR edge values', () => {
	it('takes zero and paise', () => {
		expect(PriceINR.parse(0)).toBe(0);
		expect(PriceINR.parse(1499.5)).toBe(1499.5);
	});

	it.each([
		['a negative price', -1],
		['a tiny negative price', -0.01],
		['NaN', Number.NaN],
		['infinity', Number.POSITIVE_INFINITY],
		['minus infinity', Number.NEGATIVE_INFINITY],
		['a price written as text', '1499'],
		['no price', null],
	])('refuses %s', (_label, value) => {
		expect(PriceINR.safeParse(value).success).toBe(false);
	});
});

describe('CatalogRupee edge values', () => {
	it('takes whole rupees, zero included', () => {
		expect(CatalogRupee.parse(0)).toBe(0);
		expect(CatalogRupee.parse(25_000)).toBe(25_000);
	});

	it('refuses paise with the whole-rupee reason', () => {
		const result = CatalogRupee.safeParse(1499.99);
		expect(result.success).toBe(false);
		expect(result.error?.issues[0]?.message).toBe('catalog prices are whole rupees');
	});

	it('refuses a negative whole rupee and infinity before the whole-rupee rule', () => {
		expect(CatalogRupee.safeParse(-100).success).toBe(false);
		expect(CatalogRupee.safeParse(Number.POSITIVE_INFINITY).success).toBe(false);
	});
});

describe('CurrencyCode edge values', () => {
	it.each(['inr', 'Inr', 'IN', 'INRS', ' INR', 'INR ', 'I1R', '₹₹₹', ''])('refuses %j', (code) => {
		expect(CurrencyCode.safeParse(code).success).toBe(false);
	});

	it('takes an upper-case three-letter code', () => {
		expect(CurrencyCode.parse('USD')).toBe('USD');
	});
});

describe('Money edge values', () => {
	it('refuses NaN and minus infinity as an amount', () => {
		expect(Money.safeParse({ currency: 'INR', amount: Number.NaN }).success).toBe(false);
		expect(Money.safeParse({ currency: 'INR', amount: Number.NEGATIVE_INFINITY }).success).toBe(false);
	});

	it('refuses an amount written as text and a missing currency', () => {
		expect(Money.safeParse({ currency: 'INR', amount: '10' }).success).toBe(false);
		expect(Money.safeParse({ amount: 10 }).success).toBe(false);
	});
});

describe('Currency edge values', () => {
	it('fills the PayPal and rate-setter defaults', () => {
		expect(Currency.parse(rupees)).toEqual({
			...rupees,
			paypalActive: false,
			paypalPct: 0,
			paypalFixed: 0,
			rateSetBy: null,
			rateSetById: null,
			rateSetAt: null,
		});
	});

	it.each([
		['a zero rate', { rateFromINR: 0 }],
		['a negative rate', { rateFromINR: -0.012 }],
		['an infinite rate', { rateFromINR: Number.POSITIVE_INFINITY }],
		['a NaN rate', { rateFromINR: Number.NaN }],
		['a PayPal fee above 100%', { paypalPct: 1.01 }],
		['a negative PayPal fee', { paypalPct: -0.01 }],
		['a negative fixed PayPal fee', { paypalFixed: -0.3 }],
		['a two-letter code', { code: 'US' }],
		['a four-letter code', { code: 'USDT' }],
		['an empty symbol', { symbol: '' }],
		['an unknown rate setter', { rateSetBy: 'robot' }],
	])('refuses %s', (_label, change) => {
		expect(Currency.safeParse({ ...rupees, ...change }).success).toBe(false);
	});

	it('takes a PayPal fee at exactly 0% and 100%', () => {
		expect(Currency.safeParse({ ...rupees, paypalPct: 0 }).success).toBe(true);
		expect(Currency.safeParse({ ...rupees, paypalPct: 1 }).success).toBe(true);
	});

	it('a shop currency needs a positive, finite shop rate', () => {
		expect(ShopCurrency.safeParse({ ...rupees, shopRateFromINR: 1 }).success).toBe(true);
		expect(ShopCurrency.safeParse({ ...rupees, shopRateFromINR: 0 }).success).toBe(false);
		expect(ShopCurrency.safeParse({ ...rupees, shopRateFromINR: Number.POSITIVE_INFINITY }).success).toBe(false);
		expect(ShopCurrency.safeParse(rupees).success).toBe(false);
	});
});
