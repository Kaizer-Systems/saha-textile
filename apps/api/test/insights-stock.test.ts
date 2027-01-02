import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import {
	DEFAULT_LEAD_DAYS,
	InsightsStockService,
	kindOf,
	seasonFamily,
	seasonPair,
} from '../src/insights/insights-stock.service';

import { context, fakeRepo, principal, SETTINGS, sums } from './insights-fixtures';

/** Business Insights: Products & stock, and the Deep dive groups B and C. */

const OWNER = principal(['insights.index', 'stock.cost', 'accounts.index']);
const NO_COST = principal(['insights.index']);
const q = (over: Record<string, unknown> = {}) => ({ preset: 'this_month', compare: 'last_year', ...over }) as never;
const service = (repo = fakeRepo()) => ({ repo, stock: new InsightsStockService(context(repo)) });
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
	terms: { fabric: 'silk', colour: 'red' },
	...over,
});
const daily = (variantId: string, day: string, measured: number, sales = measured * 1000) => ({
	variantId,
	productId: `p-${variantId}`,
	day,
	measured,
	sales,
});
const group = (key: string | null, over = {}, split: string | null = null) => ({ key, split, sums: sums(over) });

describe('helpers', () => {
	it('reads a kind at a level, and seasons of the same name', () => {
		expect(kindOf({ categoryPath: [] }, 1)).toBeNull();
		expect(kindOf({ categoryPath: ['a', 'b'] }, 1)).toBe('a');
		expect(kindOf({ categoryPath: ['a'] }, 3)).toBe('a');
		expect(seasonFamily({ id: 'x', name: { en: 'Wedding season 2026–27' }, from: '', to: '' })).toBe(
			'wedding season',
		);
		expect(seasonPair(SETTINGS.seasons, '2026-11-29')).toMatchObject({ current: { id: 'wed26' }, previous: null });
		expect(seasonPair(SETTINGS.seasons, '2026-10-01')).toMatchObject({
			current: { id: 'puja26' },
			previous: { id: 'puja25' },
		});
		expect(seasonPair(SETTINGS.seasons, '2020-01-01')).toEqual({ current: null, previous: null });
	});
});

describe('restock and stock-outs', () => {
	it('lists sarees running out first, assuming two weeks when no order has arrived yet', async () => {
		const repo = fakeRepo({
			stock: vi.fn(async () => [
				item('v1', { inStock: 9, freeToSell: 1 }),
				item('v4'),
				item('v2', { leadDays: null, inStock: 100, freeToSell: 100 }),
				item('v3'),
				item('v5'),
			]),
			variantDaily: vi.fn(async () => [
				daily('v1', '2026-11-28', 2),
				daily('v1', '2026-11-27', 2),
				daily('v2', '2026-11-28', 1),
				daily('v3', '2026-11-01', 0),
				daily('v4', '2026-11-01', 0),
				daily('v5', '2026-11-02', 0),
			]),
		});
		const out = await service(repo).stock.restock(OWNER);
		expect(out.rows.map((row) => [row.variantId, row.status])).toEqual([
			['v1', 'critical'],
			['v2', 'ok'],
			['v3', 'ok'],
			['v4', 'ok'],
			['v5', 'ok'],
		]);
		// 9 on hand, 8 of them held or kept for orders: 1 is left to sell, at 4 in 28 days.
		expect(out.rows[0]).toMatchObject({ inStock: 1, daysLeft: 7 });
		expect(out.rows[1]?.leadDays).toBe(DEFAULT_LEAD_DAYS);
		expect(out.rows[2]?.daysLeft).toBeNull();
	});

	it('counts fabric in metres on both sides: 100 m left at 10 m a day lasts 10 days (R4-08)', async () => {
		// 28 days × 10 m a day. The supplier takes 14 days, so it sells out first: order again at 10 × 14 = 140 m,
		// and 6 weeks (420 m) + 140 m − 100 m free to sell = 460 m to order.
		const every = Array.from({ length: 28 }, (_, back) =>
			daily('f1', `2026-11-${String(29 - back).padStart(2, '0')}`, 10),
		);
		const repo = fakeRepo({
			stock: vi.fn(async () => [item('f1', { soldBy: 'metre', inStock: 130, freeToSell: 100, leadDays: 14 })]),
			variantDaily: vi.fn(async () => every),
		});
		const { rows } = await service(repo).stock.restock(OWNER);
		expect(rows[0]).toMatchObject({
			soldBy: 'metre',
			inStock: 100,
			perWeek: 70,
			daysLeft: 10,
			reorderPoint: 140,
			suggestQty: 460,
			status: 'critical',
		});
	});

	it('finds sarees sold out more than once, with the sales missed', async () => {
		const days = 90;
		const line = Array.from({ length: days }, (_, index) => (index === 10 || index === 50 ? 0 : 1));
		const repo = fakeRepo({
			stock: vi.fn(async () => [item('v1'), item('v2'), item('v3'), item('v4')]),
			variantDaily: vi.fn(async () => [
				daily('v1', '2026-11-01', 2),
				daily('v1', '2026-11-02', 1),
				daily('v2', '2026-11-01', 5),
				daily('v4', '2026-11-01', 1),
			]),
			balances: vi.fn(
				async () =>
					new Map<string, (number | null)[]>([
						['v1', line],
						['v2', new Array<number>(days).fill(0)],
						// First came in on the 11th day and has sold out once since: the days before are no gap.
						['v4', line.map((balance, index) => (index < 10 ? null : index === 10 ? 1 : balance))],
					]),
			),
		});
		const out = await service(repo).stock.stockOuts(OWNER);
		expect(out.from).toBe('2026-09-01');
		expect(out.items.map((entry) => entry.variantId)).toEqual(['v1']);
		expect(out.items[0]?.runs).toHaveLength(2);
		expect(out.items[0]?.missedSales).toBeCloseTo((2 * 3000) / 88, 1);
	});
});

