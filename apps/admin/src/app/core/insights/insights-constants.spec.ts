import {
	INSIGHT_CONDITION_FIELDS,
	INSIGHT_CONDITION_OPS,
	INSIGHT_FACT_SOURCES,
	InsightBuilderDimension,
	InsightBuilderMeasure,
	INSIGHT_COST_MEASURES,
	INSIGHT_SOURCE_COST_MEASURES,
	INSIGHT_FILTER_KEYS,
	INSIGHT_SOURCE_DIMENSIONS,
	INSIGHT_SOURCE_FILTERS,
	INSIGHT_SOURCE_MEASURES,
	INSIGHT_SOURCES,
	INSIGHT_PRICE_BANDS,
	INSIGHT_RATIO_MEASURES,
	INSIGHT_WIDGETS,
	InsightChartType,
	InsightDimension,
	InsightMeasure,
	InsightPreset,
	InsightTab,
} from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	BUILDER_DIMENSIONS,
	BUILDER_SOURCES,
	BUILDER_SPLITS,
	CHART_TYPES,
	FACT_SOURCES,
	INSIGHT_COST,
	INSIGHT_MEASURES,
	INSIGHT_PRESETS,
	INSIGHT_RATIO,
	INSIGHT_TABS,
	PRICE_BANDS,
	SOURCE_CONDITION_FIELDS,
	SOURCE_DIMENSIONS,
	SOURCE_FILTERS,
	SOURCE_MEASURES,
	NUMBER_TESTS,
	STATE_TILES,
	TEXT_TESTS,
	TIME_DIMENSIONS,
	WIDGETS,
} from './insights-constants';

/**
 * The admin copies these lists from the contracts (a runtime import breaks the Vite dev build);
 * this spec holds every copy equal to the contracts.
 */
describe('Insights constants held equal to the contracts', () => {
	it('lists the tabs, measures and chart types the contracts accept, in their order', () => {
		expect([...INSIGHT_TABS]).toEqual(InsightTab.options);
		expect([...INSIGHT_MEASURES]).toEqual(InsightMeasure.options);
		expect([...CHART_TYPES]).toEqual(InsightChartType.options);
	});

	it('marks the same ratio and cost measures', () => {
		expect([...INSIGHT_RATIO]).toEqual([...INSIGHT_RATIO_MEASURES]);
		expect([...INSIGHT_COST]).toEqual([...INSIGHT_COST_MEASURES, ...INSIGHT_SOURCE_COST_MEASURES]);
	});

	it('lists the sources, their numbers, groupings and condition fields as the contracts do', () => {
		expect([...BUILDER_SOURCES]).toEqual([...INSIGHT_SOURCES]);
		expect([...FACT_SOURCES]).toEqual([...INSIGHT_FACT_SOURCES]);
		for (const source of INSIGHT_FACT_SOURCES) {
			expect([...SOURCE_MEASURES[source]]).toEqual([...INSIGHT_SOURCE_MEASURES[source]]);
			expect([...SOURCE_DIMENSIONS[source]]).toEqual([...INSIGHT_SOURCE_DIMENSIONS[source]]);
			expect([...SOURCE_FILTERS[source]]).toEqual([...INSIGHT_SOURCE_FILTERS[source]]);
		}
		for (const source of ['sales', 'orders', 'customers'] as const)
			expect([...SOURCE_FILTERS[source]]).toEqual([...INSIGHT_FILTER_KEYS]);
		for (const source of INSIGHT_SOURCES) {
			expect([...SOURCE_CONDITION_FIELDS[source]]).toEqual([...INSIGHT_CONDITION_FIELDS[source]]);
			for (const measure of SOURCE_MEASURES[source])
				expect(InsightBuilderMeasure.safeParse(measure).success).toBe(true);
			for (const dim of SOURCE_DIMENSIONS[source])
				expect(InsightBuilderDimension.safeParse(dim).success).toBe(true);
		}
		expect(SOURCE_DIMENSIONS.sales).toBe(BUILDER_DIMENSIONS);
		expect([...TEXT_TESTS, ...NUMBER_TESTS].every((op) => INSIGHT_CONDITION_OPS.includes(op))).toBe(true);
	});

	it('uses the same price bands, in their order', () => {
		expect([...PRICE_BANDS]).toEqual(INSIGHT_PRICE_BANDS.map((band) => band.key));
	});

	it('names every ready-made chart a board can hold', () => {
		expect([...WIDGETS]).toEqual([...INSIGHT_WIDGETS]);
	});

	it('offers only presets and dimensions the contracts accept', () => {
		for (const preset of INSIGHT_PRESETS) expect(InsightPreset.options).toContain(preset);
		for (const dim of [...BUILDER_DIMENSIONS, ...TIME_DIMENSIONS, ...BUILDER_SPLITS])
			expect(InsightDimension.options).toContain(dim);
	});

	it('places every State tile on the nine-by-seven map', () => {
		for (const [column, row] of Object.values(STATE_TILES)) {
			expect(column).toBeGreaterThanOrEqual(0);
			expect(column).toBeLessThan(9);
			expect(row).toBeGreaterThanOrEqual(0);
			expect(row).toBeLessThan(7);
		}
		expect(STATE_TILES['WB']).toEqual([5, 3]);
	});
});
