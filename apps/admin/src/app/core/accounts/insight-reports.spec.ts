import { describe, expect, it } from 'vitest';

import { setCompanyYear } from '@core/accounts/company-year';

import {
	aggregatesFor,
	alignRows,
	behindSpec,
	bucketRange,
	chartThisParams,
	dimField,
	fieldDim,
	groupCondition,
	INSIGHT_REPORT_AREAS,
	INSIGHT_REPORT_SOURCES,
	MEASURE_FIELDS,
	pivotHead,
	pivotPart,
	REPORT_AGGREGATES,
	REPORT_BUCKETS,
	REPORT_COST_FIELDS,
	reportFromChart,
	withConditions,
} from './insight-reports';

import type { InsightChartSpec, ReportFilter, ReportSpecInput, ReportTable } from '@saha-textile/contracts';

/** Business Insights B3: the report builder's Insights sources and the bridge to the chart builder. */

const col = (key: string, type: ReportTable['columns'][number]['type'] = 'money') => ({ key, type });

describe('the lists', () => {
	it('names the Insights sources, cost fields, aggregates and date groups', () => {
		expect(INSIGHT_REPORT_SOURCES).toEqual([
			'orderLines',
			'orders',
			'customers',
			'returns',
			'stock',
			'purchases',
			'shipments',
		]);
		expect(REPORT_COST_FIELDS).toEqual(['cost', 'margin', 'marginPercent', 'valueAtCost', 'spent']);
		// The same as core's INSIGHT_REPORT_AREAS: each source's own area.
		expect(INSIGHT_REPORT_AREAS).toEqual({
			orderLines: 'order.index',
			orders: 'order.index',
			returns: 'order.index',
			shipments: 'order.index',
			customers: 'customer.index',
			stock: 'stock.index',
			purchases: 'purchase.index',
		});
		expect(REPORT_AGGREGATES).toEqual(['sum', 'count', 'avg', 'min', 'max', 'distinct']);
		expect(REPORT_BUCKETS).toEqual(['day', 'week', 'month', 'quarter', 'fy']);
	});

	it('offers every aggregate on numbers, counts on words and dates, and none on a percent', () => {
		expect(aggregatesFor('money')).toBe(REPORT_AGGREGATES);
		expect(aggregatesFor('number')).toBe(REPORT_AGGREGATES);
		expect(aggregatesFor('percent')).toEqual([]);
		expect(aggregatesFor('text')).toEqual(['count', 'distinct']);
		expect(aggregatesFor('date')).toEqual(['count', 'distinct']);
	});
});

describe('pivot tables', () => {
	it('reads a pivot column key as its field and value', () => {
		expect(pivotPart('sales@2026-11')).toEqual({ field: 'sales', value: '2026-11' });
		expect(pivotPart('sales@a@b')).toEqual({ field: 'sales', value: 'a@b' });
		expect(pivotPart('kind')).toEqual({ field: 'kind', value: null });
	});

	it('builds two header rows for a pivot, and none for a plain table', () => {
		expect(pivotHead({ columns: [col('kind', 'text'), col('sales')] })).toBeNull();
		expect(
			pivotHead({
				columns: [
					col('kind', 'text'),
					col('sales@2026-11'),
					col('sales@2026-12'),
					col('customer@2026-11', 'number'),
					col('customer@2026-12', 'number'),
				],
			}),
		).toEqual({
			top: [
				{ field: 'kind', span: 1, plain: true },
				{ field: 'sales', span: 2, plain: false },
				{ field: 'customer', span: 2, plain: false },
			],
			values: ['2026-11', '2026-12', '2026-11', '2026-12'],
		});
	});

	it('lines a kind’s types up under the parent’s columns, leaving values the kind lacks empty', () => {
		const parent = { columns: [col('kind', 'text'), col('sales@2026-11'), col('sales@2026-12')] };
		const sub: ReportTable = {
			columns: [col('category', 'text'), col('sales@2026-12')],
			rows: [
				['Katan', 5000],
				['Organza', 3000],
			],
			totals: [null, 8000],
			count: 2,
			truncated: false,
		};
		expect(alignRows(parent, sub)).toEqual([
			['Katan', null, 5000],
			['Organza', null, 3000],
		]);
	});
});

