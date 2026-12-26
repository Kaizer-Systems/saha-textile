import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { InsightSummaryLine } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { InsightsReportSources, labelText, REPORT_LINE_LIMIT } from '../src/insights/insights-report-sources';
import { context, fakeRepo, principal, type FakeRepo } from './insights-fixtures';

/** Business Insights B3: the report builder's sales, stock, purchase and shipment sources. */

const dims = (over: Partial<InsightSummaryLine['dims']> = {}): InsightSummaryLine['dims'] => ({
	orderId: 'o1',
	lineId: 'l1',
	customerId: 'c1',
	customerType: 'new',
	productId: 'p1',
	variantId: 'v1',
	categoryId: 'katan',
	categoryPath: ['banarasi', 'katan'],
	kindId: 'banarasi',
	fabric: 'silk',
	colour: null,
	occasion: null,
	state: 'WB',
	stateName: 'West Bengal',
	city: 'Kolkata',
	postalCode: '700001',
	country: 'IN',
	continent: 'Asia',
	place: { state: 'IN-WB', city: 'Kolkata', postal: '700001', at: null, cityAt: null },
	market: 'india',
	channel: 'shop',
	payment: 'upi',
	gateway: null,
	currency: 'INR',
	priceBand: '5k_10k',
	saleEventId: null,
	coupons: [],
	supplierId: 'sup1',
	hour: 9,
	weekday: 0,
	week: '2026-11-02',
	month: '2026-11',
	quarter: '2026-Q3',
	fy: 2026,
	...over,
});
const line = (
	date: string,
	over: Partial<InsightSummaryLine['dims']>,
	metrics: Record<string, number>,
): InsightSummaryLine => ({ date, dims: dims(over), metrics });

const SALES: InsightSummaryLine[] = [
	line(
		'2026-11-02',
		{ coupons: ['PUJA10', 'FIRST'], saleEventId: 'ev1' },
		{ sales: 1050, taxable: 1000, gst: 50, coupon: 20, saleDiscount: 30, pieces: 1, cost: 600 },
	),
	line(
		'2026-11-02',
		{
			lineId: 'l2',
			productId: 'unlabelled',
			kindId: null,
			categoryId: null,
			fabric: null,
			stateName: null,
			supplierId: null,
			// Keyed after the day it was taken: nobody knows its time.
			hour: null,
			weekday: 6,
		},
		{ sales: 500 },
	),
	line(
		'2026-11-10',
		{ orderId: 'o2', customerId: null, customerType: 'returning' },
		{ sales: 2000, taxable: 1900, gst: 100, coupon: 0, saleDiscount: 0, pieces: 2, cost: 1000 },
	),
	line(
		'2026-11-20',
		{ orderId: 'o3', customerType: 'returning', city: null },
		{ sales: 800, taxable: 760, gst: 40, coupon: 0, saleDiscount: 0, pieces: 1, cost: 500 },
	),
];

function setup(over: Partial<FakeRepo> = {}) {
	const repo = fakeRepo({
		summaryLines: vi.fn(async (grain: string) => (grain === 'sales' ? SALES : [])),
		reportNames: vi.fn(async (orders: string[], customers: string[]) => ({
			orders: Object.fromEntries(orders.filter((id) => id === 'o1').map((id) => [id, 'ST-1001'])),
			customers: Object.fromEntries(customers.filter((id) => id === 'c1').map((id) => [id, 'Rina Das'])),
		})),
		labels: vi.fn(async (dim: string, keys: string[]) =>
			dim === 'saleEvent'
				? { ev1: 'Puja sale' }
				: Object.fromEntries(
						keys.filter((key) => key !== 'unlabelled').map((key) => [key, { en: `L:${key}` }]),
					),
		),
		...over,
	});
	return { repo, sources: new InsightsReportSources(context(repo)) };
}

/** The owner's role here sees orders, stock and purchases, and what goods cost, but not Customers. */
const OWNER = principal([
	'insights.index',
	'stock.cost',
	'accounts.index',
	'order.index',
	'stock.index',
	'purchase.index',
]);
const NOV = ['2026-11-01', '2026-11-30'] as const;

