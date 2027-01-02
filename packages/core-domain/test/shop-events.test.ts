import type { SaleRule, SaleSetup, ShopEvent } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import type { DateProblem } from '../src/date-rules/index';
import {
	applySaleRule,
	dueTransition,
	nextBoundary,
	publicShopEvent,
	resolveSaleRule,
	type SaleGroups,
	saleRuleProblem,
	salePriceINR,
	type SaleRuleSource,
	saleRunsAt,
	saleTargets,
	saleWarning,
	shopEventPublishProblems,
	shopEventSaveProblems,
	shopEventTimeProblem,
	windowsOverlap,
} from '../src/events/index';

const rule = (kind: SaleRule['kind'], value: number, skuPrices: Record<string, number> = {}): SaleRule => ({
	kind,
	value,
	skuPrices,
});

const sale = (partial: Partial<ShopEvent> = {}): ShopEvent => ({
	id: 'evt_1',
	type: 'sale',
	name: 'Puja Sale',
	title: { en: 'Puja Sale', bn: 'পুজোর সেল' },
	message: { en: 'Up to 30% off', bn: '৩০% পর্যন্ত ছাড়' },
	startsAt: '2027-09-20T04:30:00.000Z',
	endsAt: '2027-09-27T18:29:00.000Z',
	sale: {
		categories: [{ categoryId: 'cat_saree', rule: rule('percent', 20), exceptions: [] }],
		tags: [],
		products: [],
		includeSets: false,
	},
	linkHref: null,
	showCountdown: true,
	showPopup: true,
	popupAssetIds: [],
	imageVersions: {},
	popupImageSide: 'right',
	nowLiveDays: 3,
	launch: { categoryIds: [], tagIds: [], productIds: [], heldProductIds: [] },
	status: 'draft',
	publishedAt: null,
	startedAt: null,
	endedAt: null,
	cancelledAt: null,
	messageQueuedAt: null,
	messageSentAt: null,
	launchList: null,
	launchReport: null,
	saleRecord: null,
	revision: 0,
	...partial,
});

describe('applySaleRule', () => {
	it('rounds a percent down to whole rupees', () => {
		expect(applySaleRule(rule('percent', 20), 4_999, 'A')).toBe(3_999);
	});

	it('takes a flat amount off', () => {
		expect(applySaleRule(rule('amount', 500), 4_999, 'A')).toBe(4_499);
	});

	it('uses a per-SKU fixed price before the rule value', () => {
		const fixed = rule('fixed', 3_000, { B: 4_200 });
		expect(applySaleRule(fixed, 4_999, 'A')).toBe(3_000);
		expect(applySaleRule(fixed, 5_999, 'B')).toBe(4_200);
	});

	it('refuses ₹ 0, a price above normal, and more off than the price', () => {
		expect(applySaleRule(rule('fixed', 0), 4_999, 'A')).toBeNull();
		expect(applySaleRule(rule('fixed', 6_000), 4_999, 'A')).toBeNull();
		expect(applySaleRule(rule('amount', 5_000), 4_999, 'A')).toBeNull();
		expect(applySaleRule(rule('percent', 100), 4_999, 'A')).toBeNull();
	});

	it('treats an unchanged price as no sale', () => {
		expect(applySaleRule(rule('fixed', 4_999), 4_999, 'A')).toBeNull();
	});
});