describe('stock health', () => {
	it('ages stock at cost, or in pieces without stock.cost', async () => {
		const repo = fakeRepo({
			stock: vi.fn(async () => [
				item('v1', { lastSoldDay: '2026-11-20' }),
				item('v2', { lastSoldDay: '2026-09-15' }),
				item('v3', { lastSoldDay: '2026-07-01' }),
				item('v4', { lastSoldDay: null, categoryPath: [] }),
				item('v5', { inStock: 0 }),
				item('v6', { lastSoldDay: '2026-05-01', categoryPath: ['unlabelled'] }),
			]),
		});
		const cost = await service(repo).stock.ageing(OWNER);
		expect(cost.basis).toBe('cost');
		expect(cost.rows.find((row) => row.kindId === 'kind-a')?.values).toEqual([1000, 1000, 1000, 0]);
		expect(cost.rows.find((row) => row.kindId === 'none')?.values).toEqual([0, 0, 0, 1000]);
		const pieces = await service(repo).stock.ageing(NO_COST);
		expect(pieces).toMatchObject({ basis: 'pieces', metres: false });
		const fabric = fakeRepo({ stock: vi.fn(async () => [item('f1', { soldBy: 'metre', inStock: 42.5 })]) });
		expect(await service(fabric).stock.ageing(NO_COST)).toMatchObject({ basis: 'pieces', metres: true });
		expect((await service(fabric).stock.ageing(OWNER)).metres).toBe(false);
		expect(pieces.rows[0]?.values.reduce((a, b) => a + b, 0)).toBe(30);
	});

	it('counts stock that is not on sale, and ages stock that never sold from the day it came in', async () => {
		const repo = fakeRepo({
			stock: vi.fn(async () => [
				// Never sold: in the shop for a few days, and since spring.
				item('new', { lastSoldDay: null, onShelfSince: '2026-11-18', valueAtCost: 400 }),
				item('old', { lastSoldDay: null, onShelfSince: '2026-04-01', valueAtCost: 700 }),
				// Taken off sale with ten pieces on the shelf: the money is still in it.
				item('off', { onSale: false, lastSoldDay: '2026-05-01', valueAtCost: 900 }),
			]),
		});
		expect((await service(repo).stock.ageing(OWNER)).rows[0]?.values).toEqual([400, 0, 0, 1600]);
		// It neither runs out nor is ordered again, and its weeks of stock are not counted.
		const selling = fakeRepo({
			stock: vi.fn(async () => [item('off', { onSale: false })]),
			variantDaily: vi.fn(async () => [daily('off', '2026-11-20', 16)]),
		});
		expect((await service(selling).stock.restock(OWNER)).rows).toEqual([]);
		expect((await service(selling).stock.cover(OWNER)).rows).toEqual([]);
	});

	it('works out weeks of stock per kind', async () => {
		const repo = fakeRepo({
			stock: vi.fn(async () => [
				item('v1', { inStock: 40 }),
				item('v2', { inStock: -3 }),
				item('v3', { categoryPath: [] }),
				item('v4', { categoryPath: ['unlabelled'] }),
			]),
			variantDaily: vi.fn(async () => [daily('v1', '2026-11-20', 16)]),
		});
		const out = await service(repo).stock.cover(OWNER);
		expect(out.rows).toEqual([
			{ kindId: 'kind-a', label: { en: 'L:kind-a' }, value: 20 },
			{ kindId: 'unlabelled', label: 'unlabelled', value: null },
		]);
	});

	it('compares sell-through this season and the last of the same name', async () => {
		const repo = fakeRepo({
			stock: vi.fn(async () => [
				item('v1'),
				item('v2', { categoryPath: [] }),
				item('v3', { categoryPath: ['unlabelled'] }),
			]),
			openingStock: vi.fn(async () => new Map([['v1', 10]])),
			received: vi.fn(async () => new Map([['v1', 10]])),
			variantDaily: vi.fn(async () => [daily('v1', '2026-09-25', 5)]),
		});
		const ctx = context(repo);
		ctx.now = () => new Date('2026-10-01T06:00:00Z');
		const out = await new InsightsStockService(ctx).sellThrough(OWNER);
		expect(out.current?.id).toBe('puja26');
		expect(out.previous?.id).toBe('puja25');
		expect(out.rows.find((row) => row.kindId === 'kind-a')).toMatchObject({ current: 25, previous: 0 });
		expect(out.rows.find((row) => row.kindId === 'unlabelled')).toMatchObject({
			label: 'unlabelled',
			current: null,
			previous: null,
		});
		const now = await service(repo).stock.sellThrough(OWNER);
		expect(now.previous).toBeNull();
		const none = await service(
			fakeRepo({ settings: vi.fn(async () => ({ ...SETTINGS, seasons: [] })) }),
		).stock.sellThrough(OWNER);
		expect(none).toEqual({ previous: null, current: null, rows: [] });
	});

	it('maps sell-through over fabric and colour, or asks for the setting', async () => {
		const repo = fakeRepo({
			stock: vi.fn(async () => [
				item('v1'),
				item('v2', { terms: { fabric: 'silk', colour: 'gold' } }),
				item('v3', { terms: { fabric: 'silk' } }),
				item('v4', { terms: { fabric: 'cotton', colour: 'red' } }),
			]),
			openingStock: vi.fn(
				async () =>
					new Map([
						['v1', 4],
						['v2', 2],
					]),
			),
			received: vi.fn(async () => new Map([['v1', 4]])),
			variantDaily: vi.fn(async () => [daily('v1', '2026-11-02', 2), daily('v4', '2026-11-03', 1)]),
		});
		const out = await service(repo).stock.fabricColour(OWNER, q());
		expect(out.rows).toEqual(['cotton', 'silk']);
		expect(out.columns).toEqual(['gold', 'red']);
		expect(out.cells).toContainEqual({ row: 'silk', column: 'red', value: 25, pieces: 2 });
		expect(out.cells).toContainEqual({ row: 'cotton', column: 'red', value: 100, pieces: 1 });
		expect(out.labels).toMatchObject({ silk: { en: 'L:silk' }, red: { en: 'L:red' } });
		const unset = await service(
			fakeRepo({
				settings: vi.fn(async () => ({
					...SETTINGS,
					attributeRoles: { fabric: null, colour: 'colour', occasion: null },
				})),
			}),
		).stock.fabricColour(OWNER, q());
		expect(unset.needsSetting).toBe(true);
	});

	it('works out GMROI per kind, needing stock.cost', async () => {
		const repo = fakeRepo({
			grouped: vi.fn(async () => [
				group('kind-a', { taxable: 3000, cost: 1000 }),
				group('unlabelled', { taxable: 10 }),
				group(null, { taxable: 1 }),
			]),
			stock: vi.fn(async () => [item('v1'), item('v2', { categoryPath: [] })]),
		});
		const out = await service(repo).stock.gmroi(OWNER, q());
		expect(out.rows).toEqual([
			{ kindId: 'kind-a', label: { en: 'L:kind-a' }, value: 2 },
			{ kindId: 'unlabelled', label: 'unlabelled', value: null },
		]);
		await expect(service().stock.gmroi(NO_COST, q())).rejects.toBeInstanceOf(ForbiddenException);
	});

	it('adds up sales missed while sold out by kind', async () => {
		const repo = fakeRepo({
			stock: vi.fn(async () => [
				item('v1'),
				item('v2', { categoryPath: [] }),
				item('v3', { categoryPath: ['unlabelled'] }),
			]),
			variantDaily: vi.fn(async () => [
				daily('v1', '2026-11-02', 1, 2900),
				daily('v2', '2026-11-02', 1),
				daily('v3', '2026-11-02', 1),
			]),
			balances: vi.fn(
				async () =>
					new Map([
						// Came in on the 2nd, sold out on the 3rd.
						['v1', [null, 1, 0, ...new Array<number>(26).fill(1)]],
						['v2', [1]],
						['v3', new Array<number>(29).fill(0)],
					]),
			),
		});
		const out = await service(repo).stock.missed(OWNER, q());
		expect(out.rows).toEqual([
			{ kindId: 'kind-a', label: { en: 'L:kind-a' }, value: Math.round((2900 / 27) * 100) / 100 },
			{ kindId: 'unlabelled', label: 'unlabelled', value: 0 },
		]);
	});
});