describe('labelText', () => {
	it('reads a plain name, the English of a name in languages, else the key', () => {
		expect(labelText('Puja sale', 'ev1')).toBe('Puja sale');
		expect(labelText({ en: 'Banarasi' }, 'k')).toBe('Banarasi');
		expect(labelText({ en: '' }, 'k')).toBe('k');
		expect(labelText(undefined, 'k')).toBe('k');
	});
});

describe('who may report on Insights data', () => {
	it('needs insights.index and the Insights Reports tab', async () => {
		const { sources, repo } = setup();
		await expect(sources.rows('orderLines', ...NOV, principal(['accounts.index']))).rejects.toThrow(
			ForbiddenException,
		);
		// The store manager's role sees Overview and Sales, not Reports.
		await expect(
			sources.rows('orderLines', ...NOV, principal(['insights.index', 'accounts.index'], 'u-mgr')),
		).rejects.toThrow('report_source_not_allowed');
		expect(repo.summaryLines).not.toHaveBeenCalled();
	});

	it('needs each source’s own area too: orders, customers, stock or purchases', async () => {
		const { sources, repo } = setup();
		const only = (...codes: string[]) => principal(['insights.index', ...codes]);
		for (const dataset of ['orderLines', 'orders', 'returns', 'shipments'] as const)
			await expect(sources.rows(dataset, ...NOV, only('customer.index', 'stock.index'))).rejects.toThrow(
				'report_area_not_allowed',
			);
		await expect(sources.rows('customers', ...NOV, only('order.index'))).rejects.toThrow('report_area_not_allowed');
		await expect(sources.rows('stock', ...NOV, only('stock_report.index'))).rejects.toThrow(ForbiddenException);
		await expect(sources.rows('purchases', ...NOV, only('purchase_order.index'))).rejects.toThrow(
			'report_area_not_allowed',
		);
		expect(repo.summaryLines).not.toHaveBeenCalled();
		expect(repo.stock).not.toHaveBeenCalled();
		expect(repo.suppliers).not.toHaveBeenCalled();
	});
});