describe('resolveSaleRule', () => {
	const setup: SaleSetup = {
		categories: [
			{
				categoryId: 'cat_saree',
				rule: rule('percent', 20),
				exceptions: [
					{ productId: 'p_held', mode: 'held', rule: null },
					{ productId: 'p_own', mode: 'own', rule: rule('amount', 1_000) },
				],
			},
			{ categoryId: 'cat_silk', rule: rule('percent', 30), exceptions: [] },
		],
		tags: [],
		products: [{ productId: 'p_single', rule: rule('fixed', 999) }],
		includeSets: false,
	};
	const inBoth: SaleGroups = {
		inCategory: (id) => id === 'cat_saree' || id === 'cat_silk',
		hasTag: () => false,
	};

	it('puts a product rule first', () => {
		expect(resolveSaleRule(setup, 'p_single', inBoth)?.source).toBe('product');
	});

	it('puts an exception before the category rule', () => {
		const found = resolveSaleRule(setup, 'p_own', inBoth);
		expect(found?.source).toBe('exception');
		expect(salePriceINR(found?.candidates ?? [], 5_000, 'A')).toBe(4_000);
	});

	it('keeps a held product out even when another category would discount it', () => {
		expect(resolveSaleRule(setup, 'p_held', inBoth)).toEqual({ source: 'held', candidates: [] });
	});

	it('gives the lower price when two categories disagree', () => {
		const found = resolveSaleRule(setup, 'p_any', inBoth);
		expect(found?.candidates).toHaveLength(2);
		expect(salePriceINR(found?.candidates ?? [], 10_000, 'A')).toBe(7_000);
	});

	it('leaves a product outside the sale alone', () => {
		expect(resolveSaleRule(setup, 'p_other', { inCategory: () => false, hasTag: () => false })).toBeNull();
	});
});

/**
 * The sale price a product gets, for every way a tag, a category, an exception and the product's own rule can meet
 * (owner, 2026-12-25: a tag counts as a category does). Every line's normal price is ₹ 1,000.
 */
describe('a sale by tag beside category, exception and product rules', () => {
	type Way = 'none' | 'rule' | 'own' | 'held';
	const line = (way: Way, value: number, own: number) => ({
		rule: rule('percent', value),
		exceptions:
			way === 'own'
				? [{ productId: 'p', mode: 'own' as const, rule: rule('percent', own) }]
				: way === 'held'
					? [{ productId: 'p', mode: 'held' as const, rule: null }]
					: [],
	});
	const price = (row: { category: Way; tag: Way; product: boolean; categoryOff?: number; tagOff?: number }) => {
		const setup: SaleSetup = {
			categories: [{ categoryId: 'cat', ...line(row.category, row.categoryOff ?? 20, 5) }],
			tags: [{ tagId: 'ptag', ...line(row.tag, row.tagOff ?? 30, 8) }],
			products: row.product ? [{ productId: 'p', rule: rule('percent', 1) }] : [],
			includeSets: false,
		};
		const found = resolveSaleRule(setup, 'p', {
			inCategory: () => row.category !== 'none',
			hasTag: () => row.tag !== 'none',
		});
		return found && [found.source, salePriceINR(found.candidates, 1_000, 'A')];
	};

	it.each<[Way, Way, SaleRuleSource | null, number | null]>([
		// category, tag, where the rule came from, the price (null: the shop price stays)
		['none', 'none', null, null],
		['rule', 'none', 'category', 800],
		['own', 'none', 'exception', 950],
		['held', 'none', 'held', null],
		['none', 'rule', 'tag', 700],
		['none', 'own', 'exception', 920],
		['none', 'held', 'held', null],
		// Both reach it: the lower price wins, whichever gives it.
		['rule', 'rule', 'category', 700],
		// An own rule in either line goes before both group rules and before a hold.
		['own', 'rule', 'exception', 950],
		['rule', 'own', 'exception', 920],
		['own', 'own', 'exception', 920],
		['own', 'held', 'exception', 950],
		['held', 'own', 'exception', 920],
		// Held in either line keeps it out of the other.
		['held', 'rule', 'held', null],
		['rule', 'held', 'held', null],
		['held', 'held', 'held', null],
	])('category %s, tag %s: %s, ₹ %s', (category, tag, source, saleINR) => {
		expect(price({ category, tag, product: false })).toEqual(source && [source, saleINR]);
		// The product's own rule goes before everything.
		expect(price({ category, tag, product: true })).toEqual(['product', 990]);
	});

	it('takes the lower price from the category as well as from the tag', () => {
		expect(price({ category: 'rule', tag: 'rule', product: false, categoryOff: 40, tagOff: 30 })?.[1]).toBe(600);
		expect(price({ category: 'rule', tag: 'rule', product: false, categoryOff: 10, tagOff: 30 })?.[1]).toBe(700);
	});

	it('names the tag a rule came from, and never two at once', () => {
		const setup: SaleSetup = {
			categories: [{ categoryId: 'cat', rule: rule('percent', 20), exceptions: [] }],
			tags: [
				{ tagId: 'ptag_a', rule: rule('amount', 300), exceptions: [] },
				{ tagId: 'ptag_b', rule: rule('fixed', 650), exceptions: [] },
			],
			products: [],
			includeSets: false,
		};
		const found = resolveSaleRule(setup, 'p', { inCategory: () => true, hasTag: () => true });
		expect(found?.candidates.map(({ categoryId, tagId }) => [categoryId, tagId])).toEqual([
			['cat', null],
			[null, 'ptag_a'],
			[null, 'ptag_b'],
		]);
		expect(salePriceINR(found?.candidates ?? [], 1_000, 'A')).toBe(650);
	});

	it('refuses an impossible rule or exception in a tag line on Save', () => {
		const bad = (value: number, own: number) =>
			shopEventSaveProblems('sale', {
				...sale(),
				sale: {
					categories: [],
					tags: [{ tagId: 'ptag', ...line('own', value, own) }],
					products: [],
					includeSets: false,
				},
			}).map((row) => [row.code, row.target]);
		expect(bad(0, 10)).toEqual([['bad_rule', 'ptag']]);
		expect(bad(10, 0)).toEqual([['bad_rule', 'p']]);
		expect(bad(10, 10)).toEqual([]);
	});
});