describe('the rows behind a number', () => {
	it('works out the days of each date group', () => {
		expect(bucketRange('2026-11-29', 'day')).toEqual(['2026-11-29', '2026-11-29']);
		expect(bucketRange('2026-11-23', 'week')).toEqual(['2026-11-23', '2026-11-29']);
		expect(bucketRange('2026-02', 'month')).toEqual(['2026-02-01', '2026-02-28']);
		expect(bucketRange('2028-02', 'month')).toEqual(['2028-02-01', '2028-02-29']);
		expect(bucketRange('2026-12', 'month')).toEqual(['2026-12-01', '2026-12-31']);
		expect(bucketRange('2026-Q1', 'quarter')).toEqual(['2026-04-01', '2026-06-30']);
		expect(bucketRange('2026-Q4', 'quarter')).toEqual(['2027-01-01', '2027-03-31']);
		expect(bucketRange('2026', 'fy')).toEqual(['2026-04-01', '2027-03-31']);
	});

	it('reads quarters and years by the company’s books year (owner lock, 12 Dec 2026)', () => {
		expect(bucketRange('2026', 'fy', 7)).toEqual(['2026-07-01', '2027-06-30']);
		expect(bucketRange('2026-Q3', 'quarter', 7)).toEqual(['2027-01-01', '2027-03-31']);
		expect(bucketRange('2026', 'fy', 1)).toEqual(['2026-01-01', '2026-12-31']);
		setCompanyYear({ startMonth: 2, current: { from: '2026-02-01', to: '2027-01-31', label: '2026-27' } });
		expect(bucketRange('2026-Q4', 'quarter')).toEqual(['2026-11-01', '2027-01-31']);
	});

	it('keeps rows that read as a group’s value, an empty one, or a date group', () => {
		expect(groupCondition('kind', 'Tant')).toEqual({ field: 'kind', op: 'is', values: ['Tant'] });
		expect(groupCondition('pieces', 3)).toEqual({ field: 'pieces', op: 'is', values: ['3'] });
		for (const empty of [null, '', '—'])
			expect(groupCondition('kind', empty)).toEqual({ field: 'kind', op: 'empty', values: [] });
		expect(groupCondition('date', '2026-11', 'month')).toEqual({
			field: 'date',
			op: 'between',
			values: ['2026-11-01', '2026-11-30'],
		});
	});

	const is = (field: string, value: string): ReportFilter => ({ field, op: 'is', values: [value] });

	it('adds conditions beside the report’s own, in a group past ten, or around an any / none', () => {
		const mine = [is('kind', 'Tant')];
		expect(withConditions({}, mine)).toEqual({ match: 'all', filters: mine, groups: [] });
		const nine = Array.from({ length: 9 }, (_, i) => is('city', `c${i}`));
		expect(withConditions({ filters: nine, match: 'all' }, mine)).toEqual({
			match: 'all',
			filters: [...nine, ...mine],
			groups: [],
		});
		const ten = [...nine, is('city', 'c9')];
		const inner = { match: 'none' as const, filters: [is('state', 'WB')] };
		expect(withConditions({ filters: ten, groups: [inner] }, mine)).toEqual({
			match: 'all',
			filters: ten,
			groups: [inner, { match: 'all', filters: mine }],
		});
		expect(withConditions({ filters: nine, match: 'any', groups: [inner] }, mine)).toEqual({
			match: 'all',
			filters: mine,
			groups: [{ match: 'any', filters: nine, groups: [inner] }],
		});
	});

	it('turns a grouped number into the plain list behind it, with its order first', () => {
		const spec: ReportSpecInput = {
			dataset: 'orderLines',
			columns: ['kind', 'date', 'sales'],
			groupBy: ['kind'],
			totals: ['sales'],
			buckets: { date: 'month' },
			pivot: 'date',
			aggregates: { sales: 'avg' },
			sort: { field: 'sales', direction: 'desc' },
		};
		expect(behindSpec(spec, ['Tant', 500, 700], 'sales@2026-11', true)).toEqual({
			dataset: 'orderLines',
			columns: ['order', 'kind', 'date', 'sales'],
			match: 'all',
			filters: [
				{ field: 'kind', op: 'is', values: ['Tant'] },
				{ field: 'date', op: 'between', values: ['2026-11-01', '2026-11-30'] },
			],
			groups: [],
			groupBy: [],
			totals: ['sales'],
			sort: null,
		});
		// A plain column's number, data without orders, and a report with no groups or totals.
		const plain = behindSpec({ dataset: 'invoices', columns: ['order', 'taxable'] }, [], 'taxable', true);
		expect(plain).toMatchObject({ columns: ['order', 'taxable'], filters: [], totals: [] });
		expect(behindSpec({ ...spec, pivot: null }, ['Tant', 1], 'sales', false)).toMatchObject({
			columns: ['kind', 'date', 'sales'],
			filters: [{ field: 'kind', op: 'is', values: ['Tant'] }],
		});
		const wide = Array.from({ length: 20 }, (_, i) => `c${i}`);
		expect(behindSpec({ dataset: 'orderLines', columns: wide }, [], 'c1', true).columns).toHaveLength(20);
	});
});

