import { describe, expect, it } from 'vitest';

import {
	bucketOf,
	INSIGHT_REPORT_AREAS,
	INSIGHT_REPORT_DATASETS,
	PIVOT_MAX_VALUES,
	REPORT_COST_FIELDS,
	REPORT_DATASETS,
	pivotKey,
	pivotValues,
	type ReportRow,
	type ReportSpecLike,
	runReport,
	specProblems,
	summarise,
} from '../src';

/** Business Insights B3: counts, averages, lowest, highest, distinct, date groups and the Columns pivot. */

const spec = (over: Partial<ReportSpecLike>): ReportSpecLike => ({
	columns: ['location', 'taxable'],
	filters: [],
	groupBy: [],
	totals: [],
	sort: null,
	...over,
});

const rows: ReportRow[] = [
	{
		date: '2026-04-02',
		month: '2026-04',
		document: 'INV-1',
		location: 'Kolkata',
		buyer: 'Rina',
		taxable: 1000,
		tax: 50,
		total: 1050,
		cost: 600,
		margin: 400,
	},
	{
		date: '2026-04-15',
		month: '2026-04',
		document: 'INV-2',
		location: 'Kolkata',
		buyer: 'Mita',
		taxable: 3000,
		tax: 150,
		total: 3150,
		cost: 1800,
		margin: 1200,
	},
	{
		date: '2026-05-03',
		month: '2026-05',
		document: 'INV-3',
		location: 'Howrah',
		buyer: 'Rina',
		taxable: 2000,
		tax: 100,
		total: 2100,
		cost: 1500,
		margin: 500,
	},
	{
		date: '2026-05-20',
		month: '2026-05',
		document: 'INV-4',
		location: 'Kolkata',
		buyer: null,
		taxable: null,
		tax: 0,
		total: 0,
		cost: 0,
		margin: 0,
	},
	{
		date: null,
		month: '',
		document: 'INV-5',
		location: 'Howrah',
		buyer: '',
		taxable: 500,
		tax: 25,
		total: 525,
		cost: 200,
		margin: 300,
	},
];

describe('bucketOf', () => {
	it('groups a day by itself, its week (from Monday), month, financial-year quarter and financial year', () => {
		expect(bucketOf('2026-11-29T18:30:00Z', 'day', 4)).toBe('2026-11-29');
		expect(bucketOf('2026-11-29', 'week', 4)).toBe('2026-11-23');
		expect(bucketOf('2026-11-23', 'week', 4)).toBe('2026-11-23');
		expect(bucketOf('2026-11-29', 'month', 4)).toBe('2026-11');
		expect(bucketOf('2026-04-01', 'quarter', 4)).toBe('2026-Q1');
		expect(bucketOf('2026-12-31', 'quarter', 4)).toBe('2026-Q3');
		expect(bucketOf('2027-02-10', 'quarter', 4)).toBe('2026-Q4');
		expect(bucketOf('2027-03-31', 'fy', 4)).toBe('2026');
		expect(bucketOf('2026-04-01', 'fy', 4)).toBe('2026');
	});

	it('takes quarters and years from the company’s own year start (owner lock, 12 Dec 2026)', () => {
		// A year from July: 30 June closes 2025's fourth quarter, 1 July opens 2026's first.
		expect(bucketOf('2026-06-30', 'quarter', 7)).toBe('2025-Q4');
		expect(bucketOf('2026-07-01', 'quarter', 7)).toBe('2026-Q1');
		expect(bucketOf('2027-01-31', 'quarter', 7)).toBe('2026-Q3');
		expect(bucketOf('2026-06-30', 'fy', 7)).toBe('2025');
		// A calendar year.
		expect([bucketOf('2026-12-31', 'fy', 1), bucketOf('2026-12-31', 'quarter', 1)]).toEqual(['2026', '2026-Q4']);
	});
});

describe('summarise', () => {
	const values = [3, null, '', 1, 'x', 3, undefined];
	it('counts filled values, distinct values, and works out averages, lowest and highest of the numbers', () => {
		expect(summarise(values, 'count')).toBe(4);
		expect(summarise(values, 'distinct')).toBe(3);
		expect(summarise(values, 'avg')).toBeCloseTo(7 / 3);
		expect(summarise(values, 'min')).toBe(1);
		expect(summarise(values, 'max')).toBe(3);
	});

	it('has no average, lowest or highest without numbers', () => {
		expect(summarise(['a', null], 'avg')).toBeNull();
		expect(summarise([], 'count')).toBe(0);
	});
});