describe('D16 when to order', () => {
	it('picks the fastest seller unless a saree is named, and draws its stock', async () => {
		const repo = fakeRepo({
			stock: vi.fn(async () => [item('v1', { leadDays: null }), item('v2')]),
			variantDaily: vi.fn(async () => [daily('v1', '2026-11-28', 3), daily('v2', '2026-11-28', 1)]),
			reorderHistory: vi.fn(async () => ({ orders: ['2026-10-01'], arrivals: ['2026-10-12'] })),
		});
		const out = await service(repo).stock.reorder(OWNER, undefined);
		expect(out.variant?.variantId).toBe('v1');
		expect(out.leadDays).toBe(DEFAULT_LEAD_DAYS);
		expect(out.days).toHaveLength(120);
		expect(out).toMatchObject({ orders: ['2026-10-01'], arrivals: ['2026-10-12'] });
		expect((await service(repo).stock.reorder(OWNER, 'v2')).variant?.variantId).toBe('v2');
		const quiet = fakeRepo({ stock: vi.fn(async () => [item('v9')]) });
		expect((await service(quiet).stock.reorder(OWNER, 'v9')).reorderPoint).toBe(0);
		expect((await service().stock.reorder(OWNER, undefined)).variant).toBeNull();
	});
});

describe('D18 suppliers', () => {
	it('scores suppliers, hiding spend without stock.cost', async () => {
		const repo = fakeRepo({
			suppliers: vi.fn(async () => [
				{
					supplierId: 's1',
					name: 'Weavers',
					leadDays: [10, 20],
					orderedPieces: 10,
					receivedPieces: 8,
					spent: 5000,
					returnedPieces: 1,
					variantIds: ['v1', 'v2'],
				},
				{
					supplierId: 's2',
					name: 'New',
					leadDays: [],
					orderedPieces: 0,
					receivedPieces: 0,
					spent: 0,
					returnedPieces: 0,
					variantIds: [],
				},
			]),
			openingStock: vi.fn(async () => new Map([['v1', 10]])),
			received: vi.fn(async () => new Map([['v2', 10]])),
			variantDaily: vi.fn(async () => [daily('v1', '2026-11-02', 5)]),
		});
		const out = await service(repo).stock.suppliers(OWNER, q());
		expect(out.rows[0]).toEqual({
			supplierId: 's1',
			name: 'Weavers',
			leadDays: 15,
			sellThrough: 25,
			spent: 5000,
			fillRate: 80,
			returnedPieces: 1,
		});
		expect(out.rows[1]).toEqual({
			supplierId: 's2',
			name: 'New',
			leadDays: null,
			sellThrough: null,
			spent: 0,
			fillRate: null,
			returnedPieces: 0,
		});
		expect((await service(repo).stock.suppliers(NO_COST, q())).rows[0]?.spent).toBeNull();
	});
});

