import { BUNDLE_CATEGORY_MAX, BUNDLE_TAKE_MAX } from '@saha-textile/contracts/values';
import { describe, expect, it } from 'vitest';

import { categoryLimitRefusal, mostTaken, setRefusalKey, takeRefusal } from './set-refusal';

import type { BundleLevel } from '@saha-textile/contracts';

const level = (take: number, held: number, limit?: number): BundleLevel =>
	({
		take,
		items: Array.from({ length: held }, (_, at) => ({ productId: `p${at}` })),
		source: limit === undefined ? { kind: 'items' } : { kind: 'category', categoryId: 'c1', limit },
	}) as unknown as BundleLevel;

describe('what the save of a set refuses', () => {
	it('names the limit of a number that is out of it, and nothing for the others', () => {
		expect(setRefusalKey('bundle_take_range')).toEqual({
			key: 'prod_problem_bundle_take_range',
			params: { max: String(BUNDLE_TAKE_MAX) },
		});
		expect(setRefusalKey('bundle_category_limit')?.params).toEqual({ max: String(BUNDLE_CATEGORY_MAX) });
		expect(setRefusalKey('bundle_method_needed')).toEqual({
			key: 'prod_problem_bundle_method_needed',
			params: {},
		});
	});

	it('leaves any other message to the words it has', () => {
		for (const message of ['', 'money_lands_not_set:paid_by_bank', 'The bundle_take_range is wrong'])
			expect(setRefusalKey(message)).toBeNull();
	});
});

describe('how many a shopper takes from a level', () => {
	it('is 1 to what is picked for it, and never above the set’s limit', () => {
		expect([mostTaken(level(1, 0)), mostTaken(level(1, 3)), mostTaken(level(1, BUNDLE_TAKE_MAX + 5))]).toEqual([
			1,
			3,
			BUNDLE_TAKE_MAX,
		]);
		// A category fills the level by itself, so nothing is picked for it.
		expect(mostTaken(level(1, 0, 12))).toBe(BUNDLE_TAKE_MAX);
	});

	it('is refused outside the limit, in part pieces, and above what the level holds', () => {
		const said = (one: BundleLevel) => takeRefusal(one)?.key ?? null;
		for (const take of [0, -2, 2.5, BUNDLE_TAKE_MAX + 1])
			expect(said(level(take, 50))).toBe('prod_problem_bundle_take_range');
		expect(said(level(3, 2))).toBe('prod_problem_bundle_takes_too_many');
		expect(said(level(2, 2))).toBeNull();
		// An empty level is named by the page's own checks, and a category's level holds what the category has.
		expect(said(level(3, 0))).toBeNull();
		expect(said(level(3, 0, 12))).toBeNull();
	});
});

describe('how many products a category fills a level with', () => {
	it('is refused outside its limit', () => {
		expect(categoryLimitRefusal(level(1, 0, BUNDLE_CATEGORY_MAX + 1))?.key).toBe(
			'prod_problem_bundle_category_limit',
		);
		expect(categoryLimitRefusal(level(1, 0, BUNDLE_CATEGORY_MAX))).toBeNull();
		expect(categoryLimitRefusal(level(1, 2))).toBeNull();
	});
});
