import { describe, expect, it, vi } from 'vitest';

import { picksPart } from '../src/insights/insights-context';
import { InsightsReportSources } from '../src/insights/insights-report-sources';
import { InsightsStockService } from '../src/insights/insights-stock.service';
import { context, fakeRepo, principal } from './insights-fixtures';

/** Business Insights: what counts as part of the shop, and stock that is off sale, sold out twice or undated. */

const OWNER = principal(['insights.index', 'stock.cost', 'stock.index', 'accounts.index']);
const item = (variantId: string, over: Record<string, unknown> = {}) => ({
	productId: `p-${variantId}`,
	variantId,
	title: { en: `Saree ${variantId}` },
	sku: variantId.toUpperCase(),
	soldBy: 'piece' as const,
	onSale: true,
	categoryPath: ['kind-a', 'type-a'],
	inStock: 10,
	freeToSell: 10,
	onOrder: 0,
	leadDays: 10,
	supplier: null,
	valueAtCost: 1000,
	lastSoldDay: '2026-11-20',
	onShelfSince: '2026-01-05',
	terms: {},
	...over,
});

describe('stock seen by Insights', () => {
	it('picks out part of the shop by a chosen list or value, never by an empty one', () => {
		const slice = (filters: object, conditions?: object) => ({ filters, conditions }) as never;
		expect(picksPart(slice({ kinds: ['kind-a'] }))).toBe(true);
		expect(picksPart(slice({ kinds: [] }))).toBe(false);
		expect(picksPart(slice({ market: 'india' }))).toBe(true);
		expect(picksPart(slice({}, { all: [] }))).toBe(true);
	});

	it('reports what is off sale only while it is on the shelf, on order or worth money', async () => {
		const off = { onSale: false, inStock: 0, onOrder: 0, valueAtCost: 0 };
		const repo = fakeRepo({
			stock: vi.fn(async () => [
				item('shelf', { ...off, inStock: 2 }),
				item('coming', { ...off, onOrder: 5 }),
				item('worth', { ...off, valueAtCost: 400 }),
				item('gone', off),
			]),
		});
		const rows = await new InsightsReportSources(context(repo)).rows('stock', '2026-11-01', '2026-11-30', OWNER);
		expect(rows.map((row) => row['sku'])).toEqual(['SHELF', 'COMING', 'WORTH']);
	});

	it('lists what sold out more than once by the sales missed, the most first', async () => {
		const days = 90;
		const line = Array.from({ length: days }, (_, index) => (index === 10 || index === 50 ? 0 : 1));
		const sold = (variantId: string, measured: number) => ({
			variantId,
			productId: `p-${variantId}`,
			day: '2026-11-01',
			measured,
			sales: measured * 1000,
		});
		const repo = fakeRepo({
			stock: vi.fn(async () => [item('v1'), item('v2')]),
			variantDaily: vi.fn(async () => [sold('v1', 1), sold('v2', 4)]),
			balances: vi.fn(
				async () =>
					new Map<string, (number | null)[]>([
						['v1', line],
						['v2', line],
					]),
			),
		});
		const { items } = await new InsightsStockService(context(repo)).stockOuts(OWNER);
		expect(items.map((entry) => entry.variantId)).toEqual(['v2', 'v1']);
		expect(items[0]?.missedSales).toBeGreaterThan(items[1]?.missedSales ?? 0);
	});

	it('counts stock with no day at all as the oldest', async () => {
		const repo = fakeRepo({ stock: vi.fn(async () => [item('v1', { lastSoldDay: null, onShelfSince: null })]) });
		expect((await new InsightsStockService(context(repo)).ageing(OWNER)).rows[0]?.values).toEqual([0, 0, 0, 1000]);
	});
});