describe('pivotValues', () => {
	it('orders values as numbers and words, names a missing value, and keeps at most the limit', () => {
		expect(pivotValues(['10', '2', null, 'b', 'a', '2'])).toEqual(['—', '2', '10', 'a', 'b']);
		expect(pivotValues(Array.from({ length: PIVOT_MAX_VALUES + 5 }, (_, i) => i))).toHaveLength(PIVOT_MAX_VALUES);
		expect(pivotKey('taxable', '2026-04')).toBe('taxable@2026-04');
	});
});

describe('specProblems for B3 choices', () => {
	it('accepts sound choices', () => {
		expect(
			specProblems(
				'invoices',
				spec({
					groupBy: ['location'],
					aggregates: { buyer: 'distinct', taxable: 'avg' },
					buckets: { date: 'month' },
					pivot: 'date',
				}),
			),
		).toEqual([]);
	});

	it('names unknown fields, number figures on words or dates, date groups on other columns, and a pivot without groups', () => {
		expect(
			specProblems(
				'invoices',
				spec({
					aggregates: { nope: 'count', buyer: 'avg', date: 'sum', total: 'max' },
					buckets: { buyer: 'week', gone: 'day' },
					pivot: 'missing',
				}),
			),
		).toEqual([
			'report_field_unknown:nope',
			'report_field_unknown:gone',
			'report_field_unknown:missing',
			'report_aggregate_needs_number:buyer',
			'report_aggregate_needs_number:date',
			'report_bucket_needs_date:buyer',
			'report_pivot_needs_group',
		]);
	});

	it('refuses a pivot on a grouped column', () => {
		expect(specProblems('invoices', spec({ groupBy: ['location'], pivot: 'location' }))).toEqual([
			'report_pivot_in_group',
		]);
	});
});