describe('rule checks', () => {
	it('refuses impossible rules on Save', () => {
		expect(saleRuleProblem(rule('percent', 0))).toBe('percent_out_of_range');
		expect(saleRuleProblem(rule('amount', 10.5))).toBe('amount_not_whole');
		expect(saleRuleProblem(rule('fixed', 0))).toBe('fixed_zero');
		expect(saleRuleProblem(rule('percent', 25))).toBeNull();
	});

	it('warns above 60% off', () => {
		expect(saleWarning(1_000, 390)).toBe(true);
		expect(saleWarning(1_000, 400)).toBe(false);
		expect(saleWarning(1_000, null)).toBe(false);
	});

	it('refuses an end before the start on Save', () => {
		const body = { ...sale(), endsAt: '2027-09-19T00:00:00.000Z' };
		expect(shopEventSaveProblems('sale', body).map((row) => row.code)).toContain('end_before_start');
	});
});

describe('publish checks', () => {
	it('passes a complete sale', () => {
		expect(shopEventPublishProblems(sale(), ['en', 'bn'])).toEqual([]);
	});

	it('needs both languages, a start, an end and an item', () => {
		const codes = shopEventPublishProblems(
			sale({
				title: { en: 'Puja Sale' },
				startsAt: null,
				endsAt: null,
				sale: { categories: [], tags: [], products: [], includeSets: false },
			}),
			['en', 'bn'],
		).map((row) => `${row.code}:${row.target}`);
		expect(codes).toEqual(['missing_text:title:bn', 'missing_start:startsAt', 'missing_end:endsAt', 'no_items:']);
	});

	it('counts a rich-editor message with no words as missing', () => {
		const codes = shopEventPublishProblems(sale({ message: { en: '<p>Up to 30% off</p>', bn: '<p></p>' } }), [
			'en',
			'bn',
		]).map((row) => `${row.code}:${row.target}`);
		expect(codes).toEqual(['missing_text:message:bn']);
	});

	it('names what the date rules found wrong with a start or an end', () => {
		const named = (target: 'startsAt' | 'endsAt', why: DateProblem['why'], boundary: string | null = null) => {
			const { code, target: at, detail } = shopEventTimeProblem(target, { why, boundary } as DateProblem);
			return [code, at, detail];
		};
		expect(named('startsAt', 'before_now')).toEqual(['start_passed', 'startsAt', '']);
		expect(named('endsAt', 'before_now')).toEqual(['end_passed', 'endsAt', '']);
		expect(named('endsAt', 'before_start')).toEqual(['end_before_start', 'endsAt', '']);
		expect(named('endsAt', 'beyond_horizon', '2027-05-08')).toEqual(['too_far_ahead', 'endsAt', '2027-05-08']);
		expect(named('startsAt', 'beyond_horizon')).toEqual(['too_far_ahead', 'startsAt', '']);
	});

	it('refuses an event already published', () => {
		expect(shopEventPublishProblems(sale({ status: 'scheduled' }), ['en'])[0]?.code).toBe('not_draft');
	});
});

