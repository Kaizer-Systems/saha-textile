import type { ShopEvent, ZoneRule } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	bundleCategories,
	commissionRuleSetsInUse,
	couponCategories,
	eventCategories,
	faqCategories,
	ruleSetCategories,
	shippingRuleSetsInUse,
	zoneCategories,
} from '../src/index';

const now = new Date('2026-12-26T12:00:00.000Z');

const looksFor = (field: string | null, value: unknown) => ({ kind: 'condition', id: 'c', field, op: 'in', value });
const group = (...items: unknown[]) => ({ kind: 'group', id: 'g', join: 'all', items });
const result = { kind: 'result', id: 'r', result: {} };
const rules = (...nodes: unknown[]) =>
	ruleSetCategories({ steps: nodes.map((node) => ({ node })) } as unknown as Parameters<typeof ruleSetCategories>[0]);

describe('the categories a rule set looks at', () => {
	it('are in every condition of a category, in each branch, band and group, and each is told once', () => {
		const when = group(looksFor('line.category', ['silk', 'cotton']), group(looksFor('line.mainCategory', 'tant')));
		const more = {
			kind: 'if',
			id: 'n2',
			when: group(looksFor('line.category', ['silk'])),
			then: null,
			otherwise: result,
		};
		const bands = {
			kind: 'bands',
			id: 'n3',
			field: 'cart.units',
			bands: [
				{ id: 'b1', then: { ...more, when: group(looksFor('line.category', 'jamdani')) } },
				{ id: 'b2', then: null },
			],
			otherwise: { ...more, when: group(looksFor('line.category', ['linen'])) },
		};
		expect(rules({ kind: 'if', id: 'n1', when, then: more, otherwise: bands }, null, result)).toEqual([
			'silk',
			'cotton',
			'tant',
			'jamdani',
			'linen',
		]);
	});

	it('are none where a condition is not of a category, or not filled in', () => {
		const when = group(
			looksFor(null, 'silk'),
			looksFor('line.product', ['prd_1']),
			looksFor('line.category', null),
			looksFor('line.mainCategory', ''),
			looksFor('line.category', 5),
		);
		expect(rules({ kind: 'if', id: 'n1', when, then: result, otherwise: null })).toEqual([]);
	});
});

describe('the categories an event holds', () => {
	const event = (type: ShopEvent['type'], status: ShopEvent['status'], launchReport: unknown = null) =>
		eventCategories({
			type,
			status,
			launchReport,
			sale: { categories: [{ categoryId: 'silk' }, { categoryId: 'silk' }] },
			launch: { categoryIds: ['tant', 'tant'] },
		} as unknown as ShopEvent);

	it('are a sale’s until it is over', () => {
		for (const status of ['draft', 'scheduled', 'live'] as const) expect(event('sale', status)).toEqual(['silk']);
		for (const status of ['ended', 'cancelled'] as const) expect(event('sale', status)).toEqual([]);
	});

	it('are a launch’s until it has put its items live', () => {
		for (const status of ['draft', 'scheduled', 'live'] as const) expect(event('launch', status)).toEqual(['tant']);
		expect(event('launch', 'live', { liveCategoryIds: ['tant'] })).toEqual([]);
		for (const status of ['ended', 'cancelled'] as const) expect(event('launch', status)).toEqual([]);
	});
});

describe('the categories a price holds', () => {
	const silk = { kind: 'categories' as const, categoryIds: ['silk', 'silk'], includeSubcategories: true };

	it('are a coupon’s to the end of its last minute', () => {
		expect(couponCategories({ scope: silk, validUntil: null }, now)).toEqual(['silk']);
		const night = { scope: silk, validUntil: '2026-12-26T18:29:00.000Z' };
		expect(couponCategories(night, new Date('2026-12-26T18:29:59.999Z'))).toEqual(['silk']);
		expect(couponCategories(night, new Date('2026-12-26T18:30:00.000Z'))).toEqual([]);
		expect(couponCategories({ scope: { kind: 'wholeOrder' }, validUntil: null }, now)).toEqual([]);
	});

	it('are a zone’s, by what its rules are for and by their conditions, until each rule is over', () => {
		const rule = (scope: unknown, over: object = {}) =>
			({ scope, when: null, validUntil: null, ...over }) as unknown as ZoneRule;
		const zone = [
			rule({ tier: 'category', categoryIds: ['silk'] }),
			rule({ tier: 'allProducts' }, { when: group(looksFor('line.categoryIds', ['tant', 'silk'])) }),
			rule({ tier: 'category', categoryIds: ['linen'] }, { validUntil: '2026-12-25T18:29:00.000Z' }),
		];
		expect(zoneCategories({ status: 'draft', rules: zone }, now)).toEqual(['silk', 'tant']);
		expect(zoneCategories({ status: 'archived', rules: zone }, now)).toEqual([]);
	});
});

it('are those a set’s levels are filled from, and a live question’s', () => {
	const levels = [
		{ source: { kind: 'items' } },
		{ source: { kind: 'category', categoryId: 'silk' } },
		{ source: { kind: 'category', categoryId: 'silk' } },
	];
	expect(bundleCategories({ levels } as unknown as Parameters<typeof bundleCategories>[0])).toEqual(['silk']);
	expect(faqCategories({ status: 'live', categoryIds: ['silk'] })).toEqual(['silk']);
	expect(faqCategories({ status: 'draft', categoryIds: ['silk'] })).toEqual([]);
});

it('tells the rule sets that are applied somewhere: a courier’s fallback and an exception’s too, each once', () => {
	const courier = { kind: 'courier' as const, courierId: 'post', extra: { amountINR: 0, percent: 0 } };
	expect(
		shippingRuleSetsInUse(
			{
				domestic: { ...courier, fallbackRuleSetId: 'rs_a' },
				international: { kind: 'ruleSet', ruleSetId: null },
			},
			[
				{ domestic: { kind: 'ruleSet', ruleSetId: 'rs_b' }, international: { kind: 'free' } },
				{ domestic: { kind: 'siteWide' }, international: { kind: 'ruleSet', ruleSetId: 'rs_a' } },
			],
		),
	).toEqual(['rs_a', 'rs_b']);
	const shop = (ruleSetId: string | null) => ({ locationId: 'loc', enabled: true, ruleSetId });
	expect(
		commissionRuleSetsInUse(
			{ shops: [shop('cs_a'), shop(null)] } as Parameters<typeof commissionRuleSetsInUse>[0],
			[{ choice: { kind: 'ruleSet', ruleSetId: 'cs_b' } }, { choice: { kind: 'none' } }],
		),
	).toEqual(['cs_a', 'cs_b']);
});
