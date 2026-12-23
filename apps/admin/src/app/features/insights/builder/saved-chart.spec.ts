import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { BehaviorSubject, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type InsightParams, InsightsGateway } from '@core/insights/insights.gateway';

import { InsSavedChart, isIndexed, readsOwnSource, specParams } from './saved-chart';

import type { InsightChartSpec } from '@saha-textile/contracts';

/** A built chart (B1) on a board or as the builder's preview: its query, its pictures and its numbers. */

const spec = (over: Partial<InsightChartSpec> = {}): InsightChartSpec => ({
	measure: 'sales',
	second: null,
	dim: 'kind',
	split: null,
	type: 'bar',
	preset: 'last_30_days',
	from: null,
	to: null,
	compare: 'last_year',
	filters: { channel: 'shop' },
	top: 12,
	...over,
});

const answer = (measure: string) => ({
	range: { from: '2026-11-01', to: '2026-11-30' },
	compareRange: null,
	refreshedAt: null,
	measure,
	dim: 'kind',
	split: null,
	rows: [
		{ key: 'k1', label: { en: 'Sarees' }, splitKey: null, splitLabel: null, value: 300, compareValue: null },
		{ key: 'k2', label: { en: 'Dupattas' }, splitKey: null, splitLabel: null, value: 100, compareValue: null },
	],
	total: 400,
});

function setup(chart: InsightChartSpec, dates: InsightParams | null = null, reply = answer) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const gateway = { read: vi.fn((_path: string, params: InsightParams) => of(reply(String(params['measure'])))) };
	const transloco = {
		translate: vi.fn((key: string) => key),
		langChanges$: new BehaviorSubject('en'),
		getActiveLang: () => 'en',
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(client),
			{ provide: InsightsGateway, useValue: gateway },
			{ provide: TranslocoService, useValue: transloco },
		],
	});
	TestBed.overrideComponent(InsSavedChart, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(InsSavedChart);
	fixture.componentRef.setInput('spec', chart);
	fixture.componentRef.setInput('dates', dates);
	fixture.detectChanges();
	return { fixture, chart: fixture.componentInstance, gateway };
}

const seriesType = (option: unknown) =>
	((option as { series: Array<{ type: string }> }).series[0] as { type: string }).type;

describe('built chart', () => {
	afterEach(() => vi.restoreAllMocks());

	it('says there is nothing to show when the answer holds no rows, instead of drawing empty axes', async () => {
		const { chart } = setup(spec());
		await vi.waitFor(() => expect(chart.pictures()).toHaveLength(1));
		expect(chart.empty()).toBe(false);
		const none = setup(spec(), null, (measure) => ({ ...answer(measure), rows: [], total: 0 }));
		await vi.waitFor(() => expect(none.chart.empty()).toBe(true));
		expect(none.chart.pictures()).toEqual([]);
	});

	it('asks with its own dates, or the page’s or board’s in their place', () => {
		expect(specParams(spec(), 'orders', null)).toEqual({
			channel: 'shop',
			preset: 'last_30_days',
			from: null,
			to: null,
			compare: 'last_year',
			measure: 'orders',
			dim: 'kind',
			split: null,
			top: 12,
		});
		expect(specParams(spec(), 'sales', { preset: 'today', compare: 'none' })).toEqual({
			channel: 'shop',
			preset: 'today',
			compare: 'none',
			measure: 'sales',
			dim: 'kind',
			split: null,
			top: 12,
		});
	});

	it('draws one picture for one number, and gives its numbers as a grid', async () => {
		const { chart, gateway } = setup(spec(), { preset: 'this_month' });
		expect(chart.pictures()).toEqual([]);
		expect(chart.cube()).toBeNull();
		await vi.waitFor(() => expect(chart.first.data()).toBeDefined());
		expect(gateway.read).toHaveBeenCalledWith(
			'breakdown',
			expect.objectContaining({ preset: 'this_month', measure: 'sales' }),
		);
		expect(gateway.read).toHaveBeenCalledTimes(1);
		expect(chart.pictures()).toHaveLength(1);
		expect(seriesType(chart.pictures()[0])).toBe('bar');
		expect(chart.cube()?.dims.map((dim) => dim.name)).toEqual(['Sarees', 'Dupattas']);
		expect(chart.cube()?.values).toEqual([[300, 100]]);
	});

	it('draws a second number as its own picture in the same type when that fits', async () => {
		const { chart, gateway } = setup(spec({ second: 'orders' }));
		await vi.waitFor(() => expect(chart.pictures()).toHaveLength(2));
		expect(gateway.read).toHaveBeenCalledWith(
			'breakdown',
			expect.objectContaining({ measure: 'orders', preset: 'last_30_days' }),
		);
		expect(seriesType(chart.pictures()[1])).toBe('bar');
	});

	it('swaps a misleading type for the second number’s own ★ (no pie of an average)', async () => {
		const { chart } = setup(spec({ type: 'donut', second: 'aov' }));
		await vi.waitFor(() => expect(chart.pictures()).toHaveLength(2));
		expect(seriesType(chart.pictures()[0])).toBe('pie');
		expect(seriesType(chart.pictures()[1])).toBe('bar');
	});
});

describe('built chart: other sources, conditions and 100 = the first month', () => {
	afterEach(() => vi.restoreAllMocks());
	const conditions = { match: 'all' as const, filters: [{ field: 'state', op: 'is' as const, values: ['WB'] }] };

	it('sends the source of returns, stock, purchases and costs, and the conditions as JSON', () => {
		expect(specParams(spec({ source: 'stock', conditions }), 'stockPieces', null)).toMatchObject({
			source: 'stock',
			conditions: JSON.stringify(conditions),
		});
		expect(specParams(spec({ source: 'orders' }), 'orders', null)).toMatchObject({
			source: undefined,
			conditions: undefined,
		});
		expect(readsOwnSource(spec({ source: 'returns' }))).toBe(true);
		expect(readsOwnSource(spec({ source: 'orders' }))).toBe(false);
		expect(readsOwnSource(spec())).toBe(false);
	});

	it('reads a source with its own route', async () => {
		const { chart, gateway } = setup(spec({ source: 'returns', measure: 'returnedValue' }));
		await vi.waitFor(() => expect(chart.pictures()).toHaveLength(1));
		expect(gateway.read).toHaveBeenCalledWith(
			'source-breakdown',
			expect.objectContaining({ source: 'returns', measure: 'returnedValue' }),
		);
	});

	it('draws both numbers on one chart only over time and when asked', async () => {
		expect(isIndexed(spec({ second: 'orders', index100: true, dim: 'month' }))).toBe(true);
		expect(isIndexed(spec({ second: 'orders', index100: true, dim: 'kind' }))).toBe(false);
		expect(isIndexed(spec({ second: null, index100: true, dim: 'month' }))).toBe(false);
		expect(isIndexed(spec({ second: 'orders', dim: 'month' }))).toBe(false);
		const { chart } = setup(spec({ second: 'orders', index100: true, dim: 'month', type: 'line' }));
		await vi.waitFor(() => expect(chart.second.data()).toBeDefined());
		await vi.waitFor(() => expect(chart.pictures()).toHaveLength(1));
		expect((chart.pictures()[0] as { series: unknown[] }).series).toHaveLength(2);
	});
});