describe('the clock', () => {
	it('starts a scheduled event at its start and ends a live sale at its end', () => {
		const start = new Date('2027-09-20T04:30:00.000Z');
		expect(dueTransition(sale({ status: 'scheduled' }), new Date(start.getTime() - 1))).toBeNull();
		expect(dueTransition(sale({ status: 'scheduled' }), start)).toBe('start');
		expect(dueTransition(sale({ status: 'live' }), new Date('2027-09-27T18:30:00.000Z'))).toBe('end');
		expect(dueTransition(sale({ status: 'draft' }), new Date('2030-01-01'))).toBeNull();
	});

	it('goes on with a launch that has a list and no report yet, and with no other', () => {
		const at = new Date('2027-09-21T00:00:00.000Z');
		const launchList = { liveCategoryIds: [], productIds: ['p1'], liveProductIds: [], skippedProductIds: [] };
		const launchReport = { liveProductIds: ['p1'], liveCategoryIds: [], skippedProductIds: [], failed: [] };
		const launch = (over: Partial<ShopEvent>) =>
			dueTransition(sale({ type: 'launch', status: 'live', endsAt: null, ...over }), at);
		expect(launch({ launchList })).toBe('go_on');
		expect(launch({ launchList, launchReport })).toBeNull();
		// Started before the list was kept: nobody knows what it had left to do.
		expect(launch({})).toBeNull();
		expect(launch({ launchList, status: 'cancelled' })).toBeNull();
	});

	it('runs sale prices by the clock, even before the status write', () => {
		const during = new Date('2027-09-21T00:00:00.000Z');
		expect(saleRunsAt(sale({ status: 'scheduled' }), during)).toBe(true);
		expect(saleRunsAt(sale({ status: 'draft' }), during)).toBe(false);
		expect(saleRunsAt(sale({ status: 'live' }), new Date('2027-09-27T18:30:00.000Z'))).toBe(false);
	});

	it('finds overlapping windows', () => {
		const a = { startsAt: '2027-09-01T00:00:00Z', endsAt: '2027-09-10T00:00:00Z' };
		expect(windowsOverlap(a, { startsAt: '2027-09-09T00:00:00Z', endsAt: '2027-09-12T00:00:00Z' })).toBe(true);
		expect(windowsOverlap(a, { startsAt: '2027-09-10T00:00:00Z', endsAt: null })).toBe(false);
	});
});

describe('publicShopEvent', () => {
	it('counts down to the start, then to the end of a sale', () => {
		const before = publicShopEvent(sale({ status: 'scheduled' }), 'bn', new Date('2027-09-01'), []);
		expect(before).toMatchObject({
			phase: 'upcoming',
			countdownTo: '2027-09-20T04:30:00.000Z',
			title: 'পুজোর সেল',
		});
		const during = publicShopEvent(sale({ status: 'live' }), 'en', new Date('2027-09-21'), []);
		expect(during).toMatchObject({ phase: 'running', countdownTo: '2027-09-27T18:30:00.000Z' });
		expect(publicShopEvent(sale({ status: 'live' }), 'en', new Date('2027-09-28'), [])).toBeNull();
	});

	it('keeps a launch popup 60 days from the start, not from publishing', () => {
		const launch = sale({
			type: 'launch',
			status: 'live',
			endsAt: null,
			startsAt: '2027-09-01T04:30:00.000Z',
			publishedAt: '2027-08-01T00:00:00.000Z',
		});
		const day59 = publicShopEvent(launch, 'en', new Date('2027-10-30T00:00:00.000Z'), []);
		expect(day59).toMatchObject({ phase: 'launched', countdownTo: null, popupUntil: '2027-10-31T04:30:00.000Z' });
		expect(publicShopEvent(launch, 'en', new Date('2027-10-31T05:00:00.000Z'), [])).toBeNull();
	});

	it('shows nothing for drafts and cancelled events', () => {
		expect(publicShopEvent(sale(), 'en', new Date('2027-09-01'), [])).toBeNull();
		expect(publicShopEvent(sale({ status: 'cancelled' }), 'en', new Date('2027-09-01'), [])).toBeNull();
	});
});