describe('runReport with B3 choices', () => {
	it('keeps a grouped column that is counted, and types counts as numbers', () => {
		const table = runReport(
			'invoices',
			rows,
			spec({
				columns: ['location', 'buyer', 'document', 'taxable'],
				groupBy: ['location'],
				aggregates: { buyer: 'distinct', document: 'count' },
			}),
			50,
		);
		expect(table.columns).toEqual([
			{ key: 'location', type: 'text' },
			{ key: 'buyer', type: 'number' },
			{ key: 'document', type: 'number' },
			{ key: 'taxable', type: 'money' },
		]);
		expect(table.rows).toEqual([
			['Howrah', 1, 2, 2500],
			['Kolkata', 2, 3, 4000],
		]);
		expect(table.totals).toEqual([null, 2, 5, 6500]);
	});

	it('works out averages, lowest and highest per group and over everything', () => {
		const table = runReport(
			'invoices',
			rows,
			spec({
				columns: ['location', 'taxable', 'total', 'cost'],
				groupBy: ['location'],
				aggregates: { taxable: 'avg', total: 'min', cost: 'max' },
			}),
			50,
		);
		expect(table.rows).toEqual([
			['Howrah', 1250, 525, 1500],
			['Kolkata', 2000, 0, 1800],
		]);
		expect(table.totals).toEqual([null, 1625, 0, 1800]);
	});

	it('groups dates by the company’s quarters and years, and refuses those groups without its year start', () => {
		const quarterly = spec({ columns: ['date', 'taxable'], groupBy: ['date'], buckets: { date: 'quarter' } });
		// A year from May: April's days close the year before, May's open the new one.
		expect(runReport('invoices', rows, quarterly, 50, '2026-06-01', 5).rows).toEqual([
			['2025-Q4', 4000],
			['2026-Q1', 2000],
			[null, 500],
		]);
		expect(runReport('invoices', rows, quarterly, 50, '2026-06-01', 4).rows).toEqual([
			['2026-Q1', 6000],
			[null, 500],
		]);
		const yearly = spec({ columns: ['date', 'taxable'], groupBy: ['date'], buckets: { date: 'fy' } });
		expect(runReport('invoices', rows, yearly, 50, '2026-06-01', 5).rows.map((row) => row[0])).toEqual([
			'2025',
			'2026',
			null,
		]);
		expect(() => runReport('invoices', rows, quarterly, 50)).toThrow('report_year_start_missing');
		expect(() => runReport('invoices', rows, yearly, 50)).toThrow('report_year_start_missing');
	});

	it('groups dates by month, leaving a missing date as it is', () => {
		const table = runReport(
			'invoices',
			rows,
			spec({ columns: ['date', 'taxable'], groupBy: ['date'], buckets: { date: 'month' } }),
			50,
		);
		expect(table.rows).toEqual([
			['2026-04', 4000],
			['2026-05', 2000],
			[null, 500],
		]);
		expect(table.totals).toEqual([null, 6500]);
	});

	it('spreads a grouped list over the pivot column, with each column’s own total', () => {
		const table = runReport(
			'invoices',
			rows,
			spec({
				columns: ['location', 'taxable', 'buyer', 'marginPercent'],
				groupBy: ['location'],
				pivot: 'month',
				aggregates: { buyer: 'count' },
			}),
			50,
		);
		expect(table.columns.map((column) => column.key)).toEqual([
			'location',
			'taxable@—',
			'taxable@2026-04',
			'taxable@2026-05',
			'buyer@—',
			'buyer@2026-04',
			'buyer@2026-05',
			'marginPercent@—',
			'marginPercent@2026-04',
			'marginPercent@2026-05',
		]);
		expect(table.columns[4]).toEqual({ key: 'buyer@—', type: 'number' });
		expect(table.columns[7]).toEqual({ key: 'marginPercent@—', type: 'percent' });
		expect(table.rows).toEqual([
			['Howrah', 500, null, 2000, 0, null, 1, 60, null, 25],
			['Kolkata', null, 4000, 0, null, 2, 0, null, 40, null],
		]);
		expect(table.totals).toEqual([null, 500, 4000, 2000, 0, 2, 1, 60, 40, 25]);
		expect(table.count).toBe(2);
	});

	it('never spreads the Columns field across itself, even when it is counted', () => {
		const table = runReport(
			'invoices',
			rows,
			spec({
				columns: ['location', 'month', 'taxable'],
				groupBy: ['location'],
				pivot: 'month',
				aggregates: { month: 'count' },
			}),
			50,
		);
		expect(table.columns.map((column) => column.key)).toEqual([
			'location',
			'taxable@—',
			'taxable@2026-04',
			'taxable@2026-05',
		]);
	});

	it('spreads across a number column by its values, without adding them up', () => {
		const table = runReport(
			'invoices',
			rows,
			spec({ columns: ['location', 'tax', 'taxable'], groupBy: ['location'], pivot: 'tax' }),
			50,
		);
		expect(table.columns.map((column) => column.key)).toEqual([
			'location',
			'taxable@0',
			'taxable@25',
			'taxable@50',
			'taxable@100',
			'taxable@150',
		]);
		expect(table.rows).toEqual([
			['Howrah', null, 500, null, 2000, null],
			['Kolkata', 0, null, 1000, null, 3000],
		]);
	});

	it('averages over all rows for the total line of a list that is not grouped', () => {
		const table = runReport(
			'invoices',
			rows,
			spec({ columns: ['document', 'taxable'], aggregates: { taxable: 'avg' } }),
			2,
		);
		expect(table.rows).toHaveLength(2);
		expect(table.totals).toEqual([null, 1625]);
		expect(table.truncated).toBe(true);
	});

	it('reads a report with none of the B3 choices exactly as before', () => {
		const table = runReport(
			'invoices',
			rows,
			spec({ columns: ['location', 'taxable', 'buyer'], groupBy: ['location'] }),
			50,
		);
		expect(table.columns.map((column) => column.key)).toEqual(['location', 'taxable']);
		expect(table.totals).toEqual([null, 6500]);
	});
});

