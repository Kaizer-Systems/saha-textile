import { describe, expect, it } from 'vitest';

import { BoughtTogether, insightWeekId, weeklyBadges } from '../src/catalog/weekly-badges';

const pairsOf = (orders: readonly (readonly string[])[], limit = 24) => {
	const together = new BoughtTogether();
	for (const productIds of orders) together.add(productIds);
	return together.top(limit);
};

describe('weeklyBadges', () => {
	it('is stable for the same counts and writes nothing when there are no orders', () => {
		const counts = [
			{ productId: 'b', units: 2 },
			{ productId: 'a', units: 5 },
		];
		expect(weeklyBadges(counts)).toEqual(weeklyBadges(counts));
		expect(weeklyBadges([])).toEqual({ bestseller: [], trending: [] });
		expect(weeklyBadges(counts).bestseller[0]).toBe('a');
	});

	it('names the same week twice', () => {
		const now = new Date('2026-11-05T00:00:00.000Z');
		expect(insightWeekId(now)).toBe(insightWeekId(now));
	});

	it('counts a Sunday to the week it ends', () => {
		expect(insightWeekId(new Date('2026-11-08T06:00:00.000Z'))).toBe(
			insightWeekId(new Date('2026-11-02T06:00:00.000Z')),
		);
	});
});

describe('BoughtTogether', () => {
	it('pairs products that share an order in both directions, a product never with itself', () => {
		expect(pairsOf([['a', 'b'], ['a', 'b', 'a'], ['c']])).toEqual([
			{ sourceProductId: 'a', targetId: 'b' },
			{ sourceProductId: 'b', targetId: 'a' },
		]);
		expect(pairsOf([])).toEqual([]);
	});

	it('puts the pair bought together most often first, those bought as often by their ids, and stops at the limit', () => {
		const orders = [
			['z', 'y'],
			['c', 'd'],
			['z', 'y'],
			['a', 'b'],
		];
		expect(pairsOf(orders, 5).map((pair) => `${pair.sourceProductId}${pair.targetId}`)).toEqual([
			'yz',
			'zy',
			'ab',
			'ba',
			'cd',
		]);
	});
});