describe('event rule edges', () => {
	it('refuses bad own rules, bad product rules and an end before the start on Save', () => {
		const body = {
			...sale(),
			sale: {
				categories: [
					{
						categoryId: 'cat_saree',
						rule: rule('percent', 20),
						exceptions: [
							{ productId: 'p_own', mode: 'own' as const, rule: rule('amount', 1.5) },
							{ productId: 'p_ok', mode: 'own' as const, rule: rule('percent', 10) },
							{ productId: 'p_held', mode: 'held' as const, rule: null },
						],
					},
				],
				tags: [],
				products: [
					{ productId: 'p_bad', rule: rule('fixed', 0) },
					{ productId: 'p_good', rule: rule('fixed', 900) },
				],
			},
			endsAt: '2027-09-20T04:30:00.000Z',
		};
		expect(shopEventSaveProblems('sale', body as never).map((row) => `${row.code}:${row.target}`)).toEqual([
			'bad_rule:p_own',
			'bad_rule:p_bad',
			'end_before_start:endsAt',
		]);
		expect(shopEventSaveProblems('sale', { ...body, startsAt: null } as never)).toHaveLength(2);
		expect(shopEventSaveProblems('launch', body as never)).toEqual([]);
		const badCategory = {
			...sale(),
			sale: {
				categories: [{ categoryId: 'cat_x', rule: rule('percent', 120), exceptions: [] }],
				tags: [],
				products: [],
			},
		};
		expect(shopEventSaveProblems('sale', badCategory as never).map((row) => row.target)).toEqual(['cat_x']);
	});

	it('asks for a start, a sale’s end, and a launch item', () => {
		const codes = (event: ShopEvent) => shopEventPublishProblems(event, ['en', 'bn']).map((row) => row.code);
		expect(codes(sale({ startsAt: null }))).toEqual(['missing_start']);
		expect(codes(sale({ endsAt: null }))).toEqual(['missing_end']);
		const launch = sale({ type: 'launch', endsAt: null });
		expect(codes(launch)).toEqual(['no_items']);
		expect(
			codes({ ...launch, launch: { categoryIds: ['cat_new'], tagIds: [], productIds: [], heldProductIds: [] } }),
		).toEqual([]);
		expect(
			codes({ ...launch, launch: { categoryIds: [], tagIds: ['ptag_1'], productIds: [], heldProductIds: [] } }),
		).toEqual([]);
		expect(
			codes({ ...launch, launch: { categoryIds: [], tagIds: [], productIds: ['p1'], heldProductIds: [] } }),
		).toEqual([]);
		expect(codes(sale({ message: {} }))).toEqual(['missing_text', 'missing_text']);
	});

	it('knows the next moment the clock acts on', () => {
		expect(nextBoundary(sale({ status: 'scheduled' }))).toBe('2027-09-20T04:30:00.000Z');
		expect(nextBoundary(sale({ status: 'live' }))).toBe('2027-09-27T18:30:00.000Z');
		expect(nextBoundary(sale({ status: 'live', type: 'launch' }))).toBeNull();
		expect(nextBoundary(sale({ status: 'draft' }))).toBeNull();
		expect(saleRunsAt(sale({ status: 'live', endsAt: null }), new Date('2027-09-21T00:00:00.000Z'))).toBe(false);
		expect(saleRunsAt(sale({ status: 'ended' }), new Date('2027-09-21T00:00:00.000Z'))).toBe(false);
		expect(
			dueTransition(sale({ status: 'scheduled', startsAt: null }), new Date('2027-09-21T00:00:00.000Z')),
		).toBeNull();
		expect(dueTransition(sale({ status: 'live', endsAt: null }), new Date('2027-09-30T00:00:00.000Z'))).toBeNull();
	});

	it('shows the shop the right text, phase and lines', () => {
		const at = new Date('2027-09-01T00:00:00.000Z');
		const image = { assetId: 'a', width: 1, height: 1, alt: '', dominantColor: null, thumbHash: null, roles: {} };
		expect(publicShopEvent(sale({ status: 'scheduled', startsAt: null }), 'en', at, [])).toBeNull();
		expect(publicShopEvent(sale({ status: 'scheduled', endsAt: null }), 'en', at, [])).toBeNull();
		const fallback = publicShopEvent(
			sale({ status: 'scheduled', title: { en: ' Puja ' }, message: {} }),
			'bn',
			at,
			[image] as never,
		);
		expect(fallback).toMatchObject({ title: 'Puja', message: '', popupImages: [image], popupImageSide: 'right' });
		const hidden = publicShopEvent(
			sale({ status: 'scheduled', showPopup: false, showCountdown: false }),
			'en',
			at,
			[image] as never,
		);
		expect(hidden).toMatchObject({ popupUntil: null, stripUntil: null, popupImages: [] });
		const launch = sale({ type: 'launch', status: 'live', endsAt: null, startsAt: '2027-08-31T00:00:00.000Z' });
		expect(publicShopEvent({ ...launch, showPopup: false, showCountdown: false }, 'en', at, [])).toBeNull();
		expect(publicShopEvent({ ...launch, showPopup: false }, 'en', at, [])).toMatchObject({
			phase: 'launched',
			countdownTo: null,
		});
		expect(publicShopEvent({ ...launch, showCountdown: false }, 'en', at, [])).toMatchObject({
			phase: 'launched',
			stripUntil: null,
		});
		expect(publicShopEvent({ ...launch, startsAt: '2027-09-02T00:00:00.000Z' }, 'en', at, [])).toMatchObject({
			phase: 'upcoming',
		});
	});
});

