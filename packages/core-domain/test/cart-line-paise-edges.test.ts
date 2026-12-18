import { describe, expect, it } from 'vitest';

import {
	cartLineTotalINR,
	cartQuantityProblem,
	MAX_PIECES_PER_LINE,
	type PricedCartLine,
} from '../src/catalog/cart-line';

/**
 * Paise rounding of metre lines and the quantity limits of both kinds of line. Only the fields
 * the two helpers read are filled in.
 */
const metreLine = (basePriceINR: number, addOns: number[] = []) =>
	({
		soldBy: 'metre',
		basePriceINR,
		unitPriceINR: basePriceINR,
		options: addOns.map((priceDeltaINR) => ({ priceDeltaINR })),
		shortestCutTenths: null,
	}) as unknown as PricedCartLine;

const pieceLine = (unitPriceINR: number, addOns: number[] = []) =>
	({
		soldBy: 'piece',
		basePriceINR: unitPriceINR,
		unitPriceINR,
		options: addOns.map((priceDeltaINR) => ({ priceDeltaINR })),
		shortestCutTenths: null,
	}) as unknown as PricedCartLine;

describe('metre line paise rounding', () => {
	it('charges exactly the metre price for one metre', () => {
		expect(cartLineTotalINR(metreLine(175.5), 10)).toBe(175.5);
	});

	it('rounds half a paisa up', () => {
		// 5 paise a metre × 0.1 m = half a paisa.
		expect(cartLineTotalINR(metreLine(0.05), 1)).toBe(0.01);
	});

	it('rounds a price given with a part-paisa to whole paise first', () => {
		// ₹175.505 is read as 17551 paise a metre; 1 m is ₹175.51.
		expect(cartLineTotalINR(metreLine(175.505), 10)).toBe(175.51);
	});

	it('gives a whole-paisa total for every length from 0.1 m to 10 m', () => {
		for (let tenths = 1; tenths <= 100; tenths += 1) {
			const total = cartLineTotalINR(metreLine(333.33), tenths);
			expect(Math.round(total * 100) / 100).toBe(total);
		}
	});

	it('adds the add-ons once, whatever the length', () => {
		expect(cartLineTotalINR(metreLine(100, [650, 49.5]), 1)).toBe(10 + 650 + 49.5);
		expect(cartLineTotalINR(metreLine(100, [650, 49.5]), 60)).toBe(600 + 650 + 49.5);
	});

	it('charges only the add-ons for a zero length', () => {
		expect(cartLineTotalINR(metreLine(100, [650]), 0)).toBe(650);
	});
});

describe('piece line totals', () => {
	it('multiplies the unit price and never adds the add-ons a second time', () => {
		expect(cartLineTotalINR(pieceLine(1499, [650]), 2)).toBe(2998);
	});

	it('charges nothing for zero pieces', () => {
		expect(cartLineTotalINR(pieceLine(1499), 0)).toBe(0);
	});
});

describe('cartQuantityProblem boundaries', () => {
	it('allows the piece limit itself and refuses one more', () => {
		expect(cartQuantityProblem(pieceLine(100), MAX_PIECES_PER_LINE)).toBeNull();
		expect(cartQuantityProblem(pieceLine(100), MAX_PIECES_PER_LINE + 1)).toBe('too_many_pieces');
	});

	it('never applies the piece limit to a metre line', () => {
		expect(cartQuantityProblem(metreLine(100), 500)).toBeNull();
	});

	it('allows a cut equal to the shortest and refuses one tenth less', () => {
		const line = { soldBy: 'metre' as const, shortestCutTenths: 25 };
		expect(cartQuantityProblem(line, 25)).toBeNull();
		expect(cartQuantityProblem(line, 24)).toBe('below_shortest_cut');
	});

	it('allows any length when no shortest cut is set', () => {
		expect(cartQuantityProblem({ soldBy: 'metre', shortestCutTenths: null }, 1)).toBeNull();
	});

	it('ignores a shortest cut on a piece line', () => {
		expect(cartQuantityProblem({ soldBy: 'piece', shortestCutTenths: 25 }, 1)).toBeNull();
	});
});