describe('B products', () => {
	it('classes sarees A, B, C and X, Y, Z', async () => {
		const repo = fakeRepo({
			grouped: vi.fn(async (_s: unknown, _dim: string, split: string | null) =>
				split === 'week'
					? [
							group('p1', { measured: 10 }, '2026-10-26'),
							group('p1', { measured: 10 }, '2026-11-02'),
							group('p2', { measured: 1 }, '2026-11-02'),
						]
					: [
							group('p1', { sales: 800 }),
							group('p2', { sales: 150 }),
							group('p3', { sales: 50 }),
							group(null, { sales: 1 }),
						],
			),
		});
		const out = await service(repo).stock.abc(OWNER, q({ preset: 'custom', from: '2026-10-26', to: '2026-11-08' }));
		expect(out.items.map((entry) => [entry.productId, entry.abc, entry.xyz])).toEqual([
			['p1', 'A', 'X'],
			['p2', 'B', 'Z'],
			['p3', 'C', 'Z'],
		]);
		expect(out.matrix.find((cell) => cell.abc === 'A' && cell.xyz === 'X')?.count).toBe(1);
		expect(out.items[0]?.title).toEqual({ en: 'L:p1' });
	});

	it('finds sarees picking up speed and the two slowing most', async () => {
		const now = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => group(`p${n}`, { pieces: 10 + n }, 'kind-a'));
		const repo = fakeRepo({
			grouped: vi.fn(async (slice: { range: { from: string } }) =>
				slice.range.from === '2026-11-16'
					? [...now, group('p9', { pieces: 1 }), group(null, { pieces: 9 })]
					: [group('p1', { pieces: 50 }), group('p2', { pieces: 1 })],
			),
		});
		const out = await service(repo).stock.rising(OWNER);
		expect(out.current).toEqual({ from: '2026-11-16', to: '2026-11-29' });
		expect(out.items).toHaveLength(7);
		expect(out.items[0]?.productId).toBe('p2');
		expect(out.items.at(-1)?.productId).toBe('p1');
	});

	it('maps kinds by growth and margin, against last year unless asked otherwise', async () => {
		const repo = fakeRepo({
			grouped: vi.fn(async (slice: { range: { from: string } }) =>
				slice.range.from.startsWith('2026')
					? [
							group('kind-a', { sales: 1200, taxable: 1000, cost: 600 }),
							group('unlabelled', { sales: 5 }),
							group(null, {}),
						]
					: [group('kind-a', { sales: 1000 })],
			),
		});
		const out = await service(repo).stock.portfolio(OWNER, q({ compare: 'none' }));
		expect(out.compareRange?.from).toBe('2025-11-01');
		expect(out.rows).toEqual([
			{ kindId: 'kind-a', label: { en: 'L:kind-a' }, growth: 20, marginPct: 40, sales: 1200 },
			{ kindId: 'unlabelled', label: 'unlabelled', growth: null, marginPct: 0, sales: 5 },
		]);
		const hidden = await service(repo).stock.portfolio(NO_COST, q({ compare: 'previous' }));
		expect(hidden.rows[0]?.marginPct).toBeNull();
	});
});