describe('order lines, orders, customers and returns', () => {
	it('gives one row per order line, named, with money in paise and the period’s summaries', async () => {
		const { sources, repo } = setup();
		const rows = await sources.rows('orderLines', ...NOV, OWNER);
		expect(repo.summaryLines).toHaveBeenCalledWith('sales', { from: NOV[0], to: NOV[1] }, REPORT_LINE_LIMIT + 1);
		// Customers are named only for those who may see Customers.
		expect(repo.reportNames).toHaveBeenCalledWith(['o1', 'o2', 'o3'], []);
		expect(rows[0]).toEqual({
			date: '2026-11-02',
			month: '2026-11',
			weekday: 'Mon',
			hour: '09',
			order: 'ST-1001',
			customer: 'c1',
			customerType: 'new',
			product: 'L:p1',
			kind: 'L:banarasi',
			category: 'L:katan',
			fabric: 'L:silk',
			colour: null,
			occasion: null,
			state: 'West Bengal',
			city: 'Kolkata',
			country: 'IN',
			market: 'india',
			channel: 'shop',
			payment: 'upi',
			currency: 'INR',
			priceBand: '5k_10k',
			saleEvent: 'Puja sale',
			salesman: null,
			coupon: 'PUJA10, FIRST',
			supplier: 'L:sup1',
			pieces: 1,
			sales: 105000,
			taxable: 100000,
			gst: 5000,
			discount: 5000,
			cost: 60000,
			margin: 40000,
			customerKey: 'c1',
			orderKey: 'o1',
		});
		expect(rows[1]).toMatchObject({
			weekday: 'Sun',
			hour: null,
			product: 'unlabelled',
			kind: null,
			category: null,
			state: 'WB',
			supplier: null,
			saleEvent: null,
			coupon: null,
			pieces: 0,
			sales: 50000,
			taxable: 0,
			cost: 0,
			margin: 0,
		});
		expect(rows[2]).toMatchObject({ order: 'o2', customer: null });
	});

	it('folds the lines of each order', async () => {
		const { sources } = setup();
		const rows = await sources.rows('orders', ...NOV, OWNER);
		expect(rows.map((row) => [row['order'], row['lines'], row['pieces'], row['sales'], row['margin']])).toEqual([
			['ST-1001', 2, 1, 155000, 40000],
			['o2', 1, 2, 200000, 90000],
			['o3', 1, 1, 80000, 26000],
		]);
	});

	it('folds each named customer’s orders, leaving out orders with no customer', async () => {
		const { sources, repo } = setup();
		const rows = await sources.rows(
			'customers',
			...NOV,
			principal(['insights.index', 'stock.cost', 'customer.index']),
		);
		expect(repo.reportNames).toHaveBeenCalledWith(['o1', 'o2', 'o3'], ['c1']);
		expect(rows).toEqual([
			{
				customer: 'Rina Das',
				customerType: 'new',
				firstOrder: '2026-11-02',
				lastOrder: '2026-11-20',
				state: 'West Bengal',
				city: null,
				country: 'IN',
				market: 'india',
				orders: 2,
				pieces: 2,
				sales: 235000,
				taxable: 176000,
				gst: 9000,
				discount: 5000,
				cost: 110000,
				margin: 66000,
			},
		]);
	});

	it('marks a customer returning when none of their orders in the period was their first', async () => {
		const { sources } = setup({
			summaryLines: vi.fn(async () => [SALES[3] as InsightSummaryLine]),
		});
		const rows = await sources.rows('customers', ...NOV, principal(['insights.index', 'customer.index']));
		expect(rows[0]).toMatchObject({ customer: 'Rina Das', customerType: 'returning', orders: 1 });
	});

	it('reads returned lines from the returns summaries', async () => {
		const { sources, repo } = setup({
			summaryLines: vi.fn(async () => [
				line('2026-11-08', {}, { returns: 1050, returnedPieces: 1 }),
				line('2026-11-09', { orderId: 'o2' }, {}),
			]),
		});
		const rows = await sources.rows('returns', ...NOV, OWNER);
		expect(repo.summaryLines).toHaveBeenCalledWith('returns', expect.anything(), REPORT_LINE_LIMIT + 1);
		expect(rows.map((row) => [row['date'], row['order'], row['returnedPieces'], row['returned']])).toEqual([
			['2026-11-08', 'ST-1001', 1, 105000],
			['2026-11-09', 'o2', 0, 0],
		]);
	});

	it('leaves cost and margin empty without stock.cost', async () => {
		const { sources } = setup();
		const [first] = await sources.rows('orderLines', ...NOV, principal(['insights.index', 'order.index']));
		expect(first).toMatchObject({ sales: 105000, cost: null, margin: null });
		expect(first).not.toHaveProperty('marginPercent');
	});

	it('refuses a period with more lines than a report reads', async () => {
		const many = new Array<InsightSummaryLine>(REPORT_LINE_LIMIT + 1).fill(SALES[0] as InsightSummaryLine);
		const { sources, repo } = setup({ summaryLines: vi.fn(async () => many) });
		await expect(sources.rows('orderLines', ...NOV, OWNER)).rejects.toThrow(BadRequestException);
		await expect(sources.rows('orders', ...NOV, OWNER)).rejects.toThrow('report_too_large');
		expect(repo.reportNames).not.toHaveBeenCalled();
	});
});

