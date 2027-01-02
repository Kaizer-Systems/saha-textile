import { describe, expect, it } from 'vitest';

import {
	INSIGHT_FILTER_KEYS,
	INSIGHT_SOURCE_FILTERS,
	InsightBreakdownQuery,
	InsightBreakdownRow,
	InsightChartSpec,
	InsightFilters,
	InsightQuery,
	InsightSeriesQuery,
	InsightSourceBreakdownQuery,
	InsightUnitEconomicsQuery,
	SaveInsightBoardRequest,
	SaveInsightSettingsRequest,
} from '../src/insights';

/** Business Insights contracts: what the filter bar, builders and settings may send. */

const messages = (result: { success: boolean; error?: { issues: Array<{ message: string }> } }) =>
	result.success ? [] : (result.error?.issues ?? []).map((issue) => issue.message);

describe('InsightQuery', () => {
	it('defaults to the last 30 days against last year', () => {
		expect(InsightQuery.parse({})).toMatchObject({ preset: 'last_30_days', compare: 'last_year' });
	});

	it('needs both days of a custom range, in order, and at most 800 days', () => {
		expect(messages(InsightQuery.safeParse({ preset: 'custom', from: '2026-01-01' }))).toEqual([
			'a custom range needs a start and an end',
		]);
		expect(messages(InsightQuery.safeParse({ preset: 'custom', from: '2026-02-01', to: '2026-01-01' }))).toEqual([
			'the start must not be after the end',
		]);
		expect(messages(InsightQuery.safeParse({ preset: 'custom', from: '2023-01-01', to: '2026-01-01' }))).toEqual([
			'a range can cover at most 800 days',
		]);
		expect(InsightQuery.safeParse({ preset: 'custom', from: '2026-01-01', to: '2026-02-01' }).success).toBe(true);
	});

	it('needs a season when the preset is a season', () => {
		expect(messages(InsightQuery.safeParse({ preset: 'season' }))).toEqual(['pick a season']);
		expect(InsightQuery.safeParse({ preset: 'season', season: 'puja-2026' }).success).toBe(true);
	});

	it('reads filters and a comma list of exclusions', () => {
		expect(InsightQuery.parse({ state: 'WB', exclude: 'kind:tant,state:DL' }).exclude).toEqual([
			'kind:tant',
			'state:DL',
		]);
		expect(InsightQuery.parse({ exclude: ['kind:tant'] }).exclude).toEqual(['kind:tant']);
		expect(InsightQuery.safeParse({ exclude: 'nonsense' }).success).toBe(false);
		expect(InsightQuery.safeParse({ priceBand: 'over_8000' }).success).toBe(true);
		expect(InsightQuery.safeParse({ priceBand: 'cheap' }).success).toBe(false);
	});
});