describe('Chart this', () => {
	const spec = (over: Partial<ReportSpecInput>): ReportSpecInput => ({
		dataset: 'orderLines',
		columns: ['kind', 'sales'],
		groupBy: ['kind'],
		...over,
	});

	it('maps report columns to Insights groupings and back', () => {
		expect(dimField('month')).toEqual({ field: 'date', bucket: 'month' });
		expect(dimField('kind')).toEqual({ field: 'kind', bucket: null });
		expect(fieldDim('date', undefined)).toBe('day');
		expect(fieldDim('date', 'quarter')).toBe('quarter');
		expect(fieldDim('supplier', undefined)).toBe('supplier');
		expect(fieldDim('order', undefined)).toBeNull();
	});

	it('charts the first group by the first figure, split by the Columns field or the second group', () => {
		expect(chartThisParams(spec({}))).toEqual({ measure: 'sales', dim: 'kind', split: null });
		expect(
			chartThisParams(
				spec({
					columns: ['date', 'customer', 'order', 'kind'],
					groupBy: ['date'],
					buckets: { date: 'week' },
					aggregates: { customer: 'count', order: 'distinct' },
					pivot: 'kind',
				}),
			),
		).toEqual({ measure: 'orders', dim: 'week', split: 'kind' });
		expect(
			chartThisParams(spec({ groupBy: ['kind', 'category'], columns: ['kind', 'category', 'sales'] })),
		).toEqual({ measure: 'sales', dim: 'kind', split: 'category' });
		expect(
			chartThisParams({
				dataset: 'orders',
				columns: ['state', 'sales'],
				groupBy: ['state'],
				aggregates: { sales: 'avg' },
			}),
		).toEqual({ measure: 'aov', dim: 'state', split: null });
	});

	it('cannot chart other data, no group, a grouping or split the builder lacks, or no known figure', () => {
		expect(chartThisParams(spec({ dataset: 'invoices' }))).toBeNull();
		expect(chartThisParams(spec({ groupBy: [] }))).toBeNull();
		expect(chartThisParams({ dataset: 'orders', columns: ['sales'] })).toBeNull();
		expect(chartThisParams(spec({ groupBy: ['city'], columns: ['city', 'sales'] }))).toBeNull();
		expect(
			chartThisParams(spec({ groupBy: ['date'], columns: ['date', 'sales'], buckets: { date: 'fy' } })),
		).toBeNull();
		expect(chartThisParams(spec({ columns: ['kind', 'taxable'] }))).toBeNull();
		expect(chartThisParams(spec({ aggregates: { sales: 'max' } }))).toBeNull();
		expect(chartThisParams(spec({ pivot: 'order', columns: ['kind', 'order', 'sales'] }))).toBeNull();
		expect(chartThisParams(spec({ pivot: 'city', columns: ['kind', 'city', 'sales'] }))).toBeNull();
		expect(
			chartThisParams(
				spec({ groupBy: ['date', 'date'], columns: ['date', 'sales'], buckets: { date: 'month' } }),
			),
		).toBeNull();
	});
});