describe('stock, purchases and shipments', () => {
	const STOCK = [
		{
			productId: 'p1',
			variantId: 'v1',
			title: { en: 'Red Katan' },
			sku: 'KT-1',
			onSale: true,
			categoryPath: ['banarasi', 'katan'],
			inStock: 4,
			onOrder: 2,
			leadDays: 12,
			supplier: { id: 'sup1', name: 'Varanasi Looms' },
			valueAtCost: 1234.5,
			lastSoldDay: '2026-11-20',
			terms: {},
		},
		{
			productId: 'p2',
			variantId: 'v2',
			title: { en: '' },
			sku: 'X-2',
			onSale: true,
			categoryPath: [],
			inStock: 0,
			onOrder: 0,
			leadDays: null,
			supplier: null,
			valueAtCost: 0,
			lastSoldDay: null,
			terms: {},
		},
	];

	it('lists every tracked variant as it stands, at cost for those who may see it', async () => {
		const { sources, repo } = setup({ stock: vi.fn(async () => STOCK) });
		expect(await sources.rows('stock', ...NOV, OWNER)).toEqual([
			{
				product: 'Red Katan',
				sku: 'KT-1',
				kind: 'L:banarasi',
				category: 'L:katan',
				supplier: 'Varanasi Looms',
				inStock: 4,
				onOrder: 2,
				leadDays: 12,
				valueAtCost: 123450,
				lastSold: '2026-11-20',
			},
			{
				product: 'p2',
				sku: 'X-2',
				kind: null,
				category: null,
				supplier: null,
				inStock: 0,
				onOrder: 0,
				leadDays: null,
				valueAtCost: 0,
				lastSold: null,
			},
		]);
		expect(repo.labels).toHaveBeenCalledWith('kind', ['banarasi']);
		expect(repo.labels).toHaveBeenCalledWith('category', ['katan']);
		expect(repo.summaryLines).not.toHaveBeenCalled();
		const [hidden] = await sources.rows('stock', ...NOV, principal(['insights.index', 'stock.index']));
		expect(hidden?.['valueAtCost']).toBeNull();
	});

	it('gives each supplier’s pieces, average lead time and spend', async () => {
		const { sources, repo } = setup({
			suppliers: vi.fn(async () => [
				{
					supplierId: 'sup1',
					name: 'Varanasi Looms',
					leadDays: [3, 4, 4],
					orderedPieces: 10,
					receivedPieces: 8,
					spent: 5000.25,
					returnedPieces: 1,
					variantIds: ['v1', 'v2'],
				},
				{
					supplierId: 'sup2',
					name: 'Shantipur Weavers',
					leadDays: [],
					orderedPieces: 5,
					receivedPieces: 0,
					spent: 0,
					returnedPieces: 0,
					variantIds: [],
				},
			]),
		});
		expect(await sources.rows('purchases', ...NOV, OWNER)).toEqual([
			{
				supplier: 'Varanasi Looms',
				orderedPieces: 10,
				receivedPieces: 8,
				returnedPieces: 1,
				leadDays: 3.7,
				variants: 2,
				spent: 500025,
			},
			{
				supplier: 'Shantipur Weavers',
				orderedPieces: 5,
				receivedPieces: 0,
				returnedPieces: 0,
				leadDays: null,
				variants: 0,
				spent: 0,
			},
		]);
		expect(repo.suppliers).toHaveBeenCalledWith({ from: NOV[0], to: NOV[1] });
		const [hidden] = await sources.rows('purchases', ...NOV, principal(['insights.index', 'purchase.index']));
		expect(hidden?.['spent']).toBeNull();
	});

	it('gives one row per shipment delivered in the period, with its order number', async () => {
		const place = { country: 'IN', state: 'IN-WB', city: 'Kolkata', postalCode: '700001' };
		const { sources, repo } = setup({
			deliveries: vi.fn(async () => [
				{ orderId: 'o1', shippedOn: '2026-11-02', deliveredOn: '2026-11-05', days: 3, ...place },
				{ orderId: 'o9', shippedOn: '2026-11-03', deliveredOn: '2026-11-04', days: 1, ...place },
				{ orderId: 'o1', shippedOn: '2026-11-06', deliveredOn: '2026-12-01', days: 25, ...place },
			]),
		});
		const rows = await sources.rows('shipments', ...NOV, OWNER);
		expect(repo.reportNames).toHaveBeenCalledWith(['o1', 'o9'], []);
		expect(rows[0]).toEqual({
			date: '2026-11-05',
			month: '2026-11',
			shippedOn: '2026-11-02',
			order: 'ST-1001',
			...place,
			days: 3,
			shipments: 1,
		});
		expect(rows.map((row) => [row['order'], row['month']])).toEqual([
			['ST-1001', '2026-11'],
			['o9', '2026-11'],
			['ST-1001', '2026-12'],
		]);
	});
});