describe('the sources read from Business Insights', () => {
	const shape = (key: keyof typeof REPORT_DATASETS) =>
		REPORT_DATASETS[key].map((f) => `${f.key}:${f.type}${f.summable ? '+' : ''}${f.derived ? '=' : ''}`);
	const money = ['sales:money+', 'taxable:money+', 'gst:money+', 'discount:money+', 'cost:money+', 'margin:money+'];
	const place = ['state:text', 'city:text', 'country:text', 'market:text', 'channel:text', 'payment:text'];

	it('offers order lines, orders, customers and returns', () => {
		expect(INSIGHT_REPORT_DATASETS).toEqual([
			'orderLines',
			'orders',
			'customers',
			'returns',
			'stock',
			'purchases',
			'shipments',
		]);
		expect(shape('orderLines')).toEqual([
			'date:date',
			'month:text',
			'weekday:text',
			'hour:text',
			'order:text',
			'customer:text',
			'customerType:text',
			'product:text',
			'kind:text',
			'category:text',
			'fabric:text',
			'colour:text',
			'occasion:text',
			...place,
			'currency:text',
			'priceBand:text',
			'saleEvent:text',
			'coupon:text',
			'supplier:text',
			'salesman:text',
			'pieces:number+',
			...money,
			'marginPercent:percent=',
		]);
		expect(shape('orders')).toEqual([
			'date:date',
			'month:text',
			'weekday:text',
			'hour:text',
			'order:text',
			'customer:text',
			'customerType:text',
			...place,
			'currency:text',
			'saleEvent:text',
			'coupon:text',
			'salesman:text',
			'lines:number+',
			'pieces:number+',
			...money,
			'marginPercent:percent=',
		]);
		expect(shape('customers')).toEqual([
			'customer:text',
			'customerType:text',
			'firstOrder:date',
			'lastOrder:date',
			'state:text',
			'city:text',
			'country:text',
			'market:text',
			'orders:number+',
			'pieces:number+',
			...money,
			'marginPercent:percent=',
		]);
		expect(shape('returns')).toEqual([
			'date:date',
			'month:text',
			'order:text',
			'customer:text',
			'product:text',
			'kind:text',
			'category:text',
			...place,
			'returnedPieces:number+',
			'returned:money+',
		]);
	});

	it('offers stock, purchases by supplier and shipments, with days that are averaged, never added', () => {
		expect(shape('stock')).toEqual([
			'product:text',
			'sku:text',
			'kind:text',
			'category:text',
			'supplier:text',
			'inStock:number+',
			'onOrder:number+',
			'leadDays:number',
			'valueAtCost:money+',
			'lastSold:date',
		]);
		expect(shape('purchases')).toEqual([
			'supplier:text',
			'orderedPieces:number+',
			'receivedPieces:number+',
			'returnedPieces:number+',
			'fillPercent:percent=',
			'leadDays:number',
			'variants:number+',
			'spent:money+',
		]);
		expect(shape('shipments')).toEqual([
			'date:date',
			'month:text',
			'shippedOn:date',
			'order:text',
			'country:text',
			'state:text',
			'city:text',
			'postalCode:text',
			'days:number',
			'shipments:number+',
		]);
		const fill = REPORT_DATASETS.purchases.find((f) => f.key === 'fillPercent')?.derived;
		expect(fill?.value({ receivedPieces: 8, orderedPieces: 10 })).toBe(80);
		expect(REPORT_COST_FIELDS).toEqual(['cost', 'margin', 'marginPercent', 'valueAtCost', 'spent']);
		expect(INSIGHT_REPORT_AREAS).toEqual({
			orderLines: 'order.index',
			orders: 'order.index',
			returns: 'order.index',
			shipments: 'order.index',
			customers: 'customer.index',
			stock: 'stock.index',
			purchases: 'purchase.index',
		});
		expect(Object.keys(INSIGHT_REPORT_AREAS).sort()).toEqual([...INSIGHT_REPORT_DATASETS].sort());
	});

	it('averages delivery days per State without adding them up', () => {
		const shipments: ReportRow[] = [
			{ state: 'WB', days: 2, shipments: 1 },
			{ state: 'WB', days: 4, shipments: 1 },
			{ state: 'TR', days: 8, shipments: 1 },
		];
		const table = runReport(
			'shipments',
			shipments,
			spec({ columns: ['state', 'days', 'shipments'], groupBy: ['state'], aggregates: { days: 'avg' } }),
			50,
		);
		expect(table.rows).toEqual([
			['TR', 8, 1],
			['WB', 3, 2],
		]);
		expect(table.totals).toEqual([null, 14 / 3, 3]);
	});
});
