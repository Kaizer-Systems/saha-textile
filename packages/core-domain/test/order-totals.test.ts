import type { OrderCurrencyRecord, OrderLine } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	childrenPaid,
	foreignAmountFromINR,
	inCurrencyPaid,
	inOrderCurrency,
	orderRate,
	orderChildMoney,
	orderTotals,
	roundMoney,
	splitShares,
} from '../src/index';

const kept = (code: string, inrPerUnit: number, markupPercent: number): OrderCurrencyRecord => ({
	code,
	rateFromINR: 1 / inrPerUnit,
	inrPerUnit,
	source: 'fetch',
	rateSetAt: null,
	markupPercent,
	pricedAt: '2026-12-01T05:00:00.000Z',
});
const POUNDS = { currency: 'GBP', currencyRecord: kept('GBP', 114.37, 6) };
const RUPEES = { currency: 'INR', currencyRecord: kept('INR', 1, 0) };
const line = (lineTotalINR: number, lineTotalPaid: number): OrderLine => ({
	productId: 'prd_saree',
	title: { en: 'Saree' },
	sku: 'SAREE',
	quantity: 1,
	unitPriceINR: lineTotalINR,
	unitPricePaid: lineTotalPaid,
	lineTotalINR,
	lineTotalPaid,
	variationId: null,
	attributes: {},
	addons: [],
	couponINR: 0,
	categoryIds: [],
	held: false,
	role: 'product',
	parentLineId: null,
	set: null,
});

/** The same numbers on every run. */
function randoms(seed: number) {
	let state = seed;
	return (below: number) => {
		state = (state * 48_271) % 2_147_483_647;
		return state % below;
	};
}

describe('inOrderCurrency: an order’s amounts at the rate it keeps', () => {
	it('is the one conversion, at the order’s own rate and mark-up', () => {
		expect(inOrderCurrency(POUNDS)(12_500)).toBe(foreignAmountFromINR(12_500, 1 / 114.37, 6));
		expect(inOrderCurrency(POUNDS)(12_500)).toBe(115.85);
		expect(inOrderCurrency(POUNDS)(0)).toBe(0);
	});

	it('gives every rupee amount back as it is, with a kept rate of 1 or, on an older order, none', () => {
		const next = randoms(7);
		for (let i = 0; i < 2_000; i += 1) {
			const amount = next(100_000_000) / 100;
			expect(inOrderCurrency(RUPEES)(amount)).toBe(amount);
			expect(inOrderCurrency({ currency: 'INR' })(amount)).toBe(amount);
		}
	});

	it('refuses an order in another currency that kept no rate, rather than write rupees as pounds', () => {
		expect(() => inOrderCurrency({ currency: 'GBP' })).toThrow(/GBP/);
		expect(() => orderRate({ currency: 'GBP' })).toThrow(/GBP/);
	});
});

describe('orderTotals: the four totals an order keeps', () => {
	it('is the goods before the coupon, and the whole total converted once', () => {
		// ₹27,166 of goods, ₹500 off, ₹351 delivery.
		const lines = [line(12_500, 115.85), line(14_666, 135.93)];
		expect(orderTotals({ ...POUNDS, lines }, { goodsINR: 27_166, totalINR: 27_017 })).toEqual({
			subtotalINR: 27_166,
			subtotalPaid: 251.78,
			totalINR: 27_017,
			totalPaid: inOrderCurrency(POUNDS)(27_017),
		});
	});

	it('is the balance’s own figures on a rupee order, to the paisa', () => {
		const lines = [line(16_758.99, 16_758.99), line(4_061.19, 4_061.19), line(4_682.82, 4_682.82)];
		expect(orderTotals({ ...RUPEES, lines }, { goodsINR: 25_503, totalINR: 26_556 })).toEqual({
			subtotalINR: 25_503,
			subtotalPaid: 25_503,
			totalINR: 26_556,
			totalPaid: 26_556,
		});
	});

	it('is nothing on an order whose last piece was removed', () => {
		expect(orderTotals({ ...POUNDS, lines: [] }, { goodsINR: 0, totalINR: 0 })).toEqual({
			subtotalINR: 0,
			subtotalPaid: 0,
			totalINR: 0,
			totalPaid: 0,
		});
	});
});

describe('inCurrencyPaid: rupees of an order in the currency paid', () => {
	it('reads a full payment as exactly the total', () => {
		expect(inCurrencyPaid({ ...POUNDS, totalINR: 27_017, totalPaid: 250.41 })(27_017)).toBe(250.41);
		expect(inCurrencyPaid({ ...RUPEES, totalINR: 27_017, totalPaid: 27_017 })(5_000)).toBe(5_000);
	});

	it('reads an order that comes to nothing at the rate it keeps, never rupees as pounds', () => {
		expect(inCurrencyPaid({ ...POUNDS, totalINR: 0, totalPaid: 0 })(12_500)).toBe(115.85);
		expect(inCurrencyPaid({ currency: 'INR', totalINR: 0, totalPaid: 0 })(12_500)).toBe(12_500);
	});
});

describe('childrenPaid: a set’s children in the currency paid', () => {
	const convert = inOrderCurrency(POUNDS);
	const sum = (amounts: readonly number[]) => roundMoney(amounts.reduce((total, amount) => total + amount, 0));

	it('puts what rounding leaves over on the dearest one', () => {
		// Three thirds of ₹300 are £1.04 each, £3.12 together, while the set shown whole is £3.13: the first takes the penny.
		expect(childrenPaid([100, 100, 100], (amount) => foreignAmountFromINR(amount, 1 / 96, 0))).toEqual([
			1.05, 1.04, 1.04,
		]);
		expect(childrenPaid([0, 100, 0], convert)).toEqual([0, 0.93, 0]);
		expect(childrenPaid([0, 0], convert)).toEqual([0, 0]);
	});

	it('adds up to the set converted whole, and leaves rupees as they are, whatever the set', () => {
		const next = randoms(11);
		for (let i = 0; i < 2_000; i += 1) {
			const weights = Array.from({ length: 1 + next(6) }, (_, at) => ({
				key: `${at}`,
				weightINR: 1 + next(9_000),
			}));
			const shares = splitShares(100 + next(30_000), weights);
			const children = orderChildMoney(
				weights.map(({ key }) => ({
					role: 'piece' as const,
					key,
					quantity: 1,
					priceINR: shares.get(key) ?? 0,
				})),
				1 + next(5),
			).map((row) => row.lineTotalINR);
			expect(sum(childrenPaid(children, convert))).toBe(convert(sum(children)));
			expect(childrenPaid(children, inOrderCurrency(RUPEES))).toEqual(children);
		}
	});
});