describe('breakdowns and series', () => {
	it('splits by something other than the grouping', () => {
		expect(messages(InsightBreakdownQuery.safeParse({ dim: 'kind', split: 'kind' }))).toEqual([
			'split by something other than the grouping',
		]);
		expect(InsightBreakdownQuery.parse({ dim: 'kind', split: 'month', top: '20' })).toMatchObject({
			top: 20,
			measure: 'sales',
			withCompare: false,
		});
	});

	it('reads the compare switch from a query string', () => {
		expect(InsightBreakdownQuery.parse({ dim: 'state', withCompare: 'true' }).withCompare).toBe(true);
		expect(InsightBreakdownQuery.parse({ dim: 'state', withCompare: '1' }).withCompare).toBe(true);
		expect(InsightBreakdownQuery.parse({ dim: 'state', withCompare: true }).withCompare).toBe(true);
		expect(InsightBreakdownQuery.parse({ dim: 'state', withCompare: 'no' }).withCompare).toBe(false);
		expect(InsightBreakdownQuery.safeParse({ dim: 'state', preset: 'custom' }).success).toBe(false);
	});

	it('ranks each split on its own and names each row’s kind only when asked', () => {
		expect(InsightBreakdownQuery.parse({ dim: 'product', split: 'month' })).toMatchObject({
			perSplit: false,
			withKind: false,
		});
		expect(
			InsightBreakdownQuery.parse({ dim: 'product', split: 'month', perSplit: '1', withKind: 'true' }),
		).toMatchObject({ perSplit: true, withKind: true });
		const row = { key: 'p1', label: 'P', splitKey: '2026-04', splitLabel: '2026-04', value: 1, compareValue: null };
		expect(InsightBreakdownRow.parse({ ...row, kindKey: 'k1', kindLabel: 'Tant' })).toMatchObject({
			kindKey: 'k1',
			kindLabel: 'Tant',
		});
		expect(InsightBreakdownRow.parse({ ...row, kindKey: null, kindLabel: null }).kindKey).toBeNull();
		expect(InsightBreakdownRow.parse(row).kindKey).toBeUndefined();
	});

	it('defaults a series to sales and a unit-economics view to India', () => {
		expect(InsightSeriesQuery.parse({}).measure).toBe('sales');
		expect(InsightSeriesQuery.safeParse({ preset: 'custom' }).success).toBe(false);
		expect(InsightUnitEconomicsQuery.parse({}).market).toBe('india');
		expect(InsightUnitEconomicsQuery.safeParse({ preset: 'season' }).success).toBe(false);
	});

	it('takes a six-digit swatch on a colour row, and none elsewhere', () => {
		const row = { key: 'red', label: 'Red', splitKey: null, splitLabel: null, value: 1, compareValue: null };
		expect(InsightBreakdownRow.parse({ ...row, swatch: '#B22222' }).swatch).toBe('#B22222');
		expect(InsightBreakdownRow.parse(row).swatch).toBeUndefined();
		expect(InsightBreakdownRow.safeParse({ ...row, swatch: 'red' }).success).toBe(false);
		// A value of several colours brings them all.
		const several = { ...row, swatch: '#000000', moreSwatches: ['#2e7d32'] };
		expect(InsightBreakdownRow.parse(several)).toMatchObject(several);
		expect(InsightBreakdownRow.safeParse({ ...several, moreSwatches: ['green'] }).success).toBe(false);
	});

	it('keeps a chart’s second number, or none', () => {
		const spec = {
			measure: 'sales',
			dim: 'month',
			split: null,
			type: 'bar',
			preset: 'this_fy',
			from: null,
			to: null,
			compare: 'none',
			filters: {},
			top: 12,
		};
		expect(InsightChartSpec.parse(spec).second).toBeUndefined();
		expect(InsightChartSpec.parse({ ...spec, second: 'orders' }).second).toBe('orders');
		expect(InsightChartSpec.safeParse({ ...spec, second: 'visits' }).success).toBe(false);
	});
});

describe('SaveInsightSettingsRequest', () => {
	const base = {
		seasons: [],
		attributeRoles: { fabric: null, colour: null, occasion: null },
		kindLevel: 1,
		demandWeights: { faster: 25, hearts: 25, searches: 25, alerts: 25, soldOut: 25 },
		packingPerOrder: 0,
		tabAccess: [],
		revision: 0,
	};
	const season = (id: string, from: string, to: string) => ({ id, name: { en: id }, from, to });

	it('accepts a seasons list in order', () => {
		expect(
			SaveInsightSettingsRequest.safeParse({ ...base, seasons: [season('puja', '2026-09-23', '2026-10-21')] })
				.success,
		).toBe(true);
	});

	it('refuses a season ending before it starts, longer than a year, or sharing an id', () => {
		expect(
			messages(
				SaveInsightSettingsRequest.safeParse({ ...base, seasons: [season('a', '2026-10-21', '2026-09-23')] }),
			),
		).toEqual(['a season must not end before it starts']);
		expect(
			messages(
				SaveInsightSettingsRequest.safeParse({ ...base, seasons: [season('a', '2025-01-01', '2026-06-01')] }),
			),
		).toEqual(['a season can cover at most a year']);
		expect(
			messages(
				SaveInsightSettingsRequest.safeParse({
					...base,
					seasons: [season('a', '2026-01-01', '2026-01-02'), season('a', '2026-02-01', '2026-02-02')],
				}),
			),
		).toEqual(['two seasons share an id']);
	});
});

describe('SaveInsightBoardRequest', () => {
	it('holds one ready-made chart or one saved chart per card', () => {
		expect(
			SaveInsightBoardRequest.parse({
				name: 'Monday',
				cards: [{ id: 'c1', widget: 'E2', chartId: null, size: 'm' }],
			}),
		).toMatchObject({ dates: 'page', openTo: 'me', home: false });
		expect(
			messages(
				SaveInsightBoardRequest.safeParse({
					name: 'x',
					cards: [{ id: 'c1', widget: 'E2', chartId: 'ch1', size: 'm' }],
				}),
			),
		).toEqual(['a card holds one ready-made chart or one saved chart']);
		expect(
			messages(
				SaveInsightBoardRequest.safeParse({
					name: 'x',
					cards: [{ id: 'c1', widget: null, chartId: null, size: 'm' }],
				}),
			),
		).toEqual(['a card holds one ready-made chart or one saved chart']);
	});
});