describe('sale pricing edges', () => {
	it('refuses a price that is not a positive number, and a fixed price with a part rupee', () => {
		expect(applySaleRule(rule('percent', 10), Number.NaN, 'S')).toBeNull();
		expect(applySaleRule(rule('percent', 10), 0, 'S')).toBeNull();
		expect(saleRuleProblem(rule('fixed', 900, { S: 10.5 }))).toBe('fixed_not_whole');
		expect(saleRuleProblem(rule('fixed', -1, { S: 100 }))).toBe('fixed_not_whole');
		expect(saleRuleProblem(rule('fixed', 0, { S: 100 }))).toBeNull();
	});

	it('keeps the first of two equal prices, and lists what a sale names', () => {
		const candidates = [
			{ rule: rule('amount', 100), source: 'category' as const, categoryId: 'a', tagId: null },
			{ rule: rule('fixed', 900), source: 'category' as const, categoryId: 'b', tagId: null },
		];
		expect(salePriceINR(candidates, 1_000, 'S')).toBe(900);
		expect(
			saleTargets({
				categories: [{ categoryId: 'cat_saree', rule: rule('percent', 20), exceptions: [] }],
				tags: [{ tagId: 'ptag_slow', rule: rule('percent', 5), exceptions: [] }],
				products: [{ productId: 'p1', rule: rule('percent', 10) }],
				includeSets: false,
			}),
		).toEqual({ productIds: ['p1'], categoryIds: ['cat_saree'], tagIds: ['ptag_slow'] });
		expect(
			windowsOverlap(
				{ startsAt: '2027-01-01T00:00:00Z', endsAt: null },
				{ startsAt: '2027-02-01T00:00:00Z', endsAt: null },
			),
		).toBe(true);
	});
});
