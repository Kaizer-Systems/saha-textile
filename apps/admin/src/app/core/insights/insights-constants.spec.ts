import {
	INSIGHT_COST_MEASURES,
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
	BUILDER_SPLITS,
	CHART_TYPES,
	INSIGHT_COST,
	INSIGHT_MEASURES,
	INSIGHT_PRESETS,
	INSIGHT_RATIO,
	INSIGHT_TABS,
	PRICE_BANDS,
	STATE_TILES,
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
		expect([...INSIGHT_COST]).toEqual([...INSIGHT_COST_MEASURES]);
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