describe("the builder's other sources", () => {
	const base = { source: 'stock', measure: 'stockPieces', dim: 'kind' };

	it("reads a source's number and groupings, and refuses ones the source lacks", () => {
		expect(InsightSourceBreakdownQuery.parse(base)).toMatchObject({ top: 12, preset: 'last_30_days' });
		expect(messages(InsightSourceBreakdownQuery.safeParse({ ...base, measure: 'runningCost' }))).toEqual([
			'this source does not hold that number',
		]);
		expect(messages(InsightSourceBreakdownQuery.safeParse({ ...base, dim: 'month' }))).toEqual([
			'this source cannot be grouped by that',
		]);
		expect(messages(InsightSourceBreakdownQuery.safeParse({ ...base, split: 'state' }))).toEqual([
			'this source cannot be split by that',
		]);
		expect(messages(InsightSourceBreakdownQuery.safeParse({ ...base, split: 'kind' }))).toEqual([
			'split by something other than the grouping',
		]);
		expect(InsightSourceBreakdownQuery.safeParse({ ...base, split: 'location' }).success).toBe(true);
		expect(messages(InsightSourceBreakdownQuery.safeParse({ ...base, preset: 'custom' }))).toEqual([
			'a custom range needs a start and an end',
		]);
	});

	it('names the filter bar fields each source is narrowed by', () => {
		expect([...INSIGHT_FILTER_KEYS].sort()).toEqual(
			Object.keys(InsightFilters.shape)
				.filter((key) => key !== 'exclude')
				.sort(),
		);
		expect(INSIGHT_SOURCE_FILTERS.returns).toEqual(INSIGHT_FILTER_KEYS);
		expect(INSIGHT_SOURCE_FILTERS.stock).toEqual(INSIGHT_SOURCE_FILTERS.purchases);
		expect(INSIGHT_SOURCE_FILTERS.stock).not.toContain('state');
		expect(INSIGHT_SOURCE_FILTERS.stock).toContain('supplier');
		expect(INSIGHT_SOURCE_FILTERS.costs).toEqual([]);
	});

	it('reads conditions sent as JSON, up to three groups deep', () => {
		const leaf = { match: 'all', filters: [{ field: 'state', op: 'is', values: ['WB'] }] };
		const nest = (inner: object) => ({ match: 'any', filters: [], groups: [inner] });
		const send = (conditions: unknown) =>
			InsightBreakdownQuery.safeParse({ dim: 'kind', conditions: JSON.stringify(conditions) });
		expect(send(leaf).success).toBe(true);
		expect(send(nest(nest(leaf))).success).toBe(true);
		expect(messages(send(nest(nest(nest(leaf)))))).toEqual(['conditions nest at most three deep']);
		expect(InsightBreakdownQuery.safeParse({ dim: 'kind', conditions: 'not json' }).success).toBe(false);
		expect(InsightBreakdownQuery.safeParse({ dim: 'kind', conditions: { ...leaf } }).success).toBe(true);
		expect(InsightBreakdownQuery.safeParse({ dim: 'kind', conditions: 7 }).success).toBe(false);
		expect(InsightBreakdownQuery.safeParse({ dim: 'kind' }).success).toBe(true);
		expect(InsightSourceBreakdownQuery.safeParse({ ...base, conditions: JSON.stringify(leaf) }).success).toBe(true);
	});

	it('saves a chart that looks at another source, with conditions and a 100 = first month', () => {
		const spec = {
			source: 'costs',
			measure: 'runningCost',
			second: 'purchaseSpend',
			index100: true,
			dim: 'month',
			split: null,
			type: 'line',
			preset: 'this_fy',
			from: null,
			to: null,
			compare: 'none',
			filters: {},
			conditions: { match: 'all', filters: [{ field: 'ledger', op: 'contains', values: ['rent'] }] },
			top: 12,
		};
		expect(InsightChartSpec.parse(spec)).toMatchObject({ source: 'costs', index100: true });
		const { source: _source, index100: _index, conditions: _conditions, ...old } = spec;
		expect(InsightChartSpec.safeParse(old).success).toBe(true);
	});
});