describe('Save as report', () => {
	const chart = (over: Partial<InsightChartSpec>): InsightChartSpec => ({
		measure: 'sales',
		second: null,
		dim: 'kind',
		split: null,
		type: 'bar',
		preset: 'this_month',
		from: null,
		to: null,
		compare: 'last_year',
		filters: {},
		top: 12,
		...over,
	});
	const range = { from: '2026-11-01', to: '2026-11-30' };

	it('saves a chart as a grouped report on order lines that moves with its dates', () => {
		expect(reportFromChart(chart({}), 'Sales by kind', range)).toEqual({
			name: 'Sales by kind',
			spec: {
				dataset: 'orderLines',
				columns: ['kind', 'sales'],
				filters: [],
				groupBy: ['kind'],
				pivot: null,
				aggregates: {},
				buckets: {},
			},
			periodPreset: 'this_month',
			from: '2026-11-01',
			to: '2026-11-30',
		});
	});

	it('spreads the split across Columns, groups dates, counts orders and new customers, and keeps odd dates', () => {
		const orders = reportFromChart(
			chart({ measure: 'orders', dim: 'month', split: 'kind', preset: 'season' }),
			'x'.repeat(90),
			range,
		);
		expect(orders).toMatchObject({
			name: 'x'.repeat(80),
			spec: {
				columns: ['date', 'kind', 'order'],
				groupBy: ['date'],
				pivot: 'kind',
				aggregates: { order: 'distinct' },
				buckets: { date: 'month' },
			},
			periodPreset: null,
		});
		expect(reportFromChart(chart({ measure: 'newCustomers', split: 'week' }), 'n', range)?.spec).toMatchObject({
			filters: [{ field: 'customerType', op: 'is', values: ['new'] }],
			buckets: { date: 'week' },
			pivot: 'date',
		});
		expect(
			reportFromChart(chart({ measure: 'aov', dim: 'state', preset: 'this_quarter' }), 'a', range),
		).toMatchObject({
			spec: { dataset: 'orders', aggregates: { sales: 'avg' } },
			periodPreset: 'current_quarter',
		});
		expect(MEASURE_FIELDS.marginPct).toEqual({ dataset: 'orderLines', field: 'marginPercent', aggregate: 'sum' });
	});

	it('refuses a filtered chart, two date groupings, and an average bill by something orders lack', () => {
		expect(reportFromChart(chart({ filters: { kind: 'k1' } }), 'x', range)).toBeNull();
		expect(reportFromChart(chart({ filters: { exclude: ['kind:k1'] } }), 'x', range)).toBeNull();
		expect(reportFromChart(chart({ filters: { exclude: [] } }), 'x', range)).not.toBeNull();
		const conditions = { match: 'all' as const, filters: [{ field: 'state', op: 'is' as const, values: ['WB'] }] };
		expect(reportFromChart(chart({ conditions }), 'x', range)).toBeNull();
		expect(reportFromChart(chart({ source: 'stock', measure: 'stockPieces', dim: 'kind' }), 'x', range)).toBeNull();
		expect(reportFromChart(chart({ dim: 'month', split: 'week' }), 'x', range)).toBeNull();
		expect(reportFromChart(chart({ measure: 'aov', dim: 'kind' }), 'x', range)).toBeNull();
		expect(reportFromChart(chart({ measure: 'aov', dim: 'state', split: 'kind' }), 'x', range)).toBeNull();
		expect(reportFromChart(chart({ measure: 'aov', dim: 'state', split: 'channel' }), 'x', range)).not.toBeNull();
	});
});
